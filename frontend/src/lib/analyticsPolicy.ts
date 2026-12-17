// When a new kind of analytics count may start: one date, the one the notice at the top of
// the Privacy page names (section 9: at least 14 days first). The constant lives in
// api/_lib/analyticsPolicy.js so /api/analytics refuses a visit count before it too.
import { ANALYTICS_CHANGE_STARTS_AT, ANALYTICS_CHANGE_STARTS_AT_MS } from '../../api/_lib/analyticsPolicy.js';

/** The first instant a liquidity add on Solana is counted (the `solana_lp_add` event). */
export const LP_ADD_COUNT_STARTS_AT = ANALYTICS_CHANGE_STARTS_AT;
export const LP_ADD_COUNT_STARTS_AT_MS = ANALYTICS_CHANGE_STARTS_AT_MS;
/** The first instant a page load is counted in the visit total (lib/visitCount.ts). */
export const VISIT_COUNT_STARTS_AT = ANALYTICS_CHANGE_STARTS_AT;
export const VISIT_COUNT_STARTS_AT_MS = ANALYTICS_CHANGE_STARTS_AT_MS;
