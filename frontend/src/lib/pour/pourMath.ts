/**
 * The pour's arithmetic (components/pour/PourTank.tsx): how high the water stands for an amount,
 * and what amount a height is. Pure, in base units, the same on every chain.
 *
 * THE WATER IS VALUE, not a count of coins: both chambers stand level exactly when the two sides are
 * worth the same, which is what a pool at the market price holds. An opening off the market shows as
 * one side standing over the other, before any word says so.
 *
 * Nothing here decides what may be signed. A height only fills the two amount boxes, and every check
 * on an amount (balance, price, size) runs on the boxes as it did when they were typed.
 */

export type PourSide = 'a' | 'b';
export const otherSide = (s: PourSide): PourSide => (s === 'a' ? 'b' : 'a');

export interface PourState {
  /** What is in the boxes. Null: empty, or not a number. */
  a: bigint | null;
  b: bigint | null;
  aDecimals: number;
  bDecimals: number;
  /** The most the wallet can put in on each side. Null: not read, or no wallet. Never 0 for unread. */
  availableA: bigint | null;
  availableB: bigint | null;
  /** The price, in `a` per one whole `b`. Null: no price to level the two against. */
  price: number | null;
  /** The other side follows this one at the price (or the pool's own ratio). */
  linked: boolean;
  /** The most both balances allow at that price, when it is known. */
  mostBoth: { a: bigint; b: bigint } | null;
  /** The amount of the other side that goes with `amount` of `side` at the price; null when there is none. */
  match: (side: PourSide, amount: bigint) => bigint | null;
}

/** With an own price, how much of the tank the most both balances allow at the market takes: the rest is room to go over. */
export const OWN_PRICE_FULL = 0.625;
/** With nothing to measure against (no wallet), the taller side stands here. */
const LOOSE_HEIGHT = 0.6;

const whole = (v: bigint, decimals: number) => Number(v) / 10 ** decimals;
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** One side's worth in whole `a`; null with no price for `b`. */
function worth(s: PourState, side: PourSide, amount: bigint): number | null {
  if (side === 'a') return whole(amount, s.aDecimals);
  return s.price === null ? null : whole(amount, s.bDecimals) * s.price;
}

/** The worth a full chamber stands for; null when the chambers are measured each by its own balance. */
function fullWorth(s: PourState): number | null {
  if (s.price === null || s.mostBoth === null || s.mostBoth.a <= 0n) return null;
  const most = whole(s.mostBoth.a, s.aDecimals);
  return s.linked ? most : most / OWN_PRICE_FULL;
}

/** How high each chamber's water stands, 0 to 1. An amount above the top reads as full. */
export function pourLevels(s: PourState): { a: number; b: number } {
  const amounts = { a: s.a ?? 0n, b: s.b ?? 0n };
  const full = fullWorth(s);
  if (full !== null && full > 0) {
    return { a: clamp01(worth(s, 'a', amounts.a)! / full), b: clamp01(worth(s, 'b', amounts.b)! / full) };
  }
  const wa = worth(s, 'a', amounts.a);
  const wb = worth(s, 'b', amounts.b);
  if (wa !== null && wb !== null && s.price !== null) {
    const top = Math.max(wa, wb);
    return top > 0 ? { a: clamp01((wa / top) * LOOSE_HEIGHT), b: clamp01((wb / top) * LOOSE_HEIGHT) } : { a: 0, b: 0 };
  }
  // No price: each side against its own balance, and without one only "some" or "none".
  const alone = (amount: bigint, available: bigint | null) =>
    amount <= 0n ? 0 : available !== null && available > 0n ? clamp01(Number((amount * 10_000n) / available) / 10_000) : LOOSE_HEIGHT;
  return { a: alone(amounts.a, s.availableA), b: alone(amounts.b, s.availableB) };
}

/**
 * `raw` cut DOWN to `digits` significant figures, so a pour lands on 0.25 and not 0.248731823.
 * Never up: the tidy amount is never more than the one poured.
 */
export function tidyDown(raw: bigint, digits = 3): bigint {
  if (raw <= 0n) return 0n;
  const cut = raw.toString().length - digits;
  if (cut <= 0) return raw;
  const unit = 10n ** BigInt(cut);
  return (raw / unit) * unit;
}

/** `most` x `height`, tidied; exactly `most` at the top, so a full pour is the whole of it. */
function partOf(most: bigint, height: number): bigint {
  if (height >= 1) return most;
  if (height <= 0) return 0n;
  return tidyDown((most * BigInt(Math.round(height * 1_000_000))) / 1_000_000n);
}

/**
 * The boxes after `side`'s water is put at `height`: both sides when they are linked at a price,
 * else only that side (`undefined` is a box left as it is). Null: there is nothing to pour from
 * (that side's balance is not read, or is 0).
 */
export function amountsAtHeight(s: PourState, side: PourSide, height: number): { a?: bigint; b?: bigint } | null {
  const h = clamp01(height);
  const available = side === 'a' ? s.availableA : s.availableB;
  if (available === null || available <= 0n) return null;
  if (s.linked && s.mostBoth && s.mostBoth.a > 0n && s.mostBoth.b > 0n) {
    if (h >= 1) return { ...s.mostBoth };
    const own = partOf(side === 'a' ? s.mostBoth.a : s.mostBoth.b, h);
    if (own === 0n) return { a: 0n, b: 0n };
    const matched = s.match(side, own);
    if (matched === null) return null;
    return side === 'a' ? { a: own, b: matched } : { a: matched, b: own };
  }
  const full = fullWorth(s);
  let amount: bigint;
  if (!s.linked && full !== null && s.price !== null && s.price > 0) {
    const units = side === 'a' ? full * h : (full * h) / s.price;
    const raw = BigInt(Math.max(0, Math.floor(units * 10 ** Math.min(15, side === 'a' ? s.aDecimals : s.bDecimals))));
    const decimals = side === 'a' ? s.aDecimals : s.bDecimals;
    amount = tidyDown(decimals > 15 ? raw * 10n ** BigInt(decimals - 15) : raw);
    if (amount > available) amount = available;
  } else {
    amount = partOf(available, h);
  }
  if (!s.linked) return side === 'a' ? { a: amount } : { b: amount };
  // Linked, with one balance short or not read: the other side still follows, and the form says what is missing.
  const matched = amount === 0n ? 0n : s.match(side, amount);
  if (matched === null) return side === 'a' ? { a: amount } : { b: amount };
  return side === 'a' ? { a: amount, b: matched } : { a: matched, b: amount };
}

/** How fast a held tap runs, in tank heights a second: slow at first, so a short press is a small pour. */
export const pourSpeed = (heldSeconds: number) => 0.1 + 0.28 * Math.max(0, heldSeconds);

// ── the colour of each coin's water ──

const KNOWN: Readonly<Record<string, number>> = {
  SOL: 262, ETH: 232, WETH: 232, USDC: 212, USDT: 168, 'USD₮0': 168, BAYLA: 132, TOWELI: 285, BOBO: 24, SOY: 44, BRAINLET: 335, RIZZ: 8, WHYPE: 172, HYPE: 172, ADA: 220,
};
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const hueOf = (symbol: string) => KNOWN[symbol.toUpperCase()] ?? hash(symbol) % 360;

/** Two hues a glance can tell apart: the second turns away when the coins' own are too close. */
export function pourHues(a: string, b: string): { a: number; b: number } {
  const ha = hueOf(a);
  const hb = hueOf(b);
  const gap = Math.abs(((ha - hb + 540) % 360) - 180);
  return { a: ha, b: gap < 40 ? (ha + 150) % 360 : hb };
}
