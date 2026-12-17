// ═══ /api/analytics — first-party analytics sink ═══
//
// WHY THIS EXISTS
// ---------------
// `frontend/src/lib/analytics.ts` has been built, consent-gated and sanitised
// for a long time, but `VITE_ANALYTICS_ENDPOINT` was never set, so every event
// it batched was dropped on the floor. The protocol therefore has NO traffic
// number of any kind — no uniques, no funnel, no denominator under any claim
// about adoption. This is the missing half.
//
// WHY A DEDICATED FUNCTION (Vercel Hobby caps serverless functions at 12)
// ----------------------------------------------------------------------
// Neither existing candidate fits, and forcing it into one would be worse than
// spending a slot:
//   * `v1/index.js` is a READ-ONLY NFT data API keyed on `?route=`. Adding a
//     write path there mixes methods, rate-limit profiles and body handling.
//   * `supabase-proxy.js` REQUIRES a SIWE JWT so PostgREST applies RLS as the
//     user. Analytics is anonymous BY DESIGN — the entire point is measuring
//     visitors who never connect a wallet, and those have no JWT.
// This takes the count from 10 to 11 of 12.
//
// PRIVACY — this endpoint enforces a PUBLISHED promise
// ----------------------------------------------------
// PrivacyPage.tsx §3 tells every visitor that event records "do NOT include
// your wallet address". That is a claim, and claims in this repo are supposed
// to be backed by something that fails closed. So an event whose properties
// contain anything address-shaped is REJECTED, and the response reports how
// many were rejected rather than silently dropping them — a silent scrub would
// make a leak invisible, which is the failure mode, not the fix.
//
// Migration `013_analytics_events.sql` carries an EVM-address CHECK as a
// database backstop. It deliberately does NOT carry a base58 check; see that
// file for why substring matching is the wrong tool there.
//
// NOTHING KEPT PAST 90 DAYS (owner, 2026-10-03)
// ---------------------------------------------
// The Privacy page says an event is kept for 90 days and then deleted
// automatically. Rows are deleted once they are 90 days old: hourly by
// .github/workflows/error-retention.yml, and here, after a stored batch, at
// most once an hour per instance, as a backstop (api/_lib/errorPurge.js, one
// delete for both). A failed backstop purge never changes the answer to the
// browser. Until migration 027 grants service_role DELETE, the purge is refused
// and logs once per instance; the stored batch stands.

import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, checkGlobalLimit } from "./_lib/ratelimit.js";
import { logSafe } from "./_lib/logSafe.js";
import { purgeExpiredAnalyticsEvents } from "./_lib/errorPurge.js";
import { containsAddress } from "./_lib/addressShape.js";
import { analyticsChangeOpen } from "./_lib/analyticsPolicy.js";
import { bumpUsageCount } from "./_lib/usageCount.js";

// The client batches up to 200 events; each is small. 64 KB is generous for a
// full batch and still bounds a hostile caller.
export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

let _client = null;
function supabase() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return null;
  if (!_client) _client = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  return _client;
}

