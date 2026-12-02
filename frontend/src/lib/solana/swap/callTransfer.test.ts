// @vitest-environment node
//
// NODE, like the guard's own tests: under jsdom a Uint8Array from the other realm fails web3.js's checks.
import { describe, expect, it } from 'vitest';
import { Keypair, MessageV0, VersionedTransaction, type MessageCompiledInstruction } from '@solana/web3.js';
import { CALL_TRANSFER_UNITS, TX_SIZE_LIMIT, txSize, withCallTransfer } from './callTransfer';
import { LIVE_USER, RECURRING_CREATE, SWAP_SHARED_USDC_SOL, SWAP_SOL_BAYLA, SWAP_USDC_SOL } from './__fixtures__/jupiterLive';

const SYSTEM = '11111111111111111111111111111111';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const CALLER = Keypair.generate().publicKey.toBase58();
const REF = Keypair.generate().publicKey.toBase58();
const call = (over: Partial<Parameters<typeof withCallTransfer>[1]> = {}) => ({ payer: LIVE_USER, caller: CALLER, reference: REF, lamports: 20_000n, ...over });

const decode = (b64: string) => VersionedTransaction.deserialize(Buffer.from(b64, 'base64'));
const statics = (tx: VersionedTransaction) => tx.message.staticAccountKeys.map((k) => k.toBase58());
const ixsOf = (tx: VersionedTransaction): MessageCompiledInstruction[] => tx.message.compiledInstructions;
/** Each account an instruction names, as the runtime finds it: a static key by its address, a table's by its place among the loaded ones. */
const named = (tx: VersionedTransaction, i: number): string => {
  const s = statics(tx);
  return i < s.length ? `key:${s[i]}` : `loaded:${i - s.length}`;
};
const shape = (tx: VersionedTransaction) => ixsOf(tx).map((ix) => ({ program: named(tx, ix.programIdIndex), accounts: ix.accountKeyIndexes.map((a) => named(tx, a)), data: Buffer.from(ix.data).toString('hex') }));
const limitOf = (tx: VersionedTransaction): number | null => {
  const ix = ixsOf(tx).find((x) => statics(tx)[x.programIdIndex] === COMPUTE_BUDGET && x.data[0] === 2);
  return ix ? Buffer.from(ix.data).readUInt32LE(1) : null;
};

