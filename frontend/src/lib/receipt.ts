import { useSyncExternalStore } from 'react';
import { RECEIPT_WORDS } from './arrival';
import { markLanded } from './landed';
import type { HeatReading } from './heat/heatOracle';
import type { CallCutWhy } from './call/callMoney';

/**
 * The receipt card (island answer twenty-five, screen 3, build 6): every swap and every add
 * on Solana ends on one card that says what was done, what the fee was and where it went,
 * and what it did to the wallet's clock. The card is raised the moment the chain confirms;
 * its figures are then read from the confirmed transaction itself (lib/solana/receiptRead.ts),
 * never typed: until they are read the card says so. In memory only; the last one raised is
 * kept for Bayla's Receipt. Entry-chunk code: no Solana import here.
 */
export type ReceiptFee =
  | { kind: 'reading' }
  /**
   * A swap in the venue's own pool: its trade fee and that fee's split, from the swap's own event.
   * `site` only on a split (our pool and Jupiter in one transaction): what the venue's fee account
   * received from Jupiter's part, null when nothing.
   */
  | { kind: 'pool'; unit: string; fee: string; lps: string; venue: string; creator: string | null; site?: string | null }
  /** A swap through Jupiter: what the venue's fee account received in this transaction; null when nothing. */
  | { kind: 'site'; venue: string | null }
  /** An add of both coins pays the pool no fee: the network's cost instead. */
  | { kind: 'add'; network: string }
  | { kind: 'unread' };

export type ClockLine = 'day1' | 'double' | 'kept';

/** A buy through a call (THE CALL, the island's answer forty §2): whose call, and what the caller was paid. */
export interface ReceiptCall {
  /** The caller as the card names them: their X handle, else their short address. */
  who: string;
  /** Why the cut is what it is: 'paid', or why nobody was (lib/call/callMoney.ts). */
  why: CallCutWhy;
  /** Read from the transaction: the fee in all and the caller's part of it, in SOL as the card writes them. Null until read, and when nothing reached the caller. */
  paid: { fee: string; cut: string } | null;
}

export interface Receipt {
  signature: string;
  explorerUrl: string;
  wallet: string;
  action: 'bought' | 'sold' | 'added';
  /** The coin the card is about, as the venue names it. */
  coin: { symbol: string; mint: string };
  /**
   * The coin has a room on the island (lib/bungalows.ts), so the island counts its holders and its clock:
   * a buy's or a sale's card says the shore's line ("You're on $COIN's shore...", or that the light cools).
   * Any other coin's card plays the same moment and says no such line, because nothing on that shore is
   * read (island answer thirty-four).
   */
  island: boolean;
  /** On an add, the pool's pairing coin by its ticker: SOL, USDC or an island coin (`QUOTE_COINS`). */
  pairing?: string;
  /** On an add, the pool's address: the island draws the add's picture of this pool's floor (lib/momentShare.ts addClip). */
  pool?: string;
  /**
   * On an add: `coin.symbol` is no ticker of the coin's own, because none was read ("tokens") or it copies
   * a well-known coin ("fake USDC": lib/solana/lp/identity.ts `ownTicker`). The floor line and the post
   * then name no coin (island answer thirty-four). On a buy (the moment for every coin, 11-19): the swap's
   * ticker is no ticker of the coin's own (identity.ts `ownTickerOf`), so its moment is never posted under it.
   */
  unnamed?: boolean;
  /** The action's words, from what the transaction moved; null until read. */
  title: string | null;
  under: string | null;
  fee: ReceiptFee;
  clock: ClockLine | null;
  /** The coin's holders as the island counts them (its room_holders on this wallet's reading), for the
   *  shore's lights (island answer thirty); null when not read. */
  holders: number | null;
  /**
   * How many other wallets hold a share of this pool, read after an add (lib/solana/lp/holders.ts,
   * the adder's own share left out): that many LP bricks on the add's floor (island answer
   * thirty-two). Null until read, when the read fails, and for a swap.
   */
  lps: number | null;
  /**
   * On an add: what went into the pool, as read from its transaction (the deposit event), in each coin's base units.
   * Absent until read, and when it could not be read. The add's GIF says it (lib/momentAmounts.ts).
   */
  deposit?: { quote: bigint; quoteDecimals: number; token: bigint; tokenDecimals: number };
  /** A buy through a call: its card says whose, and the caller's cut (lib/arrival.ts CALL_WORDS). */
  call?: ReceiptCall;
}

