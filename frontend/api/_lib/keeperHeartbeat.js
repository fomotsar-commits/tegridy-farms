// The price robot's heartbeat: what api/keeper-heartbeat.js checks and keeps (roadmap item 13).
//
// THE ROBOT posts one small report a minute (src/lib/solana/keeper/heartbeat.ts): alive, its SOL,
// whether it is held, its last hour of passes and trips, and each gap it has left open. It signs
// it with HMAC-SHA256 over `${timestamp}.${rawBody}` under KEEPER_HEARTBEAT_SECRET, the pattern
// bot/src/venueClient.js and _lib/botLink.js already use.
//
// THE MONITOR (scripts/monitoring/keeperWatch.mjs, run by synthetic-monitor.yml every 30 minutes)
// reads the last report back with a plain GET and sends a Telegram alert when the reports stop or
// say something is wrong. It holds no secret: the report is numbers, addresses and the robot's
// own coin names, all of it readable on chain already (the wallet's balance, its trades, the
// pools' prices). No error text, no file path, no token's own name is ever kept.
//
// WHAT IS REFUSED, AND WHY
//   forged     a wrong or missing signature. Checked before the store is touched, so a flood of
//              forged posts costs an HMAC each and no Redis call.
//   stale      a timestamp more than HEARTBEAT_SKEW_MS from this server's clock either way. A
//              captured report is not a standing "all well".
//   replayed   a report no newer than the last one kept (the same one twice, or an older one).
//   malformed  a signed body that is not a heartbeat, or whose own time is not the signed time.
//   415        anything but text: the signature covers the exact bytes, and Vercel parses a JSON
//              body before a handler runs (botLink.js rebuilds one; this route needs no rebuild).
//   503        while the site holds no secret, or holds one shaped like a wallet key. The heartbeat
//              key is never a funds key; the robot refuses the same shapes, and its own key too.
//
// The store is Upstash Redis (UPSTASH_REDIS_REST_URL / _TOKEN, already set for the rate limiter):
// one key, overwritten each time, kept 14 days.

import { createHmac, timingSafeEqual } from "node:crypto";

export const HEARTBEAT_KEY = "tegridy:keeper-heartbeat:last";
export const HEARTBEAT_KEEP_SEC = 14 * 24 * 3600;
export const HEARTBEAT_MAX_BYTES = 32 * 1024;
export const HEARTBEAT_SKEW_MS = 120 * 1000;
export const HEARTBEAT_MAX_POOLS = 40;
export const SECRET_MIN_CHARS = 32;
/** The edge keeps a GET this long: the monitor reads every 30 minutes, a flood reads the edge. */
export const READ_CACHE_SEC = 15;

const CONFIG_STEP =
  "Set KEEPER_HEARTBEAT_SECRET on the deployment to the same random secret the robot holds (make one with: openssl rand -hex 32; never a wallet key), and UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN.";

/** Must stay byte-identical to `heartbeatSigningString` in src/lib/solana/keeper/heartbeat.ts. */
export function heartbeatSigningString(timestamp, rawBody) {
  return `${timestamp}.${rawBody}`;
}

export function signHeartbeat(secret, timestamp, rawBody) {
  return createHmac("sha256", secret).update(heartbeatSigningString(timestamp, rawBody), "utf8").digest("hex");
}

/**
 * Why the site's secret must not check heartbeats, or null. The robot's own check
 * (heartbeatSecretProblem) also refuses one holding its wallet key; the site never sees that key.
 */
export function secretProblem(secret) {
  const s = typeof secret === "string" ? secret.trim() : "";
  if (!s) return "not set";
  if (s.startsWith("[")) return "a wallet key file";
  if (s.length < SECRET_MIN_CHARS) return "too short";
  if (!/^[A-Za-z0-9+/=_-]+$/.test(s)) return "characters a random secret does not have";
  if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(s) && [43, 44, 86, 87, 88].includes(s.length)) return "shaped like a Solana key or address";
  return null;
}

