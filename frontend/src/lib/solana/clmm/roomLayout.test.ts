import { describe, expect, it } from 'vitest';
import type { DepthProfile } from './depthProfile';
import { ROOM_COLUMNS, ROOM_REACH_TICKS, floorAtPrice, priceAtFloor, roomGhost, roomLayout, roomSparks } from './roomLayout';

/** 0 below 1,000, then 100 up to 2,000, then 300 up to 3,000, then 0 to the end of the reading. */
const profile: DepthProfile = {
  from: 0,
  to: 6_000,
  steps: [
    { from: 0, to: 1_000, liquidity: 0n },
    { from: 1_000, to: 2_000, liquidity: 100n },
    { from: 2_000, to: 3_000, liquidity: 300n },
    { from: 3_000, to: 6_000, liquidity: 0n },
  ],
};

describe('roomLayout', () => {
  it('closes in on the liquidity, with a margin, and never past what was read', () => {
    const l = roomLayout(profile, 1_500);
    // The liquidity runs 1,000 to 3,000; 8% of that is 160 either side.
    expect(l.tickFrom).toBe(840);
    expect(l.tickTo).toBe(3_160);
    expect(l.heights).toHaveLength(ROOM_COLUMNS);
  });

  it('draws each column against the deepest one, and the empty floor at 0', () => {
    const l = roomLayout(profile, 1_500);
    const at = (tick: number) => l.heights[Math.floor(((tick - l.tickFrom) / (l.tickTo - l.tickFrom)) * ROOM_COLUMNS)];
    expect(at(900)).toBe(0);
    expect(at(1_500)).toBeCloseTo(1 / 3, 3);
    expect(at(2_500)).toBe(1);
    expect(at(3_100)).toBe(0);
    expect(l.nowHeight).toBeCloseTo(1 / 3, 3);
    expect(l.now).toBeCloseTo((1_500 - 840) / (3_160 - 840), 6);
  });

  it('is a flat floor, not an error, when nothing in view holds liquidity', () => {
    const empty: DepthProfile = { from: 0, to: 6_000, steps: [{ from: 0, to: 6_000, liquidity: 0n }] };
    const l = roomLayout(empty, 100);
    expect(l.heights.every((h) => h === 0)).toBe(true);
    expect(l.nowHeight).toBe(0);
  });

  it('never reaches further than the cap from the price', () => {
    const wide: DepthProfile = { from: -500_000, to: 500_000, steps: [{ from: -500_000, to: 500_000, liquidity: 5n }] };
    const l = roomLayout(wide, 0);
    expect(l.tickFrom).toBe(-ROOM_REACH_TICKS);
    expect(l.tickTo).toBe(ROOM_REACH_TICKS);
    expect(l.now).toBeCloseTo(0.5, 6);
  });

  it('places a position’s slab, clips one that runs off the floor, and drops one wholly off it', () => {
    const l = roomLayout(profile, 1_500, {
      positions: [
        { lower: 1_000, upper: 2_000 },
        { lower: -10_000, upper: 10_000 },
        { lower: 4_000, upper: 5_000 },
      ],
    });
    expect(l.blocks).toHaveLength(2);
    expect(l.blocks[0]).toMatchObject({ openLeft: false, openRight: false, inRange: true });
    expect(l.blocks[0]!.from).toBeCloseTo((1_000 - 840) / 2_320, 6);
    expect(l.blocks[0]!.to).toBeCloseTo((2_000 - 840) / 2_320, 6);
    expect(l.blocks[1]).toEqual({ from: 0, to: 1, openLeft: true, openRight: true, inRange: true });
  });

  it('turns the floor round when a higher tick is a lower price: the cheap end stays on the left', () => {
    const positions = [
      { lower: 1_000, upper: 2_000 },
      { lower: 2_500, upper: 10_000 },
    ];
    const plain = roomLayout(profile, 1_500, { positions });
    const turned = roomLayout(profile, 1_500, { positions, priceFallsWithTicks: true });
    expect(turned.heights).toEqual([...plain.heights].reverse());
    // The deep stretch (ticks 2,000 to 3,000) is the cheaper one here, so it is drawn on the left.
    expect(turned.heights[20]).toBe(1);
    expect(turned.heights[ROOM_COLUMNS - 20]).toBeCloseTo(1 / 3, 3);
    expect(turned.now).toBeCloseTo(1 - plain.now, 9);
    expect(turned.blocks[0]!.from).toBeCloseTo(1 - plain.blocks[0]!.to, 9);
    expect(turned.blocks[0]!.to).toBeCloseTo(1 - plain.blocks[0]!.from, 9);
    // The one that ran off the right edge by tick now runs off the left.
    expect(plain.blocks[1]).toMatchObject({ openLeft: false, openRight: true });
    expect(turned.blocks[1]).toMatchObject({ from: 0, openLeft: true, openRight: false });
  });

  it('marks a position the price has left as out of range', () => {
    const l = roomLayout(profile, 2_500, { positions: [{ lower: 1_000, upper: 2_000 }] });
    expect(l.blocks[0]!.inRange).toBe(false);
  });

  describe('with a range being picked', () => {
    /** Read to the ends of the price range, with one position from 1,000 to 3,000. */
    const open: DepthProfile = {
      from: -400_000,
      to: 400_000,
      steps: [
        { from: -400_000, to: 1_000, liquidity: 0n },
        { from: 1_000, to: 3_000, liquidity: 100n },
        { from: 3_000, to: 400_000, liquidity: 0n },
      ],
    };

    it('keeps room either side of the price even where nothing is there', () => {
      // Liquidity 1,000..3,000 around a price at 2,000; 5,000 ticks of room each way wins on both sides.
      const l = roomLayout(open, 2_000, { minReach: 5_000 });
      // -3,000 .. 7,001, plus 8% of that width (800) either side.
      expect(l.tickFrom).toBe(-3_800);
      expect(l.tickTo).toBe(7_801);
    });

    it('keeps the range being picked on the floor, however far it runs', () => {
      const l = roomLayout(open, 2_000, { keep: { lower: -9_000, upper: 2_500 } });
      // -9,000 .. 3,000 (the liquidity's own end), plus 8% (960) either side.
      expect(l.tickFrom).toBe(-9_960);
      expect(l.tickTo).toBe(3_960);
    });

    it('never past the reach, even for a range that runs further', () => {
      const l = roomLayout(open, 2_000, { keep: { lower: -300_000, upper: 300_000 } });
      expect(l.tickFrom).toBe(2_000 - ROOM_REACH_TICKS);
      expect(l.tickTo).toBe(2_000 + ROOM_REACH_TICKS);
    });

    it('an empty pool still has a floor to pick a range on', () => {
      const empty: DepthProfile = { from: -400_000, to: 400_000, steps: [{ from: -400_000, to: 400_000, liquidity: 0n }] };
      const l = roomLayout(empty, 0, { minReach: 6_932 });
      expect(l.heights.every((h) => h === 0)).toBe(true);
      expect(l.tickTo - l.tickFrom).toBeGreaterThan(13_000);
      expect(l.tickTo - l.tickFrom).toBeLessThan(17_000);
    });
  });
});

