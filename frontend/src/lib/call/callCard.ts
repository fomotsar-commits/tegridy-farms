import { CALL_WORDS, HEAT_WORDS } from '../arrival';
import { printedTier, tierAbove, type HeatReading } from '../heat/heatOracle';
import { claimedTicker, ownTickerOf } from '../solana/lp/identity';
import { shortAddress } from '../solana/lp/format';
import { callRateBps } from './callMoney';
import type { CallAnswers, CallBuy } from './callRead';

/**
 * THE CALL's card, as words (the island's page, v3 of answer forty-one): who called what, how long ago,
 * whether they still hold, their heat, the price since, the answers, and what the buyer pays. A stranger
 * sees the call; the caller sees their own. Everything here is a read, said as read; a read still on its
 * way is "…", and one that failed says so. Pure: the page draws it.
 */

const DAY_S = 86_400;
const days = (from: number, to: number) => Math.max(0, Math.floor((to - from) / DAY_S));

export interface CallCardIn {
  buy: CallBuy;
  /** The coin as the card names it (callCoinName). */
  coin: string;
  /** The caller as the card names them (callerName). */
  who: string;
  /** The connected wallet, or null. */
  viewer: string | null;
  /** Unix seconds. */
  now: number;
  /** The caller's heat: null while it is read, 'unread' when it could not be. */
  heat: HeatReading | null | 'unread';
  /** The caller's balance of the coin now: undefined while it is read, null when it could not be. */
  balance: bigint | null | undefined;
  /** When the caller's coin account last moved, for a caller who holds none. */
  soldAt: number | null;
  /** The buys through the call: undefined while read, null when they could not be. */
  answers: CallAnswers | null | undefined;
  /** Jupiter's quote now for the amount on the card: what it pays, and what it would get. Null when there is none. */
  priceNow: { total: bigint; out: bigint } | null;
  /** This route takes no venue fee (Jupiter's 6014, learned on a press): nobody is paid on it. */
  noFee?: boolean;
}

export interface CallCardRow {
  label: string;
  /** Null: the page draws the value itself (the amount's presses). */
  value: string | null;
  small?: string;
}

export interface CallCardOut {
  own: boolean;
  /** The caller sold: the card goes cold, for good. */
  cold: boolean;
  title: string;
  under: string;
  rows: CallCardRow[];
  hold: string;
  hintTail: string;
  ownHint: { lead: string; strong: string; tail: string } | null;
}

/** The caller: their X handle from their own reading, else their address's head and tail. */
export function callerName(caller: string, reading: HeatReading | null): string {
  return reading && reading.address === caller && reading.xHandle ? `@${reading.xHandle}` : shortAddress(caller);
}

/** Why the hold waits, on the button: the price on its way (undefined), none just now (null); null when it can buy. */
export function callHoldWait(shown: object | null | undefined): string | null {
  return shown === undefined ? CALL_WORDS.readingPrice : shown === null ? CALL_WORDS.noPrice : null;
}

/** The coin as the buy needs it: Jupiter's row when its search knows the coin, else the buy's own decimals and the address. */
export function callToken<T extends { mint: string; symbol: string; name: string; decimals: number }>(mint: string, resolved: T | null, decimals: number): T | { mint: string; symbol: string; name: string; decimals: number } {
  if (resolved) return resolved;
  const named = claimedTicker(mint, null) ?? shortAddress(mint);
  return { mint, symbol: named, name: named, decimals };
}

/** The coin: a ticker of its own after a "$", a copy as the venue names it ("fake SOY"), else its address's head and tail. */
export function callCoinName(mint: string, symbol: string | null): string {
  const own = ownTickerOf(mint, symbol);
  if (own) return `$${own.replace(/^\$/, '')}`;
  return claimedTicker(mint, symbol) ?? shortAddress(mint);
}

function heatLine(h: HeatReading, now: number): string {
  if (h.isCold) return HEAT_WORDS.ladderCold;
  const word = printedTier(h.tier) ?? `${h.degrees.toFixed(1)}°`;
  return h.heldSinceUnix === null ? word : CALL_WORDS.heatLine(word, days(h.heldSinceUnix, now));
}

