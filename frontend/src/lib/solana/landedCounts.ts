// What the venue counts of a Solana trade that landed: the two coins' tickers, the route
// kind and a size band. Never a wallet, an amount or a mint (PrivacyPage section 3).
// Swaps are counted by the two senders every swap goes through (swap/walletSwapSend.ts,
// launcher/solana/write/submit.ts) and adds by the add's receipt (lp/addReceipt.ts),
// so a new screen that sends through them is counted without asking.

import { track } from '../analytics';
import { LP_ADD_COUNT_STARTS_AT_MS } from '../analyticsPolicy';
import type { PreparedTx } from '../launcher/solana/write/types';
import { SOL_MINT, USDC_MINT, USDT_MINT } from '../solana';
import { claimedTicker } from './lp/identity';

export const SOLANA_SWAP_EVENT = 'solana_swap';
export const SOLANA_LP_ADD_EVENT = 'solana_lp_add';

/** How a swap reached the chain. `one-coin-add`: step 1 of "Add with one coin". */
export type SwapRoute = 'own-pool' | 'range-pool' | 'split' | 'jupiter' | 'vwap-slice' | 'island-basket' | 'one-coin-add';

type Coin = { mint: string; symbol?: string | null };
type Amount = bigint | string | null | undefined;

export interface SwapCount {
  route: SwapRoute;
  pay: Coin;
  buy: Coin;
  /** Base units of `pay` sent in. */
  paid: Amount;
  /** Base units of `buy` the quote it was built on said would come out. */
  got: Amount;
}

/** What a screen knows that the built transaction does not: its route kind, and the tickers it showed. */
export interface SwapCountHint {
  route?: SwapRoute;
  names?: Readonly<Record<string, string>>;
}

export type SizeBand =
  | 'sol:<0.1' | 'sol:0.1-1' | 'sol:1-10' | 'sol:10+'
  | 'usd:<10' | 'usd:10-100' | 'usd:100-1k' | 'usd:1k+'
  | 'unknown';

/** The ticker the site shows for a coin (lp/identity.ts: "fake X" for a copy), else "unnamed". */
export function coinLabel(c: Coin): string {
  return claimedTicker(c.mint, c.symbol) ?? 'unnamed';
}

const toBig = (v: Amount): bigint | null =>
  typeof v === 'bigint' ? v : typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : null;

// Upper bounds in base units: SOL has 9 decimals, USDC and USDT 6.
const SOL_BANDS: Array<[bigint, SizeBand]> = [[100_000_000n, 'sol:<0.1'], [1_000_000_000n, 'sol:0.1-1'], [10_000_000_000n, 'sol:1-10']];
const USD_BANDS: Array<[bigint, SizeBand]> = [[10_000_000n, 'usd:<10'], [100_000_000n, 'usd:10-100'], [1_000_000_000n, 'usd:100-1k']];

function band(mint: string, amount: Amount): SizeBand | null {
  const bands = mint === SOL_MINT ? SOL_BANDS : mint === USDC_MINT || mint === USDT_MINT ? USD_BANDS : null;
  const n = toBig(amount);
  if (!bands || n === null) return null;
  for (const [below, name] of bands) if (n < below) return name;
  return mint === SOL_MINT ? 'sol:10+' : 'usd:1k+';
}

/** The trade's size from its SOL or dollar side (the side paid first), never the amount itself. */
export function sizeBand(c: Pick<SwapCount, 'pay' | 'buy' | 'paid' | 'got'>): SizeBand {
  return band(c.pay.mint, c.paid) ?? band(c.buy.mint, c.got) ?? 'unknown';
}

/** One landed swap. Never throws: a count must not stop the page that sent the swap. */
export function countLandedSwap(c: SwapCount): void {
  try {
    track(SOLANA_SWAP_EVENT, { pay: coinLabel(c.pay), buy: coinLabel(c.buy), route: c.route, size: sizeBand(c) });
  } catch {
    /* nothing counted */
  }
}

/** A swap built by the write layer (our pools, a split, a range pool, a launch's pool), as a count; null for any other kind. */
export function countOfPrepared(p: Pick<PreparedTx, 'summary'>, hint: SwapCountHint = {}): SwapCount | null {
  const named = (mint: string, symbol?: string): Coin => ({ mint, symbol: hint.names?.[mint] ?? symbol ?? null });
  const s = p.summary;
  const sides = (paysCoin: boolean, coin: Coin, token: Coin) => (paysCoin ? { pay: coin, buy: token } : { pay: token, buy: coin });
  switch (s.kind) {
    case 'venue-swap':
      return { route: hint.route ?? 'own-pool', ...sides(s.paysCoin, named(s.coin.mint, s.coin.symbol), named(s.tokenMint.toBase58())), paid: s.amountIn, got: s.quoted.outAmount };
    case 'split-swap':
      return {
        route: hint.route ?? 'split',
        ...sides(s.own.paysCoin, named(s.own.coin.mint, s.own.coin.symbol), named(s.own.tokenMint.toBase58())),
        paid: s.own.amountIn + s.aggregator.amountIn,
        got: s.own.quoted.outAmount + s.aggregator.quotedOut,
      };
    case 'range-swap':
      return { route: hint.route ?? 'range-pool', ...sides(s.paysCoin, named(s.poolLine.quote.mint, s.poolLine.quote.symbol), named(s.poolLine.tokenMint.toBase58())), paid: s.amountIn, got: s.quotedOut };
    case 'pool-buy':
    case 'pool-sell':
      return { route: hint.route ?? 'own-pool', ...sides(s.kind === 'pool-buy', named(SOL_MINT, 'SOL'), named(s.mint.toBase58())), paid: s.amountIn, got: s.quote.outAmount };
    default:
      return null;
  }
}

/** A write-layer transaction that landed (submit.ts): counted when it is a swap. Never throws. */
export function countLandedPrepared(p: Pick<PreparedTx, 'summary'>, hint?: SwapCountHint): void {
  try {
    const c = countOfPrepared(p, hint);
    if (c) countLandedSwap(c);
  } catch {
    /* a summary that could not be read: nothing counted */
  }
}

/**
 * One landed liquidity add: the pool's two tickers and whether it was made with one coin
 * (a swap first) or both. Sends nothing before LP_ADD_COUNT_STARTS_AT (analyticsPolicy.ts).
 */
export function countLandedLpAdd(a: { token: Coin; pairing: Coin; oneCoin: boolean }, now: number = Date.now()): void {
  if (!(now >= LP_ADD_COUNT_STARTS_AT_MS)) return;
  try {
    track(SOLANA_LP_ADD_EVENT, { token: coinLabel(a.token), pairing: coinLabel(a.pairing), mode: a.oneCoin ? 'one-coin' : 'two-coins' });
  } catch {
    /* nothing counted */
  }
}
