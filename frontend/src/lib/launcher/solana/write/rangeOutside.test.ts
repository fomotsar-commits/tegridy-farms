// @vitest-environment node
// Owner, 2026-12-15: any token with any token. The range builders for a pool of two coins off
// the site's list: its pairing coin is the one the page showed (`shownCoin`), read again with
// the pool, its name record in the same read, and refused unless identical (`outsideCoinNow`).
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '../curve/program';
import { BPF_LOADER_UPGRADEABLE_ID } from '../curve/read';
import { associatedTokenAddress } from '../curve/ix';
import { IX_OPEN_POSITION_WITH_TOKEN22_NFT, decodePoolState, deriveAmmConfig, derivePersonalPosition, deriveObservation, derivePool, deriveTickArray, deriveVault } from '../../../solana/clmm/program';
import { getDeltaAmountsSigned, getLiquidityFromSingleAmount0, getLiquidityFromSingleAmount1, getSqrtPriceAtTick } from '../../../solana/clmm/math';
import { encodeAmmConfig, encodePool, encodePosition, encodeTickArray } from '../../../solana/clmm/encode.fixture';
import { positionNftAccount } from '../../../solana/clmm/ix';
import { pairOf, priceAtSqrt, priceNumber } from '../../../solana/clmm/rangeMath';
import { classifyToken } from '../../../solana/lp/tokenSafety';
import { pairingCoinOf } from '../../../solana/lp/outsideCoin';
import type { QuoteCoin } from '../../../solana/lp/quotes';
import type { RawAccount } from '../../../solana/lp/accounts';
import { LP_COPY } from './liquidity';
import { VENUE_SWAP_COPY } from './venueSwap';
import { METAPLEX_TOKEN_METADATA_ID, metadataPda } from './metaplex';
import { RANGE_COPY, outsideNameKeys, prepareRangeClose, prepareRangeCreate, prepareRangeOpen, prepareRangeRemove, rangePins, type RangeOpenReads } from './range';
import { prepareRangeSwap } from './rangeSwap';
import { FakeChain, cfgLocal, rent, setClock, type SimHandler } from './testkit.fixture';
import type { Prepared, RangeSummary, WriteRpc } from './types';

const W = (c: FakeChain) => c as unknown as WriteRpc;
const PROG = Keypair.generate().publicKey;
const ME = Keypair.generate().publicKey;
/** Both classic: the lower address prices their pool (quotes.ts `outsideSideOf`). */
const LOW = new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 7 : 0)));
const HIGH = new PublicKey(new Uint8Array(32).fill(200));
const SPACING = 120;
const CONFIG = deriveAmmConfig(PROG, 0);
const POOL = derivePool(PROG, CONFIG, LOW, HIGH);
const TICK = 600;
const SQRT = getSqrtPriceAtTick(TICK) + 12_345n;
const L = 10n ** 15n;

function str(s: string): number[] {
  const b = Buffer.from(s, 'utf8');
  return [b.length & 255, (b.length >> 8) & 255, 0, 0, ...b];
}
/** A Metaplex name record (key 4), immutable. */
function metaplexRecord(mint: PublicKey, name: string, symbol: string): Uint8Array {
  return Uint8Array.from([4, ...Keypair.generate().publicKey.toBytes(), ...mint.toBytes(), ...str(name), ...str(symbol), ...str('https://x.test/a.json'), 0, 0, 0, 0, 0]);
}

/** A pool of LOW and HIGH, each with 6 decimals; LOW's name record says `symbol`, or there is none. */
function world(o: { symbol?: string | null; pool?: boolean } = {}): FakeChain {
  const c = new FakeChain();
  const pd = Keypair.generate().publicKey;
  const stub = new Uint8Array(36);
  new DataView(stub.buffer).setUint32(0, 2, true);
  stub.set(pd.toBytes(), 4);
  c.set(PROG, { lamports: 1, owner: BPF_LOADER_UPGRADEABLE_ID, data: stub, executable: true });
  c.set(pd, { lamports: 10_000_000, owner: BPF_LOADER_UPGRADEABLE_ID, data: new Uint8Array(64) });
  c.set(CONFIG, { lamports: rent(117), owner: PROG, data: encodeAmmConfig({ index: 0, tradeFeeRate: 10_000, protocolFeeRate: 104_000, fundFeeRate: 56_000, tickSpacing: SPACING }) });
  if (o.pool !== false) c.set(POOL, {
    lamports: rent(1544),
    owner: PROG,
    data: encodePool({
      ammConfig: CONFIG, mint0: LOW, mint1: HIGH, vault0: deriveVault(PROG, POOL, LOW), vault1: deriveVault(PROG, POOL, HIGH), observation: deriveObservation(PROG, POOL),
      decimals0: 6, decimals1: 6, tickSpacing: SPACING, liquidity: L, sqrtPriceX64: SQRT, tickCurrent: TICK, bitmapBits: [512],
    }),
  });
  for (const m of [LOW, HIGH]) {
    c.mint(m, { decimals: 6 });
    if (o.pool !== false) c.tokenAccount(deriveVault(PROG, POOL, m), m, POOL, 10n ** 12n);
    c.tokenAccount(associatedTokenAddress(m, ME, TOKEN_PROGRAM_ID), m, ME, 10n ** 12n);
  }
  c.simulate = openSim;
  if (o.symbol !== null) c.set(metadataPda(LOW), { lamports: rent(679), owner: METAPLEX_TOKEN_METADATA_ID, data: metaplexRecord(LOW, 'Pepe', o.symbol ?? 'PEPE') });
  c.fund(ME, 50_000_000_000);
  // The band holding the price, and a position of the pool's whole liquidity across it.
  if (o.pool !== false) {
    c.set(deriveTickArray(PROG, POOL, 0), {
      lamports: rent(10_240),
      owner: PROG,
      data: encodeTickArray(POOL, 0, SPACING, [
        { tick: 0, liquidityNet: L, liquidityGross: L },
        { tick: 1_200, liquidityNet: -L, liquidityGross: L },
      ]),
    });
  }
  setClock(c, 2_000n);
  return c;
}

