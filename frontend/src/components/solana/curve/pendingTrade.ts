// Notes of sent, unconfirmed transactions, so a reload does not hand back a form that can pay twice.
// Trades (a scope per launch mint), liquidity (one for every pool) and the swap page (one per wallet
// that signed, a lost Jupiter answer included). Launch creation has its own (pendingLaunch.ts).
// A tab's scope is one list in sessionStorage. A swap scope is in localStorage, shared by every tab:
// an entry per note, so no write drops another's, and the list too, for a tab on an earlier build.
// Storage can be empty, blocked or throw: the chain is the truth.

import { PublicKey } from '@solana/web3.js';
import type { NoteBlockhash } from '../../../lib/solana/blockhashWindow';
import { isLpKind } from '../../../lib/launcher/solana/write/lpKinds';
import type { TxKind } from './ports';

/**
 * Where a launch's notes live. Byte-identical to the key every earlier build wrote,
 * so a note written just before a deploy is still found after it.
 */
export const curveTradeScope = (mint: string): string => 'curve-launch:pending-trade:' + mint;
/** Where every liquidity note lives, whatever its pool. */
export const LP_PENDING_SCOPE = 'lp:pending';
/** Where every range-position note lives. A note holds every range form until the chain answers for it. */
export const RANGE_PENDING_SCOPE = 'range:pending';
/** The prefix of the swap page's per-wallet scopes. A note an older build kept under this bare key (one tab's) is not read. */
export const SWAP_PENDING_SCOPE = 'swap:pending';
/** Where the swap page keeps the notes of one wallet: every swap it signed here, either route, any pair. */
export const swapPendingScope = (wallet: string): string => `${SWAP_PENDING_SCOPE}:${wallet}`;
/** A scope every tab of this site reads (localStorage): a swap sent in one tab holds Buy in the others. */
export const isSharedScope = (scope: string): boolean => scope.startsWith(`${SWAP_PENDING_SCOPE}:`);

/**
 * Past this, a note is ignored. A transaction can only land inside its blockhash
 * window (about 40 s on mainnet now), so one sent this long ago can no longer land.
 */
export const PENDING_TRADE_TTL_MS = 10 * 60_000;
/**
 * A wallet answer lost before a signature came back (the swap page's Jupiter route): the
 * swap may be out, and nothing can look it up, so its note ends sooner. Past any blockhash
 * window it was built with (about 60 to 90 s), and only on the blockhash before that.
 */
export const LOST_ANSWER_TTL_MS = 2 * 60_000;
/**
 * Kept in a list; past this the oldest are dropped, reopening the form one held. The liquidity
 * scope holds every pool, so this outlasts a note per pool and direction for the most positions
 * a wallet shows (2 × MAX_POSITIONS = 40). A shared scope's note keeps its entry past it.
 */
export const MAX_NOTES = 64;

/** `jupiter-swap`: the swap page's trade through Jupiter, sent by the wallet itself. */
export type TradeKind = Exclude<TxKind, 'create'> | 'jupiter-swap';
/** Every kind a note may carry. A Record, so a new kind of transaction is a compile error here until it is listed. */
const KNOWN: Record<TradeKind, true> = {
  buy: true,
  sell: true,
  migrate: true,
  'pool-buy': true,
  'pool-sell': true,
  'venue-swap': true,
  'split-swap': true,
  'jupiter-swap': true,
  'lp-deposit': true,
  'lp-withdraw': true,
  'lp-create': true,
  'lp-restart': true,
  'range-open': true,
  'range-remove': true,
  'range-close': true,
  'range-create': true,
  'range-swap': true,
};
const TRADE_KINDS: ReadonlySet<string> = new Set(Object.keys(KNOWN));

export interface PendingTrade {
  kind: TradeKind;
  /** Null only for a wallet answer lost before a signature came back ('jupiter-swap' alone). */
  signature: string | null;
  /** The blockhash window of the sent transaction, so a later check can say "expired". */
  lastValidBlockHeight: number | null;
  sentAt: number;
  /**
   * Liquidity only: the pool it was sent to. `null` for every other kind, and for a
   * liquidity note whose pool could not be read back, which then holds EVERY pool.
   */
  pool: string | null;
  /** The swap page's Jupiter route: its blockhash, seen valid, so a later check can prove it can no longer land. */
  blockhash?: NoteBlockhash | null;
}

/** A note's name: its signature, or for a lost answer the moment it was written. */
export const noteKey = (n: Pick<PendingTrade, 'signature' | 'sentAt'>): string => n.signature ?? `lost:${n.sentAt}`;
/** How long a note can hold: a lost answer's is shorter. */
export const noteTtl = (n: Pick<PendingTrade, 'signature'>): number => (n.signature === null ? LOST_ANSWER_TTL_MS : PENDING_TRADE_TTL_MS);

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * The storage key for a scope. A bare mint address is that launch's scope, as every
 * function here took before scopes existed, so a mint and `curveTradeScope(mint)` name
 * the same notes, and a bare mint never reads a key that nothing writes.
 */
