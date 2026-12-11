// AUDIT API-M1: Real per-IP rate limiting backed by Upstash Redis.
//
// The entire `api/` surface previously set cosmetic X-RateLimit-* headers
// with static numbers — never enforced. This module implements a sliding-
// window rate limiter shared across every endpoint. Each endpoint declares
// its own { limit, windowSec } tuple; this file handles the rest.
//
// HOW IT WORKS
//   - `@upstash/ratelimit` over `@upstash/redis` performs atomic increment-
//     with-expiry against a Redis ZSET keyed by ip + endpoint + window.
//   - Sliding window (not fixed), so clients can't burst at window boundaries.
//   - Configured via two env vars set in Vercel:
//       UPSTASH_REDIS_REST_URL
//       UPSTASH_REDIS_REST_TOKEN
//     AUDIT API-SEC (2026-04) + F1 (2026-05): earlier revisions always failed
//     open on missing env or Upstash errors — a configuration mistake silently
//     left the API unthrottled — so F1 made prod-like deployments fail CLOSED
//     (503 on missing env / Upstash error).
//
//     PROD OUTAGE FIX (2026-06-09): fail-closed took the ENTIRE api/ read
//     surface down — the Vercel project had no Upstash configured, so every
//     alchemy/opensea/etherscan/aggregator proxy 503'd and the NFT marketplace
//     rendered skeletons forever. Fail-closed conflated "no abuse protection"
//     with "no service at all". Current behavior, every environment:
//       Upstash configured + healthy → distributed sliding-window (unchanged)
//       Upstash missing OR erroring  → DEGRADED MODE: per-instance in-memory
//                                      fixed-window enforcing the SAME
//                                      { limit, windowSec } per key
//     Degraded mode is weaker than Redis (per-instance buckets, reset on cold
//     start) but preserves F1's real goal — the API is never silently
//     unthrottled — without turning a Redis outage into a product outage.
//     A console.error fires once per instance so the missing config stays
//     loud in Vercel logs.
//
// USAGE
//   import { withRateLimit } from './_lib/ratelimit.js';
//
//   export default withRateLimit(
//     { limit: 30, windowSec: 60, identifier: 'alchemy' },
//     async (req, res) => { ...existing handler... }
//   );
//
//   or, inline:
//   const ok = await checkRateLimit(req, res, { limit: 30, windowSec: 60, identifier: 'alchemy' });
//   if (!ok) return;   // already responded with 429
//
// IP EXTRACTION (AUDIT R051 H-1)
//   `x-forwarded-for` is appended-to (not overwritten) by Vercel's edge:
//   any value the inbound client sends is preserved, and Vercel adds the
//   real client IP at the END of the list. Reading XFF[0] therefore trusts
//   attacker-controlled data and lets any caller spoof their rate-limit
//   key by injecting a fake first entry. The correct ordering is:
//     1. `request.ip`  — Vercel-runtime parsed real client IP (preferred).
//     2. `x-real-ip`   — Vercel sets this from the trusted edge.
//     3. XFF[LAST]     — Vercel APPENDS the real IP at the end.
//   Never read XFF[0]: always attacker-spoofable on Vercel.
//
// PER-IDENTITY KEYING (AUDIT R051 M)
//   Per-IP keying alone collapses NAT egress: every wallet behind a mobile
//   carrier shares one bucket and one user can soft-DoS others. For
//   authenticated endpoints we key by verified wallet address instead;
//   `buildRateLimitKey` namespaces `wallet:` vs `ip:` so the two buckets
//   never collide.

import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { randomUUID } from 'node:crypto';

let limiterCache = new Map();
let redisClient = null;
let configWarned = false;
let clientBroken = false; // the client could not be made from the configured URL and token

/**
 * The Upstash client, made once. A URL or token it cannot be made from (its constructor throws on
 * an invalid URL) is the store being unavailable, said once: request limiters take their degraded
 * path, and every budget only the store may hold refuses. Never a thrown error out of a limiter.
 * The log line never says the URL or the client's own message, which quotes the URL as received
 * (the independent read, 2026-12-11): only that the settings are invalid.
 */
function makeClient(config) {
  try {
    return new Redis(config);
  } catch {
    if (!clientBroken) {
      clientBroken = true;
      console.error('[ratelimit] the Upstash client could not be made: UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN is invalid. The shared store is unavailable on this instance.');
    }
    return null;
  }
}

