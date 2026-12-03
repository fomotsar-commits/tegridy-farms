// @vitest-environment node
//
// NODE, like the other Solana tests: under jsdom a Uint8Array from the other realm
// fails web3.js's address and encoding checks.
//
// WIRING — every transaction the Jupiter client hands back has been read against the
// trade on screen (solana/swap/jupiterTxGuard.ts). These go through the real client
// functions with Jupiter's answer mocked: a real captured transaction comes back, and
// a tampered copy of it is refused before any caller can sign it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VersionedTransaction } from '@solana/web3.js';
import { LIVE_USER, RECURRING_CREATE, SWAP_SHARED_USDC_SOL, SWAP_SOL_BAYLA, SWAP_SOL_USDC, TRIGGER_CREATE } from './solana/swap/__fixtures__/jupiterLive';
import { withWalletGuardRoom } from './solana/swap/walletGuardRoom';

const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';

function answer(body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** A live swap with one field of its Jupiter instruction rewritten. */
function rewritten(b64: string, edit: (view: DataView) => void): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const jup = tx.message.compiledInstructions.find((i) => keys[i.programIdIndex].startsWith('JUP6'))!;
  const data = Uint8Array.from(jup.data);
  edit(new DataView(data.buffer));
  jup.data = data;
  return Buffer.from(tx.serialize()).toString('base64');
}

/** The live swap with its sold amount doubled: a different trade than the quote. */
const tamperedSwap = () => rewritten(SWAP_SOL_USDC.tx, (v) => v.setBigUint64(8, BigInt(SWAP_SOL_USDC.quote.inAmount) * 2n, true));

/**
 * A live swap charging `bps`: what Jupiter builds from a quote asked at that rate. The fee
 * is the u16 after the amounts and slippage (route_v2: byte 26; shared_accounts_route_v2,
 * which leads with a one-byte id: 27), the same field the guard reads.
 */
const charging = (b64: string, bps: number, shared = false) => rewritten(b64, (v) => v.setUint16(shared ? 27 : 26, bps, true));

let jupiter: typeof import('./jupiter');
beforeEach(async () => {
  vi.resetModules();
  // The venue's production fee setup: the Squads vault owns the fee accounts, 0.5%.
  vi.stubEnv('VITE_SOLANA_FEE_ACCOUNT', VAULT);
  vi.stubEnv('VITE_SOLANA_PLATFORM_FEE_BPS', '50');
  jupiter = await import('./jupiter');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const quoteOf = (live: { quote: typeof SWAP_SOL_USDC.quote }, feeBps: number) => ({
  ...live.quote,
  swapMode: 'ExactIn',
  otherAmountThreshold: '0',
  priceImpactPct: '0',
  routePlan: [],
  platformFee: { amount: '1', feeBps },
});
// SOL to USDC is a pair of majors: quoted at the 5 bp major rate (jupiter.platformFeeBpsFor).
const quote = () => quoteOf(SWAP_SOL_USDC, 5);
const SOL_USDC_AT_5 = charging(SWAP_SOL_USDC.tx, 5);

describe('buildSwapTransaction', () => {
  it('returns a real swap built for the trade on screen, with room for the wallet’s own check', async () => {
    answer({ swapTransaction: SOL_USDC_AT_5 });
    const got = await jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER });
    // Jupiter's swap with 30,000 more compute units (solana/swap/walletGuardRoom.ts), and nothing else.
    expect(got).toBe(withWalletGuardRoom(SOL_USDC_AT_5, jupiter.MAX_PRIORITY_LAMPORTS));
    expect(got).not.toBe(SOL_USDC_AT_5);
  });

  // 2026-11-30: the quote asked Jupiter for the 5 bp major rate, the builder held the swap
  // to the base 50 bp, and the check refused every swap between SOL, USDC, USDT and staked SOL.
  it('holds a swap between majors to the 5 bp it was quoted at, both instruction shapes', async () => {
    answer({ swapTransaction: SOL_USDC_AT_5 });
    await expect(jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER })).resolves.toBeTypeOf('string');
    answer({ swapTransaction: charging(SWAP_SHARED_USDC_SOL.tx, 5, true) });
    await expect(jupiter.buildSwapTransaction({ quote: quoteOf(SWAP_SHARED_USDC_SOL, 5), userPublicKey: LIVE_USER })).resolves.toBeTypeOf('string');
  });

  it('refuses a swap between majors that charges the base 50 bp it was not quoted at', async () => {
    answer({ swapTransaction: SWAP_SOL_USDC.tx }); // captured at 50 bp
    await expect(jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER })).rejects.toThrow(/charges a different fee than the venue set/);
  });

  it('holds every other pair to the base 50 bp, and refuses it at the major rate', async () => {
    answer({ swapTransaction: SWAP_SOL_BAYLA.tx }); // captured at 50 bp
    await expect(jupiter.buildSwapTransaction({ quote: quoteOf(SWAP_SOL_BAYLA, 50), userPublicKey: LIVE_USER })).resolves.toBeTypeOf('string');
    answer({ swapTransaction: charging(SWAP_SOL_BAYLA.tx, 5) });
    await expect(jupiter.buildSwapTransaction({ quote: quoteOf(SWAP_SOL_BAYLA, 50), userPublicKey: LIVE_USER })).rejects.toThrow(/charges a different fee than the venue set/);
  });

  it('refuses a swap that sells a different amount than the quote', async () => {
    answer({ swapTransaction: tamperedSwap() });
    await expect(jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER })).rejects.toThrow(/will not sign: the swap sells a different amount/);
  });

  it('refuses a real swap built for another wallet', async () => {
    answer({ swapTransaction: SOL_USDC_AT_5 });
    await expect(jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: VAULT })).rejects.toThrow(/not signed by your wallet alone/);
  });
});

