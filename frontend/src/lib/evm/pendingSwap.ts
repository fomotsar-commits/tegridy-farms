// A note of an EVM swap this browser sent and the chain has not answered for, so that a
// reload, or leaving the page and coming back, does not hand back a live Swap while the
// first one can still land (owner, 2026-12-03). Kept per wallet and chain in localStorage,
// so every tab holds: one entry per note, so no write drops another's, in this tab or another.
// Storage can be empty, blocked or throw: the chain is the truth.

export interface PendingSwap {
  /** A transaction hash; for a batch (`batch`), the wallet's own id for it. */
  hash: string;
  /** The transaction's own nonce, once the network has shown it to us. */
  nonce: number | null;
  /** What was sent, in a few plain words. It is drawn on the page. */
  what: string;
  sentAt: number;
  /** Not a swap: the page says "transaction". Absent means a swap. */
  other?: true;
  /** `hash` is a wallet_sendCalls id. The wallet says how it ended; the node has no such hash. */
  batch?: true;
  /** From a contract wallet: the hash may be a queue hash no chain has (a Safe's). */
  queue?: true;
}

import { readReceiptOutcome } from '../txErrors';
import { batchEnded } from '../zap/batchStatus';

const PREFIX = 'tegridy:swap-pending:v1:';
export const pendingSwapKey = (chainId: number, wallet: string): string => `${PREFIX}${chainId}:${wallet.toLowerCase()}`;
/** `<pendingSwapKey>:<hash>`. The bare key held one list for all of them: still read, and let go. */
const entryKey = (key: string, hash: string): string => `${key}:${hash}`;
export const NO_SWAPS: readonly PendingSwap[] = Object.freeze([]);
const WHAT_MAX = 80;
const HASH = /^0x[0-9a-fA-F]{64}$/;
/** A wallet's batch id: visible characters only, up to EIP-5792's 4096 bytes written as hex. */
const BATCH_ID = /^[!-~]{1,8194}$/;
/** Control and direction-override characters, which could redraw the line a note is shown on. */
const UNDRAWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function parse(x: unknown): PendingSwap | null {
  if (!x || typeof x !== 'object') return null;
  const v = x as Partial<Record<keyof PendingSwap, unknown>>;
  const batch = v.batch === true;
  if (typeof v.hash !== 'string' || !(batch ? BATCH_ID : HASH).test(v.hash)) return null;
  if (typeof v.what !== 'string' || v.what.length > WHAT_MAX) return null;
  if (typeof v.sentAt !== 'number' || !Number.isFinite(v.sentAt) || v.sentAt <= 0) return null;
  const nonce = !batch && typeof v.nonce === 'number' && Number.isSafeInteger(v.nonce) && v.nonce >= 0 ? v.nonce : null;
  const note: PendingSwap = { hash: v.hash, nonce, what: v.what.replace(UNDRAWABLE, ''), sentAt: v.sentAt };
  if (v.other === true) note.other = true;
  if (batch) note.batch = true;
  if (v.queue === true) note.queue = true;
  return note;
}

/** Entries storage would not take, which this tab holds itself. */
const memory = new Map<string, string>();
/** Notes let go here that storage would not remove, by entry key: not held in this tab again. */
const letGo = new Set<string>();
/** The last list parsed for a key, so an unchanged note keeps its identity between reads. */
const parsed = new Map<string, { raw: string; notes: readonly PendingSwap[] }>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Every stored text for a wallet and chain, by its key: the bare key's list sorts first. */
function storedFor(key: string): [string, string][] {
  const ours = (k: string) => k === key || k.startsWith(`${key}:`);
  const found = new Map<string, string>();
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k || !ours(k)) continue;
      const raw = localStorage.getItem(k);
      if (raw) found.set(k, raw);
    }
  } catch {
    // Storage is shut: this tab's own are below.
  }
  memory.forEach((raw, k) => {
    if (ours(k)) found.set(k, raw);
  });
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** The note an entry holds, or each of a list's. Rubbish gives none. */
function notesIn(raw: string): PendingSwap[] {
  try {
    const v: unknown = JSON.parse(raw);
    return (Array.isArray(v) ? v : [v]).map(parse).filter((n): n is PendingSwap => n !== null);
  } catch {
    return [];
  }
}