/** "ok", "stale" (or not a time) or "forged". */
export function verifyHeartbeat({ secret, timestamp, signature, rawBody, now = Date.now() }) {
  if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp)) return "stale";
  if (Math.abs(now - Number(timestamp)) > HEARTBEAT_SKEW_MS) return "stale";
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return "forged";
  const want = Buffer.from(signHeartbeat(secret, timestamp, rawBody), "hex");
  const got = Buffer.from(signature, "hex");
  return got.length === want.length && timingSafeEqual(got, want) ? "ok" : "forged";
}

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HOLDS = new Set([null, "stop-file", "daily-cap", "other"]);
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const orNull = (v, ok) => v === null || ok(v);

/**
 * A heartbeat, field by field, or why not. Only the fields below are kept: anything else a signed
 * body carries is dropped, so the store holds the shape the monitor reads and nothing more.
 */
export function readHeartbeat(b) {
  const no = (error) => ({ ok: false, error });
  if (!b || typeof b !== "object" || Array.isArray(b)) return no("not an object");
  if (b.v !== 1) return no("v must be 1");
  if (!int(b.sentAt, 1_600_000_000_000, 9_999_999_999_999)) return no("sentAt");
  if (!int(b.seq, 1, 1e12)) return no("seq");
  if (!int(b.upSec, 0, 1e10)) return no("upSec");
  if (typeof b.wallet !== "string" || !BASE58_ADDRESS.test(b.wallet)) return no("wallet");
  if (!HOLDS.has(b.hold)) return no("hold");
  if (!orNull(b.sol, (v) => num(v, 0, 1e9))) return no("sol");
  if (!orNull(b.wsol, (v) => num(v, 0, 1e9))) return no("wsol");
  if (!num(b.spentTodaySol, 0, 1e6) || !num(b.maxDailySol, 0, 1e6)) return no("spentTodaySol / maxDailySol");
  const lp = b.lastPass;
  if (!orNull(lp, (v) => v && typeof v === "object" && int(v.agoSec, 0, 1e10) && typeof v.ok === "boolean")) return no("lastPass");
  const h = b.hour;
  if (!h || typeof h !== "object" || !["passes", "failedPasses", "trips", "reverted"].every((k) => int(h[k], 0, 1e7))) return no("hour");
  if (!Array.isArray(b.pools) || b.pools.length > HEARTBEAT_MAX_POOLS) return no("pools");
  const pools = [];
  for (const p of b.pools) {
    if (!p || typeof p !== "object") return no("pools[]");
    if (typeof p.pool !== "string" || !BASE58_ADDRESS.test(p.pool) || typeof p.token !== "string" || !BASE58_ADDRESS.test(p.token)) return no("pools[].pool / token");
    if (typeof p.coin !== "string" || !/^[A-Za-z]{0,12}$/.test(p.coin)) return no("pools[].coin");
    if (!orNull(p.gapPct, (v) => num(v, -1e6, 1e6))) return no("pools[].gapPct");
    if (!int(p.openSec, 0, 1e10) || !int(p.passes, 0, 1e9) || !int(p.pricedOut, 0, 1e9)) return no("pools[] counts");
    pools.push({ pool: p.pool, token: p.token, coin: p.coin, gapPct: p.gapPct, openSec: p.openSec, passes: p.passes, pricedOut: p.pricedOut });
  }
  return {
    ok: true,
    value: {
      v: 1,
      sentAt: b.sentAt,
      seq: b.seq,
      upSec: b.upSec,
      wallet: b.wallet,
      hold: b.hold,
      sol: b.sol,
      wsol: b.wsol,
      spentTodaySol: b.spentTodaySol,
      maxDailySol: b.maxDailySol,
      lastPass: lp === null ? null : { agoSec: lp.agoSec, ok: lp.ok },
      hour: { passes: h.passes, failedPasses: h.failedPasses, trips: h.trips, reverted: h.reverted },
      pools,
    },
  };
}

/** `@upstash/redis` parses JSON on the way out; a plain string is parsed here. */
function storedRecord(v) {
  if (v === null || v === undefined) return null;
  const r = typeof v === "string" ? JSON.parse(v) : v;
  return r && typeof r === "object" && r.heartbeat && typeof r.heartbeat === "object" ? r : null;
}

