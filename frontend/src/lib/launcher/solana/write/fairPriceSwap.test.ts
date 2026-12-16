// @vitest-environment node
//
// The fair price rule where the site builds a swap in one of our pools: the swap page's
// venue swap (venueSwap.ts) and a launch's own pool (poolSwap.ts). The fake chain's
// simulator runs the program's rule on its own (written out here, not the site's port):
// with the tier's rule on and a reference named, a swap missing the reference's three
// accounts fails 6021, names other accounts 6022, passes the window's limit 6023, and is paid
// at most the reference's price. With the rule off the swap and its quote are as before.
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey, TransactionInstruction, type VersionedTransaction } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT, poolStatePda } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import {
  AMM_CONFIG_PADDING_OFFSET,
  FAIR_PRICE_WORDS,
  IX_SWAP_BASE_INPUT,
  POOL_STATE_PADDING_OFFSET,
  decodeAmmConfig,
  decodePoolState,
  publicTierConfig,
} from '../../../solana/cpswap/program';
import { FAIR_PRICE_COPY, PUMPSWAP_POOL_DISCRIMINATOR, PUMPSWAP_PROGRAM } from '../../../solana/cpswap/fairPrice';
import { quoteOwnPool, readPoolAt } from '../../../solana/cpswap/read';
import type { LaunchPool } from '../discover/pool';
import { readWriteGate } from './config';
import { decodeIntent } from './intent';
import { preparePoolSwap } from './poolSwap';
import { AMM_CONFIG, CPSWAP, FakeChain, LAUNCH, addLaunchPool, addPool, cfgLocal, legacyTx, openAccount, rent, setClock, type PoolFixture, type SimHandler } from './testkit.fixture';
import type { AggregatorSeen, CurveIntent, OpenGate, PreparedTx, SwapIntent, SwapOpenGate, VenueSwapSummary, WriteRpc } from './types';
import { VENUE_SWAP_COPY, prepareVenueSwap, type VenueSwapArgs } from './venueSwap';

const W = (c: FakeChain) => c as unknown as WriteRpc;
const ME = Keypair.generate().publicKey;
const STRANGER = Keypair.generate().publicKey;
const NOW = 2_000_000_000n;
const OPEN: SwapOpenGate = { kind: 'open', cfg: cfgLocal };
const SOL = 10n ** 9n;
const TOK = 10n ** 6n;
const COIN_RESERVE = 24n * SOL;
const TOKEN_RESERVE = 5_000_000n * TOK;
const TIER1 = publicTierConfig(CPSWAP);
const NO_ROUTE: AggregatorSeen = { kind: 'no-route' };
const MILLION = 1_000_000n;

/* ───────────── the rule's words, written where the program keeps them ───────────── */

interface Rule {
  mode: bigint;
  band?: bigint;
  factor?: bigint;
  windowSlots?: bigint;
}
interface Reference {
  pool: PublicKey;
  vault0: PublicKey;
  vault1: PublicKey;
  outsideFee?: bigint;
  ceiling?: bigint;
  windowStart?: bigint;
  windowFlow?: bigint;
}

function word(data: Uint8Array, at: number): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true);
}
function putWord(data: Uint8Array, at: number, v: bigint): void {
  new DataView(data.buffer, data.byteOffset, data.byteLength).setBigUint64(at, v, true);
}

function writeTier(chain: FakeChain, tier: PublicKey, r: Rule): void {
  const d = chain.accounts.get(tier.toBase58())!.data;
  const w = FAIR_PRICE_WORDS;
  const at = (i: number) => AMM_CONFIG_PADDING_OFFSET + i * 8;
  putWord(d, at(w.tierMode), r.mode);
  putWord(d, at(w.tierBand), r.band ?? 0n);
  putWord(d, at(w.tierFactor), r.factor ?? MILLION);
  putWord(d, at(w.tierWindowSlots), r.windowSlots ?? 4n);
}

