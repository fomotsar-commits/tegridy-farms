// The payment this browser sent for an invoice, so a reload, leaving the page or another tab
// does not offer to pay it again (owner, 2026-12-10). Kept per invoice and not per wallet: a
// second wallet would pay the same debt twice. Storage can be empty, blocked or throw.

import type { Invoice } from './invoice';
import { TX_HASH_RE } from './settlement';

const PREFIX = 'tegridy:checkout-sent:v1:';

/** Every figure that makes the debt: a merchant's id alone may be reused for another one. */
export const sentPaymentKey = (inv: Invoice): string =>
  PREFIX + [inv.chainId, inv.merchant, inv.id, inv.settleToken, inv.settleAmount, inv.createdAt].join(':').toLowerCase();

/** What this tab holds for a key storage would not take. */
const memory = new Map<string, string | null>();
const listeners = new Set<() => void>();

/** Keys the wallet is being asked to pay now, in this page: a button drawn again must not ask twice. */
const asking = new Set<string>();

export const isAsking = (key: string): boolean => asking.has(key);

export function setAsking(key: string, on: boolean): void {
  if (on) asking.add(key);
  else asking.delete(key);
  listeners.forEach((l) => l());
}

function read(key: string): string | null {
  const held = memory.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
  listeners.forEach((l) => l());
}

export function readSentPayment(key: string): `0x${string}` | null {
  const raw = read(key);
  return raw && TX_HASH_RE.test(raw) ? (raw as `0x${string}`) : null;
}

// A mark, written before the wallet is asked: there is no hash to note until it answers, so a
// reload or another tab would ask again. A hash replaces it, and only an answer that proves nothing
// was sent clears it. Its value is the ask's id, ending `!` when the wallet erred without saying.
const askKey = (key: string): string => `${key}:asked`;

export const readAsk = (key: string): string | null => read(askKey(key));

export function markAsked(key: string): string {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  write(askKey(key), id);
  return id;
}

/** Only while the mark is still this ask's: another may have replaced it after a release. */
const isOwnAsk = (key: string, id: string): boolean => readAsk(key)?.replace('!', '') === id;

export function markAskUnclear(key: string, id: string): void {
  if (isOwnAsk(key, id)) write(askKey(key), `${id}!`);
}

export function clearAsk(key: string, id: string): void {
  if (isOwnAsk(key, id)) write(askKey(key), null);
}

export function recordSentPayment(key: string, hash: string): void {
  if (TX_HASH_RE.test(hash)) write(key, hash as `0x${string}`);
}

/** The buyer checked, or a payment is about to be asked for: no note and no mark. */
export function forgetSentPayment(key: string): void {
  write(key, null);
  write(askKey(key), null);
}

/** Told when a payment is noted or let go, in this tab or another. */
export function subscribeSentPayments(listener: () => void): () => void {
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
