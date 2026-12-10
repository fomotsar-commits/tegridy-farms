import { describe, expect, it } from 'vitest';
import { swapBaseInput } from '../cpswap/math';
import { SPLIT_LOOK_BPS, aggregatorCurve, bestSplit, feeStep, splitShares, worthAsking, type OutputCurve } from './split';

/** A constant-product pool with a fee taken from what goes in, as cp-swap takes it. */
const cp = (reserveIn: bigint, reserveOut: bigint, feeBps = 0n): OutputCurve => (x) => {
  if (x <= 0n) return 0n;
  const inAfterFee = (x * (10_000n - feeBps)) / 10_000n;
  return (reserveOut * inAfterFee) / (reserveIn + inAfterFee);
};

/** Every cut, read one by one: the answer bestSplit must reach. */
function bruteForce(amountIn: bigint, own: OutputCurve, other: OutputCurve): { x: bigint; total: bigint } {
  let best = { x: 0n, total: other(amountIn) };
  for (let x = 1n; x <= amountIn; x++) {
    const t = own(x) + other(amountIn - x);
    if (t > best.total) best = { x, total: t };
  }
  return best;
}

/** Deterministic pseudo-random bigints, so a failure can be read again. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return (lo: number, hi: number) => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return BigInt(lo + (s % (hi - lo + 1)));
  };
}

describe('aggregatorCurve', () => {
  it('passes through the quote it was fitted to', () => {
    const curve = aggregatorCurve(1_000_000_000n, 5_000_000_000n, 0.02);
    const at = curve(1_000_000_000n);
    expect(at <= 5_000_000_000n).toBe(true);
    expect(5_000_000_000n - at < 5_000n).toBe(true);
  });

  it('pays less per coin as the part grows, when the quote moved the price', () => {
    const curve = aggregatorCurve(1_000_000n, 2_000_000n, 0.1);
    const small = curve(100_000n) * 10n;
    const whole = curve(1_000_000n);
    expect(small > whole).toBe(true);
  });

  it('is a flat price with no impact reported', () => {
    const curve = aggregatorCurve(1_000n, 3_000n);
    expect(curve(500n)).toBe(1_500n);
    expect(aggregatorCurve(1_000n, 3_000n, 0)(250n)).toBe(750n);
  });

  it('pays nothing for nothing, and nothing from an empty quote', () => {
    expect(aggregatorCurve(1_000n, 3_000n, 0.01)(0n)).toBe(0n);
    expect(aggregatorCurve(0n, 3_000n)(10n)).toBe(0n);
    expect(aggregatorCurve(1_000n, 0n)(10n)).toBe(0n);
  });
});

describe('bestSplit', () => {
  // Whole base units round each curve down, so near its peak the total is flat to a unit or
  // two and not strictly concave: the search may stop a few units short of the best cut.
  const ROUNDING = 3n;

  it('pays within rounding of the best cut found by reading every cut', () => {
    const r = lcg(7);
    let splits = 0;
    for (let i = 0; i < 60; i++) {
      const amountIn = r(2, 3_000);
      // Two pools within 15% of each other's price, as two venues for one pair are.
      const [inA, outA, inB] = [r(500, 20_000), r(500, 20_000), r(500, 20_000)];
      const outB = (inB * outA * r(85, 115)) / (inA * 100n) + 1n;
      const own = cp(inA, outA, r(0, 100));
      const other = cp(inB, outB, r(0, 100));
      const brute = bruteForce(amountIn, own, other);
      const single = own(amountIn) > other(amountIn) ? own(amountIn) : other(amountIn);
      const plan = bestSplit(amountIn, own, other);
      if (plan === null) {
        // No split: the best cut gains at most rounding over the best single route.
        expect(brute.total - single <= ROUNDING).toBe(true);
      } else {
        splits++;
        expect(brute.total - plan.total <= ROUNDING).toBe(true);
        expect(plan.total > single).toBe(true);
        expect(plan.ownIn + plan.otherIn).toBe(amountIn);
        expect(plan.ownOut).toBe(own(plan.ownIn));
        expect(plan.otherOut).toBe(other(plan.otherIn));
      }
    }
    // The sample must exercise real splits, not only refusals.
    expect(splits).toBeGreaterThan(10);
  });

  it('halves an order between two equal pools, and pays more than either alone', () => {
    const pool = cp(1_000_000n, 1_000_000n);
    const plan = bestSplit(200_000n, pool, pool);
    expect(plan).not.toBeNull();
    expect(plan!.ownIn).toBeGreaterThanOrEqual(99_000n);
    expect(plan!.ownIn).toBeLessThanOrEqual(101_000n);
    expect(plan!.total > pool(200_000n)).toBe(true);
  });

  it('fills our pool until its next coin costs what the aggregator charges', () => {
    // Our pool: 1,000,000 in, 2,000,000 out, no fee. Spot 2 per coin.
    // The aggregator: a flat 1.5 per coin. The marginal output of our pool,
    // R_out·R_in / (R_in + x)², falls to 1.5 at x = sqrt(2e12 / 1.5) − 1e6 ≈ 154,700.
    // The peak is flat: a thousand coins either side of it changes the total by about one
    // unit (½·f''·Δx², f'' ≈ 2.6e-6), so the cut is held to within 1% and the total exactly.
    const own = cp(1_000_000n, 2_000_000n);
    const other = aggregatorCurve(1_000_000n, 1_500_000n);
    const plan = bestSplit(1_000_000n, own, other);
    expect(plan).not.toBeNull();
    expect(Number(plan!.ownIn)).toBeGreaterThan(153_000);
    expect(Number(plan!.ownIn)).toBeLessThan(156_300);
    const atPeak = own(154_700n) + other(1_000_000n - 154_700n);
    expect(atPeak - plan!.total <= 2n).toBe(true);
  });

  it('is no split when our pool is worse from the first coin', () => {
    const own = cp(1_000_000n, 1_000_000n, 100n);
    const other = aggregatorCurve(100_000n, 200_000n);
    expect(bestSplit(100_000n, own, other)).toBeNull();
  });

  it('is no split when our pool is better all the way', () => {
    const own = cp(1_000_000_000n, 3_000_000_000n);
    const other = aggregatorCurve(1_000n, 1_000n);
    expect(bestSplit(1_000n, own, other)).toBeNull();
  });

  it('is no split for an order too small to cut', () => {
    const pool = cp(1_000n, 1_000n);
    expect(bestSplit(1n, pool, pool)).toBeNull();
    expect(bestSplit(0n, pool, pool)).toBeNull();
  });

  it('takes a curve that cannot quote one side as giving nothing there', () => {
    const own: OutputCurve = (x) => (x > 50n ? 0n : x * 3n);
    const other = aggregatorCurve(100n, 100n);
    const plan = bestSplit(100n, own, other);
    expect(plan).not.toBeNull();
    expect(plan!.ownIn).toBe(50n);
    expect(plan!.total).toBe(200n);
  });
});

/** Our pool as the pool program prices it (cpswap/math.ts): its fee on what goes in is rounded UP. */
const program = (reserveIn: bigint, reserveOut: bigint, feeRate: bigint): OutputCurve => (x) =>
  x <= 0n
    ? 0n
    : (swapBaseInput({ inputAmount: x, inputVaultAmount: reserveIn, outputVaultAmount: reserveOut, tradeFeeRate: feeRate, creatorFeeRate: 0n, protocolFeeRate: 0n, fundFeeRate: 0n, isCreatorFeeOnInput: true })?.outputAmount ?? 0n);