const ataOf = (m: PublicKey) => associatedTokenAddress(m, ME, TOKEN_PROGRAM_ID);
const amountAt = (c: FakeChain, k: PublicKey) => new DataView(c.accounts.get(k.toBase58())!.data.buffer).getBigUint64(64, true);

/**
 * The range program's opening on the chain's accounts (range.test.ts `rangeSim`, for two
 * classic coins and no SOL): what it takes of each, at most the maxima, and the deposits it holds.
 */
const openSim: SimHandler = (vtx, config, chain) => {
  const keys = vtx.message.staticAccountKeys;
  const ix = vtx.message.compiledInstructions.find((i) => keys[i.programIdIndex]!.equals(PROG) && IX_OPEN_POSITION_WITH_TOKEN22_NFT.every((b, j) => i.data[j] === b));
  if (!ix) return { err: 'no opening', logs: [], unitsConsumed: 1 };
  const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  const [lower, upper] = [dv.getInt32(8, true), dv.getInt32(12, true)];
  const [max0, max1] = [dv.getBigUint64(40, true), dv.getBigUint64(48, true)];
  const [a, b] = [getSqrtPriceAtTick(lower), getSqrtPriceAtTick(upper)];
  const L = ix.data[58] === 1 ? getLiquidityFromSingleAmount0(SQRT, a, b, max0) : getLiquidityFromSingleAmount1(SQRT, a, b, max1);
  const [need0, need1] = getDeltaAmountsSigned(TICK, SQRT, lower, upper, L);
  if (need0 > max0 || need1 > max1) return { err: { InstructionError: [2, { Custom: 6021 }] }, logs: [], unitsConsumed: 40_000 };
  if (!config?.accounts) return { err: null, logs: [], unitsConsumed: 120_000 };
  return {
    err: null, logs: [], unitsConsumed: 120_000,
    accounts: chain.post(config.accounts.addresses, {
      [ME.toBase58()]: { lamportsDelta: -(rent(281) + rent(469) + rent(170)) },
      [ataOf(LOW).toBase58()]: { tokenAmount: amountAt(chain, ataOf(LOW)) - need0, mint: LOW, owner: ME },
      [ataOf(HIGH).toBase58()]: { tokenAmount: amountAt(chain, ataOf(HIGH)) - need1, mint: HIGH, owner: ME },
    }),
  };
};

const view = (c: FakeChain) => decodePoolState(POOL.toBase58(), c.accounts.get(POOL.toBase58())!.data)!;
/** An account as a builder's read gives it, or null. */
const raw = (c: FakeChain, k: PublicKey): RawAccount | null => {
  const a = c.accounts.get(k.toBase58());
  return a ? { address: k.toBase58(), data: a.data, owner: a.owner.toBase58(), lamports: a.lamports } : null;
};

/** LOW as a page reads it from the chain: the coin it shows, and hands the builder. */
function shownFrom(c: FakeChain): QuoteCoin {
  const r = pairingCoinOf(classifyToken(LOW.toBase58(), raw(c, LOW), raw(c, metadataPda(LOW))));
  if (!r.ok) throw new Error(r.reason);
  return r.coin;
}

