// A mark, written before the wallet is asked to confirm a swap, so a page reloaded under an open
// prompt still holds Swap: there is no note (lib/evm/pendingSwap.ts) until a hash comes back.
// The note replaces the mark; an error that proves nothing was sent clears it. Otherwise nobody
// knows whether it went, so Swap stays held until the person says they checked their wallet.
// Per wallet and chain in localStorage; when storage throws, this tab keeps its own in memory.

export interface WalletAsk {
  id: string;
  /** What was asked, in a few plain words. It is drawn on the page. */
  what: string;
  at: number;
  /** The wallet answered with an error that does not say whether it sent. */
  unclear?: true;
}

const PREFIX = 'tegridy:swap-asking:v1:';
export const askingKey = (chainId: number, wallet: string): string => `${PREFIX}${chainId}:${wallet.toLowerCase()}`;
export const NO_ASKS: readonly WalletAsk[] = Object.freeze([]);
/** Several tabs can each have one open; more than this are dropped, oldest first. */
const MAX_ASKS = 3;
const WHAT_MAX = 80;
const ID = /^[0-9a-z]{6,32}$/;
/** Control and direction-override characters, which could redraw the line a mark is shown on. */
const UNDRAWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function newAskId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().replace(/-/g, '') : '';
  return (random || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).slice(0, 24);
}

function parse(x: unknown): WalletAsk | null {
  if (!x || typeof x !== 'object') return null;
  const v = x as Partial<Record<keyof WalletAsk, unknown>>;
  if (typeof v.id !== 'string' || !ID.test(v.id)) return null;
  if (typeof v.what !== 'string' || v.what.length > WHAT_MAX) return null;
  if (typeof v.at !== 'number' || !Number.isFinite(v.at) || v.at <= 0) return null;
  return { id: v.id, what: v.what.replace(UNDRAWABLE, ''), at: v.at, ...(v.unclear === true ? { unclear: true as const } : {}) };
}

/** Whole lists this tab holds for a key storage would not take. */
const memory = new Map<string, readonly WalletAsk[]>();
/** The last list parsed for a key, so an unchanged mark keeps its identity between reads. */
const parsed = new Map<string, { raw: string; asks: readonly WalletAsk[] }>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function readAsks(key: string): readonly WalletAsk[] {
  const held = memory.get(key);
  if (held) return held;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return NO_ASKS;
    const hit = parsed.get(key);
    if (hit?.raw === raw) return hit.asks;
    const list: unknown = JSON.parse(raw);
    const found = Array.isArray(list) ? list.map(parse).filter((a): a is WalletAsk => a !== null).slice(0, MAX_ASKS) : [];
    const asks = found.length ? found : NO_ASKS;
    parsed.set(key, { raw, asks });
    return asks;
  } catch {
    return NO_ASKS;
  }
}

function write(key: string, asks: readonly WalletAsk[]): void {
  try {
    if (asks.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(asks));
    memory.delete(key);
  } catch {
    memory.set(key, asks.length ? asks : NO_ASKS);
  }
  changed();
}

/** Told when a mark is written or cleared, in this tab or another. */
export function subscribeAsks(listener: () => void): () => void {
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

const drawable = (what: string): string => what.replace(UNDRAWABLE, '').slice(0, WHAT_MAX);
const put = (key: string, ask: WalletAsk): void => write(key, [ask, ...readAsks(key).filter((a) => a.id !== ask.id)].slice(0, MAX_ASKS));

/** Written before the wallet is asked. */
export function markAsking(key: string, id: string, what: string): void {
  put(key, { id, what: drawable(what), at: Date.now() });
}

/** The wallet answered, and the answer does not say whether it sent. Written again even if the
 * mark was let go while the wallet was still asking: this is news since then. */
export function markUnclear(key: string, id: string, what: string): void {
  const at = readAsks(key).find((a) => a.id === id)?.at ?? Date.now();
  put(key, { id, what: drawable(what), at, unclear: true });
}

/** True when there was a mark to clear. */
export function clearAsking(key: string, id: string): boolean {
  const all = readAsks(key);
  const rest = all.filter((a) => a.id !== id);
  if (rest.length === all.length) return false;
  write(key, rest);
  return true;
}