/** The price since the call: what the call paid a unit against what Jupiter asks a unit now, both with the fee in. */
function since(buy: CallBuy, now: { total: bigint; out: bigint } | null): string | null {
  if (!now || buy.paid === null || buy.bought <= 0n || now.out <= 0n) return null;
  const then = Number(buy.paid) / Number(buy.bought);
  const pct = Math.round(((Number(now.total) / Number(now.out)) / then - 1) * 100);
  if (!Number.isFinite(pct)) return null;
  return pct > 0 ? `+${pct}%` : pct < 0 ? `−${-pct}%` : '0%';
}

const sol4 = (lamports: bigint, more: boolean) => `${(Number(lamports) / 1e9).toFixed(4)}${more ? '+' : ''} SOL`;

export function callCard(i: CallCardIn): CallCardOut {
  const own = i.viewer !== null && i.viewer === i.buy.caller;
  const read = i.heat !== null && i.heat !== 'unread' ? i.heat : null;
  const rate = callRateBps(read ? read.tier : null);
  const holding = typeof i.balance === 'bigint' ? i.balance > 0n : null;
  const cold = holding === false;
  const soldDays = i.soldAt !== null && i.buy.at !== null ? days(i.buy.at, i.soldAt) : null;
  const age = i.buy.at === null ? null : CALL_WORDS.ago(days(i.buy.at, i.now));
  const state = holding === null ? null : holding ? CALL_WORDS.holding : own ? CALL_WORDS.youSold(soldDays) : CALL_WORDS.sold(soldDays);
  const under = [age, state].filter((x): x is string => x !== null).join(' · ');
  const answered: CallCardRow = {
    label: CALL_WORDS.answered,
    value: i.answers === undefined ? '…' : i.answers === null ? CALL_WORDS.unreadRow : CALL_WORDS.answeredLine(i.answers.bought, i.answers.more, i.answers.holding),
  };

  if (own) {
    const paid = i.answers ? sol4(i.answers.paid, i.answers.more) : i.answers === undefined ? '…' : CALL_WORDS.unreadRow;
    const tier = read ? printedTier(read.tier) : null;
    const next = read ? tierAbove(read.tier) : null;
    const rows: CallCardRow[] = cold
      ? [
          answered,
          { label: CALL_WORDS.paidToYou, value: paid, small: CALL_WORDS.paidStopped },
          { label: CALL_WORDS.yourCut, value: CALL_WORDS.cutNone },
          { label: CALL_WORDS.onRecord, value: CALL_WORDS.forGood },
        ]
      : [
          answered,
          { label: CALL_WORDS.paidToYou, value: paid, small: CALL_WORDS.paidFrom },
          { label: CALL_WORDS.yourCut, value: i.heat === null ? '…' : i.heat === 'unread' ? CALL_WORDS.unreadRow : CALL_WORDS.cutAs(rate, tier) },
          ...(next && next !== 'Drifter'
            ? [{ label: CALL_WORDS.next, value: CALL_WORDS.cutAs(callRateBps(next), next), ...(read?.daysToNextTier != null ? { small: CALL_WORDS.nextIn(read.daysToNextTier) } : {}) }]
            : []),
        ];
    return { own, cold, title: CALL_WORDS.titleOwn(i.coin), under, rows, hold: CALL_WORDS.hold, hintTail: '', ownHint: cold ? CALL_WORDS.ownHintSold : CALL_WORDS.ownHint };
  }

  const change = since(i.buy, i.priceNow);
  const rows: CallCardRow[] = [
    { label: CALL_WORDS.heat, value: i.heat === null ? '…' : i.heat === 'unread' ? CALL_WORDS.unreadRow : heatLine(i.heat, i.now) },
    ...(change === null ? [] : [{ label: CALL_WORDS.since, value: change }]),
    answered,
    { label: CALL_WORDS.youPay, value: null, small: cold ? CALL_WORDS.youPaySold : i.noFee ? CALL_WORDS.youPayNoFee : i.heat === null ? CALL_WORDS.youPayWaiting : CALL_WORDS.youPayCut(rate) },
  ];
  return {
    own,
    cold,
    title: CALL_WORDS.title(i.who, i.coin),
    under,
    rows,
    hold: cold ? CALL_WORDS.holdSold : CALL_WORDS.hold,
    hintTail: cold ? '' : CALL_WORDS.hintTail,
    ownHint: null,
  };
}