describe('bestSplit on the pool program’s own maths', () => {
  it('feeStep: the inputs at which a fee rounded up comes out exact', () => {
    expect(feeStep(10_000n)).toBe(100n); // 1%
    expect(feeStep(2_500n)).toBe(400n); // 0.25%
    expect(feeStep(3_000n)).toBe(1_000n); // 0.3%
    expect(feeStep(0n)).toBe(1n);
  });

  it('is not led to the wrong side of the peak by the fee’s rounding (a thin pool beside a flat price)', () => {
    const own = program(66_457n, 5_252_612_416_000n, 10_000n);
    const other = aggregatorCurve(642n, 642n * 77_488_000n);
    // Read cut by cut: 300 pays most. A search over every input stops at 500, which pays 0.066% less.
    expect(bruteForce(642n, own, other)).toEqual({ x: 300n, total: 49_870_669_909n });
    const plan = bestSplit(642n, own, other, feeStep(10_000n))!;
    expect(plan.ownIn).toBe(300n);
    expect(plan.total).toBe(49_870_669_909n);
  });

  it('reaches the best cut found by reading every cut, on thin pools at several fee rates', () => {
    const r = lcg(11);
    let splits = 0;
    for (let i = 0; i < 80; i++) {
      const rate = [2_500n, 10_000n, 3_000n, 20_000n][i % 4]!;
      const amountIn = r(200, 4_000);
      const reserveIn = r(2_000, 200_000);
      const reserveOut = r(1_000_000, 2_000_000_000) * 1_000n;
      const own = program(reserveIn, reserveOut, rate);
      // The aggregator within a few percent of the pool's price, flat or moving.
      const other = aggregatorCurve(amountIn, (amountIn * (reserveOut / reserveIn) * r(95, 101)) / 100n, Number(r(0, 30)) / 1_000);
      const brute = bruteForce(amountIn, own, other);
      const single = own(amountIn) > other(amountIn) ? own(amountIn) : other(amountIn);
      const plan = bestSplit(amountIn, own, other, feeStep(rate));
      if (plan === null) {
        expect(brute.total <= single).toBe(true);
      } else {
        splits++;
        expect(plan.total).toBe(brute.total);
      }
    }
    expect(splits).toBeGreaterThan(20);
  });
});

describe('worthAsking', () => {
  const plan = (total: bigint) => ({ ownIn: 1n, ownOut: 1n, otherIn: 1n, otherOut: 1n, total });

  it('asks when the model gains at least the look threshold', () => {
    expect(SPLIT_LOOK_BPS).toBe(1n);
    expect(worthAsking(plan(1_000_100n), 1_000_000n)).toBe(true);
  });

  it('does not ask below it, nor for a tie or a loss', () => {
    expect(worthAsking(plan(1_000_099n), 1_000_000n)).toBe(false);
    expect(worthAsking(plan(1_000_000n), 1_000_000n)).toBe(false);
    expect(worthAsking(plan(999_999n), 1_000_000n)).toBe(false);
  });
});

describe('the shares the page says', () => {
  it('are whole percents that add up to 100, rounded half up', () => {
    expect(splitShares(60n, 40n)).toEqual(['60%', '40%']);
    // The cut the live BAYLA pool drew at 5 SOL: 12.04% and 87.96%, said as 12% and 88%, never 99.99% in all.
    expect(splitShares(602_146_600n, 4_397_853_400n)).toEqual(['12%', '88%']);
    expect(splitShares(125n, 875n)).toEqual(['13%', '87%']);
  });

  it('say a part too small to round to one percent as under 1%, never 0%', () => {
    expect(splitShares(1n, 999n)).toEqual(['under 1%', 'over 99%']);
    expect(splitShares(999n, 1n)).toEqual(['over 99%', 'under 1%']);
    expect(splitShares(10n, 990n)).toEqual(['1%', '99%']);
  });
});