function getRedis() {
  if (redisClient) return redisClient;
  if (clientBroken) return null;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    if (!configWarned) {
      console.warn(
        '[ratelimit] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not set — ' +
        'falling back to per-instance in-memory rate limiting (degraded mode).'
      );
      configWarned = true;
    }
    return null;
  }
  redisClient = makeClient({ url, token });
  return redisClient;
}

function getLimiter({ limit, windowSec, identifier }) {
  const key = `${identifier}:${limit}:${windowSec}`;
  if (limiterCache.has(key)) return limiterCache.get(key);
  const redis = getRedis();
  if (!redis) return null;
  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(limit, `${windowSec} s`),
    prefix: `tegridy:${identifier}`,
    analytics: false,
  });
  limiterCache.set(key, limiter);
  return limiter;
}

/**
 * AUDIT R051 H-1: extract the real client IP using a strictly-trusted
 * precedence chain. Never trust XFF[0] — Vercel APPENDS the real IP, so
 * the first entry is whatever the inbound client sent.
 *
 * Order: request.ip → x-real-ip → XFF[last] → 'unknown'.
 *
 * Exported for unit testing.
 */
export function extractIp(req) {
  // Vercel runtime — most trusted source when available.
  if (req?.ip) return String(req.ip);

  // x-real-ip — Vercel sets this from the trusted edge.
  const real = req?.headers?.['x-real-ip'];
  if (real) {
    const trimmed = String(real).trim();
    if (trimmed) return trimmed;
  }

  // x-forwarded-for: take the LAST entry (Vercel-appended real IP).
  const xff = req?.headers?.['x-forwarded-for'];
  if (xff) {
    const parts = String(xff)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  return 'unknown';
}

/**
 * The bucket an address is counted in: an IPv4 address itself, an IPv6 address by its /64
 * (the block one subscriber or one VM is handed, so stepping through its 2^64 addresses is
 * still one caller). IPv4 written as IPv6 (`::ffff:a.b.c.d`) is the IPv4 address. Anything
 * that does not parse is counted as it is.
 */
export function ipBucket(ip) {
  const s = String(ip).trim().split('%')[0].toLowerCase();
  if (!s.includes(':')) return s;
  const v4 = s.match(/^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) return v4[1];
  const halves = s.split('::');
  if (halves.length > 2) return s;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 2 && fill === 0)) return s;
  const groups = [...head, ...Array(fill).fill('0'), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * AUDIT R051 M: build a rate-limit key, preferring verified wallet over IP.
 *
 * - With wallet  → `wallet:0x<addr>` (lowercased).
 * - Without      → `ip:<extracted-ip>`, an IPv6 address by its /64 (`ipBucket`).
 *
 * Distinct namespace prefixes prevent any cross-namespace collision (an IP
 * literally `0x...` won't match a wallet bucket).
 *
 * @param {object} req
 * @param {string|null|undefined} walletAddress
 */
export function buildRateLimitKey(req, walletAddress) {
  if (walletAddress && typeof walletAddress === 'string' && walletAddress.length > 0) {
    return `wallet:${walletAddress.toLowerCase()}`;
  }
  return `ip:${ipBucket(extractIp(req))}`;
}

// ── Degraded-mode fallback (2026-06-09) ─────────────────────────────────
// Per-instance fixed-window counter used ONLY when Upstash is unconfigured
// or erroring. Enforces the same { limit, windowSec } per key so the API is
// never silently unthrottled (F1's goal) while a Redis outage can no longer
// 503 the whole read surface. Bounded so a key-spray can't balloon instance
// memory: expired entries are swept on insert pressure, then oldest-inserted
// entries are evicted.
const MEM_MAX_KEYS = 5000;
const memBuckets = new Map(); // key -> { count, resetAt }
let degradedWarned = false;

function warnDegraded(reason) {
  if (degradedWarned) return;
  degradedWarned = true;
  console.error(
    `[ratelimit] DEGRADED MODE — Upstash ${reason}; enforcing per-instance ` +
    'in-memory limits. Set UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN ' +
    'to restore distributed rate limiting.'
  );
}

/**
 * Fixed-window in-memory limiter. Exported for unit testing.
 *
 * @param {string} key
 * @param {number} limit
 * @param {number} windowSec
 * @param {number} [nowMs] injectable clock for tests
 * @param {number} [cost] tokens to consume (default 1) — see checkRateLimit
 * @returns {{ success: boolean, limit: number, remaining: number, reset: number }}
 */
export function memoryRateLimit(key, limit, windowSec, nowMs = Date.now(), cost = 1) {
  let slot = memBuckets.get(key);
  if (!slot || nowMs >= slot.resetAt) {
    if (!memBuckets.has(key) && memBuckets.size >= MEM_MAX_KEYS) {
      for (const [k, v] of memBuckets) {
        if (nowMs >= v.resetAt) memBuckets.delete(k);
      }
      if (memBuckets.size >= MEM_MAX_KEYS) {
        const oldest = memBuckets.keys().next().value;
        if (oldest !== undefined) memBuckets.delete(oldest);
      }
    }
    slot = { count: 0, resetAt: nowMs + windowSec * 1000 };
    memBuckets.set(key, slot);
  }
  slot.count += Math.max(1, Math.floor(cost));
  return {
    success: slot.count <= limit,
    limit,
    remaining: Math.max(0, limit - slot.count),
    reset: slot.resetAt,
  };
}

/** Write X-RateLimit-* headers and the 429 when blocked. */
function applyLimitResult(res, { success, limit, remaining, reset }) {
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, remaining)));
  res.setHeader('X-RateLimit-Reset', String(Math.floor(reset / 1000)));
  if (!success) {
    const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({ error: 'Too many requests' });
    return false;
  }
  return true;
}

