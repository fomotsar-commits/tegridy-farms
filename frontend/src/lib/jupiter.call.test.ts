// @vitest-environment node
//
// THE CALL through the real Jupiter client, Jupiter's answer mocked: the quote is asked with the venue's
// fee less the cut, the swap comes back with the cut's transfer added and read by the guard, and a route
// that no longer fits one transaction with the cut says so instead of going out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, Message, VersionedTransaction } from '@solana/web3.js';
import { LIVE_USER, SWAP_SOL_BAYLA } from './solana/swap/__fixtures__/jupiterLive';
import { withWalletGuardRoom } from './solana/swap/walletGuardRoom';
import { withCallTransfer } from './solana/swap/callTransfer';

const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
const SOL = 'So11111111111111111111111111111111111111112';
const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const CALLER = Keypair.generate().publicKey.toBase58();
const REF = Keypair.generate().publicKey.toBase58();

/** The live SOL to BAYLA swap with its own fee field set to `bps`. */
function feeTo(b64: string, bps: number): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  const m = tx.message;
  if (m instanceof Message) throw new Error('v0 only');
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const ix = m.compiledInstructions.find((i) => keys[i.programIdIndex] === JUPITER)!;
  const data = Buffer.from(ix.data);
  data.writeUInt16LE(bps, 26);
  ix.data = Uint8Array.from(data);
  return Buffer.from(new VersionedTransaction(m).serialize()).toString('base64');
}

/** The same swap grown by `n` bytes of instruction data: a route too long for the cut. */
function grown(b64: string, n: number): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const cb = keys.indexOf('ComputeBudget111111111111111111111111111111');
  tx.message.compiledInstructions.push({ programIdIndex: cb, accountKeyIndexes: [], data: new Uint8Array(n) });
  return Buffer.from(tx.serialize()).toString('base64');
}

const swapped = SWAP_SOL_BAYLA.quote.inAmount;
const cut = (BigInt(swapped) * 10n) / 9_990n;
const quote = (feeBps = 40) => ({ ...SWAP_SOL_BAYLA.quote, swapMode: 'ExactIn', otherAmountThreshold: '0', priceImpactPct: '0', routePlan: [], platformFee: { amount: '1', feeBps } });
const callArg = { caller: CALLER, reference: REF, cutBps: 10, lamports: cut };

let jupiter: typeof import('./jupiter');
let fetchMock: ReturnType<typeof vi.fn>;
const answer = (body: unknown) => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
};
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('VITE_SOLANA_FEE_ACCOUNT', VAULT);
  vi.stubEnv('VITE_SOLANA_PLATFORM_FEE_BPS', '50');
  jupiter = await import('./jupiter');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const asked = () => new URL(String(fetchMock.mock.calls[0]![0]), 'https://x.test').searchParams;

describe('the quote of a called buy asks Jupiter for the venue fee less the cut', () => {
  it('50 less a Resident’s 10 is 40; a buy with no call still asks 50', async () => {
    answer(quote());
    await jupiter.getQuote({ inputMint: SOL, outputMint: BAYLA, amount: swapped, slippageBps: 100, call: { cutBps: 10 } });
    expect(asked().get('platformFeeBps')).toBe('40');
    answer(quote(50));
    await jupiter.getQuote({ inputMint: SOL, outputMint: BAYLA, amount: swapped, slippageBps: 100 });
    expect(asked().get('platformFeeBps')).toBe('50');
  });

  it('asks for fewer accounts when told to, and not otherwise', async () => {
    answer(quote());
    await jupiter.getQuote({ inputMint: SOL, outputMint: BAYLA, amount: swapped, slippageBps: 100, call: { cutBps: 10 }, maxAccounts: 40 });
    expect(asked().get('maxAccounts')).toBe('40');
    answer(quote());
    await jupiter.getQuote({ inputMint: SOL, outputMint: BAYLA, amount: swapped, slippageBps: 100, call: { cutBps: 10 } });
    expect(asked().has('maxAccounts')).toBe(false);
  });

  it('a cut on a pair that carries no 50-point fee is never asked for', async () => {
    answer(quote());
    await expect(jupiter.getQuote({ inputMint: SOL, outputMint: USDC, amount: swapped, slippageBps: 100, call: { cutBps: 10 } })).rejects.toThrow(/cut/);
    await expect(jupiter.getQuote({ inputMint: SOL, outputMint: BAYLA, amount: swapped, slippageBps: 100, call: { cutBps: 10 }, noPlatformFee: true })).rejects.toThrow(/cut/);
  });
});

describe('the swap of a called buy carries the cut, read by the guard', () => {
  it('comes back with the transfer added, the wallet’s room, and nothing else', async () => {
    const jup = feeTo(SWAP_SOL_BAYLA.tx, 40);
    answer({ swapTransaction: jup });
    const got = await jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER, call: callArg });
    expect(got).toBe(withWalletGuardRoom(withCallTransfer(jup, { payer: LIVE_USER, caller: CALLER, reference: REF, lamports: cut })!, jupiter.MAX_PRIORITY_LAMPORTS));
    // The venue's own fee account is still the one Jupiter is told to pay.
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)) as { feeAccount: string };
    expect(body.feeAccount).toBe('2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa');
  });

  it('a Jupiter that ignored the lower fee is refused: the buyer would pay the cut twice', async () => {
    answer({ swapTransaction: SWAP_SOL_BAYLA.tx });
    await expect(jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER, call: callArg })).rejects.toThrow(/different fee/);
  });

  it('a call on a build with no fee is refused before Jupiter is asked', async () => {
    answer({ swapTransaction: SWAP_SOL_BAYLA.tx });
    await expect(jupiter.buildSwapTransaction({ quote: { ...quote(), platformFee: null }, userPublicKey: LIVE_USER, noPlatformFee: true, call: callArg })).rejects.toThrow(/cut/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a route that no longer fits one transaction with the cut says so, and is not handed on', async () => {
    const jup = grown(feeTo(SWAP_SOL_BAYLA.tx, 40), 1232 - 82 - Buffer.from(SWAP_SOL_BAYLA.tx, 'base64').length);
    answer({ swapTransaction: jup });
    const err = await jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER, call: callArg }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(jupiter.CallCutLeftOut);
    expect((err as InstanceType<typeof jupiter.CallCutLeftOut>).why).toBe('too-long');
  });

  it('a cut that cannot be added exactly says so too', async () => {
    answer({ swapTransaction: feeTo(SWAP_SOL_BAYLA.tx, 40) });
    const keys = VersionedTransaction.deserialize(Buffer.from(SWAP_SOL_BAYLA.tx, 'base64')).message.staticAccountKeys.map((k) => k.toBase58());
    const err = await jupiter.buildSwapTransaction({ quote: quote(), userPublicKey: LIVE_USER, call: { ...callArg, caller: keys[3]! } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(jupiter.CallCutLeftOut);
    expect((err as InstanceType<typeof jupiter.CallCutLeftOut>).why).toBe('not-added');
  });
});
