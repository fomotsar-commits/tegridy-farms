// When a new kind of analytics event may start. PrivacyPage section 9: a change that
// broadens what we collect is called out at the top of that page for at least 14 days
// first. The page reads its date from here, and the count refuses to send before it.

/** The first instant a liquidity add on Solana is counted (the `solana_lp_add` event). */
export const LP_ADD_COUNT_STARTS_AT = '2027-01-04T00:00:00Z';
export const LP_ADD_COUNT_STARTS_AT_MS = Date.parse(LP_ADD_COUNT_STARTS_AT);
