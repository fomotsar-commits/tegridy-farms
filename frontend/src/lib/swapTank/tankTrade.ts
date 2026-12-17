import type { OwnPoolsState } from '../solana/swap/venuePools';
import { rangeMove, reserveMove, type TankEnd, type TankRoute, type TankStage } from './tankMath';

/** One of our pools that quoted, as much of it as the drawing needs (useSolanaRoute's OwnCandidate fits). */
export interface TankPool {
  poolAddress: string;
  outAmount: bigint;
  quote: { priceImpact: number; reserveIn?: bigint; reserveOut?: bigint; result?: { outputAmount: bigint } };
  range?: { config: { tradeFeeRate: number } };
}

export interface TankInput {
  /** An amount is typed and a route could be drawn for it. */
  amountIn: bigint | null;
  own: 'pending' | OwnPoolsState;
  candidates: readonly TankPool[];
  /** Our pool that takes the whole trade; null when none does. */
  ownBest: TankPool | null;
  split: { pool: TankPool; ownIn: bigint; ownOut: bigint; otherIn: bigint } | null;
  /** Jupiter answered for this amount. */
  jupiter: boolean;
  /** Nothing on the form is for this amount yet. */
  loading: boolean;
  /** Pressed: at the review or the wallet, or signed and waiting on the chain. */
  busy: 'asking' | 'sent' | null;
}

export interface TankFigures {
  pool: 'live' | 'unread' | 'none';
  route: TankRoute;
  stage: Exclude<TankStage, 'landed'>;
  move: number | null;
  ownIn: bigint | null;
  seaIn: bigint | null;
  /** Jupiter has not answered for this amount, so no route is decided: the water may rise, no figure is said. */
  undecided: boolean;
}

/** How far `amountIn` moves one of our pools, from the pool's own quote. */
function moveOf(pool: TankPool, amountIn: bigint, out: bigint): number | null {
  if (pool.range) return rangeMove(pool.quote.priceImpact, pool.range.config.tradeFeeRate / 1_000_000);
  const { reserveIn, reserveOut } = pool.quote;
  return reserveIn === undefined || reserveOut === undefined ? null : reserveMove(reserveIn, reserveOut, amountIn, out);
}

/**
 * The trade on the form, as the tank draws it. Every figure is one the page already read: the route
 * is the page's own decision, and a pool whose read failed is `unread`, never `none`.
 */
export function tankFigures(s: TankInput): TankFigures {
  const pool: TankFigures['pool'] = s.candidates.length > 0 || s.own === 'quoted' ? 'live' : s.own === 'error' ? 'unread' : 'none';
  if (s.amountIn === null || s.amountIn <= 0n) return { pool, route: 'none', stage: 'empty', move: null, ownIn: null, seaIn: null, undecided: false };
  const stage = s.busy ?? 'planned';
  if (s.split) {
    return { pool: 'live', route: 'split', stage, move: moveOf(s.split.pool, s.split.ownIn, s.split.ownOut), ownIn: s.split.ownIn, seaIn: s.split.otherIn, undecided: false };
  }
  if (s.ownBest) {
    // What the pool itself pays out, before a coin's own transfer fee: the pool's price is moved by that.
    const out = s.ownBest.quote.result?.outputAmount ?? s.ownBest.outAmount;
    return { pool: 'live', route: 'own', stage, move: moveOf(s.ownBest, s.amountIn, out), ownIn: s.amountIn, seaIn: null, undecided: false };
  }
  if (s.jupiter) return { pool, route: 'sea', stage, move: null, ownIn: null, seaIn: s.amountIn, undecided: false };
  // Asked and not answered: our pool's own answer is already here, so the water follows the amount while it is poured.
  if (s.loading && s.candidates.length > 0) {
    const best = s.candidates.reduce((a, b) => (b.outAmount > a.outAmount ? b : a));
    return { pool, route: 'own', stage, move: moveOf(best, s.amountIn, best.quote.result?.outputAmount ?? best.outAmount), ownIn: null, seaIn: null, undecided: true };
  }
  // Nobody quotes it: nothing is drawn as planned.
  return { pool, route: 'none', stage: s.loading ? stage : 'empty', move: null, ownIn: null, seaIn: null, undecided: s.loading };
}

/** The chain's or the wallet's answer to a swap in our pool, as the tank stamps it. */
export function tankEndOf(status: string, signature: string): TankEnd {
  if (status === 'confirmed') return 'landed';
  if (status === 'reverted') return 'refused';
  if (status === 'expired') return 'expired';
  if (status === 'unknown') return signature ? 'unknown' : 'not-sent';
  return 'not-sent';
}

/** With no balance read, the tap can still be played with: ten SOL at the top. Any other coin needs a balance. */
export const LOOSE_SOL = 10_000_000_000n;
