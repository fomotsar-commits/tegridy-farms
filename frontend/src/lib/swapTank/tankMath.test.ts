import { describe, expect, it } from 'vitest';
import { GAUGE_MARKS, cancelMove, gaugeHeight, moveText, pourHeight, pouredAmount, rangeMove, reserveMove } from './tankMath';

describe('how far a trade moves our price', () => {
  it('is the pool price after over the price before, on what goes in and comes out', () => {
    // 10% more in, x·y = k: the price in the coin paid is 1.1² of what it was.
    expect(reserveMove(1_000_000n, 1_100_000n, 100_000n, 100_000n)).toBeCloseTo(0.21, 10);
  });
  it('is not known for an empty pool, an empty trade, or one that would take the whole pool', () => {
    expect(reserveMove(0n, 5n, 1n, 1n)).toBeNull();
    expect(reserveMove(5n, 5n, 0n, 1n)).toBeNull();
    expect(reserveMove(5n, 5n, 1n, 5n)).toBeNull();
  });
  it('takes the fee off a range pool’s impact before it reads the move', () => {
    expect(rangeMove(0.01, 0.01)).toBeNull();
    // 10% under the price on average, no fee: the end is 1 / 0.9² of the start.
    expect(rangeMove(0.1, 0)).toBeCloseTo(1 / 0.81 - 1, 10);
    expect(rangeMove(Number.NaN, 0)).toBeNull();
  });
});

describe('the gauge', () => {
  it('stands ten times the move one even step higher', () => {
    const [a, b, c] = GAUGE_MARKS.map((m) => gaugeHeight(m)!);
    expect(b! - a!).toBeCloseTo(c! - b!, 10);
    expect(b!).toBeGreaterThan(a!);
  });
  it('never leaves the glass, and gives an unknown move no height at all', () => {
    expect(gaugeHeight(1e-9)).toBeGreaterThan(0);
    expect(gaugeHeight(50)).toBeLessThan(1);
    for (const none of [null, 0, -1, Number.NaN]) expect(gaugeHeight(none)).toBeNull();
  });
  it('puts the cancel line above the trade by its slippage, and nowhere without one', () => {
    expect(cancelMove(0.01, 50)).toBeCloseTo(1.01 * 1.005 - 1, 12);
    expect(gaugeHeight(cancelMove(0.01, 50))!).toBeGreaterThan(gaugeHeight(0.01)!);
    expect(cancelMove(null, 50)).toBeNull();
    expect(cancelMove(0.01, 0)).toBeNull();
  });
  it('says a move in few figures, and never "0%" for one that is there', () => {
    expect([0.00001, 0.0004, 0.013, 0.124].map(moveText)).toEqual(['<0.01%', '0.04%', '1.3%', '12%']);
  });
});

describe('the pour', () => {
  it('never pours more than there is, is all of it at the top, and nothing at the bottom', () => {
    const most = 1_234_567_891n;
    expect(pouredAmount(most, 1)).toBe(most);
    expect(pouredAmount(most, 0)).toBe(0n);
    for (let h = 0.05; h < 1; h += 0.05) expect(pouredAmount(most, h)).toBeLessThanOrEqual(most);
  });
  it('lands on a tidy amount, cut down and never up', () => {
    const got = pouredAmount(10_000_000_000n, 0.5);
    expect(got.toString()).toMatch(/^\d{2}0+$/);
    expect(got).toBeLessThanOrEqual(BigInt(Math.round(0.5 ** 2.4 * 1e10)));
  });
  it('carries on from the amount already in the box', () => {
    const most = 10_000_000_000n;
    expect(pourHeight(most, pouredAmount(most, 0.6))).toBeCloseTo(0.6, 1);
    expect(pourHeight(most, null)).toBe(0);
    expect(pourHeight(most, most * 3n)).toBe(1);
  });
});
