/**
 * Should the swap page offer to cut this order between one of our pools and the aggregator?
 * Pure: the swap page's route hook (components/swap/useSolanaRoute.ts) does the asking.
 *
 * Two steps, because a second aggregator quote spends the site's one shared allowance:
 *
 * 1. `splitToAsk`: from what is on screen alone (our best constant-product pool, priced
 *    exactly at any amount, and the aggregator's quote for the whole order, modelled), the
 *    cut that pays most, and whether it gains enough to be worth one more quote.
 * 2. `confirmSplit`: with the aggregator's REAL quote for its part, the split is offered only
 *    when the two parts together pay strictly more than our pool alone and than the
 *    aggregator alone. A tie is a single route. The builder holds it again on fresh reads
 *    (launcher/solana/write/venueSwap.ts prepareSplitSwap).
 *
 * Range pools take no part: the split's builder is for our constant-product pools only. They
 * still compete: a split is offered only when it pays more than each of them alone, and not
 * while they are being read; the builder holds it to the best of them again, as the form showed it. Nor does a token that keeps a fee on every transfer: the two venues' quotes would each
 * have to carry it the same way, and the builder refuses it.
 */
import { applySlippage } from '../../launcher/solana/curve/math';
import { aggregatorCurve, bestSplit, feeStep, worthAsking, type SplitPlan } from './split';
import type { RangePoolCandidate } from './rangePools';
import { quoteVenuePools, type VenuePoolCandidate, type VenuePoolsRead } from './venuePools';

/** A cut worth one more aggregator quote: the pool it uses, the modelled plan, and each venue's quote for the whole order. */
export interface SplitAsk {
  pool: VenuePoolCandidate;
  plan: SplitPlan;
  ownOnly: bigint;
  aggregatorOnly: bigint;
  /** Our best range pool's quote for the whole order; 0n when none quoted. The split must beat it too. */
  rangeOnly: bigint;
  /** Our part's price impact, as a fraction, the pool's fee included; null when our pool could not quote the part. */
  ownImpact: number | null;
}

/** A split the page can offer: our part priced exactly, the aggregator's at its own quote for that part. */
export interface SplitOffer<Q> {
  pool: VenuePoolCandidate;
  ownIn: bigint;
  ownOut: bigint;
  otherIn: bigint;
  otherOut: bigint;
  total: bigint;
  /** What each venue quotes for the WHOLE order: the split pays more than both. */
  ownOnly: bigint;
  aggregatorOnly: bigint;
  /**
   * Our best range pool's quote for the whole order as the form shows it; 0n when none quoted.
   * The split pays more than it too, and is held to it again at the press (prepareSplitSwap).
   */
  rangeOnly: bigint;
  /** Each part's price impact, as a fraction; null when its venue did not say. */
  ownImpact: number | null;
  otherImpact: number | null;
  /** The aggregator's quote for its part, handed back to it to build that part. */
  remainder: Q;
}

const toBig = (s: string): bigint | null => (/^\d+$/.test(s) ? BigInt(s) : null);

const isRange = (c: VenuePoolCandidate | RangePoolCandidate): c is RangePoolCandidate => 'range' in c;
const most = (xs: readonly bigint[]): bigint => xs.reduce((m, x) => (x > m ? x : m), 0n);