// A bucket only the shared store can hold (`sharedOnly`): its limit is a share of an
// upstream plan that every instance spends together (the split's asks of Jupiter,
// aggregator.js), and a per-instance count would let N instances spend N times that
// share. With Upstash missing, erroring or too slow it is refused, not counted here: 503,
// as the breaker sheds, because the service is protecting its upstream, not blaming the
// caller. Too slow: @upstash/ratelimit answers a call that outlasts its timeout (five
// seconds by default) with success: true and reason "timeout", and nothing was counted.
function refuseUnshared(res, identifier) {
  console.error(`[ratelimit] "${identifier}" is held by the shared store only, which is unavailable — refusing (503).`);
  res.status(503).json({ error: 'Service temporarily unavailable' });
  return false;
}

/**
 * Consume rate-limit tokens — one by default, `opts.cost` when a single
 * request represents more than one unit of upstream work (a JSON-RPC batch
 * carries up to N calls and is billed per call, not per POST).
 *
 * Returns true (allowed), false (blocked — 429 already sent).
 *
 * Failure modes (see header comment, PROD OUTAGE FIX 2026-06-09):
 *   - Upstash env vars missing → in-memory fixed-window, same limits
 *   - Upstash request error    → in-memory fixed-window, same limits
 *   - Upstash too slow         → the SDK's own "timeout" success, admitted
 * The first two console.error once per instance; none 503s — unless
 * `opts.sharedOnly`: then all three refuse with 503 (refuseUnshared).
 *
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {{ limit: number, windowSec: number, identifier: string, walletAddress?: string, cost?: number, sharedOnly?: boolean }} opts
 * @returns {Promise<boolean>} true = allowed, false = blocked (response already sent)
 */
export async function checkRateLimit(req, res, opts) {
  const limiter = getLimiter(opts);
  const key = buildRateLimitKey(req, opts.walletAddress);
  const cost = Math.max(1, Math.floor(Number(opts.cost) || 1));

  if (!limiter) {
    if (opts.sharedOnly) return refuseUnshared(res, opts.identifier);
    // No Upstash configured — degraded mode, never a hard outage.
    warnDegraded('not configured');
    return applyLimitResult(
      res,
      memoryRateLimit(`${opts.identifier}:${key}`, opts.limit, opts.windowSec, Date.now(), cost),
    );
  }

  try {
    const { success, limit, remaining, reset, reason } = await limiter.limit(key, { rate: cost });
    if (opts.sharedOnly && reason === 'timeout') return refuseUnshared(res, opts.identifier);
    return applyLimitResult(res, { success, limit, remaining, reset });
  } catch (err) {
    console.error('[ratelimit] upstash error:', err?.message ?? err);
    if (opts.sharedOnly) return refuseUnshared(res, opts.identifier);
    warnDegraded('erroring');
    return applyLimitResult(
      res,
      memoryRateLimit(`${opts.identifier}:${key}`, opts.limit, opts.windowSec, Date.now(), cost),
    );
  }
}