function writeReference(chain: FakeChain, pool: PublicKey, r: Reference): void {
  const d = chain.accounts.get(pool.toBase58())!.data;
  const w = FAIR_PRICE_WORDS;
  const at = (i: number) => POOL_STATE_PADDING_OFFSET + i * 8;
  putWord(d, at(w.poolVenue), 1n);
  d.set(r.pool.toBytes(), at(w.poolReferencePool));
  d.set(r.vault0.toBytes(), at(w.poolReferenceVault0));
  d.set(r.vault1.toBytes(), at(w.poolReferenceVault1));
  putWord(d, at(w.poolOutsideFee), r.outsideFee ?? 2_500n);
  putWord(d, at(w.poolDepthCeiling), r.ceiling ?? (1n << 64n) - 1n);
  putWord(d, at(w.poolWindowStart), r.windowStart ?? 0n);
  putWord(d, at(w.poolWindowFlow), r.windowFlow ?? 0n);
}

/** A PumpSwap pool on the chain holding `amount0` of token 0 and `amount1` of token 1. */
function addReference(chain: FakeChain, token0: PublicKey, token1: PublicKey, amount0: bigint, amount1: bigint): Reference {
  const ref = { pool: Keypair.generate().publicKey, vault0: Keypair.generate().publicKey, vault1: Keypair.generate().publicKey };
  const d = new Uint8Array(301);
  d.set(PUMPSWAP_POOL_DISCRIMINATOR, 0);
  d.set(ref.vault0.toBytes(), 139);
  d.set(ref.vault1.toBytes(), 171);
  chain.set(ref.pool, { lamports: 1, owner: new PublicKey(PUMPSWAP_PROGRAM), data: d });
  chain.tokenAccount(ref.vault0, token0, ref.pool, amount0);
  chain.tokenAccount(ref.vault1, token1, ref.pool, amount1);
  return ref;
}

/* ───────────── the program's swap, with the rule, written out ───────────── */

const ceilPpm = (amount: bigint, ppm: bigint) => (amount * ppm + 999_999n) / MILLION;
function curveOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feePpm: bigint): bigint {
  const net = amountIn - ceilPpm(amountIn, feePpm);
  return (net * reserveOut) / (reserveIn + net);
}
function amountAt(c: FakeChain, k: PublicKey | string): bigint | null {
  const a = c.accounts.get(typeof k === 'string' ? k : k.toBase58());
  return a && a.data.length >= 72 ? word(a.data, 64) : null;
}
const cpFail = (code: number) => ({
  err: { InstructionError: [3, { Custom: code }] },
  logs: [`Program ${CPSWAP.toBase58()} failed: custom program error: 0x${code.toString(16)}`],
  unitsConsumed: 40_000,
});

/**
 * states/fair_price.rs on this chain: the curve's payout `paid` for `actualIn`, capped at the
 * reference's price, and the window's limit. A number: what the swap pays. Otherwise the error.
 */
function programRule(chain: FakeChain, accounts: PublicKey[], poolKey: PublicKey, tierKey: PublicKey, in0: boolean, actualIn: bigint, paid: bigint): bigint | { code: number } {
  const t = chain.accounts.get(tierKey.toBase58())!.data;
  const p = chain.accounts.get(poolKey.toBase58())!.data;
  const tw = (i: number) => word(t, AMM_CONFIG_PADDING_OFFSET + i * 8);
  const pw = (i: number) => word(p, POOL_STATE_PADDING_OFFSET + i * 8);
  const pk = (i: number) => new PublicKey(p.subarray(POOL_STATE_PADDING_OFFSET + i * 8, POOL_STATE_PADDING_OFFSET + i * 8 + 32));
  const w = FAIR_PRICE_WORDS;
  if (tw(w.tierMode) === 0n || pw(w.poolVenue) === 0n) return paid;
  if (accounts.length < 16) return { code: 6021 };
  const named = [pk(w.poolReferencePool), pk(w.poolReferenceVault0), pk(w.poolReferenceVault1)];
  if (!named.every((k, i) => k.equals(accounts[13 + i]!))) return { code: 6022 };
  const r0 = amountAt(chain, named[1]!)!;
  const r1 = amountAt(chain, named[2]!)!;
  const [rIn, rOut] = in0 ? [r0, r1] : [r1, r0];
  const fair = (actualIn * rOut * (MILLION + tw(w.tierBand))) / (rIn * MILLION);
  const out = paid < fair ? paid : fair;
  const flow = in0 ? out : actualIn;
  // The clock's slot is 0 here, inside the window from 0 when it is longer than a slot.
  const used = (tw(w.tierWindowSlots) > 0n && pw(w.poolWindowStart) === 0n ? pw(w.poolWindowFlow) : 0n) + flow;
  const depth = r1 < pw(w.poolDepthCeiling) ? r1 : pw(w.poolDepthCeiling);
  if (used * MILLION * MILLION > depth * pw(w.poolOutsideFee) * tw(w.tierFactor)) return { code: 6023 };
  return out;
}

