// AUDIT FE-CRIT-01: shared infrastructure for the DEX-aggregator proxies.
//
// Background: every entry under `vercel.json#rewrites` that pointed at a
// third-party host (api.odos.xyz, api.cow.fi, li.quest, …) was an open
// proxy. Anyone could `curl https://tegridyfarms.vercel.app/api/odos/<arbitrary>`
// to:
//   - burn the upstream quota associated with our Vercel IP
//   - send arbitrary POST bodies through our trusted origin (potential
//     credential / CSRF amplification toward the upstream)
//   - have the upstream response served back through our origin (cookies,
//     referer policy, edge-cached for other users)
//
// This module replaces those passive rewrites with serverless wrappers
// that enforce, in order:
//   1. Method allowlist  — only GET + POST (most aggregators use one).
//   2. Origin allowlist  — fail-closed in production, permissive in dev.
//   3. Rate limit        — Upstash sliding window, per-IP, configurable.
//   4. Path allowlist    — regex / exact-prefix per provider, decode-then-
//                          check to defeat URL-encoded traversal.
//   5. Body cap          — 32 KB POST cap; readBoundedText for upstream.
//   6. Query allowlist   — explicit per-call set; no ?key passthrough.
//   7. Response cleanup  — strip Set-Cookie + Authorization-related headers,
//                          collapse upstream errors to opaque 502.
//
// Each provider file exports a default handler that calls runProxy with its
// own config. Tests mock checkRateLimit + globalThis.fetch.

import { checkRateLimit, checkGlobalLimit } from "./ratelimit.js";
import { bumpUsageCount } from "./usageCount.js";
import { readBoundedText, MAX_RESPONSE_BYTES } from "./bodycap.js";
import { logSafe } from "./logSafe.js";

// AUDIT FE-CRIT-01: keep the body cap tight. Quote APIs accept small JSON
// payloads (a few KB). 32 KB leaves comfortable headroom while staying far
// below the body-cap-vs-JSON-bomb threshold the upstream readBoundedText
// caps at on the response side.
export const MAX_REQUEST_BODY_SIZE = 32 * 1024;

// AUDIT FIX F1 (2026-05-25): treat Vercel preview AND production as "prod-like".
// Vercel preview deploys inherit the production env (incl. secrets) but DO NOT
// set NODE_ENV=production, so a bare `NODE_ENV !== "production"` check left the
// origin gate WIDE OPEN on every preview URL — anyone could curl the preview
// origin to burn the upstream aggregator quota or amplify arbitrary POSTs
// through our trusted origin. Mirrors the prod-like gate in
// supabase-proxy.js:172-174 and auth/me.js.
function isProdLikeEnv() {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "preview" ||
    process.env.VERCEL_ENV === "production"
  );
}

// Origin allowlist mirroring alchemy.js / opensea.js / orderbook.js. Kept
// in one place so security policy doesn't drift between proxies.
//
// This is also the credentialed set for every `?resource=` handler that
// imports isOriginAllowed (alerts, botLink, commerce, referrals).
// 2026-09-23: `memetic.fun` + `www.memetic.fun` removed — they serve the Island
// Lab, not this venue. See auth/siwe.js.
function buildAllowedOrigins() {
  const set = new Set([
    "https://memetics.finance",
    "https://www.memetics.finance",
    "https://tegridyfarms.vercel.app",
  ]);
  if (process.env.ALLOWED_ORIGIN) set.add(process.env.ALLOWED_ORIGIN);
  // Only widen to localhost in genuine dev — never on a prod-like (preview /
  // production) deploy, where an attacker-supplied `Origin: http://localhost`
  // header would otherwise pass the gate.
  if (!isProdLikeEnv()) {
    set.add("http://localhost:8742");
    set.add("http://localhost:3000");
    set.add("http://localhost:5173");
  }
  return set;
}

// AUDIT FE-CRIT-01: fail-closed origin gate. In production, an empty Origin
// (which can happen on direct curl) is treated as a non-allowed origin and
// rejected with 403 — the proxies are only meant for browser-originated
// fetches from our app.
// AUDIT FIX FRESH-2026: F-FRESH-5 — DELETE the `*.vercel.app` preview-regex
//         branch. Pre-fix any vercel.app origin (e.g. `attacker.vercel.app`
//         deployed by anyone) passed the gate in preview-env, letting any
//         tenant abuse the aggregator quota. Pattern of record: Vercel's
//         own next-cors / AWS API Gateway CORS / Cloudflare CORS all use
//         explicit allowlists, NOT regex wildcards. Preview deploys must
//         add their origin via the `ALLOWED_ORIGINS` env var (already
//         supported by `buildAllowedOrigins`).
// Exported so the `?resource=` branches can enforce the SAME gate. Those branches are
// dispatched from aggregator.js before `runProxy` ever runs, so they do not inherit the
// 403 below and each one has to apply it itself — importing this keeps the prod-like
// fail-closed rule and the ALLOWED_ORIGIN env override in exactly one place.
export function isOriginAllowed(origin) {
  const allowed = buildAllowedOrigins();
  // AUDIT FIX F1: fail-closed on prod-like (production + Vercel preview), not
  // just NODE_ENV==="production". See isProdLikeEnv() above.
  if (!isProdLikeEnv()) return true;
  return allowed.has(origin);
}

