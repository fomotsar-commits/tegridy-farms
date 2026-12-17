// The stored copy of the outside price list, and the visitor's read of it.
// `GET /api/outside-prices` answers what the last run stored (outside-prices.js, on Vercel's
// cron) and never prices anything itself: this file does not import the loop. An empty or
// unreadable store is 503 `unread`, and the browser then reads a price itself (sharedPrices.ts).
// A reply from the store counts only when it is the exact one expected: @upstash/redis can
// RESOLVE a call that a plain abort signal cut off, with the abort reason as its result.

import { Redis } from "@upstash/redis";
import { checkRateLimit, checkGlobalLimit } from "./ratelimit.js";
import { isOriginAllowed, isRequestOriginAllowed } from "./aggregator-proxy.js";
import { logSafe } from "./logSafe.js";

export const LIST_KEY = "tegridy:outside-prices:list:v1";
export const LOCK_KEY = "tegridy:outside-prices:lock";
/** Longer than the run's function may live (vercel.json maxDuration), shorter than the cron's shortest gap (three minutes): a killed run's lock is gone before the next. */
export const LOCK_TTL_MS = 100_000;
/** A list nobody has replaced for a day is dropped, and pages read their own prices again. */
export const LIST_TTL_SEC = 24 * 3600;
/** A visitor waits this long for the store, no longer. */
export const READ_TIMEOUT_MS = 1_500;
export const WRITE_TIMEOUT_MS = 5_000;
/** The edge may hold an answer this long, then this much longer while it asks again: a minute in all. */
export const EDGE_MAX_AGE_SEC = 15;
export const EDGE_SWR_SEC = 45;

/** Deletes the lock only while it still holds this run's token. */
const RELEASE = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function isList(doc) {
  return doc !== null && typeof doc === "object" && typeof doc.read_at === "number" && Number.isFinite(doc.read_at) && doc.prices !== null && typeof doc.prices === "object" && !Array.isArray(doc.prices);
}

/** The list and the run lock over an Upstash client (`get`, `set`, `eval`). Every call ends; none is taken on trust. */
export function listStore(redis, { readMs = READ_TIMEOUT_MS, writeMs = WRITE_TIMEOUT_MS } = {}) {
  return {
    /** The stored list, or null when there is none. Throws when the store did not answer or holds something else. */
    async read() {
      const raw = await within(redis.get(LIST_KEY), readMs, "reading the stored price list");
      if (raw === null || raw === undefined) return null;
      const doc = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!isList(doc)) throw new Error("the stored price list is not a list");
      return doc;
    },
    /** True only when the store said OK. */
    async write(doc) {
      if (!isList(doc)) throw new Error("not a list");
      return (await within(redis.set(LIST_KEY, JSON.stringify(doc), { ex: LIST_TTL_SEC }), writeMs, "storing the price list")) === "OK";
    },
    /** True only when the store said this token now holds the lock. */
    async acquire(token) {
      return (await within(redis.set(LOCK_KEY, token, { nx: true, px: LOCK_TTL_MS }), writeMs, "asking for the run lock")) === "OK";
    },
    async release(token) {
      return (await within(redis.eval(RELEASE, [LOCK_KEY], [token]), writeMs, "freeing the run lock")) === 1;
    },
  };
}

/**
 * The Upstash client's options, or null when the store is not set up. The signal is a FUNCTION:
 * each call gets its own limit and a cut-off call throws. One signal made here would be spent
 * five seconds after a cold start, and every later call on the instance cut off with it.
 */
export function clientOptions(env = process.env) {
  const url = (env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = (env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url || !token) return null;
  return { url, token, retry: { retries: 1, backoff: () => 150 }, signal: () => AbortSignal.timeout(WRITE_TIMEOUT_MS) };
}

let shared;
/** The store on this deployment's Upstash, or null when it is not set up. */
export function defaultStore(env = process.env) {
  if (shared !== undefined) return shared;
  const options = clientOptions(env);
  shared = options ? listStore(new Redis(options)) : null;
  return shared;
}

/** The last list this instance read, for a request the store does not answer. */
let held = null;
/** Tests only. */
export function __resetOutsidePricesStore() {
  held = null;
  shared = undefined;
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  if (origin && isOriginAllowed(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

/** What a visitor is told: the stored list without the run's own notes, and its age now (`read_at` is the fact; the edge may add a minute). */
function said(doc, now) {
  return {
    state: "ok",
    read_at: doc.read_at,
    age_ms: Math.max(0, now - doc.read_at),
    fresh_for_ms: doc.fresh_for_ms,
    probe_lamports: doc.probe_lamports,
    prices: doc.prices,
    usd: doc.usd ?? null,
    usd_read_at: doc.usd_read_at ?? null,
    usd_asked: doc.usd_asked ?? null,
  };
}

export async function handleOutsidePrices(req, res, { store = defaultStore(), nowMs = () => Date.now() } = {}) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!isRequestOriginAllowed(req)) return res.status(403).json({ error: "Origin not allowed" });
  if (!(await checkRateLimit(req, res, { limit: 60, windowSec: 60, identifier: "outside-prices" }))) return;
  if (!(await checkGlobalLimit(res, { limit: 600, windowSec: 60, identifier: "outside-prices" }))) return;
  let doc;
  let detail = "The price list has not been read yet";
  try {
    doc = store ? await store.read() : null;
    if (doc) held = doc;
  } catch (e) {
    console.error(`[outside-prices] the store did not answer: ${logSafe(e?.message ?? String(e))}`);
    doc = held;
    detail = "The price list could not be read from its store";
  }
  if (!doc) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(503).json({ state: "unread", detail });
  }
  res.setHeader("Cache-Control", `s-maxage=${EDGE_MAX_AGE_SEC}, stale-while-revalidate=${EDGE_SWR_SEC}`);
  return res.status(200).json(said(doc, nowMs()));
}
