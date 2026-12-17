// @vitest-environment node
// (node: web3.js cannot serialize a transaction under jsdom, whose Uint8Array is another realm's.)
// A Jupiter swap from the wallet to the chain (walletSwapSend.ts), 2026-11-15. Pinned here:
// the wallet only signs and this page sends, on a fresh blockhash put on before the wallet;
// the note is written before the first send, and its "can no longer land" proof is read
// from the blockhash the SIGNED transaction carries (a wallet that swaps in its own never
// gets a proof on the one it was handed: the hold would end while the swap can still land);
// a refusal at the first send is "not sent" in the network's words, Phantom's own guard
// named; a wallet that cannot sign alone still signs and sends, as before.

import { describe, expect, it, vi } from 'vitest';
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { HELD_NOT_SENT, DECLINED_IN_WALLET } from './walletCopy';
import { LIGHTHOUSE_PROGRAM, sendWalletSwap, type SwapNote, type WalletSwapDeps } from './walletSwapSend';
import { track } from '../../analytics';
import { resetKeptSwaps, settleSwapCount, SOLANA_SWAP_EVENT } from '../landedCounts';

// The count of a landed swap (lib/solana/landedCounts.ts) is read here at track(); its words are pinned there.
vi.mock('../../analytics', () => ({ track: vi.fn() }));

const WALLET = Keypair.generate();
const JUPITER_HASH = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
const FRESH_HASH = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const WALLETS_OWN_HASH = new PublicKey(new Uint8Array(32).fill(11)).toBase58();
const FRESH = { context: { slot: 500 }, value: { blockhash: FRESH_HASH, lastValidBlockHeight: 1_150 } };
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BAYLA_MINT = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const COUNT = { route: 'jupiter' as const, pay: { mint: SOL_MINT, symbol: 'SOL' }, buy: { mint: BAYLA_MINT, symbol: 'BAYLA' }, paid: '50000000', got: '10000000000' };
const ARGS = { words: '≈10,000 BAYLA with 0.05 SOL', slippageBps: 50, timeoutMs: 5_000, count: COUNT };

/** Jupiter's transaction as it arrives: unsigned, on Jupiter's own blockhash, Phantom's guard at instruction 1. */
function jupiterTx(payer = WALLET.publicKey): VersionedTransaction {
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
    new TransactionInstruction({ programId: new PublicKey(LIGHTHOUSE_PROGRAM), keys: [], data: Buffer.from([1]) }),
  ];
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: JUPITER_HASH, instructions: ixs }).compileToV0Message());
}

const signedBy = (kp: Keypair) => async (tx: VersionedTransaction) => {
  tx.sign([kp]);
  return tx;
};