// AUDIT FIX 2026-08-24: request-level gate, for the `?resource=` branches.
//
// The 2026-07-10 allowance inside runProxy already knew that same-origin
// browser GET/HEAD requests carry NO Origin header — browsers only send Origin
// for cross-origin requests and for non-GET methods. But every `?resource=`
// branch dispatches BEFORE runProxy and re-implemented the gate as a bare
// `isOriginAllowed(req.headers?.origin || "")`, which 403'd every same-origin
// GET in production: the launch heat gate, launch-radar, launcher-outcomes,
// alerts, referrals, commerce and airdrop reads were all dead for real users.
// It survived every check because dev/CI skip the gate (isProdLikeEnv() false)
// and every curl probe hand-set an Origin header, which passes.
//
// Absent-Origin safe methods are admitted only when Sec-Fetch-Site agrees:
// browsers send it on every request ("same-origin" for the app's own fetches,
// "none" for a typed/bookmarked URL) and page script cannot forge it, so a
// hostile page's no-cors GET (which also omits Origin) arrives as "cross-site"
// and is rejected. Clients that send neither header (curl) pass the gate and
// are bounded by the per-IP + global rate limits — the only control that ever
// actually applied to them, since Origin is freely forgeable outside a browser.
//
// State-changing methods are unchanged: browsers always send Origin on POST,
// so the CSRF-shaped protection stays exactly as strict as before.
export function isRequestOriginAllowed(req) {
  const method = String(req.method || "").toUpperCase();
  const origin = req.headers?.origin || "";
  if ((method === "GET" || method === "HEAD") && !origin) {
    const site = String(req.headers?.["sec-fetch-site"] || "").toLowerCase();
    return site === "" || site === "same-origin" || site === "none";
  }
  return isOriginAllowed(origin);
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  const allowed = buildAllowedOrigins();
  const fallback = process.env.ALLOWED_ORIGIN || "https://tegridyfarms.vercel.app";
  res.setHeader("Access-Control-Allow-Origin", allowed.has(origin) ? origin : fallback);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
}

// Decode-then-check path guard mirroring opensea.js#isAllowedPath. URL
// encoding is rejected outright so an attacker can't smuggle traversal via
// %2F..%2F or similar.
function isPathSafe(p) {
  if (typeof p !== "string" || p.length === 0) return false;
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return false; }
  if (decoded !== p) return false;
  if (decoded.includes("..")) return false;
  if (decoded.includes("//")) return false;
  // Reject leading slash — Vercel catch-all delivers the path without one.
  if (decoded.startsWith("/")) return false;
  return true;
}

function pickQueryParams(query, allowedKeys, _pathSegments) {
  const out = new URLSearchParams();
  for (const k of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(query, k)) {
      const v = query[k];
      if (v == null) continue;
      // URLSearchParams accepts repeated values — preserve them only when
      // explicit (each entry validated individually).
      if (Array.isArray(v)) {
        for (const e of v) if (e !== undefined && e !== null) out.append(k, String(e));
      } else {
        out.set(k, String(v));
      }
    }
  }
  return out;
}

/** True when an upstream error body is JSON whose `errorCode` is one of `codes`. */
function noRouteCode(bodyText, codes) {
  try {
    const parsed = JSON.parse(bodyText);
    return Boolean(parsed) && typeof parsed.errorCode === "string" && codes.includes(parsed.errorCode);
  } catch {
    return false;
  }
}

/**
 * Read incoming POST body with a hard cap so a misbehaving caller cannot
 * stream gigabytes through the lambda. Returns the parsed JSON or throws.
 *
 * Vercel's default body parser already populates req.body for JSON, so we
 * stringify-and-measure that. If it exceeds the cap, return null so the
 * caller can 413.
 */
