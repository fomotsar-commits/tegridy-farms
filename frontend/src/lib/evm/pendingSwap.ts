// A note of an EVM swap this browser sent and the chain has not answered for, so that a
// reload, or leaving the page and coming back, does not hand back a live Swap while the
// first one can still land (owner, 2026-12-03). Kept per wallet and chain in localStorage,
// so every tab holds. Storage can be empty, blocked or throw: the chain is the truth.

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
export const NO_SWAPS: readonly PendingSwap[] = Object.freeze([]);
const MAX_NOTES = 12;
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

/** Whole lists this tab holds for a key storage would not take. */
const memory = new Map<string, readonly PendingSwap[]>();
/** The last list parsed for a key, so an unchanged note keeps its identity between reads. */
const parsed = new Map<string, { raw: string; notes: readonly PendingSwap[] }>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function readPendingSwaps(key: string): readonly PendingSwap[] {
  const held = memory.get(key);
  if (held) return held;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return NO_SWAPS;
    const hit = parsed.get(key);
    if (hit?.raw === raw) return hit.notes;
    const list: unknown = JSON.parse(raw);
    const found = Array.isArray(list) ? list.map(parse).filter((n): n is PendingSwap => n !== null).slice(0, MAX_NOTES) : [];
    const notes = found.length ? found : NO_SWAPS;
    parsed.set(key, { raw, notes });
    return notes;
  } catch {
    return NO_SWAPS;
  }
}

function write(key: string, notes: readonly PendingSwap[]): void {
  try {
    if (notes.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(notes));
    memory.delete(key);
  } catch {
    memory.set(key, notes.length ? notes : NO_SWAPS);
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
  const all = readPendingSwaps(key);
  const rest = all.filter((n) => n.hash !== hash);
  if (rest.length === all.length) return false;
  write(key, rest);
  return true;
}

export function notePendingNonce(key: string, hash: string, nonce: number): void {
  const all = readPendingSwaps(key);
  if (!all.some((n) => n.hash === hash && n.nonce === null)) return;
  write(key, all.map((n) => (n.hash === hash ? { ...n, nonce } : n)));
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
  write(key, [note, ...readPendingSwaps(key).filter((n) => n.hash !== hash)].slice(0, MAX_NOTES));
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