const swapSimulator: SimHandler = (vtx: VersionedTransaction, config, chain) => {
  const keys = vtx.message.staticAccountKeys;
  const ixs = vtx.message.compiledInstructions.map((ix) => ({ program: keys[ix.programIdIndex]!, accounts: ix.accountKeyIndexes.map((i) => keys[i]!), data: ix.data }));
  const sw = ixs.find((i) => i.program.equals(CPSWAP));
  if (!sw || !IX_SWAP_BASE_INPUT.every((b, i) => sw.data[i] === b)) return { err: 'no swap instruction', logs: [], unitsConsumed: 1 };
  const dv = new DataView(sw.data.buffer, sw.data.byteOffset, sw.data.byteLength);
  const amountIn = dv.getBigUint64(8, true);
  const minOut = dv.getBigUint64(16, true);
  const at = (i: number) => sw.accounts[i]!;
  const state = decodePoolState(at(3).toBase58(), chain.accounts.get(at(3).toBase58())!.data)!;
  if (state.ammConfig !== at(2).toBase58()) return cpFail(2012);
  const in0 = at(10).toBase58() === state.token0Mint;
  const tier = decodeAmmConfig(at(2).toBase58(), chain.accounts.get(at(2).toBase58())!.data)!;
  const paid = curveOut(amountIn, amountAt(chain, at(6))!, amountAt(chain, at(7))!, tier.tradeFeeRate);
  const ruled = programRule(chain, sw.accounts, at(3), at(2), in0, amountIn, paid);
  if (typeof ruled !== 'bigint') return cpFail(ruled.code);
  const out = ruled;
  if (out <= 0n) return cpFail(6006);
  if (out < minOut) return cpFail(6005);
  if (!config?.accounts) return { err: null, logs: [], unitsConsumed: 60_000 };

  const wsolAta = associatedTokenAddress(WSOL_MINT, ME);
  const [userIn, userOut] = [at(4), at(5)];
  const inIsSol = userIn.equals(wsolAta);
  const outIsSol = userOut.equals(wsolAta);
  const wrapped = ixs.filter((i) => i.program.equals(SYSTEM_PROGRAM_ID)).reduce((n, i) => n + new DataView(i.data.buffer, i.data.byteOffset, i.data.byteLength).getBigUint64(4, true), 0n);
  const inBefore = amountAt(chain, userIn) ?? 0n;
  const paidToOpen = ixs
    .filter((i) => i.program.equals(ASSOCIATED_TOKEN_PROGRAM_ID))
    .reduce((n, i) => n + openAccount(chain, i.accounts[1]!, i.accounts[5]!.equals(TOKEN_2022_PROGRAM_ID) ? 170 : 165).paid, 0);
  const closes = ixs.some((i) => i.program.equals(TOKEN_PROGRAM_ID) && i.data[0] === 9);
  const wsolLamports = inIsSol || outIsSol ? openAccount(chain, wsolAta).lamports : 0;
  const wsolBefore = amountAt(chain, wsolAta) ?? 0n;
  const wsolAfter = wsolBefore + wrapped - (inIsSol ? amountIn : 0n) + (outIsSol ? out : 0n);
  const signerDelta = -Number(wrapped) - paidToOpen + (closes ? wsolLamports + Number(wsolAfter - wsolBefore) : 0);
  const changes: Parameters<FakeChain['post']>[1] = { [ME.toBase58()]: { lamportsDelta: signerDelta } };
  const [mIn, mOut] = in0 ? [state.token0Mint, state.token1Mint] : [state.token1Mint, state.token0Mint];
  if (!inIsSol) changes[userIn.toBase58()] = { tokenAmount: inBefore - amountIn, mint: new PublicKey(mIn), owner: ME };
  if (!outIsSol) changes[userOut.toBase58()] = { tokenAmount: (amountAt(chain, userOut) ?? 0n) + out, mint: new PublicKey(mOut), owner: ME };
  if (inIsSol || outIsSol) changes[wsolAta.toBase58()] = closes ? { closed: true } : { tokenAmount: wsolAfter, mint: WSOL_MINT, owner: ME };
  return { err: null, logs: [], unitsConsumed: 60_000, accounts: chain.post(config.accounts.addresses, changes) };
};