function getBodyOrTooLarge(req) {
  if (req.method !== "POST") return { body: undefined, tooLarge: false };
  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
  if (raw.length > MAX_REQUEST_BODY_SIZE) return { body: undefined, tooLarge: true };
  let parsed = req.body;
  if (typeof req.body === "string") {
    try { parsed = JSON.parse(req.body); } catch { return { body: undefined, tooLarge: false, parseError: true }; }
  }
  return { body: parsed, tooLarge: false };
}

/**
 * Build the upstream URL from a Vercel `[...path].js` query.
 *
 * Vercel binds the catch-all to `query.path`, which arrives as either a
 * single string or an array of segments. We rebuild the path as a `/`-joined
 * string AFTER per-segment safety checks; nothing from `req.url` ever reaches
 * the upstream.
 */
function extractCatchAllPath(query) {
  const raw = query?.path;
  if (raw == null) return "";
  if (Array.isArray(raw)) return raw.join("/");
  return String(raw);
}

/**
 * Run a hardened proxy request.
 *
 * @param {object} cfg
 * @param {string} cfg.identifier         — rate-limit bucket identifier.
 * @param {string} cfg.upstreamBase       — e.g. "https://api.odos.xyz".
 * @param {() => object} [cfg.resolveUpstream] — read per request; returns
 *   { upstreamBase, extraHeaders?, fallback? } in place of the two cfg fields.
 *   `fallback` = { upstreamBase, extraHeaders?, onStatus: number[] }: the SAME
 *   request is sent there once when the first host answers one of onStatus.
 * @param {(string[]) => boolean} cfg.matchPath — receives the path segments,
 *   returns true if the path is on the allowlist.
 * @param {Set<string>} cfg.allowedMethods — typically new Set(["GET","POST"]).
 * @param {string[]} cfg.allowedQuery     — query keys to forward upstream.
 * @param {object} [cfg.extraHeaders]     — extra request headers (e.g. kyber X-Client-Id).
 * @param {number} [cfg.rateLimit=60]     — req/window limit.
 * @param {number} [cfg.rateWindowSec=60] — window size.
 * @param {(segments: string[], query: object) => string | null} [cfg.edgeCache]
 *   — the Cache-Control for a read the edge may share, or null. Asked only for a
 *   200 answer to a GET; every other answer is private, no-store.
 * @param {(segments: string[], query: object) => { identifier: string, limit: number, globalLimit: number, windowSec: number } | null} [cfg.pathLimit]
 *   — a bucket of a path's own (or of a request its query marks), checked before the
 *   provider's: per IP (`limit`) and in total (`globalLimit`), each a window of
 *   `windowSec`. Null: the provider's alone.
 */
/** Why a trade call failed, as the day's totals name it: a status class, never upstream text. */
export function failReason(status) {
  if (status === 429) return "http-429";
  if (status >= 500) return "http-5xx";
  if (status >= 400) return "http-4xx";
  return "http-other";
}

/** A thrown fetch: the 8-second budget ran out, or the network failed. */
export function thrownReason(err) {
  return err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "network";
}

// The day's totals (usage_counts, _lib/usageCount.js): each failed trade call by provider, call
// and reason ("proxy-fail"), and each build asked for, with or without the venue's fee
// ("proxy-build"). cfg.tradeCall names a trade call; anything else is not counted. A count is
// waited on for at most 800 ms, and only on a failure or a build.
const COUNT_WAIT_MS = 800;
function tradeCallOf(cfg, segments, method, query, body) {
  if (!cfg.tradeCall) return null;
  try {
    return cfg.tradeCall(segments, method, query || {}, body) || null;
  } catch {
    return null;
  }
}

