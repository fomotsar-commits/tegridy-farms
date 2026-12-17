// When a new kind of analytics count may start. PrivacyPage section 9: a change that
// broadens what we collect is called out at the top of that page for at least 14 days
// first. The page reads its date from here; the browser sends nothing before it, and
// /api/analytics counts no visit before it. Shared with the browser (src/lib/analyticsPolicy.ts).

/** The day the notice at the top of the Privacy page names: Solana liquidity adds, and the visit count. */
export const ANALYTICS_CHANGE_STARTS_AT = "2027-01-04T00:00:00Z";
export const ANALYTICS_CHANGE_STARTS_AT_MS = Date.parse(ANALYTICS_CHANGE_STARTS_AT);

/** True from that instant on; false for a clock value that is not a finite number. */
export function analyticsChangeOpen(nowMs) {
  return typeof nowMs === "number" && Number.isFinite(nowMs) && nowMs >= ANALYTICS_CHANGE_STARTS_AT_MS;
}