/* ───────────── a SOL pool of ours on tier 1, and a PumpSwap pool of the same pair ───────────── */

interface World {
  chain: FakeChain;
  mint: PublicKey;
  pool: PoolFixture;
  tokenAta: PublicKey;
  ref: Reference;
  /** The reference's reserves of SOL and of the token. */
  refSol: bigint;
  refTok: bigint;
}

/**
 * Our pool (24 SOL, 5,000,000 tokens), and a reference ten times its depth whose price of the
 * token is ours times (1 + percent / 100). `rule` on tier 1 and the reference named in the pool
 * only when given.
 */
function world(o: { rule?: Rule; named?: boolean; percent?: bigint; windowFlow?: bigint; mint?: PublicKey } = {}): World {
  const chain = FakeChain.healthy().addTier1();
  chain.simulate = swapSimulator;
  const mint = o.mint ?? Keypair.generate().publicKey;
  chain.mint(mint, { decimals: 6 });
  const pool = addPool(chain, mint, { sol: COIN_RESERVE, tokens: TOKEN_RESERVE, ammConfig: TIER1, openTime: NOW - 100n });
  setClock(chain, NOW);
  chain.fund(ME, Number(20n * SOL));
  const tokenAta = associatedTokenAddress(mint, ME);
  chain.tokenAccount(tokenAta, mint, ME, 100_000n * TOK);
  const refSol = (COIN_RESERVE * 10n * (100n + (o.percent ?? 0n))) / 100n;
  const refTok = TOKEN_RESERVE * 10n;
  const solIs0 = pool.token0.equals(WSOL_MINT);
  const ref = addReference(chain, pool.token0, pool.token1, solIs0 ? refSol : refTok, solIs0 ? refTok : refSol);
  if (o.rule) writeTier(chain, TIER1, o.rule);
  if (o.named) writeReference(chain, pool.address, { ...ref, windowFlow: o.windowFlow ?? 0n });
  return { chain, mint, pool, tokenAta, ref, refSol, refTok };
}

const buy = (w: World, o: Partial<VenueSwapArgs> = {}): VenueSwapArgs => ({
  owner: ME, pool: w.pool.address, inputMint: WSOL_MINT, outputMint: w.mint, amountIn: SOL / 10n, slippageBps: 100n, aggregator: NO_ROUTE, ...o,
});
const sell = (w: World, o: Partial<VenueSwapArgs> = {}): VenueSwapArgs => ({ ...buy(w), inputMint: w.mint, outputMint: WSOL_MINT, amountIn: 1_000n * TOK, ...o });

function ok(r: Awaited<ReturnType<typeof prepareVenueSwap>>): PreparedTx {
  if (!r.ok) throw new Error(`not prepared: ${r.outcome.message}`);
  return r.prepared;
}
const summaryOf = (p: PreparedTx): VenueSwapSummary => {
  if (p.summary.kind !== 'venue-swap') throw new Error('kind');
  return p.summary;
};
const swapIx = (p: PreparedTx) => legacyTx(p).instructions.find((i) => i.programId.equals(CPSWAP))!;
const keysOf = (ix: TransactionInstruction) => ix.keys.map((k) => `${k.pubkey.toBase58()}:${k.isSigner ? 's' : ''}${k.isWritable ? 'w' : ''}`);
const refusal = async (w: World, a: VenueSwapArgs) => {
  const r = await prepareVenueSwap(W(w.chain), OPEN, a);
  if (r.ok) throw new Error('it prepared');
  return r.outcome;
};

