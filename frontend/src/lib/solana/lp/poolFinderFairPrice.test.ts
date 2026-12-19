// @vitest-environment node
//
// `readPools` with a pool naming a fair price reference: its reference's pool and two vaults
// are read in the same second round, after its own accounts, and every pool read beside it
// (before or after, with outside coins or not) reads exactly as it does alone.
import { describe, it, expect } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import { AMM_CONFIG_PADDING_OFFSET, FAIR_PRICE_WORDS, POOL_STATE_PADDING_OFFSET } from '../cpswap/program';
import { PUMPSWAP_POOL_DISCRIMINATOR, PUMPSWAP_PROGRAM } from '../cpswap/fairPrice';
import { quoteVenuePools, type VenuePoolsRead } from '../swap/venuePools';
import { SOL_QUOTE } from './quotes';
import { readPools, type PoolView, type ReadPoolsOptions } from './poolFinder';
import { TOKEN_PROGRAM } from './tokenSafety';
import { CLOCK, LAUNCH, PROGRAM, WSOL, buildPool, clockAccount, fakeRpc, key, tokenAccountBytes, type FakeAccount } from './testkit.fixture';

const opts: ReadPoolsOptions = { programId: PROGRAM, launchProgramId: LAUNCH };
const SLOT = 4_000_123n;
/** The swap page's read of one pool of SOL and `mint`, read whole on the chain's clock. */
const pageRead = (mint: PublicKey, view: PoolView): VenuePoolsRead => ({
  kind: 'ok', tokenMint: mint.toBase58(), quote: SOL_QUOTE, pools: [view], complete: true, tokenProblem: null, chainNow: 10n,
});

const put = (d: Uint8Array, at: number, v: bigint) => new DataView(d.buffer, d.byteOffset, d.byteLength).setBigUint64(at, v, true);
const sorted = (a: PublicKey, b: PublicKey) => (Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a]);

function clockAt(slot: bigint): FakeAccount {
  const c = clockAccount(5n);
  put(c.data, 0, slot);
  return c;
}

/** Two pools on tier 1, the first naming a PumpSwap reference holding `ref0` and `ref1` of its two coins. */
function chain(o: { ruleOn: boolean; ref0: bigint; ref1: bigint; windowFlow?: bigint }) {
  const mintA = key();
  const mintB = key();
  const a = buildPool({ mint: mintA, configIndex: 1, quoteReserve: 24_000_000_000n, tokenReserve: 5_000_000_000_000n });
  const b = buildPool({ mint: mintB, configIndex: 1, quoteReserve: 7_000_000_000n, tokenReserve: 9_000_000_000_000n });
  const [token0, token1] = sorted(WSOL, mintA);
  const ref = { pool: key(), vault0: key(), vault1: key() };
  const pumpswap = new Uint8Array(301);
  pumpswap.set(PUMPSWAP_POOL_DISCRIMINATOR, 0);
  pumpswap.set(ref.vault0.toBytes(), 139);
  pumpswap.set(ref.vault1.toBytes(), 171);
  const accounts: Record<string, FakeAccount> = {
    ...a.accounts,
    ...b.accounts,
    [ref.pool.toBase58()]: { owner: PUMPSWAP_PROGRAM, data: pumpswap },
    [ref.vault0.toBase58()]: { owner: TOKEN_PROGRAM, data: tokenAccountBytes(token0!, key(), o.ref0) },
    [ref.vault1.toBase58()]: { owner: TOKEN_PROGRAM, data: tokenAccountBytes(token1!, key(), o.ref1) },
    [CLOCK]: clockAt(SLOT),
  };
  const w = FAIR_PRICE_WORDS;
  const p = accounts[a.address.toBase58()]!.data;
  const pw = (i: number) => POOL_STATE_PADDING_OFFSET + i * 8;
  put(p, pw(w.poolVenue), 1n);
  p.set(ref.pool.toBytes(), pw(w.poolReferencePool));
  p.set(ref.vault0.toBytes(), pw(w.poolReferenceVault0));
  p.set(ref.vault1.toBytes(), pw(w.poolReferenceVault1));
  put(p, pw(w.poolOutsideFee), 2_500n);
  put(p, pw(w.poolDepthCeiling), (1n << 64n) - 1n);
  put(p, pw(w.poolWindowStart), SLOT - (SLOT % 4n));
  put(p, pw(w.poolWindowFlow), o.windowFlow ?? 0n);
  if (o.ruleOn) {
    const t = accounts[a.config.toBase58()]!.data;
    const tw = (i: number) => AMM_CONFIG_PADDING_OFFSET + i * 8;
    put(t, tw(w.tierMode), 2n);
    put(t, tw(w.tierFactor), 1_000_000n);
    put(t, tw(w.tierWindowSlots), 4n);
  }
  return { accounts, a, b, ref, mintA, mintB, token0: token0! };
}

