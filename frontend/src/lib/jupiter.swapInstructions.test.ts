// @vitest-environment node
//
// NODE, like the other Solana tests: under jsdom a Uint8Array from the other realm
// fails web3.js's address and encoding checks.
//
// A split takes ONE instruction from Jupiter: its swap, for the aggregator's part of the
// order. These go through the real client with Jupiter's answer mocked: the swap
// instruction of a real captured swap comes back, and anything around it the split's own
// transaction does not take means no split.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, VersionedTransaction } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { LIVE_USER, SWAP_SHARED_SOL_BAYLA, SWAP_SOL_BAYLA } from './solana/swap/__fixtures__/jupiterLive';

const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
type Fx = typeof SWAP_SOL_BAYLA;
interface WireIx { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }

/** The swap instruction of a captured swap, as swap-instructions answers it. Accounts the capture loaded from a lookup table stand in as fresh keys. */
function wireSwapOf(fx: Fx): WireIx {
  const m = VersionedTransaction.deserialize(Buffer.from(fx.tx, 'base64')).message;
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const ix = m.compiledInstructions.find((i) => keys[i.programIdIndex]!.startsWith('JUP6'))!;
  return {
    programId: keys[ix.programIdIndex]!,
    accounts: ix.accountKeyIndexes.map((i) => ({ pubkey: keys[i] ?? Keypair.generate().publicKey.toBase58(), isSigner: keys[i] === LIVE_USER, isWritable: true })),
    data: Buffer.from(ix.data).toString('base64'),
  };
}

const quoteOf = (fx: Fx) => ({ ...fx.quote, swapMode: 'ExactIn', otherAmountThreshold: '0', priceImpactPct: '0', routePlan: [], platformFee: { feeBps: 50 } });
const ownAta = (mint: string): WireIx => ({
  programId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
  accounts: [LIVE_USER, Keypair.generate().publicKey.toBase58(), LIVE_USER, mint, '11111111111111111111111111111111', TOKEN_PROGRAM_ID.toBase58()].map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })),
  data: Buffer.from([1]).toString('base64'),
});

function answer(body: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

let jupiter: typeof import('./jupiter');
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

const build = (fx: Fx) => jupiter.buildSwapInstructions({ quote: quoteOf(fx), userPublicKey: LIVE_USER });

describe('the aggregator leg of a split', () => {
  for (const [name, fx] of Object.entries({ SWAP_SOL_BAYLA, SWAP_SHARED_SOL_BAYLA })) {
    it(`${name}: takes the real swap instruction, asked for with the site doing its own wrapping`, async () => {
      const fetchMock = answer({ swapInstruction: wireSwapOf(fx), setupInstructions: [ownAta(fx.quote.outputMint), ownAta(NATIVE_MINT.toBase58())], computeBudgetInstructions: [{}], addressLookupTableAddresses: ['x'] });
      const leg = await build(fx);
      expect(leg.ix.programId.toBase58()).toBe('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4');
      expect(leg).toMatchObject({ feeBps: 50, feeAccount: fx.feeAccount });
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(String(url)).toMatch(/\/swap-instructions$/);
      expect(JSON.parse(String(init!.body))).toMatchObject({ wrapAndUnwrapSol: false, userPublicKey: LIVE_USER, feeAccount: fx.feeAccount });
    });
  }

  it('means no split when Jupiter adds a cleanup, token-ledger or other step', async () => {
    for (const extra of [{ cleanupInstruction: ownAta(SWAP_SOL_BAYLA.quote.outputMint) }, { tokenLedgerInstruction: ownAta(SWAP_SOL_BAYLA.quote.outputMint) }, { otherInstructions: [ownAta(SWAP_SOL_BAYLA.quote.outputMint)] }]) {
      answer({ swapInstruction: wireSwapOf(SWAP_SOL_BAYLA), ...extra });
      await expect(build(SWAP_SOL_BAYLA)).rejects.toThrow(/steps around the swap that a split does not take/);
    }
  });

  it('means no split when a setup step does anything but open your own account for one of the two coins', async () => {
    const stranger = Keypair.generate().publicKey.toBase58();
    const forAnotherCoin = ownAta(stranger);
    const forAnotherWallet = { ...ownAta(SWAP_SOL_BAYLA.quote.outputMint), accounts: ownAta(SWAP_SOL_BAYLA.quote.outputMint).accounts.map((a, i) => (i === 2 ? { ...a, pubkey: stranger } : a)) };
    const transfer = { ...ownAta(SWAP_SOL_BAYLA.quote.outputMint), programId: TOKEN_PROGRAM_ID.toBase58(), data: Buffer.from([3, 1, 0, 0, 0, 0, 0, 0, 0]).toString('base64') };
    for (const setup of [forAnotherCoin, forAnotherWallet, transfer]) {
      answer({ swapInstruction: wireSwapOf(SWAP_SOL_BAYLA), setupInstructions: [setup] });
      await expect(build(SWAP_SOL_BAYLA)).rejects.toThrow(/setup step/);
    }
  });

  it('refuses a swap instruction that sells another amount than the quote', async () => {
    const w = wireSwapOf(SWAP_SOL_BAYLA);
    const data = Buffer.from(w.data, 'base64');
    data.writeBigUInt64LE(BigInt(SWAP_SOL_BAYLA.quote.inAmount) * 2n, 8);
    answer({ swapInstruction: { ...w, data: data.toString('base64') } });
    await expect(build(SWAP_SOL_BAYLA)).rejects.toThrow(/sells a different amount/);
  });

  it('refuses a swap instruction that needs another signer', async () => {
    const w = wireSwapOf(SWAP_SOL_BAYLA);
    answer({ swapInstruction: { ...w, accounts: w.accounts.map((a, i) => (i === 8 ? { ...a, isSigner: true } : a)) } });
    await expect(build(SWAP_SOL_BAYLA)).rejects.toThrow(/another signer/);
  });

  it('asks for a quote that fits a split, with maxAccounts', async () => {
    const fetchMock = answer(quoteOf(SWAP_SOL_BAYLA));
    await jupiter.getQuote({ inputMint: SWAP_SOL_BAYLA.quote.inputMint, outputMint: SWAP_SOL_BAYLA.quote.outputMint, amount: '1000', slippageBps: 100, maxAccounts: jupiter.SPLIT_MAX_ACCOUNTS });
    expect(String(fetchMock.mock.calls[0]![0])).toContain(`maxAccounts=${jupiter.SPLIT_MAX_ACCOUNTS}`);
  });

  it("marks a split's quote for the proxy (split=1: the split's own bucket), and no other quote", async () => {
    const fetchMock = answer(quoteOf(SWAP_SOL_BAYLA));
    const pair = { inputMint: SWAP_SOL_BAYLA.quote.inputMint, outputMint: SWAP_SOL_BAYLA.quote.outputMint, amount: '1000', slippageBps: 100 };
    await jupiter.getQuote({ ...pair, split: true });
    expect(new URL(String(fetchMock.mock.calls[0]![0]), 'https://x.invalid').searchParams.get('split')).toBe('1');
    await jupiter.getQuote(pair);
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'https://x.invalid').searchParams.has('split')).toBe(false);
  });
});
