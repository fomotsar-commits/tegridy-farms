// @vitest-environment node
//
// THE CALL (the island's answer forty §2; the owner's word 2026-11-28/29): on a called buy the page asks
// Jupiter for the venue's fee less the caller's cut, and adds ONE SystemProgram transfer of the cut from the
// buyer to the caller, with the call's key on it. The guard learns the lower fee ONLY together with that
// transfer: a lower fee alone, a transfer alone, or a transfer that is not exactly the cut is refused.
import { describe, expect, it } from 'vitest';
import { Keypair, Message, VersionedTransaction } from '@solana/web3.js';
import { NATIVE_MINT, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { jupiterTxRefusal, type JupiterTxExpectation } from './jupiterTxGuard';
import { withCallTransfer } from './callTransfer';
import { LIVE_USER, SWAP_SHARED_SOL_BAYLA, SWAP_SOL_BAYLA } from './__fixtures__/jupiterLive';
import { PublicKey } from '@solana/web3.js';

const CAP = 5_000_000;
const SYSTEM = '11111111111111111111111111111111';
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const CALLER = Keypair.generate().publicKey.toBase58();
const REF = Keypair.generate().publicKey.toBase58();
const WSOL = getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(LIVE_USER), true).toBase58();

type Fx = typeof SWAP_SOL_BAYLA;
type SwapExpect = Extract<JupiterTxExpectation, { kind: 'swap' }>;
/** The cut for a swap of `inAmount` at `bps`: what the buyer paid less what was swapped. */
const cutOf = (inAmount: string, bps: number): bigint => (BigInt(inAmount) * BigInt(bps)) / BigInt(10_000 - bps);

/** The instruction's own fee field, set to `bps` (route_v2 at 26, shared_accounts_route_v2 at 27). */
function feeTo(b64: string, bps: number): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
  const m = tx.message;
  if (m instanceof Message) throw new Error('v0 only');
  const keys = m.staticAccountKeys.map((k) => k.toBase58());
  const ix = m.compiledInstructions.find((i) => keys[i.programIdIndex] === JUPITER)!;
  const data = Buffer.from(ix.data);
  const shared = data.subarray(0, 8).toString('hex') === 'd19853937cfed8e9';
  data.writeUInt16LE(bps, shared ? 27 : 26);
  ix.data = Uint8Array.from(data);
  return Buffer.from(new VersionedTransaction(m).serialize()).toString('base64');
}

const called = (fx: Fx, o: { bps?: number; fee?: number; lamports?: bigint; caller?: string; reference?: string; payer?: string } = {}) => {
  const bps = o.bps ?? 10;
  const withFee = feeTo(fx.tx, o.fee ?? 50 - bps);
  return withCallTransfer(withFee, { payer: o.payer ?? LIVE_USER, caller: o.caller ?? CALLER, reference: o.reference ?? REF, lamports: o.lamports ?? cutOf(fx.quote.inAmount, bps) })!;
};
const expectCall = (fx: Fx, o: { bps?: number; lamports?: bigint; caller?: string; reference?: string } | null = {}, over: Partial<SwapExpect> = {}): JupiterTxExpectation => ({
  kind: 'swap',
  user: LIVE_USER,
  quote: fx.quote,
  feeBps: 50,
  feeAccount: fx.feeAccount,
  maxPriorityLamports: CAP,
  ...(o === null
    ? {}
    : { call: { caller: o.caller ?? CALLER, reference: o.reference ?? REF, cutBps: o.bps ?? 10, lamports: String(o.lamports ?? cutOf(fx.quote.inAmount, o.bps ?? 10)) } }),
  ...over,
});

describe('a called buy passes: the fee less the cut, and the cut to the caller with the call’s key', () => {
  for (const [name, fx] of Object.entries({ SWAP_SOL_BAYLA, SWAP_SHARED_SOL_BAYLA })) {
    for (const bps of [5, 8, 10, 15, 20]) {
      it(`${name} at ${bps} points`, () => {
        expect(jupiterTxRefusal(called(fx, { bps }), expectCall(fx, { bps }))).toBeNull();
      });
    }
  }
});

