import { describe, expect, it } from 'vitest';
import { TickMath } from '@uniswap/v3-sdk';
import { amountsAtHeight, pourLevels } from '../pour/pourMath';
import { HYPEREVM_TOKENS } from '../chains/hyperEvm';
import type { V3Pool } from './pools';
import { pairedAmount, rangeTicks } from './positions';
import { rangePour } from './pour';

const coin = (s: string) => HYPEREVM_TOKENS.find((t) => t.symbol === s)!;
const TICK = -239_400; // one WHYPE is about 40 USDC
const pool: V3Pool = {
  address: '0x3000000000000000000000000000000000000003', token0: coin('WHYPE'), token1: coin('USDC'), fee: 3000, tickSpacing: 60,
  sqrtPriceX96: BigInt(TickMath.getSqrtRatioAtTick(TICK).toString()), tick: TICK, liquidity: 10n ** 15n, reserve0: 0n, reserve1: 0n, venueShare0: 6, venueShare1: 6,
};
const E18 = 10n ** 18n;
const base = { pool, amounts: null, available0: 3n * E18, available1: 100_000_000n };

describe('a range as the tank pours it', () => {
  for (const range of ['full', 'wide', 'narrow'] as const) {
    it(`${range}: every height pairs the two as the form sends them, and a full pour fits both balances`, () => {
      const ticks = rangeTicks(pool, range)!;
      const { state, binding } = rangePour({ ...base, ticks });
      const half = amountsAtHeight(state, 'a', 0.5)!;
      expect(half.b).toBe(pairedAmount(pool, ticks, 0, half.a!)!.amount1);
      const full = amountsAtHeight(state, 'a', 1)!;
      expect(full.a! <= base.available0 && full.b! <= base.available1).toBe(true);
      // Typed on the side that runs out, the pair the form works out is inside both balances too.
      expect(binding).toBe('b');
      const sent = pairedAmount(pool, ticks, 1, full.b!)!;
      expect(sent.amount0 <= base.available0 && sent.amount1 <= base.available1).toBe(true);
    });

    it(`${range}: the two waters stand level with each other, and at the height poured`, () => {
      const ticks = rangeTicks(pool, range)!;
      const { state } = rangePour({ ...base, ticks });
      const next = amountsAtHeight(state, 'a', 0.4)!;
      const levels = pourLevels({ ...state, a: next.a!, b: next.b! });
      expect(levels.a).toBeCloseTo(levels.b, 3);
      expect(levels.a).toBeCloseTo(0.4, 2);
    });
  }

  it('a range the price has left pours one coin, and has nothing of the other to pour', () => {
    const above = rangeTicks(pool, { lower: '60', upper: '90' })!;
    const a = rangePour({ ...base, ticks: above }).state;
    expect([a.availableA, a.availableB, a.price, a.mostBoth]).toEqual([3n * E18, 0n, null, null]);
    expect(amountsAtHeight(a, 'a', 1)).toEqual({ a: 3n * E18, b: 0n });
    const below = rangeTicks(pool, { lower: '10', upper: '20' })!;
    const b = rangePour({ ...base, ticks: below });
    expect([b.state.availableA, b.state.availableB, b.binding]).toEqual([0n, 100_000_000n, 'b']);
  });

  it('a balance that was not read is not 0, and nothing is poured from it', () => {
    const { state } = rangePour({ ...base, ticks: rangeTicks(pool, 'wide')!, available0: null });
    expect(state.availableA).toBeNull();
    expect(state.mostBoth).toBeNull();
    expect(amountsAtHeight(state, 'a', 0.5)).toBeNull();
  });
});
