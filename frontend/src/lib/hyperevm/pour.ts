import type { PourSide, PourState } from '../pour/pourMath';
import { pairedAmount } from './positions';
import type { V3Pool } from './pools';

/** A range, as the position manager holds it. */
export interface Ticks {
  tickLower: number;
  tickUpper: number;
}

/**
 * Which of the pool's two coins a range takes at the price now: both while the price is inside it, one alone past an
 * edge (pairedAmount's own two refusals). `a` is the pool's token0, `b` its token1.
 */
export const rangeTakes = (pool: Pick<V3Pool, 'tick'>, ticks: Ticks) => ({ a: pool.tick < ticks.tickUpper, b: pool.tick >= ticks.tickLower });

/**
 * A range's two amounts, as the tank pours them (lib/pour/pourMath.ts). The amount that goes with another is
 * `pairedAmount`'s, Uniswap's SDK, the one the form sends: the tank adds no arithmetic of its own.
 *
 * `price` is the range's own ratio (token0 per whole token1), not the market's: a range around the price rarely takes
 * equal worths, and level water here means "what this range needs of both". It also keeps the water under the finger
 * that drags it.
 *
 * `binding`: the side whose balance runs out first. A full pour is typed on that side, so rounding on the other never
 * asks for a unit more than the wallet has.
 */
export function rangePour({ pool, ticks, amounts, available0, available1 }: {
  pool: V3Pool;
  ticks: Ticks | null;
  amounts: { amount0: bigint; amount1: bigint } | null;
  /** The most the wallet can put in. Null: not read, or no wallet. */
  available0: bigint | null;
  available1: bigint | null;
}): { state: PourState; binding: PourSide } {
  const takes = ticks ? rangeTakes(pool, ticks) : { a: false, b: false };
  const match = (side: PourSide, amount: bigint): bigint | null => {
    const p = ticks ? pairedAmount(pool, ticks, side === 'a' ? 0 : 1, amount) : null;
    return p ? (side === 'a' ? p.amount1 : p.amount0) : null;
  };
  // A coin the range does not take has nothing to pour, whatever the wallet holds of it.
  const availableA = takes.a ? available0 : 0n;
  const availableB = takes.b ? available1 : 0n;
  const both = takes.a && takes.b;

  let mostBoth: PourState['mostBoth'] = null;
  let binding: PourSide = takes.a ? 'a' : 'b';
  if (both && availableA !== null && availableB !== null && availableA > 0n && availableB > 0n) {
    const bForA = match('a', availableA);
    if (bForA !== null && bForA <= availableB) mostBoth = { a: availableA, b: bForA };
    else {
      const aForB = match('b', availableB);
      if (aForB !== null && aForB <= availableA) {
        mostBoth = { a: aForB, b: availableB };
        binding = 'b';
      }
    }
  }

  const one = both && ticks ? pairedAmount(pool, ticks, 0, 10n ** BigInt(pool.token0.decimals)) : null;
  const price = one && one.amount0 > 0n && one.amount1 > 0n ? Number(one.amount0) / 10 ** pool.token0.decimals / (Number(one.amount1) / 10 ** pool.token1.decimals) : null;

  return {
    binding,
    state: {
      a: amounts?.amount0 ?? null,
      b: amounts?.amount1 ?? null,
      aDecimals: pool.token0.decimals,
      bDecimals: pool.token1.decimals,
      availableA,
      availableB,
      price,
      linked: true,
      mostBoth,
      match,
    },
  };
}