/** Every dependency a mock, so a test reads what was asked; `over` swaps one for another mock, or `sign` for none. */
function deps(over: Partial<Record<keyof WalletSwapDeps, unknown>> = {}) {
  const held: SwapNote[] = [];
  const order: string[] = [];
  const rpc = {
    getLatestBlockhashAndContext: vi.fn(async () => FRESH),
    // The final test run before the wallet, and the SOL it reads (Phantom, ticket #467471).
    getBalance: vi.fn(async (..._a: unknown[]) => 1_000_000_000),
    simulateTransaction: vi.fn(async (..._a: unknown[]): Promise<{ context: { slot: number }; value: { err: unknown; logs: string[]; accounts: { lamports: number; data: string[] }[] } }> => {
      order.push('test');
      return { context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ lamports: 950_000_000, data: ['', 'base64'] }] } };
    }),
    getBlockHeight: vi.fn(async () => 1_000),
    isBlockhashValid: vi.fn(async () => ({ context: { slot: 600 }, value: true })),
    sendRawTransaction: vi.fn(async (_raw: Uint8Array, _opts?: object) => {
      order.push('send');
      return 'sig';
    }),
    getSignatureStatuses: vi.fn(async () => ({ context: { slot: 1 }, value: [{ slot: 700, confirmations: 1, err: null, confirmationStatus: 'confirmed' as const }] })),
  };
  const base = {
    rpc,
    owner: WALLET.publicKey,
    sign: vi.fn<NonNullable<WalletSwapDeps['sign']>>(signedBy(WALLET)),
    signAndSend: vi.fn<WalletSwapDeps['signAndSend']>(async () => '5'.repeat(88)),
    holdsNow: vi.fn<WalletSwapDeps['holdsNow']>(() => false),
    hold: vi.fn<WalletSwapDeps['hold']>((n: SwapNote) => {
      order.push('hold');
      const i = held.findIndex((h) => h.signature === n.signature && h.sentAt === n.sentAt);
      if (i >= 0) held[i] = n;
      else held.push(n);
    }),
    stillHeld: vi.fn<WalletSwapDeps['stillHeld']>((n) => held.some((h) => h.signature === n.signature && h.sentAt === n.sentAt)),
    release: vi.fn<WalletSwapDeps['release']>((sig: string) => {
      const i = held.findIndex((h) => h.signature === sig);
      if (i >= 0) held.splice(i, 1);
    }),
    confirm: undefined as WalletSwapDeps['confirm'],
  };
  // The mocks stand in for a Connection's methods: the type is the mocks', and what the send takes.
  const d = { ...base, ...over } as unknown as typeof base & WalletSwapDeps;
  return { d, held, order, rpc };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The network's refusal at the first send, as web3.js throws it. */
function refusal(message: string, logs: string[] = []) {
  return Object.assign(new Error(`Simulation failed. \nMessage: ${message}.`), { transactionMessage: message, transactionLogs: logs });
}

// Phantom, ticket #467471 (2026-11-16): the final test run, on the bytes the wallet will
// see, and the SOL check come before the wallet; either failing, or the run not finishing,
// stops it there. Until 11-17 the swap's only test run was at build, on Jupiter's blockhash.
describe('sendWalletSwap: tested and its SOL checked before the wallet is asked', () => {
  it('test-runs the very bytes the wallet is then handed, and reads the payer’s SOL after the run', async () => {
    const { d, rpc, order } = deps();
    await sendWalletSwap(d, jupiterTx(), ARGS);
    const tested = VersionedTransaction.deserialize((rpc.simulateTransaction.mock.calls[0]![0] as { serialize(): Uint8Array }).serialize());
    const handed = d.sign.mock.calls[0]![0] as VersionedTransaction;
    // The same message: the wallet's signature is all that differs.
    expect(Buffer.from(tested.message.serialize()).equals(Buffer.from(handed.message.serialize()))).toBe(true);
    expect(tested.message.recentBlockhash).toBe(FRESH_HASH);
    expect(rpc.simulateTransaction.mock.calls[0]![1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: false, accounts: { addresses: [WALLET.publicKey.toBase58()] } });
    expect(order[0]).toBe('test');
  });

  it.each([
    ['its test run refuses it (the price moved past slippage)', { err: { InstructionError: [3, { Custom: 6001 }] }, logs: ['Program JUP6Lkb failed: custom program error: 0x1771'] }, 'network', /slippage\. Your wallet was not asked/],
    ['its test run cannot finish', 'silent', 'check', /could not finish/],
  ] as const)('%s: the wallet is never asked, nothing is sent', async (_, run, stage, said) => {
    const { d, rpc } = deps();
    if (run === 'silent') rpc.simulateTransaction.mockRejectedValue(new Error('429'));
    else rpc.simulateTransaction.mockResolvedValue({ context: { slot: 1 }, value: { err: run.err, logs: [...run.logs], accounts: [] } });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', stage, declined: false });
    if (end.kind === 'not-sent') expect(end.message).toMatch(said);
    expect(d.sign).not.toHaveBeenCalled();
    expect(d.signAndSend).not.toHaveBeenCalled();
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
  });

  it('a wallet short of SOL for the swap, its fee and the rent is told so and never asked', async () => {
    const { d, rpc } = deps();
    rpc.getBalance.mockResolvedValue(51_000_000);
    rpc.simulateTransaction.mockResolvedValue({ context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ lamports: 500_000, data: ['', 'base64'] }] } });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', stage: 'check' });
    if (end.kind === 'not-sent') expect(end.message).toMatch(/^Not enough SOL: this needs about 0\.051496 SOL .* holds 0\.051 SOL/);
    expect(d.sign).not.toHaveBeenCalled();
  });
});