describe('reading the pool’s pairing coin again (rangePins)', () => {
  const pins = (c: FakeChain, outside: Parameters<typeof rangePins>[7]) =>
    rangePins(PROG, view(c), raw(c, CONFIG), raw(c, LOW), raw(c, HIGH), [], false, outside);

  it('reads the pool by the coin the page showed, its name record read with it', () => {
    const c = world();
    const shown = shownFrom(c);
    expect(shown).toMatchObject({ mint: LOW.toBase58(), symbol: 'PEPE', outside: true });
    const p = pins(c, { shown, name: raw(c, metadataPda(LOW)) });
    if (typeof p === 'string') throw new Error(p);
    expect(p.pair).toMatchObject({ quote: shown, tokenMint: HIGH.toBase58(), tokenIsToken0: false });
  });

  it('is refused without the coin the page showed, or without its name record read', () => {
    const c = world();
    expect(pins(c, {})).toBe(RANGE_COPY.notOurPair);
    expect(pins(c, { shown: shownFrom(c) })).toBe(RANGE_COPY.notOurPair);
  });

  it('is refused when the coin is not the one the page showed', () => {
    const c = world();
    const shown = shownFrom(c);
    const changed = 'what its mint says now differs from what this page showed';
    expect(pins(c, { shown: { ...shown, symbol: 'PEPE2' }, name: raw(c, metadataPda(LOW)) })).toBe(LP_COPY.coinChanged('PEPE2', changed));
    expect(pins(c, { shown: { ...shown, risk: 'A risk line it no longer has.' }, name: raw(c, metadataPda(LOW)) })).toBe(LP_COPY.coinChanged('PEPE', changed));
    // Renamed since the page read it.
    const renamed = world({ symbol: 'PEPO' });
    expect(pins(renamed, { shown, name: raw(renamed, metadataPda(LOW)) })).toBe(LP_COPY.coinChanged('PEPE', changed));
  });

  it('is refused for the coin the side rule reads as the token', () => {
    const c = world();
    const wrong = { ...shownFrom(c), mint: HIGH.toBase58() };
    expect(pins(c, { shown: wrong, name: null })).toBe(RANGE_COPY.notOurPair);
  });
});

describe('which name record a builder reads with the pool (outsideNameKeys)', () => {
  it('the shown coin’s, for a pool of two coins off the list; none otherwise', () => {
    const c = world();
    const shown = shownFrom(c);
    expect(outsideNameKeys(view(c), shown).map(String)).toEqual([metadataPda(LOW).toBase58()]);
    expect(outsideNameKeys(view(c), undefined)).toEqual([]);
    expect(outsideNameKeys(view(c), { ...shown, mint: Keypair.generate().publicKey.toBase58() })).toEqual([]);
  });
});

describe('opening a range position in a pool of two coins off the list', () => {
  /** The market agrees with the pool: the coin at 0.01 SOL, the token at the pool's price of it. */
  const reads = (c: FakeChain, shown: QuoteCoin): RangeOpenReads => {
    const perToken = priceNumber(priceAtSqrt(pairOf(view(c), shown)!, SQRT));
    return { outsidePrice: async (mint) => ({ kind: 'ok', solPerToken: mint === LOW.toBase58() ? 0.01 : 0.01 * perToken, source: 'Jupiter' }) };
  };
  const open = (c: FakeChain, shownCoin?: QuoteCoin): Promise<Prepared> =>
    prepareRangeOpen(W(c), cfgLocal, PROG, shownCoin ? reads(c, shownCoin) : reads(c, shownFrom(c)), {
      owner: ME, pool: POOL, tickLower: 0, tickUpper: 1_200, side: 'token', amount: 5_000_000n, toleranceBps: 100, ...(shownCoin ? { shownCoin } : {}),
    });
  const refused = (r: Prepared) => (r.ok ? null : r.outcome.message);

  it('builds it, priced in the coin the page showed, its name record read with the pool', async () => {
    const c = world();
    const shown = shownFrom(c);
    const r = await open(c, shown);
    if (!r.ok) throw new Error(r.outcome.message);
    const s = r.prepared.summary as Extract<RangeSummary, { kind: 'range-open' }>;
    expect(s.poolLine.quote).toEqual(shown);
    expect(s.poolLine.tokenMint.toBase58()).toBe(HIGH.toBase58());
  });

  it('is refused without the coin the page showed', async () => {
    expect(refused(await open(world()))).toBe(RANGE_COPY.notOurPair);
  });

  it('is refused when the coin was renamed since the page read it', async () => {
    const c = world();
    const shown = shownFrom(c);
    c.set(metadataPda(LOW), { lamports: rent(679), owner: METAPLEX_TOKEN_METADATA_ID, data: metaplexRecord(LOW, 'Pepe', 'PEPO') });
    expect(refused(await open(c, shown))).toBe(LP_COPY.coinChanged('PEPE', 'what its mint says now differs from what this page showed'));
  });
});