describe('the lower fee is learned only together with its transfer', () => {
  const fx = SWAP_SOL_BAYLA;

  it('a lower fee with no transfer, the call expected', () => {
    expect(jupiterTxRefusal(feeTo(fx.tx, 40), expectCall(fx))).toMatch(/cut is missing/);
  });

  it('a lower fee with no call expected at all', () => {
    expect(jupiterTxRefusal(feeTo(fx.tx, 40), expectCall(fx, null))).toMatch(/different fee/);
  });

  it('a transfer to the caller with no call expected', () => {
    expect(jupiterTxRefusal(called(fx), expectCall(fx, null))).not.toBeNull();
  });

  it('the transfer beside the whole fee: the buyer would pay the cut on top', () => {
    expect(jupiterTxRefusal(called(fx, { fee: 50 }), expectCall(fx))).toMatch(/different fee/);
  });

  it('a fee lowered by more than the cut', () => {
    expect(jupiterTxRefusal(called(fx, { fee: 30 }), expectCall(fx))).toMatch(/different fee/);
  });

  it('the cut to another wallet', () => {
    const other = Keypair.generate().publicKey.toBase58();
    expect(jupiterTxRefusal(called(fx, { caller: other }), expectCall(fx))).toMatch(/caller/);
  });

  it('a cut of another amount, a lamport more or less', () => {
    const right = cutOf(fx.quote.inAmount, 10);
    expect(jupiterTxRefusal(called(fx, { lamports: right + 1n }), expectCall(fx))).toMatch(/cut/);
    expect(jupiterTxRefusal(called(fx, { lamports: right - 1n }), expectCall(fx))).toMatch(/cut/);
  });

  it('a cut larger than its points of what the buyer pays, even when the page asked for it', () => {
    const big = cutOf(fx.quote.inAmount, 10) * 3n;
    expect(jupiterTxRefusal(called(fx, { lamports: big }), expectCall(fx, { lamports: big }))).toMatch(/cut/);
  });

  it('the transfer without the call’s key, or with another key', () => {
    expect(jupiterTxRefusal(called(fx, { reference: Keypair.generate().publicKey.toBase58() }), expectCall(fx))).toMatch(/key/);
    const bare = VersionedTransaction.deserialize(Buffer.from(called(fx), 'base64'));
    const last = bare.message.compiledInstructions.at(-1)!;
    last.accountKeyIndexes = last.accountKeyIndexes.slice(0, 2);
    expect(jupiterTxRefusal(Buffer.from(bare.serialize()).toString('base64'), expectCall(fx))).toMatch(/key/);
  });

  it('two transfers to the caller', () => {
    const tx = VersionedTransaction.deserialize(Buffer.from(called(fx), 'base64'));
    const last = tx.message.compiledInstructions.at(-1)!;
    tx.message.compiledInstructions.push({ ...last, accountKeyIndexes: [...last.accountKeyIndexes], data: Uint8Array.from(last.data) });
    expect(jupiterTxRefusal(Buffer.from(tx.serialize()).toString('base64'), expectCall(fx))).toMatch(/more than one/);
  });

  it('a rate that is not one of the five', () => {
    expect(jupiterTxRefusal(called(fx, { bps: 25 }), expectCall(fx, { bps: 25 }))).toMatch(/rate/);
    expect(jupiterTxRefusal(called(fx, { bps: 9 }), expectCall(fx, { bps: 9 }))).toMatch(/rate/);
  });

  it('a call to the buyer’s own wallet, or to their wrapped-SOL account', () => {
    expect(jupiterTxRefusal(called(fx), expectCall(fx, { caller: LIVE_USER }))).toMatch(/own/);
    expect(jupiterTxRefusal(called(fx), expectCall(fx, { caller: WSOL }))).toMatch(/own/);
  });

  it('the cut paid from another wallet', () => {
    const tx = VersionedTransaction.deserialize(Buffer.from(called(fx), 'base64'));
    const last = tx.message.compiledInstructions.at(-1)!;
    const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
    last.accountKeyIndexes = [keys.indexOf(CALLER), keys.indexOf(CALLER), keys.indexOf(REF)];
    expect(jupiterTxRefusal(Buffer.from(tx.serialize()).toString('base64'), expectCall(fx))).not.toBeNull();
  });

  it('the wrap into the buyer’s own wrapped-SOL account still passes beside the cut, and nothing else does', () => {
    const tx = VersionedTransaction.deserialize(Buffer.from(called(fx), 'base64'));
    const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
    const wraps = tx.message.compiledInstructions.filter((i) => keys[i.programIdIndex] === SYSTEM);
    expect(wraps.length).toBe(2);
    expect(keys[wraps[0]!.accountKeyIndexes[1]!]).toBe(WSOL);
  });
});
