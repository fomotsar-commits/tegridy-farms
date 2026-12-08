/**
 * The trip out to Phantom's Google or Apple sign-in and back (lib/solanaPhantomConnect.ts).
 * No @solana/* and no Phantom code here: the top bar reads this on every page to decide
 * whether to load the Solana connection, and must not pull either into the first paint.
 *
 * Phantom sends the visitor back to ONE fixed address, the one registered in Phantom's
 * portal, with `code` and `state` added. Where they started (a coin link, say) is kept in
 * this tab's own storage and restored once the sign-in has finished.
 */

/** Where Phantom sends the visitor back: the swap, the first trade. Register it in Phantom's portal. */
export const PHANTOM_RETURN_PATH = '/solana';

const KEY = 'memetics:phantom-sign-in';
/** A sign-in not finished within this long is abandoned: the marker no longer mounts anything. */
export const PHANTOM_SIGN_IN_FRESH_MS = 15 * 60_000;

/** The query keys Phantom's return adds (OAuth 2: code, state; a refusal: error, error_description). */
const AUTH_PARAMS = ['code', 'state', 'error', 'error_description'] as const;

interface Pending {
  at: number;
  /** Path, query and hash the visitor left from, without any sign-in params. */
  from: string;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function read(): Pending | null {
  const store = storage();
  if (!store) return null;
  try {
    const value = JSON.parse(store.getItem(KEY) ?? 'null') as Partial<Pending> | null;
    if (!value || typeof value.at !== 'number' || typeof value.from !== 'string') return null;
    if (!(Date.now() - value.at < PHANTOM_SIGN_IN_FRESH_MS)) return null;
    return { at: value.at, from: value.from };
  } catch {
    return null;
  }
}

/** `href` with Phantom's return params taken out, as a path (query and hash kept). */
export function withoutSignInParams(href: string): string {
  const url = new URL(href, 'https://placeholder.invalid');
  for (const key of AUTH_PARAMS) url.searchParams.delete(key);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The absolute address Phantom returns to, on this site's own origin. */
export function phantomReturnUrl(origin: string): string {
  return `${origin}${PHANTOM_RETURN_PATH}`;
}

/** Called just before the page leaves for Phantom. False where tab storage is blocked. */
export function markPhantomSignIn(fromHref: string): boolean {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(KEY, JSON.stringify({ at: Date.now(), from: withoutSignInParams(fromHref) } satisfies Pending));
    return true;
  } catch {
    return false;
  }
}

/** A sign-in started in this tab and not yet finished: the top bar loads the Solana connection for it. */
export function phantomSignInPending(): boolean {
  return read() !== null;
}

/** Forget a sign-in that never left (the SDK failed before the redirect). */
export function clearPhantomSignIn(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    /* storage blocked: nothing was kept */
  }
}

/**
 * A restore has finished on this page. Null: no sign-in was in progress in this tab, so
 * nothing about the address is Phantom's to touch. `back`: where the visitor pressed, when
 * that is not here; the marker is KEPT so the page there mounts the Solana connection and
 * restores the wallet. `back: null`: they are where they started, and the trip is over.
 */
export function phantomSignInReturn(currentHref: string): { back: string | null } | null {
  const pending = read();
  if (!pending) return null;
  if (pending.from !== withoutSignInParams(currentHref)) return { back: pending.from };
  clearPhantomSignIn();
  return { back: null };
}

/** `href` minus Phantom's return params, or null when it carries none. */
export function strippedOfSignInParams(href: string): string | null {
  const url = new URL(href, 'https://placeholder.invalid');
  return AUTH_PARAMS.some((key) => url.searchParams.has(key)) ? withoutSignInParams(href) : null;
}