describe('a venue swap with the rule off is the swap it always was', () => {
  it('a pool naming a reference on a tier with the rule off: the same quote, the same 13 accounts, the same bytes', async () => {
    const mint = Keypair.generate().publicKey;
    for (const side of [buy, sell]) {
      const plain = world({ mint });
      const named = world({ mint, named: true, percent: 30n });
      const a = ok(await prepareVenueSwap(W(plain.chain), OPEN, side(plain)));
      const b = ok(await prepareVenueSwap(W(named.chain), OPEN, side(named)));
      expect(summaryOf(b).quoted).toEqual(summaryOf(a).quoted);
      expect(summaryOf(b).minimumAmountOut).toBe(summaryOf(a).minimumAmountOut);
      expect(keysOf(swapIx(b))).toEqual(keysOf(swapIx(a)));
      expect(swapIx(b).keys).toHaveLength(13);
      expect(Buffer.from(swapIx(b).data).equals(Buffer.from(swapIx(a).data))).toBe(true);
      expect((b.check.intent as SwapIntent).pins).not.toHaveProperty('fairPriceReference');
    }
  });

  it('a tier with the rule on and a pool naming none: the same 13 accounts', async () => {
    const w = world({ rule: { mode: 2n } });
    const p = ok(await prepareVenueSwap(W(w.chain), OPEN, buy(w)));
    expect(swapIx(p).keys).toHaveLength(13);
    expect(summaryOf(p).quoted).not.toHaveProperty('fairPrice');
  });
});

describe('a venue swap with the rule on', () => {
  it('at a fair price: the curve’s quote, and the reference’s three accounts after the 13, read only', async () => {
    const plain = world();
    const w = world({ rule: { mode: 2n }, named: true, percent: -5n });
    const before = summaryOf(ok(await prepareVenueSwap(W(plain.chain), OPEN, buy(plain)))).quoted.outAmount;
    const p = ok(await prepareVenueSwap(W(w.chain), OPEN, buy(w)));
    const ix = swapIx(p);
    expect(summaryOf(p).quoted.outAmount).toBe(before);
    expect(summaryOf(p).quoted.fairPrice?.kept).toBe(0n);
    expect(ix.keys).toHaveLength(16);
    expect(ix.keys.slice(13).map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [w.ref.pool.toBase58(), false, false],
      [w.ref.vault0.toBase58(), false, false],
      [w.ref.vault1.toBase58(), false, false],
    ]);
    expect(decodeIntent(legacyTx(p).instructions, p.check.intent).ok).toBe(true);
  });

  it('on a stale pool: the reference’s price, rounded down, both ways; the program pays the same', async () => {
    // Buying the token: the reference prices it 20% dearer than our pool does.
    const w = world({ rule: { mode: 2n }, named: true, percent: 20n });
    const p = ok(await prepareVenueSwap(W(w.chain), OPEN, buy(w)));
    const curve = curveOut(SOL / 10n, COIN_RESERVE, TOKEN_RESERVE, 10_000n);
    const fair = ((SOL / 10n) * w.refTok) / w.refSol;
    expect(fair).toBeLessThan(curve);
    expect(summaryOf(p).quoted.outAmount).toBe(fair);
    expect(summaryOf(p).quoted.fairPrice?.kept).toBe(curve - fair);
    expect(summaryOf(p).minimumAmountOut).toBe((fair * 9_900n) / 10_000n);
    // Selling it: the reference pays 20% less SOL for it than our pool.
    const s = world({ rule: { mode: 2n }, named: true, percent: -20n });
    const q = ok(await prepareVenueSwap(W(s.chain), OPEN, sell(s)));
    const fairSell = (1_000n * TOK * s.refSol) / s.refTok;
    expect(fairSell).toBeLessThan(curveOut(1_000n * TOK, TOKEN_RESERVE, COIN_RESERVE, 10_000n));
    expect(summaryOf(q).quoted.outAmount).toBe(fairSell);
  });

  it('mode 1 leaves only the keeper free: the site’s user is held to it', async () => {
    const w = world({ rule: { mode: 1n }, named: true, percent: 20n });
    const p = ok(await prepareVenueSwap(W(w.chain), OPEN, buy(w)));
    expect(swapIx(p).keys).toHaveLength(16);
    expect(summaryOf(p).quoted.outAmount).toBe(((SOL / 10n) * w.refTok) / w.refSol);
  });

  it('past the window’s limit: nothing is built, and the page says so with the room left', async () => {
    // Token 1's flow is SOL's or the token's, whichever sorts second.
    // A buy of 0.1 SOL moves 0.1 SOL, or about 20,700 tokens, past either room.
    const probe = world();
    const solIs1 = probe.pool.token1.equals(WSOL_MINT);
    const mint = probe.mint;
    const limit = ((solIs1 ? COIN_RESERVE : TOKEN_RESERVE) * 10n * 2_500n) / MILLION;
    const room = solIs1 ? 50_000_000n : 2_000n * TOK;
    const w = world({ mint, rule: { mode: 2n }, named: true, windowFlow: limit - room });
    const o = await refusal(w, buy(w));
    const roomText = solIs1 ? '0.05 SOL' : '2,000 tokens';
    expect(o).toMatchObject({ stage: 'build', message: `${FAIR_PRICE_COPY.limit} Up to ${roomText} more can trade through it in this moment.` });
    // The same window with no room at all.
    const full = world({ mint, rule: { mode: 2n }, named: true, windowFlow: limit });
    expect((await refusal(full, buy(full))).message).toBe(`${FAIR_PRICE_COPY.limit} ${FAIR_PRICE_COPY.noRoom}`);
  });

  it('a reference that reads as no pool of its venue: nothing is built, and the page says why', async () => {
    const w = world({ rule: { mode: 2n }, named: true });
    w.chain.accounts.delete(w.ref.vault1.toBase58());
    expect(await refusal(w, buy(w))).toMatchObject({ stage: 'build', message: FAIR_PRICE_COPY.unreadable });
  });

  it('a reference the network did not answer for: nothing is built, and it is a read that failed', async () => {
    const w = world({ rule: { mode: 2n }, named: true });
    const real = w.chain.getMultipleAccountsInfo;
    w.chain.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
      if (keys.some((k) => k.equals(w.ref.pool))) throw new Error('timeout');
      return real(keys);
    };
    const o = await refusal(w, buy(w));
    expect(o.message).toBe(FAIR_PRICE_COPY.unread);
    expect(o.message).not.toBe(VENUE_SWAP_COPY.cannotPrice);
  });
});