export const pendingStorageKey = (scope: string): string => (BASE58.test(scope) ? curveTradeScope(scope) : scope);
/** Read inside a try: the accessor itself can throw (blocked site data). */
const storeOf = (scope: string): Storage => (isSharedScope(scope) ? localStorage : sessionStorage);

/** A pool address as stored, or null when it is not one. */
function poolOf(v: unknown): string | null {
  if (typeof v !== 'string' || !BASE58.test(v)) return null;
  try {
    return new PublicKey(v).toBase58() === v ? v : null;
  } catch {
    return null;
  }
}

function blockhashOf(v: unknown): NoteBlockhash | null {
  if (!v || typeof v !== 'object') return null;
  const { hash, validAt } = v as { hash?: unknown; validAt?: unknown };
  return typeof hash === 'string' && BASE58.test(hash) && typeof validAt === 'number' && Number.isSafeInteger(validAt) && validAt > 0
    ? { hash, validAt }
    : null;
}

function parse(raw: unknown, now: number): PendingTrade | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Partial<Record<keyof PendingTrade, unknown>>;
  if (typeof v.kind !== 'string' || !TRADE_KINDS.has(v.kind)) return null;
  const lost = v.signature === null && v.kind === 'jupiter-swap';
  if (!lost && (typeof v.signature !== 'string' || !SIGNATURE.test(v.signature))) return null;
  const signature = lost ? null : (v.signature as string);
  if (typeof v.sentAt !== 'number' || now - v.sentAt > noteTtl({ signature }) || v.sentAt > now + 60_000) return null;
  const lvbh =
    typeof v.lastValidBlockHeight === 'number' && Number.isSafeInteger(v.lastValidBlockHeight) && v.lastValidBlockHeight > 0
      ? v.lastValidBlockHeight
      : null;
  const kind = v.kind as TradeKind;
  return { kind, signature, lastValidBlockHeight: lvbh, sentAt: v.sentAt, pool: isLpKind(kind) ? poolOf(v.pool) : null, blockhash: blockhashOf(v.blockhash) };
}

/** A shared scope's note has an entry of its own, `<scope>:<noteKey>`. */
const entryKey = (key: string, name: string): string => `${key}:${name}`;
const entryKeys = (store: Storage, key: string): string[] => Object.keys(store).filter((k) => k.startsWith(`${key}:`));

/** When a shared scope's note was let go: beside the scope's keys, not among them. */
const releasedKey = (key: string, name: string): string => `released:${key}:${name}`;
/** Let go at or after it was sent: whatever copy is left came from a late write. A later send is not. */
const wasReleased = (store: Storage, key: string, n: PendingTrade): boolean => Number(store.getItem(releasedKey(key, noteKey(n)))) >= n.sentAt;

/** Whether a storage event names a note of this scope; a null key means all of storage was cleared. */
export function isNoteStorageKey(scope: string, storageKey: string | null): boolean {
  const key = pendingStorageKey(scope);
  return storageKey === null || storageKey === key || storageKey.startsWith(`${key}:`);
}

/** The JSON under a key; null when there is none, or it cannot be read. */
function jsonAt(store: Storage, k: string): unknown {
  try {
    return JSON.parse(store.getItem(k) ?? 'null');
  } catch {
    return null;
  }
}

/** The list under the scope's own key: all of a tab's scope; of a shared one, what an earlier build reads. */
function readList(scope: string, now: number): PendingTrade[] {
  const list = jsonAt(storeOf(scope), pendingStorageKey(scope));
  return Array.isArray(list) ? list.map((x) => parse(x, now)).filter((x): x is PendingTrade => x !== null) : [];
}

/** A shared scope's entries. One under another note's name is left out: it could not be let go. */
function readEntries(scope: string, now: number): PendingTrade[] {
  const store = storeOf(scope);
  const key = pendingStorageKey(scope);
  return entryKeys(store, key).flatMap((k) => {
    const n = parse(jsonAt(store, k), now);
    return n && k === entryKey(key, noteKey(n)) ? [n] : [];
  });
}

/** One note read from its entry and from the list: a later write may have reached only one, so both count. */
function both(entry: PendingTrade, listed: PendingTrade): PendingTrade {
  const [newer, older] = listed.sentAt > entry.sentAt ? [listed, entry] : [entry, listed];
  return { ...newer, lastValidBlockHeight: newer.lastValidBlockHeight ?? older.lastValidBlockHeight, blockhash: newer.blockhash ?? older.blockhash };
}

/** Every live note in this scope, newest first. Unreadable storage = none. */
export function readPendingTrades(scope: string, now: number = Date.now()): PendingTrade[] {
  try {
    const found = new Map<string, PendingTrade>();
    for (const n of [...(isSharedScope(scope) ? readEntries(scope, now) : []), ...readList(scope, now)]) {
      const seen = found.get(noteKey(n));
      found.set(noteKey(n), seen ? both(seen, n) : n);
    }
    const all = [...found.values()].sort((a, b) => b.sentAt - a.sentAt);
    return isSharedScope(scope) ? all.filter((n) => !wasReleased(storeOf(scope), pendingStorageKey(scope), n)) : all;
  } catch {
    return [];
  }
}

