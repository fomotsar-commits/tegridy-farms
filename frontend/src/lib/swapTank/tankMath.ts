/**
 * The swap tank's arithmetic (components/swap/SwapTank.tsx): how far a trade moves our pool's price,
 * how high that stands on the tank's gauge, where the cancel line goes, and what a height pours.
 * Pure. Nothing here decides a route or what may be signed: it draws the one already decided.
 */

/** Where the trade goes: our pool, part of it on to Jupiter, or all of it to Jupiter (the sea). */
export type TankRoute = 'none' | 'own' | 'split' | 'sea';

/**
 * Planned is dashed, and only a swap the chain confirmed is solid.
 * `asking`: pressed, at the review or the wallet. `sent`: signed, waiting on the chain.
 */
export type TankStage = 'empty' | 'planned' | 'asking' | 'sent' | 'landed';

/** How a press ended, as the chain or the wallet said it. `unknown` is never drawn as landed. `expired`: sent, and it can no longer land. */
export type TankEnd = 'landed' | 'refused' | 'expired' | 'not-sent' | 'unknown';

/**
 * How far a trade moves a constant-product pool's price, as a fraction, from what the pool held and
 * what goes in and comes out. The pool's fee is not a move, and the page says it on its own row.
 */
export function reserveMove(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, amountOut: bigint): number | null {
  if (reserveIn <= 0n || amountIn <= 0n || amountOut <= 0n || amountOut >= reserveOut) return null;
  const move = ((Number(reserveIn) + Number(amountIn)) / Number(reserveIn)) * (Number(reserveOut) / Number(reserveOut - amountOut)) - 1;
  return Number.isFinite(move) && move > 0 ? move : null;
}

/**
 * The same for a range pool, from its quote's impact (fee included) less the fee: over the money a
 * trade crosses, the average price is the geometric mean of the two ends, so the end is the square.
 * Near enough where the trade stays in one band; a picture's figure, said as "about".
 */
export function rangeMove(priceImpact: number, feeFraction: number): number | null {
  const average = (priceImpact - feeFraction) / (1 - feeFraction);
  if (!Number.isFinite(average) || average >= 1) return null;
  return average <= 0 ? null : 1 / (1 - average) ** 2 - 1;
}

/** The gauge's marks: each is ten times the one below it, because small trades and large ones share one tank. */
export const GAUGE_MARKS = [0.001, 0.01, 0.1] as const;
const MID = 0.48;
const PER_TEN = 0.29;

/** How high a price move stands on the gauge, 0 to 1. Null in, null out: a move not known has no height. */
export function gaugeHeight(move: number | null): number | null {
  if (move === null || !Number.isFinite(move) || move <= 0) return null;
  return Math.max(0.05, Math.min(0.97, MID + PER_TEN * (Math.log10(move) + 2)));
}

/** The scratch on the glass: the move past which the swap cancels itself (this trade's own, then the slippage). */
export function cancelMove(move: number | null, slippageBps: number): number | null {
  if (move === null || slippageBps <= 0) return null;
  return (1 + move) * (1 + slippageBps / 10_000) - 1;
}

/** "0.04%", "1.3%", "12%": a move in as few figures as say it. Below a hundredth of a percent, "<0.01%". */
export function moveText(move: number): string {
  const pct = move * 100;
  if (pct < 0.01) return '<0.01%';
  if (pct < 1) return `${Number(pct.toFixed(2))}%`;
  if (pct < 10) return `${Number(pct.toFixed(1))}%`;
  return `${Math.round(pct)}%`;
}

/** The pour runs slow at the bottom and fast at the top, so the first second sets a small amount. */
const CURVE = 2.4;

/** `raw` cut DOWN to two figures: a pour lands on 0.25, and never on more than was poured. */
function tidy(raw: bigint): bigint {
  const unit = 10n ** BigInt(Math.max(0, raw.toString().length - 2));
  return (raw / unit) * unit;
}

/** What a pour at `height` is worth, in base units of the coin paid; exactly `most` at the top. */
export function pouredAmount(most: bigint, height: number): bigint {
  if (most <= 0n || !(height > 0)) return 0n;
  if (height >= 1) return most;
  return tidy((most * BigInt(Math.round(height ** CURVE * 1e9))) / 1_000_000_000n);
}

/** The height an amount already stands at: where a pour carries on from. */
export function pourHeight(most: bigint, amount: bigint | null): number {
  if (most <= 0n || amount === null || amount <= 0n) return 0;
  if (amount >= most) return 1;
  return (Number(amount) / Number(most)) ** (1 / CURVE);
}

/** How fast a held tap fills, in heights a second. */
export function pourRate(heldSeconds: number): number {
  return 0.16 + Math.min(0.26, heldSeconds * 0.12);
}