// ── Global circuit-breaker (2026-07-25) ─────────────────────────────────
// Loud-once-per-instance flag per identifier — a tripped breaker must be
// visible in Vercel logs without flooding them during an actual attack.
const globalTripWarned = new Set();

/**
 * Global circuit-breaker — a SECOND limit keyed ONLY by `identifier`, shared
 * across every caller (no per-IP / per-wallet split).
 *
 * checkRateLimit stops ONE abusive source but does nothing about a DISTRIBUTED
 * flood: N botnet IPs each staying under the per-IP cap all sail through and
 * burn metered upstream — Alchemy compute units, third-party aggregator quota,
 * shared-IP reputation. The protocol funds opex from fees, not a treasury, so
 * runaway upstream spend is a real cost risk, not just a nuisance.
 *
 * When aggregate traffic for `identifier` exceeds `limit` per `windowSec`, shed
 * load with 503 + Retry-After. 503 (not the per-client 429) because the service
 * is protecting its upstream budget, not blaming the caller — a legit user
 * caught in the shed should read "try again", not "you are rate limited". On
 * success it sets NO headers, so the per-client X-RateLimit-* that checkRateLimit
 * already wrote stay authoritative.
 *
 * Same Upstash-with-in-memory-fallback machinery as checkRateLimit, so it
 * inherits degraded mode and never turns a Redis blip into a hard outage —
 * except for a `sharedOnly` bucket, refused as checkRateLimit refuses one.
 *
 * @param {import('http').ServerResponse} res
 * @param {{ limit: number, windowSec: number, identifier: string, sharedOnly?: boolean }} opts
 * @returns {Promise<boolean>} true = allowed, false = shed (503 already sent)
 */
export async function checkGlobalLimit(res, opts) {
  const { limit, windowSec, identifier, sharedOnly } = opts;
  // Distinct `-global` suffix so this bucket never collides with the per-IP
  // bucket of the same endpoint; constant key so every caller shares it.
  const globalOpts = { limit, windowSec, identifier: `${identifier}-global` };
  const limiter = getLimiter(globalOpts);
  const KEY = 'global';

  let result;
  if (!limiter) {
    if (sharedOnly) return refuseUnshared(res, globalOpts.identifier);
    warnDegraded('not configured');
    result = memoryRateLimit(`${globalOpts.identifier}:${KEY}`, limit, windowSec);
  } else {
    try {
      result = await limiter.limit(KEY);
    } catch (err) {
      console.error('[ratelimit] upstash error (global):', err?.message ?? err);
      if (sharedOnly) return refuseUnshared(res, globalOpts.identifier);
      warnDegraded('erroring');
      result = memoryRateLimit(`${globalOpts.identifier}:${KEY}`, limit, windowSec);
    }
    if (sharedOnly && result.reason === 'timeout') return refuseUnshared(res, globalOpts.identifier);
  }

  if (!result.success) {
    const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    if (!globalTripWarned.has(identifier)) {
      globalTripWarned.add(identifier);
      console.error(
        `[ratelimit] GLOBAL BREAKER tripped for "${identifier}" ` +
        `(${limit}/${windowSec}s aggregate) — shedding load with 503. ` +
        'Raise the matching *_GLOBAL_RPM env if this is organic traffic.',
      );
    }
    res.status(503).json({ error: 'Service temporarily unavailable' });
    return false;
  }
  return true;
}

// A budget that only the shared store may hold (takeGlobalToken) is refused when the store is
// missing, failing or slow, and nothing else stands in for it.
const BUDGET_TIMEOUT_MS = 1_000;
let budgetClient = null;
/**
 * The budget's own client: one try, and each request cut off at BUDGET_TIMEOUT_MS, so a reply
 * never comes back long after the budget has answered. (The shared client retries five times,
 * over seconds. `retry: false` would still try twice in @upstash/redis 1.38: `retries: 0` is one.)
 */
function getBudgetRedis() {
  if (budgetClient) return budgetClient;
  if (clientBroken || !getRedis()) return null;
  budgetClient = makeClient({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    retry: { retries: 0 },
    signal: () => AbortSignal.timeout(BUDGET_TIMEOUT_MS),
  });
  return budgetClient;
}
function refuseBudget(identifier, why) {
  console.error(`[ratelimit] "${identifier}" budget: the shared store ${why}; refusing.`);
  return false;
}