/** The stored form: `pool` for liquidity notes only, `blockhash` when there is one, so a curve note's bytes are what they always were. */
function stored(n: PendingTrade): object {
  const { pool, blockhash, ...rest } = n;
  return { ...rest, ...(isLpKind(n.kind) ? { pool } : {}), ...(blockhash ? { blockhash } : {}) };
}

/** False when storage threw: the page still works, it just cannot remember across a reload. */
function attempt(write: () => void): boolean {
  try {
    write();
    return true;
  } catch {
    return false;
  }
}

function writeList(scope: string, notes: PendingTrade[]): void {
  if (notes.length === 0) storeOf(scope).removeItem(pendingStorageKey(scope));
  else storeOf(scope).setItem(pendingStorageKey(scope), JSON.stringify(notes.map(stored)));
}

/** A note past its time still takes room, whichever wallet's it is, and nothing reads it again. */
function sweepEntries(store: Storage, now: number): void {
  for (const k of entryKeys(store, SWAP_PENDING_SCOPE)) {
    if (!k.slice(SWAP_PENDING_SCOPE.length + 1).includes(':')) continue; // a wallet's list
    const v = jsonAt(store, k) as (Pick<PendingTrade, 'signature'> & { sentAt?: unknown }) | null;
    if (typeof v?.sentAt === 'number' && now - v.sentAt > noteTtl(v)) store.removeItem(k);
  }
  // A release outlives every copy it hides: past the longest time, none of them can hold.
  for (const k of entryKeys(store, `released:${SWAP_PENDING_SCOPE}`)) {
    if (now - Number(store.getItem(k)) > PENDING_TRADE_TTL_MS) store.removeItem(k);
  }
}

/** What a note is written from. `sentAt`: a note written again keeps its first time. */
export type NewNote = {
  kind: TradeKind;
  signature: string | null;
  lastValidBlockHeight: number | null;
  pool?: string | null;
  blockhash?: NoteBlockhash | null;
  sentAt?: number;
};

/**
 * The note as it is kept. A split swap is kept as 'venue-swap': swap notes live in
 * localStorage, shared by every tab, and a tab still on an earlier build drops a kind it
 * does not know, so it would not hold Buy for a split that may still land. On read, a
 * swap note's kind only says whether it is a liquidity one, and both say no.
 */
export const noteOf = (t: NewNote, now: number): PendingTrade => ({
  kind: t.kind === 'split-swap' ? 'venue-swap' : t.kind,
  signature: t.signature,
  lastValidBlockHeight: t.lastValidBlockHeight,
  sentAt: t.sentAt ?? now,
  pool: t.pool ?? null,
  blockhash: t.blockhash ?? null,
});

/** False only when storage took the note nowhere: in a shared scope, neither the list nor its entry. */
export function savePendingTrade(scope: string, t: NewNote, now: number = Date.now()): boolean {
  const note = noteOf(t, now);
  const others = () => readList(scope, now).filter((n) => noteKey(n) !== noteKey(note));
  const list = () => attempt(() => writeList(scope, [note, ...others()].slice(0, MAX_NOTES)));
  if (!isSharedScope(scope)) return list();
  attempt(() => sweepEntries(storeOf(scope), now));
  const key = pendingStorageKey(scope);
  const released = (): boolean => {
    try {
      return wasReleased(storeOf(scope), key, note);
    } catch {
      return false;
    }
  };
  if (released()) return true; // a late write of a note already let go
  // The list first: a tab on an earlier build reads nothing else, so it gets what room there is.
  // A live entry is never removed for room: another tab can rewrite its list in the meantime.
  const listed = list();
  // Let go while the list was being written: the copy goes back, and no entry follows it.
  if (released()) {
    attempt(() => writeList(scope, others()));
    return true;
  }
  const entered = attempt(() => storeOf(scope).setItem(entryKey(key, noteKey(note)), JSON.stringify(stored(note))));
  return listed || entered;
}

/** Drop one note (the chain answered for it) by its key (`noteKey`, its signature when it has one), or every note in the scope. */
export function clearPendingTrade(scope: string, key?: string): void {
  let names: string[] = []; // the shared notes being let go
  attempt(() => {
    if (!isSharedScope(scope)) return;
    const at = pendingStorageKey(scope);
    const listed = () => [...entryKeys(storeOf(scope), at).map((k) => k.slice(at.length + 1)), ...readList(scope, Date.now()).map(noteKey)];
    names = key === undefined ? listed() : [key];
    names.forEach((n) => storeOf(scope).removeItem(entryKey(at, n)));
  });
  attempt(() => {
    if (key === undefined) return writeList(scope, []);
    const all = readList(scope, Date.now());
    const rest = all.filter((n) => noteKey(n) !== key);
    if (rest.length !== all.length) writeList(scope, rest);
  });
  // Recorded last, when the removals have made room: a copy another tab writes late is not read.
  attempt(() => names.forEach((n) => storeOf(scope).setItem(releasedKey(pendingStorageKey(scope), n), String(Date.now()))));
}
