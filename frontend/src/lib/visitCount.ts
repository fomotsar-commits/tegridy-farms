// The visit count: one total per day of how often the site is opened, sent without consent
// because it carries nothing. One bare request per full page load (not per page inside it),
// with no body, no cookie (credentials: 'omit'), no referrer and nothing stored in the
// browser; /api/analytics adds one to the day's total and keeps nothing about the request.
// Nothing is sent before VISIT_COUNT_STARTS_AT (the Privacy page's notice).
import { VISIT_COUNT_STARTS_AT_MS } from './analyticsPolicy';

const ENDPOINT = import.meta.env.VITE_ANALYTICS_ENDPOINT as string | undefined;

/** The visit count's address: the analytics endpoint with `visit=1`, or null with none set. */
export function visitCountUrl(endpoint: string | undefined): string | null {
  if (!endpoint) return null;
  return endpoint + (endpoint.includes('?') ? '&' : '?') + 'visit=1';
}

let counted = false;

/** Count this page load, once. True when the request was sent. Never throws. */
export function countVisit(
  now: number = Date.now(),
  endpoint: string | undefined = import.meta.env.DEV ? undefined : ENDPOINT,
  send: typeof fetch = (...a) => fetch(...a),
): boolean {
  if (counted || !(now >= VISIT_COUNT_STARTS_AT_MS)) return false;
  const url = visitCountUrl(endpoint);
  if (!url) return false;
  counted = true;
  try {
    // mode 'cors' keeps the Origin header (the server's only check) under 'no-referrer'.
    void send(url, { method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true }).catch(() => {});
  } catch {
    /* nothing counted */
  }
  return true;
}

/** Tests only. */
export function resetVisitCount(): void {
  counted = false;
}