export function splitToAsk(o: {
  read: VenuePoolsRead | null;
  inputMint: string;
  amountIn: bigint;
  /** Our pools that quoted the whole order. The split uses a constant-product one; every one is a single route it must beat. */
  pools: readonly (VenuePoolCandidate | RangePoolCandidate)[];
  /** Our range pools are still being read: what they pay is not known, so no split is asked about yet. */
  rangeReading?: boolean;
  /** The aggregator's quote for the whole order; null when there is none to split with. */
  aggregator: { outAmount: string; priceImpactPct?: string } | null;
}): SplitAsk | null {
  const { read, aggregator } = o;
  const cp = o.pools.filter((c): c is VenuePoolCandidate => !isRange(c));
  if (!read || read.kind !== 'ok' || !aggregator || cp.length === 0 || o.amountIn < 2n || o.rangeReading) return null;
  if (read.tokenFee) return null;
  const aggregatorOnly = toBig(aggregator.outAmount);
  if (aggregatorOnly === null || aggregatorOnly <= 0n) return null;
  const pool = [...cp].sort((a, b) => (a.outAmount === b.outAmount ? 0 : a.outAmount > b.outAmount ? -1 : 1))[0]!;
  // Our pool, priced at any amount exactly as the whole order was: the same read, the same pool.
  const one: VenuePoolsRead = { ...read, pools: read.pools.filter((v) => v.address === pool.poolAddress) };
  const own = (x: bigint) => (x <= 0n ? 0n : (quoteVenuePools(one, o.inputMint, x).candidates[0]?.outAmount ?? 0n));
  const impact = aggregator.priceImpactPct === undefined ? undefined : Number(aggregator.priceImpactPct);
  const plan = bestSplit(o.amountIn, own, aggregatorCurve(o.amountIn, aggregatorOnly, impact), inputFeeStep(pool));
  if (!plan) return null;
  const ownOnly = pool.outAmount;
  const rangeOnly = most(o.pools.filter(isRange).map((c) => c.outAmount));
  if (!worthAsking(plan, most([ownOnly, aggregatorOnly, rangeOnly]))) return null;
  const ownImpact = quoteVenuePools(one, o.inputMint, plan.ownIn).candidates[0]?.quote.priceImpact ?? null;
  return { pool, plan, ownOnly, aggregatorOnly, rangeOnly, ownImpact };
}

/**
 * How far apart the inputs are at which our pool's fee on what is paid in, rounded up,
 * comes out exact (split.ts `feeStep`). That fee is the trade fee, with the creator's fee
 * when the pool takes it on the way in.
 */
function inputFeeStep(pool: VenuePoolCandidate): bigint {
  const config = pool.view.config;
  if (!config) return 1n;
  const creator = pool.quote.creatorFeeOnInput && pool.view.snapshot.pool.enableCreatorFee ? config.creatorFeeRate : 0n;
  return feeStep(config.tradeFeeRate + creator);
}

/** The split, with the aggregator's real quote for its part: offered only when it pays more than every single route. */
export function confirmSplit<Q extends { inAmount: string; outAmount: string; priceImpactPct?: string }>(ask: SplitAsk, remainder: Q): SplitOffer<Q> | null {
  const otherIn = toBig(remainder.inAmount);
  const otherOut = toBig(remainder.outAmount);
  if (otherIn !== ask.plan.otherIn || otherOut === null || otherOut <= 0n) return null;
  const total = ask.plan.ownOut + otherOut;
  if (total <= ask.ownOnly || total <= ask.aggregatorOnly || total <= ask.rangeOnly) return null;
  const said = remainder.priceImpactPct === undefined ? NaN : Number(remainder.priceImpactPct);
  return {
    pool: ask.pool,
    ownIn: ask.plan.ownIn,
    ownOut: ask.plan.ownOut,
    otherIn,
    otherOut,
    total,
    ownOnly: ask.ownOnly,
    aggregatorOnly: ask.aggregatorOnly,
    rangeOnly: ask.rangeOnly,
    ownImpact: ask.ownImpact,
    otherImpact: Number.isFinite(said) ? said : null,
    remainder,
  };
}

/**
 * The least the split pays at `slippageBps`: each part's floor, as its builder sets it
 * (launcher/solana/write/venueSwap.ts prepareSplitSwap), added. Null when either cannot be set.
 */
export function splitFloor(o: { ownOut: bigint; otherOut: bigint }, slippageBps: bigint): bigint | null {
  const own = applySlippage(o.ownOut, slippageBps);
  const other = applySlippage(o.otherOut, slippageBps);
  return own === null || other === null ? null : own + other;
}

/**
 * A split's price impact, for the page's warning: the larger of its two parts', each on its own
 * venue (the best cut leaves them about equal). Null only when neither venue said one.
 */
export function splitImpact(o: { ownImpact: number | null; otherImpact: number | null }): number | null {
  const known = [o.ownImpact, o.otherImpact].filter((x): x is number => x !== null && Number.isFinite(x)).map(Math.abs);
  return known.length > 0 ? Math.max(...known) : null;
}
