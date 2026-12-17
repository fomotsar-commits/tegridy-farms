// Vercel Serverless Function — same-origin Solana JSON-RPC proxy.
//
// The Solana swap surface (Surface A) sends/confirms transactions and reads
// balances against an RPC. We do NOT let the browser hit the RPC directly: a
// production RPC (Helius/QuickNode/Triton) embeds an API key in the URL, and a
// VITE_* client var would inline that key into the public bundle (the repo's
// own [H-35] lesson). Instead the browser talks to THIS same-origin proxy and
// the keyed URL stays server-side in `SOLANA_RPC_URL`. When that upstream cannot
// answer, the call moves to `SOLANA_RPC_URL_FALLBACK`, then to the public
// (rate-limited) endpoint (_lib/solanaUpstreams.js: the 2026-11-30 outage).
//
// Hardening mirrors the aggregator proxies: POST-only, origin allowlist
// (fail-closed on prod AND Vercel preview), per-IP rate limit, request + bounded
// response body caps, no upstream credential reflection. The JSON-RPC body is
// forwarded verbatim (same as the cow/odos POST proxies) so the wallet adapter's
// internal RPC calls keep working.
import { checkRateLimit } from "./_lib/ratelimit.js";
import { readBoundedText, MAX_RESPONSE_BYTES } from "./_lib/bodycap.js";
import { logSafe } from "./_lib/logSafe.js";
import { isRequestOriginAllowed } from "./_lib/aggregator-proxy.js";
import { solanaRpcFetch } from "./_lib/solanaUpstreams.js";

// JSON-RPC requests are small (a signed tx is a few KB; batches a bit more).
const MAX_REQUEST_BODY_SIZE = 64 * 1024;

// One deadline for the upstream's headers and body together (aggregator-proxy.js's 8 s, a
// starting number: the keyed upstream's slow tail is not measured). It is answered by the
// catches below IN THE SAME WORDS on purpose: giving up on a sendTransaction proves nothing,
// and the browser's senders read a send error by its words (submit.ts, ladder/write.ts,
// islandBasketSol.ts, walletThrow.ts); "Upstream RPC error" already falls through to the
// watch. Pinned in __tests__/solrpc.stall.test.js.
// Each upstream gets this long; all of them together twice this (solanaUpstreams.js), so a
// hung first upstream still leaves the next one a full try. A send that timed out on one
// and is sent again on the next is the same signed transaction: it can land only once.
const UPSTREAM_TIMEOUT_MS = 8000;

// AUDIT 2026-07-12 (backend audit, L-1): JSON-RPC method allowlist. Without it,
// the Origin header (a browser-CSRF control any non-browser client sets trivially)
// was the ONLY content gate, turning this into an open, arbitrary-method proxy to
// a keyed/paid Solana RPC — a caller could burn compute units with unbounded scans
// (getProgramAccounts, getBlock ranges, getSupply). Mirrors alchemy.js's
// ALLOWED_RPC_METHODS: allow only the read + tx send/confirm methods the wallet
// adapter + Jupiter swap flow actually use; reject expensive scans + cap batch size.
// EXTEND THIS SET (never the origin check) if a legitimate wallet call is rejected.
const ALLOWED_SOL_METHODS = new Set([
  // blockhash / slot / cluster meta
  "getLatestBlockhash", "getRecentBlockhash", "isBlockhashValid",
  "getSlot", "getBlockHeight", "getEpochInfo", "getVersion", "getHealth", "getGenesisHash",
  // balances / accounts
  "getBalance", "getAccountInfo", "getMultipleAccounts", "getMinimumBalanceForRentExemption",
  // tokens (client getParsed* map to these base RPC methods)
  "getTokenAccountsByOwner", "getTokenAccountBalance", "getTokenSupply", "getTokenLargestAccounts",
  // fees / priority
  "getFeeForMessage", "getRecentPrioritizationFees",
  // transaction send / confirm / inspect
  "sendTransaction", "simulateTransaction", "getSignatureStatuses", "getSignatureStatus",
  "getTransaction", "getSignaturesForAddress",
]);
const MAX_RPC_BATCH = 20;