const header = (req, name) => {
  const v = req.headers?.[name];
  return Array.isArray(v) ? null : v;
};

/**
 * The route's handler. `store` is { get(key), set(key, value, { ex }) } or null; `env` holds
 * KEEPER_HEARTBEAT_SECRET; `now` is the clock. Injected so the tests run the real handler.
 */
export function createKeeperHeartbeatHandler({ store, env, now = Date.now }) {
  return async function keeperHeartbeat(req, res) {
    const method = req.method;
    if (method === "GET" || method === "HEAD") {
      res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${READ_CACHE_SEC}`);
      if (!store) return res.status(503).json({ ok: false, code: "not-configured", operatorStep: CONFIG_STEP });
      let rec;
      try {
        rec = storedRecord(await store.get(HEARTBEAT_KEY));
      } catch {
        return res.status(502).json({ ok: false, code: "store", error: "The heartbeat store could not be read: this says nothing about the robot." });
      }
      if (!rec) return res.status(404).json({ ok: false, code: "never" });
      return res.status(200).json({ ok: true, receivedAt: rec.receivedAt, heartbeat: rec.heartbeat });
    }
    if (method !== "POST") {
      res.setHeader("Allow", "GET, HEAD, POST");
      return res.status(405).json({ ok: false, code: "method" });
    }

    res.setHeader("Cache-Control", "no-store");
    const secret = env?.KEEPER_HEARTBEAT_SECRET;
    if (secretProblem(secret) !== null || !store) {
      return res.status(503).json({ ok: false, code: "not-configured", operatorStep: CONFIG_STEP });
    }
    // Vercel hands a text/plain body over as a string and an octet-stream one as a Buffer, and
    // parses JSON into an object (which is no longer the signed bytes). A heartbeat is ASCII by
    // construction (numbers, base58 and letters), so the string is exactly what was signed.
    const type = String(header(req, "content-type") ?? "").split(";")[0].trim().toLowerCase();
    const body = req.body;
    const textual = (type === "text/plain" && typeof body === "string") || (type === "application/octet-stream" && Buffer.isBuffer(body));
    if (!textual) {
      return res.status(415).json({ ok: false, code: "type", error: "Send the heartbeat as text/plain, exactly as signed." });
    }
    if ((typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.length) > HEARTBEAT_MAX_BYTES) return res.status(413).json({ ok: false, code: "size" });
    const raw = typeof body === "string" ? body : body.toString("utf8");

    const timestamp = header(req, "x-keeper-timestamp");
    const verdict = verifyHeartbeat({ secret: secret.trim(), timestamp, signature: header(req, "x-keeper-signature"), rawBody: raw, now: now() });
    if (verdict !== "ok") return res.status(401).json({ ok: false, code: verdict });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return res.status(400).json({ ok: false, code: "malformed", error: "not JSON" });
    }
    const read = readHeartbeat(parsed);
    if (!read.ok) return res.status(400).json({ ok: false, code: "malformed", error: read.error });
    if (String(read.value.sentAt) !== timestamp) return res.status(400).json({ ok: false, code: "malformed", error: "sentAt is not the signed time" });

    try {
      const prev = storedRecord(await store.get(HEARTBEAT_KEY));
      if (prev && Number(prev.heartbeat.sentAt) >= read.value.sentAt) return res.status(409).json({ ok: false, code: "replayed" });
      await store.set(HEARTBEAT_KEY, JSON.stringify({ receivedAt: now(), heartbeat: read.value }), { ex: HEARTBEAT_KEEP_SEC });
    } catch {
      return res.status(502).json({ ok: false, code: "store", error: "The heartbeat store could not be written." });
    }
    return res.status(200).json({ ok: true });
  };
}

let redis = null;
/** The Upstash store the rate limiter already uses, or null when it is not configured. */
export async function upstashStore(env = process.env) {
  if (redis) return redis;
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const { Redis } = await import("@upstash/redis");
  redis = new Redis({ url, token });
  return redis;
}