// Origin allowlist — same shape as every other gated surface here, and covered
// by `__tests__/canonical-origin.test.js`, which fails the build if the
// canonical origin is missing OR if a domain the project does not own appears.
function buildAllowedOrigins() {
  const set = new Set([
    "https://memetics.finance",
    "https://www.memetics.finance",
    "https://tegridyfarms.vercel.app",
  ]);
  if (process.env.NODE_ENV === "development") {
    set.add("http://localhost:8742");
    set.add("http://localhost:3000");
    set.add("http://localhost:5173");
  }
  const env = process.env.ALLOWED_ORIGINS;
  if (env) for (const o of env.split(",").map((s) => s.trim()).filter(Boolean)) set.add(o);
  return set;
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  const allowed = buildAllowedOrigins();
  res.setHeader("Vary", "Origin");
  // No credentials header: this endpoint neither reads nor sets cookies, and a
  // credentialed grant it does not need is a grant it should not have.
  if (allowed.has(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

// The rule lives in _lib/addressShape.js, shared with the browser's track(), which
// drops such an event before it is sent. Keys are scanned too (TF-034). The base58
// test is whole-value, which is why it lives here and not in a database CHECK.
// Re-exported for the tests here: the privacy promise is the thing most worth pinning.
export { containsAddress };

const MAX_EVENTS_PER_BATCH = 200;
/** The browser's id for one event (analytics.ts): a resend of it is stored once (migration 038). */
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The visit total's ceiling, for every visitor together: far above real traffic, it bounds a flood. */
const VISITS_PER_MINUTE = 600;

/** The backstop purge runs at most this often per instance; the hourly workflow is the main one. */
const PURGE_EVERY_MS = 60 * 60_000;
/** A short ceiling: this runs before the answer to the browser. */
const PURGE_TIMEOUT_MS = 3_000;
let lastPurgeAt = -Infinity;
let purgeWarned = false;

async function backstopPurge() {
  const now = Date.now();
  if (now - lastPurgeAt < PURGE_EVERY_MS) return;
  lastPurgeAt = now;
  const r = await purgeExpiredAnalyticsEvents({
    supabaseUrl: SUPABASE_URL,
    serviceKey: SUPABASE_SERVICE_KEY,
    nowMs: now,
    timeoutMs: PURGE_TIMEOUT_MS,
  });
  if (!r.ok && !purgeWarned) {
    purgeWarned = true;
    console.error(
      `[analytics] backstop 90-day purge failed (${r.reason}${r.code ? ` ${r.code}` : ""}); ` +
        "the hourly error-retention workflow is the main purge. 42501 means migration 027 has not been applied.",
    );
  }
}

/**
 * Validate one event. Returns `{ ok: true, row }` or `{ ok: false, reason }`.
 * Exported for tests.
 */
export function validateEvent(e) {
  if (!e || typeof e !== "object") return { ok: false, reason: "not-an-object" };
  const { event, properties, sessionId, timestamp } = e;

  if (typeof event !== "string" || event.length < 1 || event.length > 64) {
    return { ok: false, reason: "bad-event-name" };
  }
  if (typeof sessionId !== "string" || sessionId.length < 1 || sessionId.length > 128) {
    return { ok: false, reason: "bad-session-id" };
  }
  const props = properties === undefined ? {} : properties;
  if (props === null || typeof props !== "object" || Array.isArray(props)) {
    return { ok: false, reason: "bad-properties" };
  }
  // The session id is opaque by construction (see analytics.ts) — but if a
  // caller ever puts an address there, it is still an address.
  // AUDIT FIX TF-033: the event NAME was never scanned. It is a caller-supplied
  // string of up to 64 chars, which comfortably holds a 42-char EVM address or a
  // 32-44 char Solana pubkey, and it is stored verbatim in the `event` column —
  // outside the reach of the properties-only DB backstop.
  if (containsAddress(event) || containsAddress(sessionId) || containsAddress(props)) {
    return { ok: false, reason: "address-shaped-value" };
  }

  const ts = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(ts)) return { ok: false, reason: "bad-timestamp" };
  const { eventId } = e;
  if (eventId !== undefined && (typeof eventId !== "string" || !EVENT_ID.test(eventId))) {
    return { ok: false, reason: "bad-event-id" };
  }

  return {
    ok: true,
    row: {
      event,
      properties: props,
      session_id: sessionId,
      // The browser's clock, kept beside the server's (occurred_at is stamped on receipt).
      client_occurred_at: new Date(ts).toISOString(),
      client_event_id: eventId === undefined ? null : eventId.toLowerCase(),
    },
  };
}

/**
 * What a batch stores: the server's time in occurred_at for every row, the browser's kept
 * beside it. A repeated event id, in this batch or an earlier one, is dropped by the
 * upsert's ON CONFLICT DO NOTHING (migration 038's unique index).
 */
export function rowsToStore(valid, receivedAtIso) {
  return valid.map((r) => ({ ...r, occurred_at: receivedAtIso }));
}

/** The shape before migration 038: the browser's time in occurred_at, no event id. */
export function legacyRow(r) {
  return { event: r.event, properties: r.properties, session_id: r.session_id, occurred_at: r.client_occurred_at };
}

/** PostgREST's answer while 038's two columns or its unique index are missing. */
export function isBefore038(error) {
  const code = String(error?.code ?? "");
  const msg = String(error?.message ?? "");
  return code === "PGRST204" || code === "42703" || code === "42P10" || /client_event_id|client_occurred_at/.test(msg);
}

let before038Warned = false;

/**
 * The visit total (src/lib/visitCount.ts): one bare POST per page load, sent without consent
 * because it carries nothing. Nothing is read from the request but its origin; no per-visitor
 * limit (that would read the IP), only one ceiling for everyone. Nothing counted before the
 * Privacy page's date.
 */
async function countVisit(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!buildAllowedOrigins().has(req.headers?.origin || "")) {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  if (!analyticsChangeOpen(Date.now())) return res.status(204).end();
  const underCap = await checkGlobalLimit(res, { limit: VISITS_PER_MINUTE, windowSec: 60, identifier: "visit" });
  if (!underCap) return;
  await bumpUsageCount("visit", "", { supabaseUrl: SUPABASE_URL, serviceKey: SUPABASE_SERVICE_KEY });
  return res.status(204).end();
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.query?.visit === "1") return countVisit(req, res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Origin-gated like every other write surface. An analytics endpoint that
  // accepts from anywhere is a free write primitive against our own database.
  const origin = req.headers?.origin || "";
  if (!buildAllowedOrigins().has(origin)) {
    return res.status(403).json({ error: "Origin not allowed" });
  }

  // Higher than the auth endpoints because a single tab legitimately flushes
  // every 10s, and a burst on navigation is normal.
  const allowed = await checkRateLimit(req, res, {
    limit: 60, windowSec: 60, identifier: "analytics",
  });
  if (!allowed) return;

  const db = supabase();
  if (!db) {
    // Say so rather than 200-ing into the void. A sink that reports success
    // while storing nothing is how this project ended up with no traffic
    // number in the first place.
    return res.status(503).json({ error: "Analytics sink not configured" });
  }

  const events = req.body?.events;
  if (!Array.isArray(events)) return res.status(400).json({ error: "Expected { events: [] }" });
  if (events.length === 0) return res.status(200).json({ accepted: 0, rejected: 0 });
  if (events.length > MAX_EVENTS_PER_BATCH) {
    return res.status(413).json({ error: `Batch too large (max ${MAX_EVENTS_PER_BATCH})` });
  }

  const rows = [];
  const rejected = {};
  for (const e of events) {
    const r = validateEvent(e);
    if (r.ok) rows.push(r.row);
    else rejected[r.reason] = (rejected[r.reason] || 0) + 1;
  }

  if (rows.length === 0) {
    return res.status(200).json({ accepted: 0, rejected: events.length, reasons: rejected });
  }

  const stored = rowsToStore(rows, new Date().toISOString());
  let { error } = await db
    .from("analytics_events")
    .upsert(stored, { onConflict: "client_event_id", ignoreDuplicates: true });
  if (error && isBefore038(error)) {
    if (!before038Warned) {
      before038Warned = true;
      console.error("[analytics] migration 038 is not applied: storing the old shape (browser time, no event id, repeats kept).");
    }
    ({ error } = await db.from("analytics_events").insert(rows.map(legacyRow)));
  }
  if (error) {
    console.error("[analytics] insert failed:", logSafe(error.message));
    // 503 rather than 500: the client re-queues (bounded at 200) and a later
    // flush succeeds once the migration is applied or the blip passes.
    return res.status(503).json({ error: "Analytics sink unavailable" });
  }

  // Never throws (errorPurge.js returns every outcome as a value); the catch is a belt.
  try {
    await backstopPurge();
  } catch {
    // the stored batch stands; the hourly workflow purges
  }

  return res.status(200).json({
    accepted: rows.length,
    rejected: events.length - rows.length,
    ...(Object.keys(rejected).length ? { reasons: rejected } : {}),
  });
}