describe('sendWalletSwap: the wallet signs, this page sends', () => {
  it('signs on a fresh blockhash, writes the note before the first send, sends with the network check, and releases once confirmed', async () => {
    const { d, held, order, rpc } = deps();
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'sent', outcome: 'confirmed' });
    // The wallet signed the transaction on the fresh blockhash, not Jupiter's.
    const handed = d.sign.mock.calls[0]![0] as VersionedTransaction;
    expect(handed.message.recentBlockhash).toBe(FRESH_HASH);
    // It signed only: the wallet's own send was never used.
    expect(d.signAndSend).not.toHaveBeenCalled();
    // The note came before the first byte left; that send ran the network's own check.
    expect(order.slice(0, 3)).toEqual(['test', 'hold', 'send']);
    expect(rpc.sendRawTransaction.mock.calls[0]![1]).toMatchObject({ skipPreflight: false });
    // Its proof is the blockhash the signed transaction carries, with its exact last height.
    expect(d.hold.mock.calls[0]![0]).toMatchObject({ lastValidBlockHeight: 1_150, blockhash: { hash: FRESH_HASH, validAt: 500 } });
    if (end.kind !== 'sent') throw new Error('not sent');
    expect(d.release).toHaveBeenCalledWith(end.signature);
    expect(held).toHaveLength(0);
  });

  it('a wallet that swaps in its own blockhash never gets a proof on the one it was handed', async () => {
    // Phantom does this when it adds its guard (2026-11-15): a proof on FRESH_HASH would end
    // the hold when FRESH_HASH dies, while the signed swap can still land on its own.
    const ownHash = async (tx: VersionedTransaction) => {
      tx.message.recentBlockhash = WALLETS_OWN_HASH;
      tx.sign([WALLET]);
      return tx;
    };
    const statuses = vi.fn(async () => ({ context: { slot: 1 }, value: [null] }));
    const { d, rpc } = deps({ sign: vi.fn(ownHash) });
    rpc.getSignatureStatuses = statuses as unknown as typeof rpc.getSignatureStatuses;
    const end = await sendWalletSwap(d, jupiterTx(), { ...ARGS, timeoutMs: 10 });
    expect(end).toMatchObject({ kind: 'sent', outcome: 'unknown' });
    const first = d.hold.mock.calls[0]![0];
    expect(first.blockhash).toBeNull();
    expect(first.lastValidBlockHeight).toBeNull();
    await flush();
    // The late reads complete it: on the blockhash it carries, and Jupiter's bound (height + 300).
    const all = d.hold.mock.calls.map((c) => c[0]);
    expect(all.every((n) => n.blockhash === null || n.blockhash.hash === WALLETS_OWN_HASH)).toBe(true);
    expect(all.at(-1)).toMatchObject({ lastValidBlockHeight: 1_300, blockhash: { hash: WALLETS_OWN_HASH } });
    expect(rpc.isBlockhashValid).toHaveBeenCalledWith(WALLETS_OWN_HASH, expect.anything());
  });

  it('the wallet saying no sends nothing and writes no note', async () => {
    const { d, rpc } = deps({ sign: vi.fn(async () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toEqual({ kind: 'not-sent', stage: 'wallet', declined: true, message: DECLINED_IN_WALLET });
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
    expect(d.hold).not.toHaveBeenCalled();
  });

  it('any other throw while signing is "not sent" too: signing alone, nothing left the page', async () => {
    const { d, rpc } = deps({ sign: vi.fn(async () => Promise.reject(new Error('Unexpected error'))) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', stage: 'wallet', declined: false });
    expect(end.kind === 'not-sent' && end.message).toMatch(/Unexpected error.*Nothing was sent/);
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
    expect(d.hold).not.toHaveBeenCalled();
  });

  it('a transaction signed for another payer is not sent', async () => {
    const other = Keypair.generate();
    const { d, rpc } = deps({ sign: vi.fn(async () => { const t = jupiterTx(other.publicKey); t.sign([other]); return t; }) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', stage: 'wallet' });
    expect(rpc.sendRawTransaction).not.toHaveBeenCalled();
  });

  it('a swap this wallet sent elsewhere, seen after the blockhash read, holds it: the wallet is not asked', async () => {
    const { d } = deps({ holdsNow: vi.fn(() => true) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', message: HELD_NOT_SENT });
    expect(d.sign).not.toHaveBeenCalled();
    expect(d.holdsNow.mock.invocationCallOrder[0]!).toBeGreaterThan(d.rpc.getLatestBlockhashAndContext.mock.invocationCallOrder[0]!);
  });
});

describe('a refusal at the first send: not sent, in the network’s words', () => {
  const refusedWith = async (err: Error) => {
    const { d, held, rpc } = deps();
    rpc.sendRawTransaction = vi.fn(async () => Promise.reject(err)) as unknown as typeof rpc.sendRawTransaction;
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'not-sent', stage: 'network', declined: false });
    // The note written before the send is released: nothing reached the chain.
    expect(held).toHaveLength(0);
    return end.kind === 'not-sent' ? end.message : '';
  };

  it('names Phantom’s own guard when its check failed, as a price move, never as our slippage', async () => {
    // Lighthouse's AssertionFailed is 6001 (0x1771), the same number as Jupiter's slippage error.
    const said = await refusedWith(refusal('Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1771'));
    expect(said).toMatch(/wallet’s own safety check stopped it/);
    expect(said).toMatch(/Nothing was sent/);
  });

  it('says the guard ran out of room when it did, not that the price moved (BIG BRAIN buys, 11-15)', async () => {
    // The words the network gave for GFzq6H's BIG BRAIN buy: the guard's derivation check ran out of compute.
    const said = await refusedWith(refusal('Transaction simulation failed: Error processing Instruction 1: Computational budget exceeded', [
      `Program ${LIGHTHOUSE_PROGRAM} consumed 8782 of 8782 compute units`,
      `Program ${LIGHTHOUSE_PROGRAM} failed: Computational budget exceeded`,
    ]));
    expect(said).toBe('Your wallet’s own safety check ran out of room to finish. Nothing was sent. Press again.');
  });

  it('names it from the logs too', async () => {
    const said = await refusedWith(refusal('Transaction simulation failed: custom program error: 0x1', [`Program ${LIGHTHOUSE_PROGRAM} failed: custom program error: 0x1`]));
    expect(said).toMatch(/wallet’s own safety check/);
  });

  it('says a blockhash that ran out as too long in the wallet', async () => {
    expect(await refusedWith(refusal('Transaction simulation failed: Blockhash not found'))).toMatch(/took too long to approve/);
  });

  it('says Jupiter’s slippage refusal with the slippage set', async () => {
    expect(await refusedWith(refusal('Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1771'))).toMatch(/past your 0\.50% slippage/);
  });

  it('says anything else in the network’s own words', async () => {
    const said = await refusedWith(refusal('Transaction simulation failed: Error processing Instruction 0: invalid account data for instruction'));
    expect(said).toBe('The network refused it before sending it (Error processing Instruction 0: invalid account data for instruction). Nothing was sent.');
  });
});

describe('a wallet that cannot sign alone signs and sends, as before', () => {
  it('a lost answer writes a note with no signature, and no proof on a blockhash it may have swapped', async () => {
    const { d, held } = deps({ sign: undefined, signAndSend: vi.fn(async () => Promise.reject(new Error('Unexpected error'))) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end.kind).toBe('lost');
    expect(held).toEqual([expect.objectContaining({ signature: null, blockhash: null, lastValidBlockHeight: null })]);
  });

  it('a signature is watched and its note released once the chain answers', async () => {
    const { d, held } = deps({ sign: undefined, confirm: vi.fn(async () => 'confirmed' as const) });
    const end = await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'sent', outcome: 'confirmed', signature: '5'.repeat(88) });
    expect(d.rpc.sendRawTransaction).not.toHaveBeenCalled();
    expect(held).toHaveLength(0);
  });
});

// Every Jupiter swap from the wallet is counted here, once it lands, by what its screen
// said it is (`count`, required): a new screen that sends through this cannot forget it.
describe('a swap that lands is counted once, and nothing else is', () => {
  const swapsCounted = () => vi.mocked(track).mock.calls.filter(([name]) => name === SOLANA_SWAP_EVENT);
  const COUNTED = [SOLANA_SWAP_EVENT, { pay: 'SOL', buy: 'BAYLA', route: 'jupiter', size: 'sol:<0.1' }];
  const counted = { mockClear: () => { vi.mocked(track).mockClear(); resetKeptSwaps(); } };

  it('the page sends and the chain confirms it: one count, as its screen named it', async () => {
    counted.mockClear();
    const { d } = deps();
    expect(await sendWalletSwap(d, jupiterTx(), ARGS)).toMatchObject({ kind: 'sent', outcome: 'confirmed' });
    expect(swapsCounted()).toEqual([COUNTED]);
  });

  it('a wallet that sends by itself and the chain confirms it: one count too', async () => {
    counted.mockClear();
    const { d } = deps({ sign: undefined, confirm: vi.fn(async () => 'confirmed' as const) });
    await sendWalletSwap(d, jupiterTx(), ARGS);
    expect(swapsCounted()).toEqual([COUNTED]);
  });

  it('unread when the page stops waiting, then read landed by the note’s recheck: counted then, once', async () => {
    counted.mockClear();
    const unread = deps({ sign: undefined, confirm: vi.fn(async () => 'unknown' as const) });
    const end = await sendWalletSwap(unread.d, jupiterTx(), ARGS);
    expect(end).toMatchObject({ kind: 'sent', outcome: 'unknown' });
    expect(swapsCounted()).toEqual([]);
    settleSwapCount((end as { signature: string }).signature, 'confirmed');
    settleSwapCount((end as { signature: string }).signature, 'confirmed');
    expect(swapsCounted()).toEqual([COUNTED]);
  });

  it('refused on chain, unread, refused at the first send, declined or lost: no count', async () => {
    counted.mockClear();
    const reverted = deps();
    reverted.rpc.getSignatureStatuses.mockResolvedValue({ context: { slot: 1 }, value: [{ slot: 700, confirmations: 1, err: { InstructionError: [2, { Custom: 1 }] } as unknown as null, confirmationStatus: 'confirmed' as const }] });
    expect(await sendWalletSwap(reverted.d, jupiterTx(), ARGS)).toMatchObject({ outcome: 'reverted' });
    const unread = deps({ sign: undefined, confirm: vi.fn(async () => 'unknown' as const) });
    expect(await sendWalletSwap(unread.d, jupiterTx(), ARGS)).toMatchObject({ outcome: 'unknown' });
    const refused = deps();
    refused.rpc.sendRawTransaction.mockRejectedValue(refusal('Blockhash not found'));
    expect((await sendWalletSwap(refused.d, jupiterTx(), ARGS)).kind).toBe('not-sent');
    const declined = deps({ sign: vi.fn(async () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    expect((await sendWalletSwap(declined.d, jupiterTx(), ARGS)).kind).toBe('not-sent');
    const lost = deps({ sign: undefined, signAndSend: vi.fn(async () => Promise.reject(new Error('Unexpected error'))) });
    expect((await sendWalletSwap(lost.d, jupiterTx(), ARGS)).kind).toBe('lost');
    expect(swapsCounted()).toEqual([]);
  });
});
