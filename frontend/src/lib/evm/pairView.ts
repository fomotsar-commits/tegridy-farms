import { formatUnits } from 'viem';
import type { VenuePair, VenuePairToken } from '../../hooks/useVenuePairs';
import { DEFAULT_TOKENS, defaultTokensFor, tokenArt, type TokenInfo } from '../tokenList';
import { shortenAddress } from '../formatting';
import { venueCutOf, type VenueCut } from './venueCut';

// One of the venue's EVM pools as its row, its position and the form name it. Pure: a pair as read in, words out.

const ETH = DEFAULT_TOKENS.find((t) => t.symbol === 'ETH')!;
/** The listed dollar coins: a pool with one is counted at $1 a coin when it has no ETH side. */
const DOLLAR_COINS = ['USDC', 'USDT', 'USDG', 'DAI'];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface PairSide {
  /** Its ticker: the list's, or the one it gives itself ("fake USDC" when that copies a listed coin's). */
  readonly label: string;
  readonly address: string | null;
  readonly logo: string;
  /** The reserve as a number of coins, for a price or a dollar figure. Null: not read. */
  readonly amount: number | null;
  /** Null: the form cannot open on this token. */
  readonly form: TokenInfo | null;
  /** On this network's own list (or ETH): its ticker is the site's word for it. */
  readonly listed: boolean;
  /** Over 18 decimals, which the form refuses (as its token picker does). */
  readonly unsupported: boolean;
  readonly native: boolean;
}

export interface PairView {
  readonly pair: VenuePair;
  /** "BRB / ETH": ETH second. */
  readonly label: string;
  readonly base: PairSide;
  readonly quote: PairSide;
  /** What the form opens on: ETH as its first coin. Null: it cannot open on this pair. */
  readonly form: { readonly a: TokenInfo; readonly b: TokenInfo } | null;
  readonly cut: VenueCut;
}

/**
 * One token as the row and the form name it. The pair holds WETH, which the form deposits as ETH.
 * Any ticker off the list is the token's own word: one that copies a listed coin's reads "fake", and
 * one that is not plain ASCII (a look-alike letter) is shown by its address.
 */
function sideOf(chainId: number, weth: string, t: VenuePairToken | null, reserve: bigint | null): PairSide {
  if (!t) return { label: 'not read', address: null, logo: '', amount: null, form: null, listed: false, unsupported: false, native: false };
  const native = same(t.address, weth);
  const list = defaultTokensFor(chainId);
  const listed = native ? ETH : list.find((l) => same(l.address, t.address));
  const raw = t.symbol?.trim() ?? '';
  const plain = /^[\x20-\x7E]{1,32}$/.test(raw);
  const copies = [ETH, ...list].some((l) => same(l.symbol, raw));
  const label = listed?.symbol ?? (plain ? `${copies ? 'fake ' : ''}${raw.slice(0, 12)}` : shortenAddress(t.address));
  const read = reserve !== null && t.decimals !== null;
  const unsupported = !listed && t.decimals !== null && t.decimals > 18;
  return {
    label,
    address: t.address,
    logo: tokenArt(listed ?? { address: t.address }, chainId),
    amount: read ? Number(formatUnits(reserve, t.decimals)) : null,
    form: listed ?? (t.decimals === null || unsupported ? null : { address: t.address, symbol: label, name: label, decimals: t.decimals, logoURI: tokenArt({ address: t.address }, chainId) }),
    listed: listed !== undefined,
    unsupported,
    native,
  };
}

export function pairViewOf(chainId: number, weth: string, pair: VenuePair): PairView {
  const s0 = sideOf(chainId, weth, pair.token0, pair.reserve0);
  const s1 = sideOf(chainId, weth, pair.token1, pair.reserve1);
  const [base, quote] = s0.native ? [s1, s0] : [s0, s1];
  // The form keeps ETH as its first coin, which the row names second.
  const [a, b] = quote.native ? [quote.form, base.form] : [base.form, quote.form];
  return {
    pair,
    label: pair.address ? `${base.label} / ${quote.label}` : `Pool ${pair.index + 1}`,
    base,
    quote,
    form: pair.address && a && b ? { a, b } : null,
    cut: venueCutOf(pair.kLast),
  };
}

/**
 * What a pool holds in dollars: both sides are worth the same in a pool like this one, so it is twice its ETH side
 * at Chainlink's ETH price, or twice its dollar coin's. Null when neither can be read: never $0 for unread.
 */
export function pairWorthUsd(view: PairView, ethUsd: number): number | null {
  const eth = [view.base, view.quote].find((s) => s.native);
  if (eth) return eth.amount !== null && ethUsd > 0 ? eth.amount * 2 * ethUsd : null;
  const dollar = [view.base, view.quote].find((s) => s.listed && DOLLAR_COINS.includes(s.label));
  return dollar && dollar.amount !== null ? dollar.amount * 2 : null;
}

/** "1 ETH = 2,045,000 BRB", from the pool's own reserves. Null: a side is empty or not read. */
export function pairPriceText(view: PairView): string | null {
  const { base, quote } = view;
  if (!base.amount || !quote.amount) return null;
  return `1 ${quote.label} = ${plainNumber(base.amount / quote.amount)} ${base.label}`;
}

/** Four figures that matter, never scientific: 2,045,000 · 12.35 · 0.00004217. Nothing is "0", and a dash is not a number. */
export function plainNumber(v: number): string {
  if (!Number.isFinite(v) || v < 0) return '–';
  if (v === 0) return '0';
  return v >= 1000
    ? v.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : v.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 20 });
}

/** Dollars: whole from $1,000, cents below, "<$0.01" under a cent. */
export function dollars(v: number): string {
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return v >= 0.01 ? `$${v.toFixed(2)}` : '<$0.01';
}

/** The most money in first; a pool whose dollars were not read after every one that was, in the order read. */
export function byWorthUsd<T extends { readonly worth: number | null }>(rows: readonly T[]): T[] {
  return rows.map((r, i) => ({ r, i })).sort((x, y) => (y.r.worth ?? -1) - (x.r.worth ?? -1) || x.i - y.i).map(({ r }) => r);
}