export async function runProxy(req, res, cfg) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();

  // Method allowlist
  const methods = cfg.allowedMethods || new Set(["GET", "POST"]);
  if (!methods.has(req.method)) {
    res.setHeader("Allow", [...methods].join(", "));
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Origin allowlist (fail-closed in production).
  // AUDIT FIX 2026-07-10: same-origin browser GET/HEAD requests carry NO Origin
  // header, so a fail-closed empty-Origin gate 403'd every legitimate
  // same-origin quote fetch on production (dev is permissive, which hid this).
  // AUDIT FIX 2026-08-24: that allowance now lives in isRequestOriginAllowed —
  // shared with every `?resource=` branch, which had each re-implemented the
  // gate WITHOUT it — and tightened with the Sec-Fetch-Site check.
  if (!isRequestOriginAllowed(req)) {
    return res.status(403).json({ error: "Origin not allowed" });
  }

  // A path with a bucket of its own (cfg.pathLimit) is held to it FIRST, per IP and in total:
  // a request it refuses spends nothing of the provider's buckets, so asking that one path
  // again and again cannot use up what the provider's other paths share. pathLimit answers
  // an exact path only, so reading the path before the path checks below admits nothing
  // they refuse; a request it admits is still held to the provider's buckets after it.
  // Its bucket is a share of the provider's plan, which every instance spends together:
  // only the shared store holds it (sharedOnly), so with Upstash missing or failing the
  // path is refused rather than counted per instance (_lib/ratelimit.js refuseUnshared).
  const askedPath = extractCatchAllPath(req.query).split("/").filter(Boolean);
  let call = tradeCallOf(cfg, askedPath, req.method, req.query, undefined);
  const countFail = (reason) =>
    call ? bumpUsageCount("proxy-fail", `${cfg.identifier}:${call.call}:${reason}`, { timeoutMs: COUNT_WAIT_MS }) : Promise.resolve();
  const own = cfg.pathLimit ? cfg.pathLimit(askedPath, req.query || {}) : null;
  if (own) {
    if (!(await checkRateLimit(req, res, { limit: own.limit, windowSec: own.windowSec, identifier: own.identifier, sharedOnly: true }))) return countFail("limited");
    if (!(await checkGlobalLimit(res, { limit: own.globalLimit, windowSec: own.windowSec, identifier: own.identifier, sharedOnly: true }))) return countFail("busy");
  }

  // Rate limit (Upstash). Fails closed in production via _lib/ratelimit.js.
  const allowed = await checkRateLimit(req, res, {
    limit: cfg.rateLimit ?? 60,
    windowSec: cfg.rateWindowSec ?? 60,
    identifier: cfg.identifier,
  });
  if (!allowed) return countFail("limited");

  // AUDIT 2026-07-25: global circuit-breaker. Per-IP limits don't stop a
  // distributed flood from draining a provider's quota or poisoning our
  // shared-IP reputation with it. Cap TOTAL traffic per provider (cfg.identifier
  // keys its own bucket) and shed with 503 past the aggregate ceiling. Override
  // per provider via cfg.globalLimit, or fleet-wide via AGGREGATOR_GLOBAL_RPM.
  const underGlobalCap = await checkGlobalLimit(res, {
    limit: cfg.globalLimit ?? (Number(process.env.AGGREGATOR_GLOBAL_RPM) || 600),
    windowSec: cfg.rateWindowSec ?? 60,
    identifier: cfg.identifier,
  });
  if (!underGlobalCap) return countFail("busy");

  // Path allowlist
  const rawPath = extractCatchAllPath(req.query);
  if (!isPathSafe(rawPath)) {
    return res.status(404).json({ error: "Not found" });
  }
  const segments = rawPath.split("/").filter(Boolean);
  if (segments.length === 0 || !cfg.matchPath(segments)) {
    return res.status(404).json({ error: "Not found" });
  }


  // Body cap (POST only)
  const { body: reqBody, tooLarge, parseError } = getBodyOrTooLarge(req);
  if (tooLarge) {
    return res.status(413).json({ error: "Request body too large" });
  }
  if (parseError) {
    return res.status(400).json({ error: "Malformed JSON body" });
  }

  // With the body read, a build says whether it carries the venue's fee. Counted while the
  // upstream answers, so the swap waits on nothing extra.
  call = tradeCallOf(cfg, segments, req.method, req.query, reqBody);
  const asked =
    call && call.fee !== undefined
      ? bumpUsageCount("proxy-build", `${cfg.identifier}:${call.call}:${call.fee === true ? "fee" : call.fee === false ? "no-fee" : "na"}`, { timeoutMs: 1500 })
      : Promise.resolve();
  const failed = async (reason) => {
    await asked;
    await countFail(reason);
  };

  // Host and extra headers: fixed per provider, or chosen per request by
  // cfg.resolveUpstream (Jupiter: keyed host when its server-only key is set).
  const target = cfg.resolveUpstream ? cfg.resolveUpstream() : cfg;

  // Build upstream URL — rebuild from validated parts only. Never reflect
  // req.url's query verbatim.
  const allowedParams = pickQueryParams(req.query || {}, cfg.allowedQuery || [], segments);
  const upstreamUrl = (base) => {
    const upstream = new URL(`${base}/${segments.join("/")}`);
    for (const [k, v] of allowedParams.entries()) upstream.searchParams.append(k, v);
    return upstream.toString();
  };

  // Build outbound headers — Authorization / Cookie / Set-Cookie are NOT
  // proxied. Only a small set of upstream-required headers passes through.
  const outHeaders = (extraHeaders) => {
    const headers = { Accept: "application/json", ...(extraHeaders || {}) };
    if (req.method === "POST") {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  };

  let upstreamRes;
  try {
    // AUDIT FIX 2026-08-25: hard upstream budget. This ONE fetch serves every
    // proxied provider (odos/cow/lifi/kyber/openocean/paraswap/swapapi/jupiter),
    // and none of them carried a timeout — a hung upstream held the function
    // open to the platform's own kill (10s on Hobby), burning the whole budget
    // to say nothing. 8s turns that into a clean 502 with time to spare;
    // heat.js models the same pattern with its own tighter budget. A fallback
    // try shares the same 8s, so it can never outrun the platform's kill.
    const signal = AbortSignal.timeout(8000);
    const send = (base, extraHeaders) => {
      const fetchOpts = { method: req.method, headers: outHeaders(extraHeaders), signal };
      if (req.method === "POST") {
        fetchOpts.body = JSON.stringify(reqBody ?? {});
      }
      return fetch(upstreamUrl(base), fetchOpts);
    };
    upstreamRes = await send(target.upstreamBase, target.extraHeaders);
    // Only a status the provider names as "refused before it ran" is tried again,
    // once. Never a timeout, a network error or a 5xx: a POST may have landed.
    const fallback = target.fallback;
    if (fallback && fallback.onStatus.includes(upstreamRes.status)) {
      console.warn(`[${cfg.identifier}] upstream HTTP ${upstreamRes.status}; retrying once on ${fallback.upstreamBase}`);
      // cancel() answers with a promise; a rejection there must not surface as unhandled.
      Promise.resolve(upstreamRes.body?.cancel?.()).catch(() => {});
      upstreamRes = await send(fallback.upstreamBase, fallback.extraHeaders);
    }
  } catch (err) {
    console.error(`[${cfg.identifier}] proxy fetch error:`, logSafe(err));
    await failed(thrownReason(err));
    return res.status(502).json({ error: "Upstream service error" });
  }

  // Bounded read protects against gzip bombs / OOM.
  let bodyText;
  try {
    const { text, truncated } = await readBoundedText(upstreamRes, MAX_RESPONSE_BYTES);
    if (truncated) {
      console.error(`[${cfg.identifier}] upstream over-cap`);
      await failed("too-large");
      return res.status(502).json({ error: "Upstream response too large" });
    }
    bodyText = text;
  } catch (err) {
    console.error(`[${cfg.identifier}] read error:`, logSafe(err));
    await failed("read-error");
    return res.status(502).json({ error: "Upstream service error" });
  }

  // AUDIT FIX 2026-05-26 [H-22] — force JSON response Content-Type + nosniff.
  // Pre-fix the proxy reflected the upstream Content-Type verbatim, so a
  // compromised aggregator returning `text/html` would be rendered as HTML by
  // any browser that hit the proxy URL directly (XSS pivot via our trusted
  // origin). All seven aggregator providers contract JSON responses; force
  // application/json + X-Content-Type-Options: nosniff so the browser cannot
  // be tricked into HTML interpretation regardless of upstream behavior.
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // AUDIT FE-CRIT-01: explicitly DO NOT forward Set-Cookie or Authorization
  // headers. Cache header is private, no-store, except a 200 answer to a GET the
  // provider names as shareable (cfg.edgeCache). An error is never kept at the edge.
  const shared = upstreamRes.ok && req.method === "GET" && cfg.edgeCache ? cfg.edgeCache(segments, req.query || {}) : null;
  res.setHeader("Cache-Control", shared || "private, no-store");

  if (!upstreamRes.ok) {
    // Log real upstream status server-side; surface a generic 502 to clients.
    console.error(`[${cfg.identifier}] upstream HTTP ${upstreamRes.status}:`, logSafe(bodyText.slice(0, 500)));
    // One exception, opted into per provider: "there is no route" is an ANSWER, not an
    // outage, and a caller that cannot tell the two apart treats a down aggregator as
    // "this token has no market". Only a fixed string goes back, never upstream text.
    if (upstreamRes.status === 400 && cfg.noRouteErrorCodes && noRouteCode(bodyText, cfg.noRouteErrorCodes)) {
      await failed("no-route");
      return res.status(404).json({ error: "No route", code: "NO_ROUTE" });
    }
    await failed(failReason(upstreamRes.status));
    return res.status(502).json({ error: "Upstream service error" });
  }

  await asked;
  return res.status(200).send(bodyText);
}

// Exported for unit testing.
export const __test__ = {
  isPathSafe,
  isOriginAllowed,
  buildAllowedOrigins,
  pickQueryParams,
  extractCatchAllPath,
};