// One token per HTTP request was the wrong unit. The upstream bills per RPC
// CALL, a request may carry up to MAX_RPC_BATCH of them, and the comment on
// the limit below already reasons in calls ("a single confirm can be ~30
// calls") — so a client that batched 20 at a time got 20x the intended
// budget. The handler charges one token up front (which also covers the
// cheap reject paths) and the remaining calls.length - 1 once the batch is
// parsed and allowlisted.
const SOL_RATE_LIMIT = { limit: 300, windowSec: 60, identifier: "solrpc" };

// 2026-08-27: the BAYLA lighthouse pool page reads Streamflow staking state via
// the SDK's searchRewardPools/searchStakeEntries, which issue getProgramAccounts.
// The L-1 allowlist above (correctly) rejects blanket getProgramAccounts — an
// open scan against a keyed RPC is exactly the hole L-1 closed — so instead of
// adding the method wholesale, allow it ONLY against the Streamflow staking
// programs (small, bounded account sets; ids identical across clusters, read
// from @streamflow/staking dist constants). params[0] is the program id.
const ALLOWED_SCAN_PROGRAMS = new Set([
  "STAKEvGqQTtzJZH6BWDcbpzXXn2BBerPAgQ3EGLN2GH", // Streamflow stake pools
  "RWRDdfRbi3339VgKxTAXg4cjyniF7cbhNbMxZWiSKmj", // Streamflow reward pools
  "RWRDyfZa6Rk9UYi85yjYYfGmoUqffLqjo6vZdFawEez", // Streamflow dynamic reward pools
]);

function isAllowedRpcCall(c) {
  if (!c || typeof c.method !== "string") return false;
  if (c.method === "getProgramAccounts") {
    // Program allowlist alone re-opened the L-1 hole: these are PUBLIC
    // shared programs (every Streamflow customer's accounts), so a
    // filterless scan is unbounded work billed to the keyed upstream even
    // when the oversized response 502s back. The SDK always narrows with
    // filters (memcmp/dataSize) — require them, bounded in count.
    // The first version of this check tested only that a filter OBJECT was
    // present, which is structure, not narrowing: [{ dataSize: 0 }] and
    // [{ memcmp: {} }] both passed while still making the upstream walk the
    // whole program. Require a well-formed memcmp — a numeric offset and a
    // plausible base58 key — because that is what actually bounds the scan,
    // and it is what the SDK always sends (Anchor prepends the 8-byte
    // discriminator filter, and our own queries add the pool/mint key).
    const cfg = c.params?.[1];
    const filters = cfg && Array.isArray(cfg.filters) ? cfg.filters : null;
    const isNarrowingMemcmp = (f) => {
      if (!f || typeof f !== "object" || !f.memcmp || typeof f.memcmp !== "object") return false;
      const { offset, bytes } = f.memcmp;
      return (
        Number.isInteger(offset) && offset >= 0 && offset <= 1024 &&
        typeof bytes === "string" &&
        bytes.length >= 8 && bytes.length <= 88 &&
        /^[1-9A-HJ-NP-Za-km-z]+$/.test(bytes)
      );
    };
    const isWellFormedDataSize = (f) =>
      !!f && typeof f === "object" && Number.isInteger(f.dataSize) && f.dataSize >= 0;
    const filtersNarrow =
      filters !== null &&
      filters.length >= 1 &&
      filters.length <= 8 &&
      filters.every((f) => isNarrowingMemcmp(f) || isWellFormedDataSize(f)) &&
      filters.some(isNarrowingMemcmp);
    return (
      Array.isArray(c.params) &&
      typeof c.params[0] === "string" &&
      ALLOWED_SCAN_PROGRAMS.has(c.params[0]) &&
      filtersNarrow
    );
  }
  return ALLOWED_SOL_METHODS.has(c.method);
}

// AUDIT FIX F1: treat Vercel preview AND production as prod-like. Preview deploys
// inherit prod env but DO NOT set NODE_ENV=production, so a bare NODE_ENV check
// would leave the origin gate open on every preview URL.
function isProdLikeEnv() {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "preview" ||
    process.env.VERCEL_ENV === "production"
  );
}

function buildAllowedOrigins() {
  const set = new Set([
    "https://memetics.finance",
    "https://www.memetics.finance",
    "https://tegridyfarms.vercel.app",
  ]);
  if (process.env.ALLOWED_ORIGIN) set.add(process.env.ALLOWED_ORIGIN);
  if (!isProdLikeEnv()) {
    set.add("http://localhost:8742");
    set.add("http://localhost:3000");
    set.add("http://localhost:5173");
  }
  return set;
}