/** All of them, newest first: none is dropped to make room. */
export function readPendingSwaps(key: string): readonly PendingSwap[] {
  const found = storedFor(key);
  const raw = found.map(([k, v]) => `${k}=${v}`).join('\n');
  const hit = parsed.get(key);
  if (hit?.raw === raw) return hit.notes;
  // A hash counts once, and its own entry (read after the list) is the one believed.
  const byHash = new Map<string, PendingSwap>();
  for (const [k, v] of found) {
    for (const note of notesIn(v)) {
      // Never one under another note's name: what is drawn must be able to be let go.
      if (k !== key && k !== entryKey(key, note.hash)) continue;
      if (!letGo.has(entryKey(key, note.hash))) byHash.set(note.hash, note);
    }
  }
  const all = [...byHash.values()].sort((a, b) => b.sentAt - a.sentAt || b.hash.localeCompare(a.hash));
  const notes = all.length ? all : NO_SWAPS;
  parsed.set(key, { raw, notes });
  return notes;
}

function put(key: string, note: PendingSwap): void {
  const entry = entryKey(key, note.hash);
  const raw = JSON.stringify(note);
  if (letGo.delete(entry)) parsed.delete(key);
  try {
    localStorage.setItem(entry, raw);
    memory.delete(entry);
  } catch {
    memory.set(entry, raw);
  }
  changed();
}