describe('the cut rides in the same signature: one transfer, the call’s key on it', () => {
  it('appends one SystemProgram transfer from the buyer to the caller, with the call’s key as a third, read-only account', () => {
    const out = withCallTransfer(SWAP_SOL_BAYLA.tx, call());
    expect(out).not.toBeNull();
    const tx = decode(out!);
    const last = ixsOf(tx).at(-1)!;
    expect(named(tx, last.programIdIndex)).toBe(`key:${SYSTEM}`);
    expect(last.accountKeyIndexes.map((a) => named(tx, a))).toEqual([`key:${LIVE_USER}`, `key:${CALLER}`, `key:${REF}`]);
    const data = Buffer.from(last.data);
    expect(data.length).toBe(12);
    expect(data.readUInt32LE(0)).toBe(2);
    expect(data.readBigUInt64LE(4)).toBe(20_000n);
    const [payer, caller, ref] = last.accountKeyIndexes as [number, number, number];
    expect(tx.message.isAccountSigner(payer) && tx.message.isAccountWritable(payer)).toBe(true);
    expect(tx.message.isAccountSigner(caller)).toBe(false);
    expect(tx.message.isAccountWritable(caller)).toBe(true);
    expect(tx.message.isAccountSigner(ref)).toBe(false);
    expect(tx.message.isAccountWritable(ref)).toBe(false);
  });

  it('every instruction Jupiter built still names the very same accounts, the tables’ included, and keeps its data', () => {
    for (const fx of [SWAP_SOL_BAYLA, SWAP_USDC_SOL, SWAP_SHARED_USDC_SOL]) {
      const before = decode(fx.tx);
      const after = decode(withCallTransfer(fx.tx, call())!);
      const was = shape(before);
      const now = shape(after);
      // The compute limit is the one instruction whose data moves: it gains the transfer's room.
      const limitAt = ixsOf(before).findIndex((x) => statics(before)[x.programIdIndex] === COMPUTE_BUDGET && x.data[0] === 2);
      now.slice(0, -1).forEach((ix, k) => {
        expect(ix.program).toBe(was[k]!.program);
        expect(ix.accounts).toEqual(was[k]!.accounts);
        if (k !== limitAt) expect(ix.data).toBe(was[k]!.data);
      });
      expect(now.length).toBe(was.length + 1);
      // Every account keeps its signer and writable flags.
      const flags = (tx: VersionedTransaction, label: string) => {
        const i = [...Array(400).keys()].find((n) => named(tx, n) === label)!;
        return [tx.message.isAccountSigner(i), tx.message.isAccountWritable(i)];
      };
      for (const ix of was) for (const a of [ix.program, ...ix.accounts]) expect(flags(after, a)).toEqual(flags(before, a));
      expect((after.message as MessageV0).addressTableLookups).toEqual((before.message as MessageV0).addressTableLookups);
      expect(after.message.recentBlockhash).toBe(before.message.recentBlockhash);
    }
  });

  it('adds the System program as a read-only key when the swap had none (a swap paid in USDC)', () => {
    const before = decode(SWAP_USDC_SOL.tx);
    const had = statics(before).includes(SYSTEM);
    const after = decode(withCallTransfer(SWAP_USDC_SOL.tx, call())!);
    expect(statics(after).filter((k) => k === SYSTEM)).toHaveLength(1);
    const sys = statics(after).indexOf(SYSTEM);
    expect(after.message.isAccountWritable(sys)).toBe(false);
    expect(statics(after).length).toBe(statics(before).length + (had ? 2 : 3));
  });

  it('costs 82 bytes when the swap already names the System program, as the island measured (+82)', () => {
    expect(statics(decode(SWAP_SOL_BAYLA.tx))).toContain(SYSTEM);
    const before = txSize(SWAP_SOL_BAYLA.tx)!;
    expect(txSize(withCallTransfer(SWAP_SOL_BAYLA.tx, call())!)).toBe(before + 82);
  });

  it('raises the compute limit by the transfer’s own room', () => {
    const before = limitOf(decode(SWAP_SOL_BAYLA.tx))!;
    expect(limitOf(decode(withCallTransfer(SWAP_SOL_BAYLA.tx, call())!))).toBe(before + CALL_TRANSFER_UNITS);
  });

  it('works on a legacy transaction too', () => {
    const out = withCallTransfer(RECURRING_CREATE.tx, call());
    expect(out).not.toBeNull();
    const tx = decode(out!);
    expect(tx.version).toBe('legacy');
    expect(ixsOf(tx).at(-1)!.accountKeyIndexes.map((a) => named(tx, a))).toEqual([`key:${LIVE_USER}`, `key:${CALLER}`, `key:${REF}`]);
  });
});

describe('it adds nothing it cannot add exactly', () => {
  it('a signed transaction is left alone: a changed message would void the signature', () => {
    const bytes = Buffer.from(SWAP_SOL_BAYLA.tx, 'base64');
    bytes[5] = 1;
    expect(withCallTransfer(bytes.toString('base64'), call())).toBeNull();
  });

  it('a caller or a key already in the transaction, a payer that is not its signer, or a cut of nothing', () => {
    const keys = statics(decode(SWAP_SOL_BAYLA.tx));
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ caller: keys[3]! }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ reference: keys[4]! }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ caller: LIVE_USER }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ caller: REF }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ payer: CALLER }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ lamports: 0n }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ lamports: -5n }))).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx, call({ caller: 'not a key' }))).toBeNull();
  });

  it('bytes that are not a transaction', () => {
    expect(withCallTransfer('AAAA', call())).toBeNull();
    expect(withCallTransfer('%%%', call())).toBeNull();
    expect(withCallTransfer(SWAP_SOL_BAYLA.tx.slice(0, 200), call())).toBeNull();
  });
});

describe('the size that decides whether a route fits', () => {
  it('is the transaction’s own length, against Solana’s 1,232 bytes', () => {
    expect(TX_SIZE_LIMIT).toBe(1232);
    expect(txSize(SWAP_SOL_BAYLA.tx)).toBe(Buffer.from(SWAP_SOL_BAYLA.tx, 'base64').length);
    expect(txSize('%%%')).toBeNull();
  });
});
