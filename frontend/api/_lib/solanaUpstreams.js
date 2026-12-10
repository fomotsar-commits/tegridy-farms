// The Solana JSON-RPC upstreams the server talks to, in the order it tries them: /api/solrpc
// (every wallet send, the swap's test run, the browser's reads) and every server-side read.
//
// 2026-11-30: SOLANA_RPC_URL was the only one. No venue swap landed from 07:11Z until 00:03Z
// on 12-01, three minutes after the month turned in UTC: the provider's allowance ran out.
// The server could not read Solana (venue-tvl said `read: false`), the swap's test run rides
// on /api/solrpc, and the page stops a swap it could not test, so every Solana swap on the
// site stopped before the wallet opened. Phantom's own swap, on its own RPC, worked all along.
// One provider must never stop the venue again, so a call moves to the next upstream when
// one cannot answer:
//   1. SOLANA_RPC_URL           the keyed provider
//   2. SOLANA_RPC_URL_FALLBACK  a second provider's keyed URL, when one is set
//   3. the public endpoint      keyless and rate-limited: the last resort, never the first
//
// A keyed URL carries its key, so no URL is ever logged or answered: an upstream is named by
// its place in this list (1, 2 or 3).

export const PUBLIC_SOLANA_RPC = "https://api.mainnet-beta.solana.com";

// A URL is sent only over https, or as plain http to this machine (a local validator): a keyed
// URL sent in clear hands its key to anyone on the network path. Any other is dropped, said once
// in the log without the URL, and the next upstream answers instead.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
let droppedSaid = false;
function sentSafely(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    url = null;
  }
  const ok = url !== null && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)));
  if (!ok && !droppedSaid) {
    droppedSaid = true;
    console.error("[solana] a Solana RPC URL that is not https was dropped: set SOLANA_RPC_URL / SOLANA_RPC_URL_FALLBACK to https URLs");
  }
  return ok;
}

/** The upstreams in the order tried: blanks, repeats and any URL not sent over https dropped. The public one is always last. */
export function solanaRpcUpstreams(env = process.env) {
  const urls = [env.SOLANA_RPC_URL, env.SOLANA_RPC_URL_FALLBACK, PUBLIC_SOLANA_RPC]
    .map((u) => (typeof u === "string" ? u.trim() : ""))
    .filter(Boolean)
    .filter(sentSafely);
  return [...new Set(urls)];
}

// A try with less time than this left is not started: it could not finish.
const MIN_TRY_MS = 500;

/**
 * `fetch(url, init)` against the first upstream that can answer.
 *
 * "Cannot answer" is a request that threw (unreachable, timed out) or a status outside 2xx:
 * a spent allowance (Helius answers HTTP 429 "max usage reached"), a revoked key, a rate
 * limit, an outage. A 200 is the chain's own answer, JSON-RPC error and all, and is handed
 * back as it is: another node would say the same. When no upstream can answer, the last
 * one tried is handed back (its response, or its error thrown), so a caller reads the
 * outcome exactly as it read one upstream's.
 *
 * `timeoutMs` bounds each try, headers and body together: the signal stays armed while the
 * caller reads the body. `budgetMs` (twice `timeoutMs` unless said) bounds every try
 * together, so a hung upstream costs one timeout, not one per upstream. Without `timeoutMs`
 * the caller's own `init.signal`, if any, is passed through unchanged.
 *
 * Resolves to the Response; `upstream` (1-based) says which one answered, for a header or a log.
 */
export async function solanaRpcFetch(
  init,
  {
    fetchImpl = globalThis.fetch,
    urls = solanaRpcUpstreams(),
    timeoutMs,
    budgetMs = timeoutMs ? timeoutMs * 2 : Infinity,
    now = Date.now,
    onSkip = () => {},
  } = {},
) {
  if (!urls.length) throw new Error("no Solana RPC upstream");
  const started = now();
  let failed = null; // { res } or { err }: the last upstream that could not answer
  for (let i = 0; i < urls.length; i++) {
    const left = budgetMs - (now() - started);
    if (failed && left < MIN_TRY_MS) break;
    const last = i === urls.length - 1;
    const tryInit = timeoutMs ? { ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, left))) } : init;
    try {
      const res = await fetchImpl(urls[i], tryInit);
      if (res.ok || last) return Object.assign(res, { upstream: i + 1 });
      failed = { res };
      onSkip(i + 1, `HTTP ${res.status}`);
      // Nothing more is read from it: free the connection.
      res.body?.cancel?.().catch(() => {});
    } catch (err) {
      if (last) throw err;
      failed = { err };
      onSkip(i + 1, err);
    }
  }
  if (failed.err) throw failed.err;
  return failed.res;
}