/** Told when a note is written or cleared, in this tab or another. */
export function subscribePendingSwaps(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** True when there was a note to drop. */
export function dropPendingSwap(key: string, hash: string): boolean {
  if (!readPendingSwaps(key).some((n) => n.hash === hash)) return false;
  const entry = entryKey(key, hash);
  memory.delete(entry);
  try {
    // The list first: its copy may lack the nonce, so the entry goes only once that copy has.
    const list = notesIn(localStorage.getItem(key) ?? '[]');
    const rest = list.filter((n) => n.hash !== hash);
    if (rest.length < list.length) {
      if (rest.length) localStorage.setItem(key, JSON.stringify(rest));
      else localStorage.removeItem(key);
    }
    localStorage.removeItem(entry);
  } catch {
    // Storage would not take it: this tab stops holding the note all the same.
    letGo.add(entry);
    parsed.delete(key);
  }
  changed();
  return true;
}

/** A note from the old list gets an entry of its own here: the list is not rewritten for it. */
export function notePendingNonce(key: string, hash: string, nonce: number): void {
  const note = readPendingSwaps(key).find((n) => n.hash === hash && n.nonce === null);
  if (note) put(key, { ...note, nonce });
}

/** Where each swap sent during this visit was noted, whatever the wallet shows by the time it is answered. */
const notedAt = new Map<string, string>();

/** The page's own wait answered for it. */
export function settlePendingSwap(hash: string): void {
  const key = notedAt.get(hash);
  if (key) dropPendingSwap(key, hash);
}

/** Hashes a surface of this tab is waiting on itself: nothing else looks those up meanwhile. */
const waited = new Map<string, number>();
export const isSwapWaitedOn = (hash: string): boolean => waited.has(hash);
export function waitOnSwap(hash: string): () => void {
  waited.set(hash, (waited.get(hash) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (waited.get(hash) ?? 1) - 1;
    if (left > 0) waited.set(hash, left);
    else waited.delete(hash);
  };
}

/** What the shared receipt read asks of a client (lib/txErrors.ts). */
type ReceiptReader = Parameters<typeof readReceiptOutcome>[0];

/** The three reads a note is checked with: any viem public client has them. */
export interface SwapChainReader extends ReceiptReader {
  getTransaction(args: { hash: `0x${string}` }): Promise<{ nonce: number; blockNumber?: bigint | null }>;
  getTransactionCount(args: { address: `0x${string}`; blockTag: 'latest' }): Promise<number>;
}

/** The nonce is what later shows that the wallet moved past a swap, so it is asked for at once. */
async function learnNonce(reader: SwapChainReader, key: string, hash: `0x${string}`): Promise<void> {
  for (const wait of [0, 2_000, 5_000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (!readPendingSwaps(key).some((n) => n.hash === hash && n.nonce === null)) return;
    try {
      notePendingNonce(key, hash, (await reader.getTransaction({ hash })).nonce);
      return;
    } catch {
      // Not shown to this node yet, or not readable: asked again, and at every later look.
    }
  }
}

export function recordPendingSwap(
  reader: SwapChainReader | undefined,
  chainId: number,
  wallet: string,
  hash: string,
  what: string,
  how?: { other?: boolean; batch?: boolean; queue?: boolean },
): void {
  const batch = how?.batch === true;
  if (!(batch ? BATCH_ID : HASH).test(hash)) return;
  const key = pendingSwapKey(chainId, wallet);
  const note: PendingSwap = { hash, nonce: null, what: what.replace(UNDRAWABLE, '').slice(0, WHAT_MAX), sentAt: Date.now() };
  if (how?.other) note.other = true;
  if (batch) note.batch = true;
  if (how?.queue) note.queue = true;
  notedAt.set(hash, key);
  put(key, note);
  if (reader && !batch) void learnNonce(reader, key, hash as `0x${string}`);
}

export type SwapLook =
  | 'confirmed'
  | 'reverted'
  /** A batch the wallet says it refused before it ran any of it. */
  | 'rejected'
  /** The wallet has used the swap's nonce and the network no longer knows its hash: sped up or cancelled. */
  | 'moved'
  | 'pending'
  /** In a block, but its receipt could not be read. */
  | 'mined'
  | 'unread';

const notThere = (e: unknown): boolean => {
  const name = (e as { name?: unknown })?.name;
  return name === 'TransactionReceiptNotFoundError' || name === 'TransactionNotFoundError';
};

async function receiptOf(reader: SwapChainReader, hash: `0x${string}`): Promise<'confirmed' | 'reverted' | 'none' | 'unread'> {
  const read = await readReceiptOutcome(reader, hash);
  if (read.kind === 'success') return 'confirmed';
  if (read.kind === 'reverted') return 'reverted';
  return read.kind === 'unreadable' && notThere(read.error) ? 'none' : 'unread';
}

/** Ask the chain about one note, without waiting. A read that fails never ends a hold. */
export async function lookAtSwap(reader: SwapChainReader, wallet: `0x${string}`, note: PendingSwap): Promise<{ look: SwapLook; nonce: number | null }> {
  const hash = note.hash as `0x${string}`;
  const receipt = await receiptOf(reader, hash);
  if (receipt === 'confirmed' || receipt === 'reverted') return { look: receipt, nonce: note.nonce };
  try {
    const tx = await reader.getTransaction({ hash });
    return { look: tx.blockNumber != null ? 'mined' : 'pending', nonce: tx.nonce };
  } catch (e) {
    if (!notThere(e) || receipt === 'unread') return { look: 'unread', nonce: note.nonce };
  }
  // The network does not know the hash. Only a used nonce says the swap can no longer land.
  if (note.nonce === null) return { look: 'pending', nonce: null };
  try {
    if ((await reader.getTransactionCount({ address: wallet, blockTag: 'latest' })) <= note.nonce) return { look: 'pending', nonce: note.nonce };
  } catch {
    return { look: 'unread', nonce: note.nonce };
  }
  // A node that was behind a moment ago may have the receipt now: ask once more.
  const again = await receiptOf(reader, hash);
  return { look: again === 'none' ? 'moved' : again, nonce: note.nonce };
}

/** What a batch's id is asked of: the connected wallet, which alone knows it. */
export type BatchRead = (id: string, chainId: number) => Promise<unknown>;

/** Ask the wallet about one batch note, without waiting. A read that fails never ends a hold. */
export async function lookAtBatch(read: BatchRead | null, chainId: number, note: PendingSwap): Promise<{ look: SwapLook }> {
  if (!read) return { look: 'unread' };
  try {
    return { look: batchEnded(await read(note.hash, chainId)) };
  } catch {
    return { look: 'unread' };
  }
}
