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
const memory = new Map<string, `0x${string}` | null>();
const listeners = new Set<() => void>();

/** Keys the wallet is being asked to pay now, in this page: a button drawn again must not ask twice. */
const asking = new Set<string>();

export const isAsking = (key: string): boolean => asking.has(key);

export function setAsking(key: string, on: boolean): void {
  if (on) asking.add(key);
  else asking.delete(key);
  listeners.forEach((l) => l());
}

export function readSentPayment(key: string): `0x${string}` | null {
  const held = memory.get(key);
  if (held !== undefined) return held;
  try {
    const raw = localStorage.getItem(key);
    return raw && TX_HASH_RE.test(raw) ? (raw as `0x${string}`) : null;
  } catch {
    return null;
  }
}

function write(key: string, hash: `0x${string}` | null): void {
  try {
    if (hash === null) localStorage.removeItem(key);
    else localStorage.setItem(key, hash);
    memory.delete(key);
  } catch {
    memory.set(key, hash);
  }
  listeners.forEach((l) => l());
}

export function recordSentPayment(key: string, hash: string): void {
  if (TX_HASH_RE.test(hash)) write(key, hash as `0x${string}`);
}

export const forgetSentPayment = (key: string): void => write(key, null);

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
