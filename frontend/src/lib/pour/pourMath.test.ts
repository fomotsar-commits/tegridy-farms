import { describe, expect, it } from 'vitest';
import { amountsAtHeight, OWN_PRICE_FULL, pourHues, pourLevels, pourSpeed, tidyDown, type PourSide, type PourState } from './pourMath';

// `a` is a 9-decimal coin (SOL), `b` a 6-decimal token worth 0.001 of it.
const PRICE = 0.001;
// 1 SOL (1e9) is 1,000 tokens (1e9 base units): the two base units are one for one here.
const match = (_side: PourSide, amount: bigint) => amount;
const base = (over: Partial<PourState> = {}): PourState => ({
  a: null,
  b: null,
  aDecimals: 9,
  bDecimals: 6,
  availableA: 10_000_000_000n, // 10 SOL
  availableB: 4_000_000_000n, // 4,000 tokens = 4 SOL
  price: PRICE,
  linked: true,
  mostBoth: { a: 4_000_000_000n, b: 4_000_000_000n },
  match,
  ...over,
});

describe('pourLevels: the water is worth', () => {
  it('stands level when both sides are worth the same', () => {
    const l = pourLevels(base({ a: 2_000_000_000n, b: 2_000_000_000n }));
    expect(l.a).toBeCloseTo(0.5);
    expect(l.b).toBeCloseTo(0.5);
  });
  it('stands uneven when the opening is off the market, and tells which side is heavy', () => {
    const l = pourLevels(base({ linked: false, a: 2_000_000_000n, b: 1_000_000_000n }));
    expect(l.a).toBeCloseTo(l.b * 2);
  });
  it('is empty for empty boxes and never above full', () => {
    expect(pourLevels(base())).toEqual({ a: 0, b: 0 });
    expect(pourLevels(base({ a: 900_000_000_000n, b: 1n })).a).toBe(1);
  });
  it('with no wallet still compares the two, and with no price shows only that there is some', () => {
    const none = { availableA: null, availableB: null, mostBoth: null };
    const l = pourLevels(base({ ...none, a: 1_000_000_000n, b: 500_000_000n }));
    expect(l.a).toBeCloseTo(l.b * 2);
    const unpriced = pourLevels(base({ ...none, price: null, a: 1n, b: null }));
    expect(unpriced.a).toBeGreaterThan(0);
    expect(unpriced.b).toBe(0);
  });
});

describe('amountsAtHeight', () => {
  it('linked: both sides move, and the top is exactly the most both balances allow', () => {
    expect(amountsAtHeight(base(), 'a', 1)).toEqual({ a: 4_000_000_000n, b: 4_000_000_000n });
    expect(amountsAtHeight(base(), 'b', 0.5)).toEqual({ a: 2_000_000_000n, b: 2_000_000_000n });
    expect(amountsAtHeight(base(), 'a', 0)).toEqual({ a: 0n, b: 0n });
  });
  it('own price: only the poured side moves, never above its balance', () => {
    const own = base({ linked: false });
    expect(amountsAtHeight(own, 'a', OWN_PRICE_FULL)).toEqual({ a: 4_000_000_000n });
    const top = amountsAtHeight(own, 'b', 1)!;
    expect(top.a).toBeUndefined();
    expect(top.b).toBe(4_000_000_000n);
  });
  it('pours nothing from a balance that is 0 or was not read', () => {
    expect(amountsAtHeight(base({ availableA: null }), 'a', 0.5)).toBeNull();
    expect(amountsAtHeight(base({ availableB: 0n }), 'b', 0.5)).toBeNull();
  });
  it('linked with the other balance short: the other box still follows, so the form can say what is missing', () => {
    expect(amountsAtHeight(base({ availableB: 0n, mostBoth: null }), 'a', 0.5)).toEqual({ a: 5_000_000_000n, b: 5_000_000_000n });
  });
  it('a height put back through the levels reads as itself', () => {
    const s = base({ linked: false });
    for (const h of [0.1, 0.33, 0.5]) {
      const a = amountsAtHeight(s, 'a', h)!.a!;
      expect(pourLevels({ ...s, a }).a).toBeCloseTo(h, 2);
    }
  });
  it('keeps to the balance with an 18-decimal coin', () => {
    const s = base({ aDecimals: 18, availableA: 1_234_567_890_123_456_789n, mostBoth: null, price: null, linked: false });
    expect(amountsAtHeight(s, 'a', 1)).toEqual({ a: 1_234_567_890_123_456_789n });
    expect(amountsAtHeight(s, 'a', 0.5)!.a!).toBeLessThanOrEqual(1_234_567_890_123_456_789n / 2n);
  });
});

describe('the small parts', () => {
  it('tidies down, never up', () => {
    expect(tidyDown(248_731_823n)).toBe(248_000_000n);
    expect(tidyDown(99n)).toBe(99n);
    expect(tidyDown(0n)).toBe(0n);
    for (const v of [1n, 999n, 1_000n, 123_456n, 999_999_999n]) expect(tidyDown(v)).toBeLessThanOrEqual(v);
  });
  it('a tap runs slow at first and fills the tank in two to three seconds', () => {
    let h = 0;
    let t = 0;
    while (h < 1) {
      h += pourSpeed(t) * 0.01;
      t += 0.01;
    }
    expect(t).toBeGreaterThan(2);
    expect(t).toBeLessThan(3);
    expect(pourSpeed(0)).toBeLessThan(pourSpeed(1));
  });
  it('two coins never pour in one colour', () => {
    for (const [a, b] of [['SOL', 'SOL'], ['ETH', 'USDC'], ['SOY', 'BOBO'], ['X', 'Y']] as const) {
      const h = pourHues(a, b);
      expect(Math.abs(((h.a - h.b + 540) % 360) - 180)).toBeGreaterThanOrEqual(20);
    }
  });
});