describe('readPools with a pool naming a fair price reference', () => {
  it('reads the reference in the same round, and the pool beside it reads as it does alone, in either order', async () => {
    const c = chain({ ruleOn: true, ref0: 1n, ref1: 1n });
    const solIs0 = c.token0.equals(WSOL);
    const [ref0, ref1] = solIs0 ? [240_000_000_000n, 50_000_000_000_000n] : [50_000_000_000_000n, 240_000_000_000n];
    const real = chain({ ruleOn: true, ref0, ref1 });
    const alone = await readPools(fakeRpc(real.accounts), [real.b.address.toBase58()], opts);
    if (alone.kind !== 'ok') throw new Error('unread');
    for (const order of [[real.a, real.b], [real.b, real.a]]) {
      const calls: [string, unknown[]][] = [];
      const read = await readPools(fakeRpc(real.accounts, { calls }), order.map((p) => p.address.toBase58()), opts);
      if (read.kind !== 'ok') throw new Error('unread');
      expect(calls).toHaveLength(2);
      const second = (calls[1]![1] as [string[]])[0];
      expect(second.filter((k) => [real.ref.pool, real.ref.vault0, real.ref.vault1].some((r) => r.toBase58() === k))).toHaveLength(3);
      // Entries come back in the order asked.
      const a = read.entries[order.indexOf(real.a)]!;
      const b = read.entries[order.indexOf(real.b)]!;
      if (a.kind !== 'pool' || b.kind !== 'pool') throw new Error('not pools');
      expect(a.view.snapshot.reference).toEqual({ kind: 'ok', reserve0: ref0, reserve1: ref1, slot: SLOT });
      expect(b).toEqual(alone.entries[0]);
      expect(b.view.snapshot).not.toHaveProperty('reference');
    }
  });

  it('a pool naming a reference on a tier with the rule off quotes as it always did', async () => {
    const off = chain({ ruleOn: false, ref0: 1n, ref1: 1n });
    const read = await readPools(fakeRpc(off.accounts), [off.a.address.toBase58()], opts);
    if (read.kind !== 'ok' || read.entries[0]!.kind !== 'pool') throw new Error('unread');
    const view = read.entries[0]!.view;
    expect(view.config).not.toHaveProperty('fairPrice');
    const q = quoteVenuePools(pageRead(off.mintA, view), WSOL.toBase58(), 100_000_000n);
    expect(q.state).toBe('quoted');
    expect(q.candidates[0]!.quote).not.toHaveProperty('fairPrice');
  });

  it('the swap page names the limit when it is all that stops our pool', async () => {
    const probe = chain({ ruleOn: true, ref0: 1n, ref1: 1n });
    const solIs0 = probe.token0.equals(WSOL);
    const [ref0, ref1] = solIs0 ? [240_000_000_000n, 50_000_000_000_000n] : [50_000_000_000_000n, 240_000_000_000n];
    const full = chain({ ruleOn: true, ref0, ref1, windowFlow: 1n << 60n });
    const read = await readPools(fakeRpc(full.accounts), [full.a.address.toBase58()], opts);
    if (read.kind !== 'ok' || read.entries[0]!.kind !== 'pool') throw new Error('unread');
    const q = quoteVenuePools(pageRead(full.mintA, read.entries[0]!.view), WSOL.toBase58(), 100_000_000n);
    expect(q.state).toBe('unquotable');
    expect(q.fairPriceNote).toBe("This pool's swap limit for this moment is used up: trade less, or a moment later. It has no room left in this moment.");
  });

  it('a pool whose reference went unread is one that could not be quoted, never one that cannot trade', async () => {
    const c = chain({ ruleOn: true, ref0: 1n, ref1: 1n });
    const read = await readPools(fakeRpc(c.accounts), [c.a.address.toBase58()], opts);
    if (read.kind !== 'ok' || read.entries[0]!.kind !== 'pool') throw new Error('unread');
    const view = read.entries[0]!.view;
    const { reference: _gone, ...snapshot } = view.snapshot;
    void _gone;
    const q = quoteVenuePools(pageRead(c.mintA, { ...view, snapshot }), WSOL.toBase58(), 100_000_000n);
    expect(q).toEqual({ state: 'error', candidates: [] });
  });
});
