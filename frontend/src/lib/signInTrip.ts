/**
 * The trip out to a sign-in page and back, for the two rows that make a wallet on this
 * page: Phantom's Google or Apple (lib/solanaPhantomConnect.ts) and Privy's X
 * (lib/solanaPrivyConnect.ts). No @solana/* and no SDK code here: the top bar reads this on
 * every page to decide whether to load the Solana connection, and must not pull either into
 * the first paint.
 *
 * Each service sends the visitor back to ONE fixed address, the one registered in its
 * dashboard, with its own params added. Where they started (a coin link, say) is kept in
 * this tab's own storage and restored once the sign-in has finished.
 */

/** Where both services send the visitor back: the swap, the first trade. Register it in each dashboard. */
export const SIGN_IN_RETURN_PATH = '/solana';

/** A sign-in not finished within this long is abandoned: the marker no longer mounts anything. */
export const SIGN_IN_FRESH_MS = 15 * 60_000;

interface Pending {
  at: number;
  /** Path, query and hash the visitor left from, without any sign-in params. */
  from: string;
}

export interface SignInTrip {
  /** The absolute address the service returns to, on this site's own origin. */
  returnUrl(origin: string): string;
  /** Called just before the page leaves for the sign-in. False where tab storage is blocked. */
  mark(fromHref: string): boolean;
  /** A sign-in started in this tab and not yet finished: the top bar loads the Solana connection for it. */
  pending(): boolean;
  /** Forget a sign-in that never left (the SDK failed before the redirect). */
  clear(): void;
  /**
   * A restore has finished on this page. Null: no sign-in was in progress in this tab, so
   * nothing about the address is the service's to touch. `back`: where the visitor pressed,
   * when that is not here; the marker is KEPT so the page there mounts the Solana connection
   * and restores the wallet. `back: null`: they are where they started, and the trip is over.
   */
  returned(currentHref: string): { back: string | null } | null;
  /** `href` with the service's return params taken out, as a path (query and hash kept). */
  without(href: string): string;
  /** `href` minus the service's return params, or null when it carries none. */
  stripped(href: string): string | null;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function signInTrip(key: string, params: readonly string[]): SignInTrip {
  const read = (): Pending | null => {
    const store = storage();
    if (!store) return null;
    try {
      const value = JSON.parse(store.getItem(key) ?? 'null') as Partial<Pending> | null;
      if (!value || typeof value.at !== 'number' || typeof value.from !== 'string') return null;
      if (!(Date.now() - value.at < SIGN_IN_FRESH_MS)) return null;
      return { at: value.at, from: value.from };
    } catch {
      return null;
    }
  };
  const without = (href: string): string => {
    const url = new URL(href, 'https://placeholder.invalid');
    for (const param of params) url.searchParams.delete(param);
    return `${url.pathname}${url.search}${url.hash}`;
  };
  const clear = (): void => {
    try {
      storage()?.removeItem(key);
    } catch {
      /* storage blocked: nothing was kept */
    }
  };
  return {
    returnUrl: (origin) => `${origin}${SIGN_IN_RETURN_PATH}`,
    mark(fromHref) {
      const store = storage();
      if (!store) return false;
      try {
        store.setItem(key, JSON.stringify({ at: Date.now(), from: without(fromHref) } satisfies Pending));
        return true;
      } catch {
        return false;
      }
    },
    pending: () => read() !== null,
    clear,
    returned(currentHref) {
      const pending = read();
      if (!pending) return null;
      if (pending.from !== without(currentHref)) return { back: pending.from };
      clear();
      return { back: null };
    },
    without,
    stripped(href) {
      const url = new URL(href, 'https://placeholder.invalid');
      return params.some((param) => url.searchParams.has(param)) ? without(href) : null;
    },
  };
}

/** Phantom's return: OAuth 2's `code` and `state`, or a refusal's `error` and `error_description`. */
export const phantomTrip = signInTrip('memetics:phantom-sign-in', ['code', 'state', 'error', 'error_description']);

/** Privy's return, as its own React SDK reads and clears it (3.52.2). */
export const privyTrip = signInTrip('memetics:privy-sign-in', ['privy_oauth_code', 'privy_oauth_state', 'privy_oauth_provider']);

/** Either sign-in is on its way back in this tab. */
export function signInPending(): boolean {
  return phantomTrip.pending() || privyTrip.pending();
}

/**
 * After a restore on this page. Only while this tab has a sign-in pending (a page's own
 * `?code=` is not ours). A visitor who pressed somewhere else (a coin link) goes back there
 * by a full load, so that page reads its own address from the start. Otherwise the
 * service's params leave the address bar. Nothing restored ends the trip, and only the
 * service's own return (a refusal) moves anyone: a later page after an abandoned sign-in
 * stays where it is.
 */
export function finishSignInTrip(trip: SignInTrip, restored: boolean, leaveTo: (path: string) => void): void {
  const href = window.location.href;
  const clean = trip.stripped(href);
  const back = trip.returned(href);
  if (!back) return;
  if (!restored) {
    trip.clear();
    if (!clean) return;
  }
  if (back.back) leaveTo(back.back);
  else if (clean) window.history.replaceState(window.history.state, '', clean);
}