/**
 * Takes one token from a budget shared by every caller and every instance, keyed only by
 * `identifier`, and answers no one: for upstream work a handler does on its own account (a cache
 * refresh), which no per-request limit counts.
 *
 * Exact: the shared store keeps the time of every admission (a sorted set under its own key, so a
 * request breaker of the same name never spends it), and a token is given only while fewer than
 * `limit` admissions fall in the `windowSec` and BUDGET_TIMEOUT_MS ending now. The limit counts the
 * work started, not the asks: an admission is scored when asked, and its caller starts when the
 * answer comes, up to BUDGET_TIMEOUT_MS later, so each is held that much longer than the window.
 * Then no more than `limit` starts fall in any `windowSec`. Upstash's slidingWindow is not used here:
 * it weighs the window before by its elapsed share and rounds down, so it can admit close to twice
 * `limit` across a window's edge. In one transaction the store drops admissions older than the
 * window, adds this one and counts; past `limit`, this one is taken out again and refused. Two
 * callers racing at the limit can both be refused, never both admitted past it.
 *
 * Shared only. With the store missing, erroring or slower than BUDGET_TIMEOUT_MS this refuses:
 * a count held by one instance would let every instance spend the whole budget. The caller then
 * makes no read and says so. A slow store may still write the admission it refused: when that
 * reply comes, the admission is taken out again. Not always: when the write itself is slow and the
 * take-back reaches the store first, the write lands after it and that admission stays counted
 * for `windowSec` and BUDGET_TIMEOUT_MS (61 s for the vault reader). That only refuses more, never
 * admits more (the independent read, 2026-12-11).
 *
 * @param {{ limit: number, windowSec: number, identifier: string }} opts
 * @returns {Promise<boolean>} true = allowed
 */
export async function takeGlobalToken({ limit, windowSec, identifier }) {
  const redis = getBudgetRedis();
  if (!redis) return refuseBudget(identifier, 'is not configured or could not be made');
  const key = `tegridy:${identifier}-budget:log`;
  const windowMs = windowSec * 1000;
  const heldMs = windowMs + BUDGET_TIMEOUT_MS;
  const now = Date.now();
  const member = `${now}:${randomUUID()}`;
  const deadline = now + BUDGET_TIMEOUT_MS;
  const takeBack = () => redis.zrem(key, member).catch(() => {});
  let answer = null;
  try {
    answer = redis.multi().zremrangebyscore(key, 0, now - heldMs).zadd(key, { score: now, member }).zcard(key).pexpire(key, heldMs).exec();
    const [, , count] = await by(answer, deadline);
    if (Number.isSafeInteger(count) && count <= limit) return true;
    // Over the limit (or an answer that is not a count): this admission is taken back, awaited
    // inside the same second, so a function frozen as soon as it answers cannot lose it. If it is
    // lost all the same it stays counted, which only refuses more.
    await by(takeBack(), deadline).catch(() => {});
    return false;
  } catch (err) {
    // Refused. If the store wrote this admission all the same, it is taken out once its reply (or
    // its failure: the client gives up on a request after a second) comes, awaited for one more
    // second: a write it made counts nothing it did not admit, and the removal is not left to
    // run after the answer.
    if (answer) await by(answer.then(takeBack, takeBack), Date.now() + BUDGET_TIMEOUT_MS).catch(() => {});
    return refuseBudget(identifier, `failed (${err?.message ?? err})`);
  }
}

/**
 * A promise, or a refusal once the deadline (ms since the epoch) passes. An answer that wins the race
 * after the deadline, because the timer's turn had not come yet, is late all the same: refused, and
 * cleaned up as any other refusal (CodeRabbit, 2026-12-11).
 */
async function by(promise, deadline) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${BUDGET_TIMEOUT_MS} ms`)), Math.max(0, deadline - Date.now()));
  });
  try {
    const answer = await Promise.race([promise, late]);
    if (Date.now() > deadline) throw new Error(`no answer in ${BUDGET_TIMEOUT_MS} ms`);
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wrap an existing handler with rate limiting as the first step.
 *
 * @param {{ limit: number, windowSec: number, identifier: string }} opts
 * @param {(req, res) => Promise<any>} handler
 */
export function withRateLimit(opts, handler) {
  return async function rateLimitedHandler(req, res) {
    const ok = await checkRateLimit(req, res, opts);
    if (!ok) return;
    return handler(req, res);
  };
}