/** The other builders, up to their test run: the fake chain's plain one reports no balances, so each stops there, past every build check. */
describe('the other range builders, for a pool of two coins off the list', () => {
  const AT_TEST_RUN = 'The safety check could not confirm this: the simulation did not report the balances it was asked for.';
  const plainRun = (c: FakeChain) => {
    c.simulate = () => ({ err: null, logs: [], unitsConsumed: 50_000 });
    return c;
  };
  const message = (r: Prepared) => (r.ok ? 'built' : r.outcome.message);
  const renamed = (c: FakeChain) => c.set(metadataPda(LOW), { lamports: rent(679), owner: METAPLEX_TOKEN_METADATA_ID, data: metaplexRecord(LOW, 'Pepe', 'PEPO') });
  const CHANGED = LP_COPY.coinChanged('PEPE', 'what its mint says now differs from what this page showed');
  /** Both coins at 0.01 SOL: the market agrees with an opening price of 1. */
  const market: RangeOpenReads = { outsidePrice: async () => ({ kind: 'ok', solPerToken: 0.01, source: 'Jupiter' }) };

  const create = (c: FakeChain, shownCoin?: QuoteCoin, coinMint = LOW, tokenMint = HIGH) =>
    prepareRangeCreate(W(c), cfgLocal, PROG, market, {
      owner: ME, tokenMint, coinMint, startPrice: { num: 1n, den: 1n }, tickLower: -1_200, tickUpper: 1_200, side: 'token', amount: 5_000_000n, ...(shownCoin ? { shownCoin } : {}),
    });

  it('opening the pool: built up to its test run with the coin the page showed; refused without it, or renamed since', async () => {
    const c = plainRun(world({ pool: false }));
    const shown = shownFrom(c);
    expect(message(await create(c, shown))).toBe(AT_TEST_RUN);
    expect(message(await create(c))).toBe(RANGE_COPY.notOurPair);
    renamed(c);
    expect(message(await create(c, shown))).toBe(CHANGED);
  });

  it('opening the pool the wrong way round is refused: the coin the side rule reads as the token never prices it', async () => {
    const c = plainRun(world({ pool: false }));
    const high = pairingCoinOf(classifyToken(HIGH.toBase58(), raw(c, HIGH), null));
    if (!high.ok) throw new Error(high.reason);
    expect(message(await create(c, high.coin, HIGH, LOW))).toBe(RANGE_COPY.notOurPair);
  });

  /** A position of ME's in the pool, across the price. */
  const positioned = (c: FakeChain) => {
    const nft = Keypair.generate().publicKey;
    const position = derivePersonalPosition(PROG, nft);
    c.set(position, { lamports: rent(281), owner: PROG, data: encodePosition({ nftMint: nft, pool: POOL, tickLower: 0, tickUpper: 1_200, liquidity: 10n ** 12n }) });
    c.token2022Account(positionNftAccount(ME, nft), nft, ME, 1n);
    return position;
  };

  it('taking out, and closing: built up to the test run with the coin the page showed; refused without it, or renamed since', async () => {
    const c = plainRun(world());
    const position = positioned(c);
    const shown = shownFrom(c);
    const remove = (shownCoin?: QuoteCoin) => prepareRangeRemove(W(c), cfgLocal, PROG, { owner: ME, position, percent: 50, toleranceBps: 100, ...(shownCoin ? { shownCoin } : {}) });
    const close = (shownCoin?: QuoteCoin) => prepareRangeClose(W(c), cfgLocal, PROG, { owner: ME, position, toleranceBps: 100, ...(shownCoin ? { shownCoin } : {}) });
    expect(message(await remove(shown))).toBe(AT_TEST_RUN);
    expect(message(await close(shown))).toBe(AT_TEST_RUN);
    expect(message(await remove())).toBe(RANGE_COPY.notOurPair);
    expect(message(await close())).toBe(RANGE_COPY.notOurPair);
    renamed(c);
    expect(message(await remove(shown))).toBe(CHANGED);
    expect(message(await close(shown))).toBe(CHANGED);
  });

  it('a swap, either way: built up to the test run with the coin the page showed; refused without it, or renamed since', async () => {
    const c = plainRun(world());
    const shown = shownFrom(c);
    const swap = (input: PublicKey, output: PublicKey, shownCoin?: QuoteCoin) =>
      prepareRangeSwap(W(c), cfgLocal, PROG, { owner: ME, pool: POOL, inputMint: input, outputMint: output, amountIn: 1_000_000n, slippageBps: 100n, aggregator: { kind: 'unreachable' }, ...(shownCoin ? { shownCoin } : {}) });
    expect(message(await swap(HIGH, LOW, shown))).toBe(AT_TEST_RUN);
    expect(message(await swap(LOW, HIGH, shown))).toBe(AT_TEST_RUN);
    expect(message(await swap(HIGH, LOW))).toBe(VENUE_SWAP_COPY.notOurPair);
    renamed(c);
    expect(message(await swap(HIGH, LOW, shown))).toBe(CHANGED);
  });
});
