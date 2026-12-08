/**
 * One order, split between one of our pools and the aggregator, so the last coin bought
 * costs the same in both. Pure: no fetch, no wallet, no chain.
 *
 * Our side is exact: `own(x)` is the pool program's own maths (cpswap/read.ts). The
 * aggregator's side is known at one point only, the quote for the whole order. It is
 * modelled as a constant-product curve through that point with that quote's price impact
 * (`aggregatorCurve`), only to find WHERE to cut. What the trader is shown and held to is
 * the aggregator's real quote for the remainder, taken after the cut is chosen.
 */

/** Output in base units for an input in base units; 0n when nothing can be quoted. */
export type OutputCurve = (amountIn: bigint) => bigint;

/** Price impact is read to a billionth: finer than any quote reports. */
const IMPACT_SCALE = 1_000_000_000n;

/**
 * The aggregator's output for any part of the order, modelled from its quote for the
 * whole order (`amountIn` gave `outAmount` at `priceImpact`, a fraction). A constant-product
 * curve with spot price outAmount / (amountIn × (1 − impact)) passes through that quote
 * exactly. With no impact reported, or none above a billionth, the price is taken as flat.
 */
export function aggregatorCurve(amountIn: bigint, outAmount: bigint, priceImpact?: number): OutputCurve {
  if (amountIn <= 0n || outAmount <= 0n) return () => 0n;
  const scaled = priceImpact !== undefined && Number.isFinite(priceImpact) && priceImpact > 0 && priceImpact < 1
    ? BigInt(Math.round(priceImpact * Number(IMPACT_SCALE)))
    : 0n;
  if (scaled <= 0n) return (y) => (y <= 0n ? 0n : (outAmount * y) / amountIn);
  // R_in = A(1 − i)/i and R_out = J/i, so R_out·A / (R_in + A) = J.
  const reserveIn = (amountIn * (IMPACT_SCALE - scaled)) / scaled;
  const reserveOut = (outAmount * IMPACT_SCALE) / scaled;
  return (y) => (y <= 0n ? 0n : (reserveOut * y) / (reserveIn + y));
}

export interface SplitPlan {
  /** What goes to our pool, and what it pays. */
  ownIn: bigint;
  ownOut: bigint;
  /** The rest, to the aggregator, and what the model says it pays. */
  otherIn: bigint;
  otherOut: bigint;
  /** ownOut + otherOut. */
  total: bigint;
}

/**
 * The cut of `amountIn` that pays most in total: our pool takes `x`, the aggregator the
 * rest. Both curves are concave, so their sum has one peak, found by ternary search and
 * then read exactly over the last few points. Null when the best cut gives everything to
 * one side: that is a single route, which route.ts already compares.
 */
export function bestSplit(amountIn: bigint, own: OutputCurve, other: OutputCurve): SplitPlan | null {
  if (amountIn < 2n) return null;
  const total = (x: bigint) => own(x) + other(amountIn - x);
  let lo = 0n;
  let hi = amountIn;
  while (hi - lo > 3n) {
    const third = (hi - lo) / 3n;
    const m1 = lo + third;
    const m2 = hi - third;
    // A tie keeps both ends' sides of the peak in range.
    if (total(m1) < total(m2)) lo = m1;
    else hi = m2;
  }
  let best = lo;
  for (let x = lo + 1n; x <= hi; x++) if (total(x) > total(best)) best = x;
  // The ends themselves are single routes; a peak at either is no split.
  if (best <= 0n || best >= amountIn) return null;
  const ownOut = own(best);
  const otherOut = other(amountIn - best);
  if (ownOut <= 0n || otherOut <= 0n) return null;
  const plan = { ownIn: best, ownOut, otherIn: amountIn - best, otherOut, total: ownOut + otherOut };
  // A cut is worth naming only when it beats both single routes on the same curves.
  return plan.total > own(amountIn) && plan.total > other(amountIn) ? plan : null;
}

/**
 * The smallest gain, in basis points of the best single route, for which the aggregator is
 * asked for a second quote (the remainder's). Not a preference between routes: a split
 * that is asked about and pays more is taken however small its edge. It is what a look
 * costs: each one spends a call of the site's one shared aggregator allowance.
 */
export const SPLIT_LOOK_BPS = 1n;

/** Does a modelled split pay enough more than `bestSingle` to be worth asking the aggregator about? */
export function worthAsking(plan: SplitPlan, bestSingle: bigint): boolean {
  return plan.total > bestSingle && (plan.total - bestSingle) * 10_000n >= bestSingle * SPLIT_LOOK_BPS;
}

/**
 * The two parts of an order as the page says them: whole percents that add up to 100, and
 * "under 1%" (with "over 99%" beside it) for a part too small to round to one.
 */
export function splitShares(ownIn: bigint, otherIn: bigint): [string, string] {
  const order = ownIn + otherIn;
  if (ownIn * 100n < order) return ['under 1%', 'over 99%'];
  if (otherIn * 100n < order) return ['over 99%', 'under 1%'];
  const own = (ownIn * 100n + order / 2n) / order;
  return [`${own}%`, `${100n - own}%`];
}