describe('the checker, with the rule on', () => {
  async function built() {
    const w = world({ rule: { mode: 2n }, named: true, percent: 20n });
    const p = ok(await prepareVenueSwap(W(w.chain), OPEN, buy(w)));
    return { w, p, intent: p.check.intent as SwapIntent, ixs: legacyTx(p).instructions };
  }
  const reasonOf = (r: ReturnType<typeof decodeIntent>) => (r.ok ? 'accepted' : r.reason);
  const replacing = (ixs: TransactionInstruction[], old: TransactionInstruction, now: TransactionInstruction) => ixs.map((i) => (i === old ? now : i));
  const withKeys = (ix: TransactionInstruction, keys: TransactionInstruction['keys']) => new TransactionInstruction({ programId: ix.programId, data: ix.data, keys });

  it('refuses the swap without the reference’s accounts, with others in their place, or with them where none was read', async () => {
    const { ixs, intent, p } = await built();
    const sw = swapIx(p);
    expect(reasonOf(decodeIntent(ixs, intent))).toBe('accepted');
    expect(reasonOf(decodeIntent(replacing(ixs, sw, withKeys(sw, sw.keys.slice(0, 13))), intent))).toMatch(/pool swap has 13 accounts, expected 16/);
    for (const slot of [13, 14, 15]) {
      const changed = withKeys(sw, sw.keys.map((k, i) => (i === slot ? { ...k, pubkey: STRANGER } : k)));
      expect(reasonOf(decodeIntent(replacing(ixs, sw, changed), intent)), `slot ${slot}`).toMatch(/names a price reference other than the pool’s own/);
    }
    const { fairPriceReference: _dropped, ...pins } = intent.pins;
    void _dropped;
    expect(reasonOf(decodeIntent(ixs, { ...intent, pins }))).toMatch(/pool swap has 16 accounts, expected 13/);
  });
});

/* ───────────── a launch's own pool (poolSwap.ts), the rule on its tier 0 ───────────── */