let current: Receipt | null = null;
let open = false;
// One card per signature in this tab (this page load): whichever path hears a trade land first
// raises it (the form that sent it, the kept receipts' check of any form on the page: the page,
// the home card and the quick card each mount one), and a later raise of it is refused, so a
// card the visitor closed is never opened again by another. The last RAISED_KEPT are known.
const raised = new Set<string>();
const RAISED_KEPT = 64;
// The signatures whose figures are being read now: one read of a card at a time.
const reading = new Set<string>();
let snapshot: { receipt: Receipt | null; open: boolean } = { receipt: null, open: false };
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = { receipt: current, open };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The chain confirmed it: the card rises, and Bayla's line says Done for a minute. False, and
 * nothing changes, when this signature's card rose in this tab already.
 */
export function raiseReceipt(r: Receipt): boolean {
  if (raised.has(r.signature)) return false;
  raised.add(r.signature);
  if (raised.size > RAISED_KEPT) raised.delete(raised.values().next().value as string);
  current = r;
  open = true;
  markLanded(r.action === 'added' ? 'add' : 'trade');
  emit();
  return true;
}

/** A read of this signature's figures begins: false when one is under way in this tab already. */
export function beginReceiptRead(signature: string): boolean {
  if (reading.has(signature)) return false;
  reading.add(signature);
  return true;
}

export function endReceiptRead(signature: string): void {
  reading.delete(signature);
}

/** What the transaction was read to have done, for the receipt it belongs to (a later receipt is not touched). */
export function settleReceipt(signature: string, patch: Partial<Pick<Receipt, 'title' | 'under' | 'fee' | 'lps' | 'deposit' | 'call'>>): void {
  if (!current || current.signature !== signature) return;
  current = { ...current, ...patch };
  emit();
}

export function closeReceipt(): void {
  if (!open) return;
  open = false;
  emit();
}

/** Bayla's Receipt: the last card again. False when there is none to show. */
export function reopenReceipt(): boolean {
  if (!current) return false;
  open = true;
  emit();
  return true;
}

/** The card raised last, open or not. */
export function lastReceipt(): Receipt | null {
  return current;
}

export function useReceipt(): { receipt: Receipt | null; open: boolean } {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** Tests only: the tab's receipts as a reload leaves them, none. */
export function clearReceipt(): void {
  current = null;
  open = false;
  raised.clear();
  reading.clear();
  emit();
}

/**
 * The clock line, one of three (answer twenty-four, build 6): an add counts double from
 * tomorrow; a sell cools and never resets, so the clock kept counting (the card says nothing
 * of the cooling); a buy starts day 1 tonight unless this wallet's reading already holds the
 * coin. A buy with no reading of this wallet says nothing: a fact not read is left out.
 */
export function clockFor(action: Receipt['action'], coinMint: string, wallet: string, reading: HeatReading | null, island: boolean): ClockLine | null {
  if (!island) return null;
  if (action === 'added') return 'double';
  if (action === 'sold') return 'kept';
  if (!reading || reading.address.toLowerCase() !== wallet.toLowerCase()) return null;
  return reading.breakdown.some((row) => row.tokenAddress === coinMint) ? 'kept' : 'day1';
}

/**
 * The shore's lights (island answer thirty, §2): the coin's room_holders on this wallet's reading,
 * as heatOracle parses it. Null when the reading is another wallet's, when it has no row for the
 * coin (a first buy has none yet), or when the row carries no count: the shore then draws its own.
 */
export function holdersFor(coinMint: string, wallet: string, reading: HeatReading | null): number | null {
  if (!reading || reading.address.toLowerCase() !== wallet.toLowerCase()) return null;
  return reading.breakdown.find((row) => row.tokenAddress === coinMint)?.roomHolders ?? null;
}

export function clockText(line: ClockLine, coin: string): string {
  return line === 'day1' ? RECEIPT_WORDS.dayOne(coin) : line === 'double' ? RECEIPT_WORDS.double : RECEIPT_WORDS.kept(coin);
}