describe('a price on the floor', () => {
  // 20,000 ticks wide, the pool's price a quarter of the way along.
  const floor = { tickFrom: 0, tickTo: 20_000, now: 0.25 };

  it('the pool’s own price is where the floor says it is, and the dearer end is on the right', () => {
    expect(priceAtFloor(floor, 3, 0.25)).toBeCloseTo(3, 12);
    expect(floorAtPrice(floor, 3, 3)).toBeCloseTo(0.25, 12);
    expect(priceAtFloor(floor, 3, 0.9)).toBeGreaterThan(3);
    expect(priceAtFloor(floor, 3, 0.1)).toBeLessThan(3);
  });

  it('one doubling is 6,931.8 ticks of floor', () => {
    expect(floorAtPrice(floor, 3, 6)).toBeCloseTo(0.25 + 6_931.8 / 20_000, 4);
    expect(floorAtPrice(floor, 3, 1.5)).toBeCloseTo(0.25 - 6_931.8 / 20_000, 4);
  });

  it('a point and its price go there and back', () => {
    for (const f of [0, 0.1, 0.25, 0.6, 1]) expect(floorAtPrice(floor, 0.000004857, priceAtFloor(floor, 0.000004857, f))).toBeCloseTo(f, 9);
  });

  it('a price that is not a positive number has no place', () => {
    expect(floorAtPrice(floor, 3, 0)).toBeNaN();
    expect(floorAtPrice(floor, 3, -1)).toBeNaN();
    expect(floorAtPrice(floor, 0, 3)).toBeNaN();
    expect(floorAtPrice(floor, 3, Number.POSITIVE_INFINITY)).toBeNaN();
  });
});

describe('roomGhost', () => {
  const floor = { tickFrom: 0, tickTo: 20_000, now: 0.5 };

  it('half to double around the price is one doubling either side, in range', () => {
    const g = roomGhost(floor, 8, 4, 16)!;
    expect(g.from).toBeCloseTo(0.5 - 6_931.8 / 20_000, 4);
    expect(g.to).toBeCloseTo(0.5 + 6_931.8 / 20_000, 4);
    expect(g).toMatchObject({ openLeft: false, openRight: false, inRange: true });
  });

  it('a range wholly above the price is out of range; its lowest price is still inside it', () => {
    expect(roomGhost(floor, 8, 9, 12)!.inRange).toBe(false);
    expect(roomGhost(floor, 8, 8, 12)!.inRange).toBe(true);
    expect(roomGhost(floor, 8, 4, 8)!.inRange).toBe(false);
  });

  it('is clipped to the floor and says which end runs on', () => {
    const g = roomGhost(floor, 8, 0.5, 9)!;
    expect(g.from).toBe(0);
    expect(g).toMatchObject({ openLeft: true, openRight: false });
    expect(roomGhost(floor, 8, 7, 800)!).toMatchObject({ to: 1, openLeft: false, openRight: true });
  });

  it('is nothing for two prices that make no range', () => {
    expect(roomGhost(floor, 8, 9, 9)).toBeNull();
    expect(roomGhost(floor, 8, 12, 9)).toBeNull();
    expect(roomGhost(floor, 8, 0, 9)).toBeNull();
  });
});

describe('roomSparks', () => {
  const swap = (signature: string, slot: number, inSide: 'token' | 'coin', inAmount: bigint) => ({ signature, slot, blockTime: null, inSide, inAmount });

  it('flies them oldest first: a buy for the pairing coin in, a sell for the token in', () => {
    const s = roomSparks([swap('c', 30, 'coin', 5n), swap('b', 20, 'token', 9n), swap('a', 10, 'coin', 5n)]);
    expect(s.map((x) => x.signature)).toEqual(['a', 'b', 'c']);
    expect(s.map((x) => x.side)).toEqual(['buy', 'sell', 'buy']);
  });

  it('sizes each against the largest swap of its own side, never smaller than a spark you can see', () => {
    const s = roomSparks([swap('big', 1, 'coin', 10_000n), swap('small', 2, 'coin', 1n), swap('only', 3, 'token', 4n)]);
    expect(s[0]!.size).toBe(1);
    expect(s[1]!.size).toBeGreaterThanOrEqual(0.35);
    expect(s[1]!.size).toBeLessThan(0.37);
    expect(s[2]!.size).toBe(1);
  });
});
