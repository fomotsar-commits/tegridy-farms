// A mark, written before the wallet is asked to confirm a swap, so a page reloaded under an open
// prompt still holds Swap: there is no note (lib/evm/pendingSwap.ts) until a hash comes back.
// The note replaces the mark; an error that proves nothing was sent clears it. Otherwise nobody
// knows whether it went, so Swap stays held until the person says they checked their wallet.
// One localStorage entry per ask, so no write drops another's, in this tab or another. When
// storage throws, this tab keeps its own in memory.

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
/** `<askingKey>:<id>`. The bare key held one list for all of them: still read, and let go. */
const entryKey = (key: string, id: string): string => `${key}:${id}`;
export const NO_ASKS: readonly WalletAsk[] = Object.freeze([]);
/** The most drawn at once, newest first. The rest hold too, and show when these are let go. */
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

/** Entries storage would not take, which this tab holds itself. */
const memory = new Map<string, string>();
/** Marks let go here that storage would not remove, by entry key: not held in this tab again. */
const letGo = new Set<string>();
/** The last list parsed for a key, so an unchanged mark keeps its identity between reads. */
const parsed = new Map<string, { raw: string; asks: readonly WalletAsk[] }>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Every stored text for a wallet and chain: its entries, and the bare key's list. */
function rawAsks(key: string): string[] {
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
  return [...found.values()].sort();
}

/** The ask an entry holds, or each of a list's. Rubbish gives none. */
function asksIn(raw: string): WalletAsk[] {
  try {
    const v: unknown = JSON.parse(raw);
    return (Array.isArray(v) ? v : [v]).map(parse).filter((a): a is WalletAsk => a !== null);
  } catch {
    return [];
  }
}

export function readAsks(key: string): readonly WalletAsk[] {
  const raws = rawAsks(key);
  const raw = raws.join('\n');
  const hit = parsed.get(key);
  if (hit?.raw === raw) return hit.asks;
  const found = raws.flatMap(asksIn).filter((a) => !letGo.has(entryKey(key, a.id))).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)).slice(0, MAX_ASKS);
  const asks = found.length ? found : NO_ASKS;
  parsed.set(key, { raw, asks });
  return asks;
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

function put(key: string, ask: WalletAsk): void {
  const entry = entryKey(key, ask.id);
  const raw = JSON.stringify(ask);
  if (letGo.delete(entry)) parsed.delete(key);
  try {
    localStorage.setItem(entry, raw);
    memory.delete(entry);
  } catch {
    memory.set(entry, raw);
  }
  changed();
}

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
  const entry = entryKey(key, id);
  let had = memory.delete(entry);
  try {
    if (localStorage.getItem(entry) !== null) {
      localStorage.removeItem(entry);
      had = true;
    }
    // The bare key's list is rewritten only when it holds this one.
    const list = asksIn(localStorage.getItem(key) ?? '[]');
    const rest = list.filter((a) => a.id !== id);
    if (rest.length < list.length) {
      if (rest.length) localStorage.setItem(key, JSON.stringify(rest));
      else localStorage.removeItem(key);
      had = true;
    }
  } catch {
    // Storage would not take it: this tab stops holding the mark all the same.
    if (!letGo.has(entry) && rawAsks(key).flatMap(asksIn).some((a) => a.id === id)) {
      letGo.add(entry);
      parsed.delete(key);
      had = true;
    }
  }
  if (had) changed();
  return had;
}