function setCors(req, res) {
  const origin = req.headers?.origin || "";
  const allowed = buildAllowedOrigins();
  const fallback = process.env.ALLOWED_ORIGIN || "https://tegridyfarms.vercel.app";
  res.setHeader("Access-Control-Allow-Origin", allowed.has(origin) ? origin : fallback);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Request-level gate (shared): for this POST-only handler it is equivalent to
  // the local isOriginAllowed — browsers always send Origin on POST — but it
  // stays correct if a GET branch is ever added (same-origin GETs carry no
  // Origin header; see aggregator-proxy.js AUDIT FIX 2026-08-24).
  if (!isRequestOriginAllowed(req)) {
    return res.status(403).json({ error: "Origin not allowed" });
  }

  // Generous per-IP limit: an active swap polls getSignatureStatuses every second
  // for its first 10s, then every ~2s for up to 90s, plus balance reads, so a
  // single confirm can be ~50 calls (src/lib/solana/confirm.ts).
  const allowed = await checkRateLimit(req, res, SOL_RATE_LIMIT);
  if (!allowed) return;

  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
  if (raw.length > MAX_REQUEST_BODY_SIZE) {
    return res.status(413).json({ error: "Request body too large" });
  }

  // AUDIT 2026-07-12 (L-1): enforce the JSON-RPC method allowlist before forwarding.
  let parsedBody;
  try {
    parsedBody = typeof req.body === "object" && req.body !== null ? req.body : JSON.parse(raw);
  } catch {
    return res.status(400).json({ error: "Invalid JSON-RPC body" });
  }
  const calls = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
  if (calls.length === 0 || calls.length > MAX_RPC_BATCH) {
    return res.status(400).json({ error: "Invalid or oversized JSON-RPC batch" });
  }
  for (const c of calls) {
    if (!isAllowedRpcCall(c)) {
      return res.status(403).json({ error: `RPC method not allowed: ${c && c.method}` });
    }
  }

  // Bill the rest of the batch (see SOL_RATE_LIMIT).
  if (calls.length > 1) {
    const batchAllowed = await checkRateLimit(req, res, {
      ...SOL_RATE_LIMIT,
      cost: calls.length - 1,
    });
    if (!batchAllowed) return;
  }

  let upstreamRes;
  try {
    upstreamRes = await solanaRpcFetch(
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: raw,
      },
      {
        // Each try's deadline stays armed through the bounded read below.
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        // The upstream's place in the list, never its URL: a keyed URL carries its key.
        onSkip: (n, why) => console.error(`[solrpc] upstream ${n} could not answer (${logSafe(why)}); trying the next`),
      },
    );
  } catch (err) {
    console.error("[solrpc] fetch error:", logSafe(err));
    return res.status(502).json({ error: "Upstream RPC error" });
  }

  let bodyText;
  try {
    const { text, truncated } = await readBoundedText(upstreamRes, MAX_RESPONSE_BYTES);
    if (truncated) {
      console.error("[solrpc] upstream over-cap");
      return res.status(502).json({ error: "Upstream response too large" });
    }
    bodyText = text;
  } catch (err) {
    console.error("[solrpc] read error:", logSafe(err));
    return res.status(502).json({ error: "Upstream RPC error" });
  }

  // Force JSON + nosniff; never forward upstream cookies/auth or cache the
  // (per-user, signed-tx) traffic.
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  // Which upstream answered (1 = the keyed one), by its place in the list: the synthetic
  // monitor reads it to say "the venue is running on its spare" before the spare runs out too.
  if (upstreamRes.upstream) res.setHeader("X-Solana-Upstream", String(upstreamRes.upstream));

  if (!upstreamRes.ok) {
    console.error(`[solrpc] upstream HTTP ${upstreamRes.status}`);
    return res.status(502).json({ error: "Upstream RPC error" });
  }

  return res.status(200).send(bodyText);
}

// Exported so the Solana e2e harness checks every browser RPC call against the
// proxy's REAL rule (including the filtered Streamflow getProgramAccounts
// allowance) instead of a copy of it. No behaviour change.
export { ALLOWED_SOL_METHODS, isAllowedRpcCall };