describe('a launch’s own pool swap with the rule on', () => {
  const MINT = Keypair.generate().publicKey;
  const POOL = poolStatePda(MINT, LAUNCH);
  const RESERVES = { sol: 20_000_000_000n, tokens: 700_000_000_000_000n };

  async function launchWorld(o: { rule?: Rule; named?: boolean; percent?: bigint; windowFlow?: bigint } = {}) {
    const chain = FakeChain.healthy();
    chain.fund(ME, 10 * 1_000_000_000);
    addLaunchPool(chain, MINT, RESERVES);
    setClock(chain, 1_000n);
    const solIs0 = WSOL_MINT.toBuffer().compare(MINT.toBuffer()) < 0;
    const [token0, token1] = solIs0 ? [WSOL_MINT, MINT] : [MINT, WSOL_MINT];
    const refSol = (RESERVES.sol * 10n * (100n + (o.percent ?? 0n))) / 100n;
    const refTok = RESERVES.tokens * 10n;
    const ref = addReference(chain, token0, token1, solIs0 ? refSol : refTok, solIs0 ? refTok : refSol);
    if (o.rule) writeTier(chain, AMM_CONFIG, o.rule);
    if (o.named) writeReference(chain, POOL, { ...ref, windowFlow: o.windowFlow ?? 0n });
    const gate = (await readWriteGate(chain, cfgLocal)) as OpenGate;
    const r = await readPoolAt(chain, CPSWAP, POOL);
    if (gate.kind !== 'open' || r.kind !== 'ok') throw new Error('fixture');
    const lp: LaunchPool = { address: POOL, snapshot: r.value, ammConfigAddress: AMM_CONFIG, ammConfig: gate.ammConfig, chainTime: 1_000n };
    return { chain, gate, lp, ref, refSol, refTok, solIs0 };
  }
  const ATA = associatedTokenAddress(MINT, ME);
  const WSOL_ATA = associatedTokenAddress(WSOL_MINT, ME);
  /** A buy the simulation shows paying `out` of the token into a new account, its wrapped SOL account opened and closed. */
  const simulatingBuy = (chain: FakeChain, out: bigint) => {
    const changes = { [ME.toBase58()]: { lamportsDelta: -(100_000_000 + rent(165)) }, [ATA.toBase58()]: { tokenAmount: out, mint: MINT, owner: ME }, [WSOL_ATA.toBase58()]: { closed: true } };
    chain.simulate = (_vtx, config) => ({ err: null, logs: [], unitsConsumed: 60_000, ...(config?.accounts ? { accounts: chain.post(config.accounts.addresses, changes) } : {}) });
  };

  it('pays the reference’s price and names its accounts after the 13, and the checker accepts it', async () => {
    const { chain, gate, lp, ref, refSol, refTok } = await launchWorld({ rule: { mode: 2n }, named: true, percent: 20n });
    const fair = (100_000_000n * refTok) / refSol;
    expect(fair).toBeLessThan(curveOut(100_000_000n, RESERVES.sol, RESERVES.tokens, 2_500n));
    simulatingBuy(chain, fair);
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n });
    if (!r.ok) throw new Error(r.outcome.message);
    const ix = legacyTx(r.prepared).instructions.find((i) => i.programId.equals(CPSWAP))!;
    expect(r.prepared.summary).toMatchObject({ kind: 'pool-buy' });
    expect(ix.keys.slice(13).map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [ref.pool.toBase58(), false, false],
      [ref.vault0.toBase58(), false, false],
      [ref.vault1.toBase58(), false, false],
    ]);
    const intent = r.prepared.check.intent as CurveIntent;
    expect(intent.fairPriceReference?.pool.equals(ref.pool)).toBe(true);
    expect(decodeIntent(legacyTx(r.prepared).instructions, intent).ok).toBe(true);
    const { fairPriceReference: _dropped, ...without } = intent;
    void _dropped;
    expect(decodeIntent(legacyTx(r.prepared).instructions, without).ok).toBe(false);
  });

  it('with the rule off, the launch pool’s swap is the curve’s, names its 13 accounts and its intent carries no reference', async () => {
    const { chain, gate, lp } = await launchWorld({ named: true, percent: 20n });
    const out = quoteOwnPool(lp.snapshot, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount;
    expect(out).toBe(curveOut(100_000_000n, RESERVES.sol, RESERVES.tokens, 2_500n));
    simulatingBuy(chain, out);
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n });
    if (!r.ok) throw new Error(r.outcome.message);
    expect(legacyTx(r.prepared).instructions.find((i) => i.programId.equals(CPSWAP))!.keys).toHaveLength(13);
    expect(r.prepared.check.intent).not.toHaveProperty('fairPriceReference');
  });

  it('past the window’s limit: nothing is built, in the program’s words', async () => {
    const { chain, gate, lp } = await launchWorld({ rule: { mode: 2n }, named: true, windowFlow: 1n << 62n });
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome.message).toBe(`${FAIR_PRICE_COPY.limit} ${FAIR_PRICE_COPY.noRoom}`);
  });
});
