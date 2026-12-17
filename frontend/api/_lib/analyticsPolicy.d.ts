// Types for analyticsPolicy.js (a Vercel function cannot import .ts). Same arrangement as errorPolicy.

/** The day the Privacy page's notice names, as an ISO string (UTC). */
export declare const ANALYTICS_CHANGE_STARTS_AT: string;
/** ANALYTICS_CHANGE_STARTS_AT in epoch milliseconds. */
export declare const ANALYTICS_CHANGE_STARTS_AT_MS: number;
/** True from that instant on; false for a clock value that is not a finite number. */
export declare function analyticsChangeOpen(nowMs: unknown): boolean;
