// What a swap in our own pool (or a split) ends on: its receipt, read by the trade as pressed
// (the coins, what was sent, the pool and its fee settings). That lives in the page's memory,
// so a reload after the wallet signed and before the chain answered found the trade again by
// its pending note but had nothing to read the receipt by: the hold ended on a fresh quote
// and no receipt. Kept here under the signature from the moment it is sent, the reload ends
// on the receipt too.
//
// sessionStorage: this tab only. A reload keeps it; another tab, which follows the same
// wallet's notes, never raises a receipt for a trade this tab sent. The page asks the chain
// about each kept one by its own signature (keptReceipts), not through its note: the note's
// recheck, or another tab, may clear the note before this tab heard the answer. Kept until its
// transaction is read (a reload during the read reads it again), MAX_READS reads at most.
import { PENDING_TRADE_TTL_MS } from '../solana/curve/pendingTrade';
import type { FeeRoute } from '../../lib/solana/receiptRead';

type Coin = { mint: string; symbol: string; decimals: number };

/** What raiseSwapReceipt reads a swap's receipt by. */
export type ReceiptAsk = { wallet: string; done: 'Bought' | 'Sold'; pay: Coin; buy: Coin; sent: bigint; route: FeeRoute };

const KEY = 'swap:receipt-asks';
/** As many as a wallet's notes may stand (MAX_NOTES): more is never needed. */
const MAX_ASKS = 64;
/** Reads of a landed swap's transaction that found nothing, after which its reading goes. */
const MAX_READS = 3;

type Kept = { at: number; ask: ReceiptAsk; lastValidBlockHeight?: number | null; reads?: number };

// Tab scope (this page load): the swaps a form in this tab sent and still waits on. That form
// ends each on its own; every other form in the tab (the page, the home card, the quick card
// each mount one) leaves it be. The form ends its own when its wait ends or it goes.
const waitedOn = new Set<string>();

export function markSwapWaitedOn(signature: string): void {
  waitedOn.add(signature);
}

export function endSwapWaitedOn(signature: string): void {
  waitedOn.delete(signature);
}

export function swapWaitedOnHere(signature: string): boolean {
  return waitedOn.has(signature);
}

// bigint is written as { $n: "123" }, and read back as one.
const toJson = (_k: string, v: unknown): unknown => (typeof v === 'bigint' ? { $n: v.toString() } : v);
const fromJson = (_k: string, v: unknown): unknown =>
  v !== null && typeof v === 'object' && Object.keys(v).length === 1 && typeof (v as { $n?: unknown }).$n === 'string' && /^-?\d+$/.test((v as { $n: string }).$n)
    ? BigInt((v as { $n: string }).$n)
    : v;

function readAll(now: number): Record<string, Kept> {
  try {
    const raw = sessionStorage.getItem(KEY);
    const all: unknown = raw ? JSON.parse(raw, fromJson) : {};
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
    const live: Record<string, Kept> = {};
    for (const [sig, k] of Object.entries(all as Record<string, Kept>)) {
      // A note lives ten minutes; what its receipt is read by lives as long.
      if (k && typeof k.at === 'number' && now - k.at <= PENDING_TRADE_TTL_MS && k.ask && typeof k.ask.sent === 'bigint') live[sig] = k;
    }
    return live;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Kept>): void {
  try {
    const newest = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_ASKS);
    if (newest.length === 0) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest), toJson));
  } catch {
    // Storage refused: a reload then ends without the receipt, as it did before.
  }
}

/**
 * Keep what this signature's receipt is read by, until the chain answers for it.
 * `lastValidBlockHeight`: the height past which it can no longer land, when known.
 */
export function keepReceiptAsk(signature: string, ask: ReceiptAsk, now: number = Date.now(), lastValidBlockHeight: number | null = null): void {
  writeAll({ ...readAll(now), [signature]: { at: now, ask, lastValidBlockHeight } });
}

/** The signatures a receipt is kept for, each with the height past which it can no longer land. */
export function keptReceipts(now: number = Date.now()): Array<{ signature: string; lastValidBlockHeight: number | null }> {
  return Object.entries(readAll(now)).map(([signature, k]) => ({
    signature,
    lastValidBlockHeight: typeof k.lastValidBlockHeight === 'number' && Number.isSafeInteger(k.lastValidBlockHeight) ? k.lastValidBlockHeight : null,
  }));
}

/** What this signature's receipt is read by, left kept. */
export function keptReceiptAsk(signature: string, now: number = Date.now()): ReceiptAsk | null {
  return readAll(now)[signature]?.ask ?? null;
}

/**
 * A read of this signature's transaction ended. Read: its reading goes. Not read: it stays, to
 * be read again, unless that was its MAX_READS-th read.
 */
export function receiptReadEnded(signature: string, read: boolean, now: number = Date.now()): void {
  const all = readAll(now);
  const kept = all[signature];
  if (!kept) return;
  const reads = (typeof kept.reads === 'number' ? kept.reads : 0) + 1;
  if (read || reads >= MAX_READS) delete all[signature];
  else all[signature] = { ...kept, reads };
  writeAll(all);
}

/** What this signature's receipt is read by, taken: it is not read again. */
export function takeReceiptAsk(signature: string, now: number = Date.now()): ReceiptAsk | null {
  const all = readAll(now);
  const kept = all[signature];
  if (!kept) return null;
  delete all[signature];
  writeAll(all);
  return kept.ask;
}