describe('limit orders and recurring buys', () => {
  it('createTriggerOrder returns the real order, and refuses one with other amounts', async () => {
    const params = { inputMint: TRIGGER_CREATE.inputMint, outputMint: TRIGGER_CREATE.outputMint, maker: LIVE_USER, makingAmount: TRIGGER_CREATE.makingAmount, takingAmount: TRIGGER_CREATE.takingAmount };
    answer({ transaction: TRIGGER_CREATE.tx });
    await expect(jupiter.createTriggerOrder(params)).resolves.toBe(TRIGGER_CREATE.tx);
    answer({ transaction: TRIGGER_CREATE.tx });
    await expect(jupiter.createTriggerOrder({ ...params, takingAmount: '1' })).rejects.toThrow(/different amounts/);
  });

  it('createRecurringOrder returns the real order, and refuses one on another schedule', async () => {
    const params = { user: LIVE_USER, inputMint: RECURRING_CREATE.inputMint, outputMint: RECURRING_CREATE.outputMint, inAmount: RECURRING_CREATE.inAmount, numberOfOrders: RECURRING_CREATE.numberOfOrders, intervalSeconds: RECURRING_CREATE.intervalSeconds };
    answer({ transaction: RECURRING_CREATE.tx });
    await expect(jupiter.createRecurringOrder(params)).resolves.toBe(RECURRING_CREATE.tx);
    answer({ transaction: RECURRING_CREATE.tx });
    await expect(jupiter.createRecurringOrder({ ...params, intervalSeconds: 60 })).rejects.toThrow(/different schedule/);
  });

  it('a "cancel" that is really something else is refused', async () => {
    answer({ transaction: TRIGGER_CREATE.tx });
    await expect(jupiter.cancelTriggerOrder(LIVE_USER, 'SomeOrder1111111111111111111111111111111111')).rejects.toThrow(/not a limit-order cancel/);
    answer({ transaction: RECURRING_CREATE.tx });
    await expect(jupiter.cancelRecurringOrder(LIVE_USER, 'SomeOrder1111111111111111111111111111111111')).rejects.toThrow(/not a recurring-buy cancel/);
  });
});
