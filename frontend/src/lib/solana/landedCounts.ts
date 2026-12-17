// What the venue counts of a Solana trade that landed: the two coins' tickers, the route
// kind and a size band. Never a wallet, an amount or a mint (PrivacyPage section 3).
// Swaps are counted by the two senders every swap goes through (swap/walletSwapSend.ts,
// launcher/solana/write/submit.ts), adds by the add's receipt (lp/addReceipt.ts) and range
// openings by submit.ts, so a new screen that sends through them is counted without asking.

import { track } from '../analytics';
import { hasConsent } from '../consent';
import { LP_ADD_COUNT_STARTS_AT_MS } from '../analyticsPolicy';
import type { PreparedTx } from '../launcher/solana/write/types';
import { SOL_MINT, USDC_MINT, USDT_MINT } from '../solana';
import { claimedTicker } from './lp/identity';

export const SOLANA_SWAP_EVENT = 'solana_swap';
export const SOLANA_LP_ADD_EVENT = 'solana_lp_add';

/** How a swap reached the chain. `one-coin-add`: step 1 of "Add with one coin". */
export type SwapRoute = 'own-pool' | 'range-pool' | 'split' | 'jupiter' | 'vwap-slice' | 'island-basket' | 'one-coin-add' | 'launch-curve';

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

/** A swap built by the write layer (our pools, a split, a range pool, a launch's curve or pool), as a count; null for any other kind. */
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
    case 'buy':
      return { route: hint.route ?? 'launch-curve', pay: named(SOL_MINT, 'SOL'), buy: named(s.mint.toBase58()), paid: s.quote.lamportsIn, got: s.quote.tokensOut };
    case 'sell':
      return { route: hint.route ?? 'launch-curve', pay: named(s.mint.toBase58()), buy: named(SOL_MINT, 'SOL'), paid: s.tokensIn, got: s.quote.lamportsOut };
    default:
      return null;
  }
}

export type LpAddMode = 'one-coin' | 'two-coins' | 'range';
export interface LpAddCount {
  token: Coin;
  pairing: Coin;
  mode: LpAddMode;
}

/** A position opened in a range pool (a new pool's first one included), as an add; null for any other kind. */
export function lpAddOfPrepared(p: Pick<PreparedTx, 'summary'>, hint: SwapCountHint = {}): LpAddCount | null {
  const s = p.summary;
  if (s.kind !== 'range-open' && s.kind !== 'range-create') return null;
  const token = s.poolLine.tokenMint.toBase58();
  const quote = s.poolLine.quote;
  return {
    token: { mint: token, symbol: hint.names?.[token] ?? null },
    pairing: { mint: quote.mint, symbol: hint.names?.[quote.mint] ?? quote.symbol },
    mode: 'range',
  };
}

/**
 * One landed liquidity add: the pool's two tickers and how it was made (one coin, a swap
 * first; both coins; or a price range). Sends nothing before LP_ADD_COUNT_STARTS_AT.
 */
export function countLandedLpAdd(a: LpAddCount, now: number = Date.now()): void {
  if (!(now >= LP_ADD_COUNT_STARTS_AT_MS)) return;
  try {
    track(SOLANA_LP_ADD_EVENT, { token: coinLabel(a.token), pairing: coinLabel(a.pairing), mode: a.mode });
  } catch {
    /* nothing counted */
  }
}

// A swap whose answer is not known when its page stops waiting (the wallet's note holds it)
// is counted when a later check, in this page load or after a reload of this tab, reads it
// landed (curve/usePendingTrades.ts). Kept by signature from the moment it is sent, here and
// in this tab's sessionStorage (only with analytics consent); counted once, then dropped.
const KEPT_KEY = 'analytics:kept-swaps';
/** A transaction lands inside its blockhash window (about a minute); a note holds ten. */
export const KEPT_SWAP_MS = 15 * 60_000;
const MAX_KEPT = 64;
type KeptSwap = { at: number; c: { route: SwapRoute; pay: Coin; buy: Coin; paid: string | null; got: string | null } };
const keptHere = new Map<string, KeptSwap>();

const str = (v: Amount): string | null => (typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v : null);

function readKept(): Record<string, KeptSwap> {
  try {
    const raw = sessionStorage.getItem(KEPT_KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, KeptSwap>) : {};
  } catch {
    return {};
  }
}

function writeKept(all: Record<string, KeptSwap>, now: number): void {
  try {
    const live = Object.entries(all)
      .filter(([, k]) => k && typeof k.at === 'number' && now - k.at <= KEPT_SWAP_MS)
      .sort((x, y) => y[1].at - x[1].at)
      .slice(0, MAX_KEPT);
    if (live.length === 0) sessionStorage.removeItem(KEPT_KEY);
    else sessionStorage.setItem(KEPT_KEY, JSON.stringify(Object.fromEntries(live)));
  } catch {
    /* storage blocked: this page load's own copy still counts it */
  }
}

/** Keep a sent swap's count under its signature until the chain answers. Never throws. */
export function keepSwapCount(signature: string, c: SwapCount, now: number = Date.now()): void {
  try {
    const k: KeptSwap = { at: now, c: { route: c.route, pay: c.pay, buy: c.buy, paid: str(c.paid), got: str(c.got) } };
    keptHere.set(signature, k);
    if (hasConsent()) writeKept({ ...readKept(), [signature]: k }, now);
  } catch {
    /* nothing kept */
  }
}

/** Forget a kept swap: refused, expired, or never sent. */
export function dropKeptSwap(signature: string, now: number = Date.now()): void {
  keptHere.delete(signature);
  const all = readKept();
  if (signature in all) {
    delete all[signature];
    writeKept(all, now);
  }
}

/** The chain says this swap landed: counted once if this tab kept it (true), else nothing. Never throws. */
export function countKeptSwap(signature: string, now: number = Date.now()): boolean {
  try {
    const k = keptHere.get(signature) ?? readKept()[signature];
    dropKeptSwap(signature, now);
    if (!k || now - k.at > KEPT_SWAP_MS) return false;
    countLandedSwap({ ...k.c });
    return true;
  } catch {
    return false;
  }
}

/** A wallet send's answer: landed is counted once, unknown stays kept, anything else is forgotten. */
export function settleSwapCount(signature: string, outcome: string): void {
  if (outcome === 'confirmed') countKeptSwap(signature);
  else if (outcome !== 'unknown') dropKeptSwap(signature);
}

/** Tests only. */
export function resetKeptSwaps(): void {
  keptHere.clear();
  try {
    sessionStorage.removeItem(KEPT_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Write layer (submit.ts): the moment a transaction's signature is known, its swap is kept. Never throws. */
export function keepPreparedCount(signature: string, p: Pick<PreparedTx, 'summary'>, hint?: SwapCountHint): void {
  try {
    const c = countOfPrepared(p, hint);
    if (c) keepSwapCount(signature, c);
  } catch {
    /* a summary that could not be read: nothing kept */
  }
}

/** Write layer (submit.ts): the send's answer. A landed swap or range opening is counted; a refused one forgotten. Never throws. */
export function settlePreparedCount(
  o: { status: string; signature?: string | null },
  p: Pick<PreparedTx, 'summary'>,
  hint?: SwapCountHint,
): void {
  try {
    const sig = o.signature ?? null;
    if (o.status === 'confirmed') {
      const add = lpAddOfPrepared(p, hint);
      if (add) countLandedLpAdd(add);
      else if (sig) countKeptSwap(sig);
    } else if (sig && o.status !== 'unknown') {
      dropKeptSwap(sig);
    }
  } catch {
    /* nothing counted */
  }
}
