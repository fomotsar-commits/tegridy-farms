// Single consolidated aggregator proxy.
//
// 2026-05-27 — Vercel Hobby plan limits a deployment to 12 serverless
// functions. We had 15 (the 7 aggregator proxies + 8 first-party
// endpoints), so every deploy died with:
//
//   "No more than 12 Serverless Functions can be added to a Deployment
//    on the Hobby plan. Create a team (Pro plan) to deploy more."
//
// Fix: collapse the 7 per-aggregator catchalls (cow, kyber, lifi, odos,
// openocean, paraswap, swapapi) into THIS single function and route via
// the `[provider]` path segment. Net: 15 → 9 functions, well under the
// Hobby limit AND preserves the per-aggregator security policy verbatim
// (same matchPath / allowedQuery / extraHeaders / rateLimit per provider).
//
// Each provider's CONFIG block is a one-to-one copy of what previously
// lived at `api/<provider>/[...path].js`. URL paths preserved via
// `vercel.json` rewrites (`/api/odos/:path*` → `/api/aggregator/odos/:path*`
// etc.) so no frontend changes required.

import { runProxy } from "./_lib/aggregator-proxy.js";
import { OWN_POOL_SWAPS } from "../src/lib/solana/swap/ownPoolSwapMode.js";

// ─── Per-provider configs (verbatim from the prior individual files) ─────────

/**
 * Which Jupiter calls are trades, for the day's totals (_lib/aggregator-proxy.js): a quote, an
 * LP price check, a swap built ("build") or a split's instruction ("split"). A build carries
 * the venue's fee when it names a fee account and its quote a fee above zero; the one retry
 * after Jupiter's 6014 (src/lib/solana/swap/jupiterFeeRetry.ts) is built without.
 */
export function jupiterTradeCall(segments, method, query, body) {
  const path = segments.join("/");
  if (path === "swap/v1/quote") return { call: query.priceCheck === "1" ? "check" : "quote" };
  if (path !== "swap/v1/swap" && path !== "swap/v1/swap-instructions") return null;
  const call = path === "swap/v1/swap" ? "build" : "split";
  if (method !== "POST" || body === undefined) return { call };
  const feeAccount = body && typeof body.feeAccount === "string" && body.feeAccount.length > 0;
  const feeBps = Number(body?.quoteResponse?.platformFee?.feeBps ?? 0);
  return { call, fee: feeAccount && Number.isFinite(feeBps) && feeBps > 0 };
}

const CONFIGS = {
  // CoW Protocol orderbook — POST /mainnet/api/v1/{quote,orders}, GET /mainnet/api/v1/orders/{uid}.
  // 2026-06-02: extended from quote-only to add limit-order placement + status polling.
  // (CoW's orderbook is a public, unauthenticated API; the proxy still enforces the
  // origin allowlist + per-IP rate limit + body cap + cookie/auth stripping.)
  cow: {
    identifier: "cow",
    // A quote, or an order placed (a build; its fee is not ours to read). A status read is not counted.
    tradeCall: (segments, method) =>
      segments.length === 4 && segments[3] === "quote" ? { call: "quote" } : segments.length === 4 && method === "POST" ? { call: "build", fee: null } : null,
    upstreamBase: "https://api.cow.fi",
    matchPath: (segments) => {
      if (segments[0] !== "mainnet" || segments[1] !== "api" || segments[2] !== "v1") return false;
      // POST quote / POST orders (place)
      if (segments.length === 4 && (segments[3] === "quote" || segments[3] === "orders")) return true;
      // GET orders/{uid} (status) — uid is a 56-byte (112-hex-char) CoW order UID
      if (
        segments.length === 5 &&
        segments[3] === "orders" &&
        /^0x[0-9a-fA-F]{112}$/.test(segments[4])
      ) {
        return true;
      }
      return false;
    },
    allowedMethods: new Set(["GET", "POST", "OPTIONS"]),
    allowedQuery: [],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // KyberSwap — GET /ethereum/api/v1/routes (mainnet only)
  kyber: {
    identifier: "kyber",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://aggregator-api.kyberswap.com",
    matchPath: (segments) =>
      segments.length === 4 &&
      segments[0] === "ethereum" &&
      segments[1] === "api" &&
      segments[2] === "v1" &&
      segments[3] === "routes",
    allowedMethods: new Set(["GET", "OPTIONS"]),
    allowedQuery: ["tokenIn", "tokenOut", "amountIn"],
    extraHeaders: { "X-Client-Id": "tegridy-farms" },
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // Li.Fi — GET /v1/quote
  lifi: {
    identifier: "lifi",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://li.quest",
    matchPath: (segments) =>
      segments.length === 2 &&
      segments[0] === "v1" &&
      segments[1] === "quote",
    allowedMethods: new Set(["GET", "OPTIONS"]),
    allowedQuery: [
      "fromChain",
      "toChain",
      "fromToken",
      "toToken",
      "fromAmount",
      "fromAddress",
      "slippage",
    ],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // Odos — POST /sor/quote/v2
  odos: {
    identifier: "odos",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://api.odos.xyz",
    matchPath: (segments) =>
      segments.length === 3 &&
      segments[0] === "sor" &&
      segments[1] === "quote" &&
      segments[2] === "v2",
    allowedMethods: new Set(["POST", "OPTIONS"]),
    allowedQuery: [],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // OpenOcean — GET /v4/eth/quote (mainnet only)
  openocean: {
    identifier: "openocean",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://open-api.openocean.finance",
    matchPath: (segments) =>
      segments.length === 3 &&
      segments[0] === "v4" &&
      segments[1] === "eth" &&
      segments[2] === "quote",
    allowedMethods: new Set(["GET", "OPTIONS"]),
    allowedQuery: ["inTokenAddress", "outTokenAddress", "amount", "gasPrice"],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // ParaSwap — GET /prices
  paraswap: {
    identifier: "paraswap",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://api.paraswap.io",
    matchPath: (segments) =>
      segments.length === 1 && segments[0] === "prices",
    allowedMethods: new Set(["GET", "OPTIONS"]),
    // partnerAddress/partnerFeeBps: the venue-fee leg (PROVIDER_FEE_LEGS.paraswap).
    // Admitted here IN ADVANCE so the operator flip is one frontend dial — the
    // 2026-08-22 fee-leak audit found the proxy silently stripping the one leg
    // the frontend was already able to send, which would have burned a fee-flip
    // ceremony on a 403-shaped nothing. Inert while the frontend sends no fee.
    allowedQuery: ["srcToken", "destToken", "amount", "side", "network", "partnerAddress", "partnerFeeBps"],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // SwapAPI.dev — GET /v1/swap/{chainId} (mainnet only)
  swapapi: {
    identifier: "swapapi",
    // Counted in the day's totals when it fails (_lib/aggregator-proxy.js): every admitted path is a quote.
    tradeCall: () => ({ call: "quote" }),
    upstreamBase: "https://api.swapapi.dev",
    matchPath: (segments) =>
      segments.length === 3 &&
      segments[0] === "v1" &&
      segments[1] === "swap" &&
      segments[2] === "1", // mainnet only
    allowedMethods: new Set(["GET", "OPTIONS"]),
    allowedQuery: ["tokenIn", "tokenOut", "amount", "sender", "maxSlippage"],
    rateLimit: 60,
    rateWindowSec: 60,
  },

  // Jupiter Swap API (SOLANA) — GET /swap/v1/quote, POST /swap/v1/swap.
  // 2026-06-18: Solana fee-capture surface (Surface A — see
  // docs/SOLANA_FEE_CAPTURE_PLAN.md). Keyless lite-api tier until a key is set
  // (resolveUpstream below). The platform fee is taken via `platformFeeBps`
  // (quote query) + `feeAccount` (a plain Tegridy-owned ATA in the swap POST
  // body) — no Jupiter Referral Program needed since Jan 2025, and NO own
  // on-chain program / NO bridge / TOWELI never touches Solana. Same hardening
  // as the EVM aggregators: origin allowlist, per-IP rate limit, 32 KB body
  // cap, response header stripping.
  jupiter: {
    identifier: "jupiter",
    tradeCall: jupiterTradeCall,
    // Jupiter is retiring its keyless lite-api host. With the server-only
    // JUPITER_API_KEY set, every call goes to api.jup.ag (same paths, key in
    // `x-api-key`). A 401/403/429 there is Jupiter's gateway refusing the call
    // before it ran (bad key, no permission, plan limit), and a 404 is a path the
    // keyed host does not serve (Jupiter's docs no longer show ultra/v1/shield or
    // trigger/v1 there), so the same call is tried once on lite-api while that
    // host still answers. Key unset or blank:
    // lite-api with no key, exactly as before. Read per request, never cached.
    resolveUpstream: () => {
      const key = (process.env.JUPITER_API_KEY || "").trim();
      if (!key) return { upstreamBase: "https://lite-api.jup.ag" };
      return {
        upstreamBase: "https://api.jup.ag",
        extraHeaders: { "x-api-key": key },
        fallback: { upstreamBase: "https://lite-api.jup.ag", onStatus: [401, 403, 404, 429] },
      };
    },
    // Jupiter's HTTP 400 codes for "no market", seen live 2026-09-30 (an untradable
    // mint, and an amount no route fills). The proxy answers these as 404 NO_ROUTE
    // instead of 502, so the LP price check can tell "no market" from "Jupiter down".
    noRouteErrorCodes: ["TOKEN_NOT_TRADABLE", "NO_ROUTES_FOUND", "COULD_NOT_FIND_ANY_ROUTE"],
    // The LP price check's quotes (src/lib/solana/lp/outsidePrice.ts) are kept at the
    // edge for 30 seconds, so every visitor looking at a pool shares one Jupiter read
    // instead of each spending the key's 60 a minute; an unread check holds a pool's Add
    // back. Only those quotes: they carry `priceCheck=1`, which nothing else sends and
    // which never reaches Jupiter (it is not in allowedQuery). A quote with a platform
    // fee is a trade being built and is never shared. runProxy asks this for a 200 GET
    // only, so an error or a "no route" answer stays private, no-store.
    // The island order's price read (price/v3 with the same marker: SOL's and the island
    // coins' USD prices, one fixed list) is shared the same way, so the order opens with
    // every coin's figure while all its visitors together spend about one call a half
    // minute of the plan's one request a second (developers.jup.ag, free key, 2026-10-23).
    // The swap page's price read for its pair carries the marker too, except in USD mode,
    // where the price sizes the trade and is read fresh.
    // Two reads are the same for every visitor whoever asks, so they are shared with no
    // marker: the trending lists (5 minutes) and Shield's warnings for a set of mints
    // (1 minute: a new warning reaches every visitor within a minute and a half). Opening
    // the swap page asked Jupiter for both, per visitor, out of that one request a second.
    edgeCache: (segments, query) => {
      const path = segments.join("/");
      if (/^tokens\/v2\/(toptrending|toptraded|toporganicscore)\/(5m|1h|6h|24h)$/.test(path)) return "s-maxage=300, stale-while-revalidate=60";
      if (path === "ultra/v1/shield") return "s-maxage=60, stale-while-revalidate=30";
      if (query.priceCheck !== "1") return null;
      const shareable = (path === "swap/v1/quote" && query.platformFeeBps == null) || path === "price/v3";
      return shareable ? "s-maxage=30, stale-while-revalidate=15" : null;
    },
    // swap/v1/{quote,swap,swap-instructions} (trade; swap-instructions is the
    // aggregator's one swap instruction for a split order, which the site puts into a
    // transaction of its own, so it is admitted only while swaps in our own pools are
    // on: ownPoolSwapMode.js, the page's own switch) + tokens/v2/search (any-pair token
    // search + paste-a-mint resolve). Exact segment matches only — keep the surface narrow.
    // swap-instructions also has a bucket of its own (pathLimit): a caller needs no split and
    // no signature to ask for them, so they are held to a third of the key's minute, with
    // the split's quotes.
    matchPath: (segments) => {
      if (
        segments.length === 3 &&
        segments[0] === "swap" &&
        segments[1] === "v1" &&
        (segments[2] === "quote" || segments[2] === "swap" || (segments[2] === "swap-instructions" && OWN_POOL_SWAPS === "on"))
      ) {
        return true;
      }
      if (
        segments.length === 3 &&
        segments[0] === "tokens" &&
        segments[1] === "v2" &&
        segments[2] === "search"
      ) {
        return true;
      }
      // Trending rails: tokens/v2/{toptrending,toptraded,toporganicscore}/{interval}
      if (
        segments.length === 4 &&
        segments[0] === "tokens" &&
        segments[1] === "v2" &&
        (segments[2] === "toptrending" || segments[2] === "toptraded" || segments[2] === "toporganicscore") &&
        (segments[3] === "5m" || segments[3] === "1h" || segments[3] === "6h" || segments[3] === "24h")
      ) {
        return true;
      }
      // USD prices for the pay/receive legs: price/v3?ids=A,B
      if (segments.length === 2 && segments[0] === "price" && segments[1] === "v3") {
        return true;
      }
      // Shield: per-mint risk warnings for a pair — ultra/v1/shield?mints=A,B
      if (segments.length === 3 && segments[0] === "ultra" && segments[1] === "v1" && segments[2] === "shield") {
        return true;
      }
      // Limit orders (Jupiter Trigger): trigger/v1/{createOrder,execute,cancelOrder,cancelOrders,getTriggerOrders}
      if (
        segments.length === 3 &&
        segments[0] === "trigger" &&
        segments[1] === "v1" &&
        (segments[2] === "createOrder" ||
          segments[2] === "execute" ||
          segments[2] === "cancelOrder" ||
          segments[2] === "cancelOrders" ||
          segments[2] === "getTriggerOrders")
      ) {
        return true;
      }
      // DCA (Jupiter Recurring): recurring/v1/{createOrder,cancelOrder,getRecurringOrders}.
      // v1 is TIME-BASED only — the price-based variants (deposit/withdraw/priceDeposit/
      // priceWithdraw) are deliberately NOT admitted.
      if (
        segments.length === 3 &&
        segments[0] === "recurring" &&
        segments[1] === "v1" &&
        (segments[2] === "createOrder" ||
          segments[2] === "cancelOrder" ||
          segments[2] === "getRecurringOrders")
      ) {
        return true;
      }
      return false;
    },
    // Everything a split asks of Jupiter is spent from one bucket of its own: its
    // swap-instructions, and its quotes, which carry `split=1` (never sent on to Jupiter:
    // it is not in allowedQuery). Those are the quote for its part as the cut is shown,
    // then at a press the whole order's and its part's again, before the instruction: a
    // press is three. 12 a minute per visitor, 20 a minute in all (a third of the free
    // key's 60), so the ordinary quotes and swaps keep the rest however many splits are
    // asked for. A quote without the marker is an ordinary one, held to Jupiter's buckets.
    pathLimit: (segments, query) => {
      const path = segments.join("/");
      return path === "swap/v1/swap-instructions" || (path === "swap/v1/quote" && query.split === "1")
        ? { identifier: "jupiter-split", limit: 12, globalLimit: 20, windowSec: 60 }
        : null;
    },
    allowedMethods: new Set(["GET", "POST", "OPTIONS"]),
    // GET query allowlist (quote params + `query` for token search). The /swap
    // call is POST with a small JSON body (quoteResponse / userPublicKey /
    // feeAccount / wrapAndUnwrapSol …) forwarded verbatim under the 32 KB cap.
    allowedQuery: [
      "inputMint",
      "outputMint",
      "amount",
      "slippageBps",
      "swapMode",
      "platformFeeBps",
      // V2 lets the venue's fee be taken in SOL when the coin bought is Token-2022 (V1: 6014).
      "instructionVersion",
      "restrictIntermediateTokens",
      "onlyDirectRoutes",
      "asLegacyTransaction",
      "maxAccounts",
      "dexes",
      "excludeDexes",
      "query",
      "limit",
      "ids",
      "mints",
      "user",
      "orderStatus",
      "page",
      "recurringType",
      "includeFailedTx",
    ],
    rateLimit: 60,
    rateWindowSec: 60,
  },
};

export default async function handler(req, res) {
  // RESOURCE BRANCH (2026-07-17): the catchall doubles as the home for small,
  // low-traffic first-party resources that would otherwise each cost one of the
  // scarce Hobby-plan function slots (12-cap; see api/SERVERLESS_BUDGET.md).
  // `?resource=launcher-outcomes` builds real LaunchExplorer data (GeckoTerminal
  // market + Etherscan chain stats) behind the pure outcomesReader core. Lazy
  // dynamic import so the swap hot-path (provider dispatch below) never loads it.
  if (req.query.resource === "launcher-outcomes") {
    const { handleLauncherOutcomes } = await import("./_lib/launcher-outcomes.js");
    return handleLauncherOutcomes(req, res);
  }
  // `?resource=launch-radar` forwards GeckoTerminal `new_pools` (keyless) for the
  // MARKET-WIDE Launch Radar. Deliberately separate from launcher-outcomes: that one
  // enriches the Tegridy cohort, this one is the whole market and must never be fed
  // into the cohort ledger (see _lib/launch-radar.js header).
  // `?resource=pools` (rewritten from /api/pools): the Solana pool index. One filtered
  // getProgramAccounts per question, addresses only, so the browser RPC proxy never has
  // to allow a program scan. See _lib/pool-index.js.
  if (req.query.resource === "pools") {
    const { handlePoolIndex } = await import("./_lib/pool-index.js");
    return handlePoolIndex(req, res);
  }
  // `?resource=gt&endpoint=…`: GeckoTerminal's four indexer endpoints for our pool program,
  // behind the /api/gt/:endpoint rewrite (api/_lib/geckoterminal.js). Above `const provider`.
  if (req.query.resource === "gt") {
    const { handleGeckoTerminal } = await import("./_lib/geckoterminal.js");
    return handleGeckoTerminal(req, res);
  }
  // `?resource=dextools&endpoint=…`: DexTools' indexer endpoints for the same program, behind
  // the /api/dextools/:endpoint rewrites (api/_lib/dextools.js). Above `const provider`.
  if (req.query.resource === "dextools") {
    const { handleDexTools } = await import("./_lib/dextools.js");
    return handleDexTools(req, res);
  }
  if (req.query.resource === "launch-radar") {
    const { handleLaunchRadar } = await import("./_lib/launch-radar.js");
    return handleLaunchRadar(req, res);
  }

  // `?resource=pool-market` forwards ONE pool's market facts from the same keyless
  // GeckoTerminal host as launch-radar. It exists for its `s-maxage`, not for the
  // proxying: the browser used to read that host directly, twice per bungalow page
  // view, uncached, and a reload minutes later showed dashes across the whole strip.
  // The edge now answers, so upstream sees ~1 request per pool per 45s no matter how
  // many people are reading. See _lib/pool-market.js header for why a proxy WITHOUT
  // the cache header would have been worse than the direct fetch it replaces.
  if (req.query.resource === "pool-market") {
    const { handlePoolMarket } = await import("./_lib/pool-market.js");
    return handlePoolMarket(req, res);
  }

  // `?resource=gecko-read` is pool-market's sibling for the SEVEN read shapes the
  // browser still issued to api.geckoterminal.com directly — trades, candles,
  // pools/multi, the two list views, a token's pools, and the display price. The
  // prod console sweep measured 46 of 64 routes failing one of those reads; the
  // browser calls it a CORS block and is wrong about its own error, because the
  // upstream answers 200 with `access-control-allow-origin: *` on all of them and
  // drops the header only on a 429. It is the keyless RATE LIMIT.
  //
  // So this branch is NOT here to proxy: a bare proxy is strictly worse, funnelling
  // the fleet onto one Vercel egress IP where each visitor previously had their own
  // budget. It is here for the `s-maxage`, exactly as pool-market is. Unlike
  // pool-market it forwards 404 and 429 verbatim, because three of its callers
  // branch on those two codes to tell a reader WHICH kind of nothing they got.
  if (req.query.resource === "gecko-read") {
    const { handleGeckoRead } = await import("./_lib/gecko-read.js");
    return handleGeckoRead(req, res);
  }

  // `?resource=launch-cohort` enumerates the Airlock `Create` history so the cohort
  // surfaces can exist at all. Phase two — deciding which of those assets are OURS — stays
  // client-side in ourLaunches.ts, so provenance has exactly one implementation. Lazy
  // import: the swap hot path never pays for this. See _lib/launch-cohort.js header.
  if (req.query.resource === "launch-cohort") {
    const { handleLaunchCohort } = await import("./_lib/launch-cohort.js");
    return handleLaunchCohort(req, res);
  }

  // `?resource=curve-birth` and `?resource=doppler-birth` find ONE launch's birth transaction
  // (keyless Blockscout, or the Robinhood RPC in windows) for the maker's plates. The browser
  // re-reads that receipt and checks it. Above `const provider`; see _lib/evm-birth.js.
  if (req.query.resource === "curve-birth") {
    const { handleCurveBirth } = await import("./_lib/evm-birth.js");
    return handleCurveBirth(req, res);
  }
  if (req.query.resource === "doppler-birth") {
    const { handleDopplerBirth } = await import("./_lib/evm-birth.js");
    return handleDopplerBirth(req, res);
  }
  // `?resource=eas-attested` lists one token's EAS attestations under the disclosure schema
  // (keyless Blockscout) for /launch/:token, which re-reads each uid. See _lib/eas-attested.js.
  if (req.query.resource === "eas-attested") {
    const { handleEasAttested } = await import("./_lib/eas-attested.js");
    return handleEasAttested(req, res);
  }

  // `?resource=heat` proxies Jungle Bay Island's held-time oracle at memetics.wtf.
  // This one is not an optimisation: the upstream answers with
  // `Access-Control-Allow-Origin: https://junglebayisland.lat`, so a browser fetch
  // from our origin is CORS-blocked and there is no client-side workaround. Going
  // through here also keeps the browser talking only to `'self'`, so vercel.json's
  // connect-src needs no new host. Lazy import: the swap hot path never pays for it.
  // See _lib/heat.js header.
  //
  // MUST stay above the `const provider` line below — a ?resource= call carries no
  // provider, so a branch placed after it never runs and falls into the 404.
  if (req.query.resource === "heat") {
    const { handleHeat } = await import("./_lib/heat.js");
    return handleHeat(req, res);
  }

  // `?resource=flames` proxies Jungle Bay Island's public board at memetics.wtf.
  // Same CORS lock as `heat` above, so the same server-side reasoning applies. It
  // also STRIPS the board's `person_id` and `wallet_count` before responding —
  // those two de-anonymise a named flame, and stripping at the proxy makes the
  // island's never-paint law structural rather than a promise in a component.
  // Lazy import: the swap hot path never pays for it. See _lib/flames.js header.
  //
  // MUST stay above the `const provider` line below — same placement law as heat.
  if (req.query.resource === "flames") {
    const { handleFlames } = await import("./_lib/flames.js");
    return handleFlames(req, res);
  }

  // `?resource=fire`: the island's fire this week, for Bayla's intel line (answer twenty-four,
  // build 4). Same CORS lock as heat and flames; the totals only. See _lib/fire.js.
  if (req.query.resource === "fire") {
    const { handleFire } = await import("./_lib/fire.js");
    return handleFire(req, res);
  }

  // `?resource=torches` reads the island's torches, season, fire and flame count in one
  // call: each room's door and the home's strip. Same CORS lock as flames, and it
  // forwards only the fields those surfaces paint. Above `const provider`, like the rest.
  // See _lib/torches.js header.
  if (req.query.resource === "torches") {
    const { handleTorches } = await import("./_lib/torches.js");
    return handleTorches(req, res);
  }

  // `?resource=births` signs a birth notify with the venue's shared secret and relays it
  // to the island's enrollment socket. Server-side because the SECRET is the whole
  // guarantee — a signature the browser could produce is one anybody could produce.
  // Lazy import, same as the branches above; also above `const provider`.
  if (req.query.resource === "births") {
    const { handleBirths } = await import("./_lib/births.js");
    return handleBirths(req, res);
  }

  // `?resource=alerts` is the per-wallet alert-rule store: CRUD only, forwarded to
  // PostgREST under the caller's own SIWE JWT so RLS decides visibility. Nothing here
  // evaluates a rule — a serverless function runs only when called, so it cannot watch
  // anything while the user's tab is shut, and every response says so in its `delivery`
  // block. Lazy import, same as the branches above; also above `const provider`.
  if (req.query.resource === "alerts") {
    const { handleAlerts } = await import("./_lib/alerts.js");
    return handleAlerts(req, res);
  }

  // `?resource=record` serves a token's birth certificate as JSON, derived from chain on
  // read. The pretty, stable route is `/record/:chain/:ca.json` (a vercel.json rewrite) —
  // that URL is what `record_url` carries to the island, so it must not move.
  //
  // ⚠️ The rewrite is LOAD-BEARING, not cosmetic. vercel.json's SPA fallback is
  // `/((?!api/).*)`, whose negative lookahead only excludes `api/…`, so without the
  // rewrite `/record/…` is rewritten to index.html and answers 200 with HTML forever —
  // a health check on `res.ok` would call that route healthy. See _lib/record.js.
  if (req.query.resource === "record") {
    const { handleRecord } = await import("./_lib/record.js");
    return handleRecord(req, res);
  }

  // `?resource=position` answers a range position NFT's link, `/position/:id.json` (a
  // vercel.json rewrite), with its metadata read from chain. Every position NFT keeps that
  // link forever, so like the record route it must never fall to the SPA's HTML. Public by
  // design: wallets fetch it with no Origin. See _lib/position.js.
  if (req.query.resource === "position") {
    const { handlePosition } = await import("./_lib/position.js");
    return handlePosition(req, res);
  }

  // `?resource=brick` answers the read of a wallet's brick on a floor, `/brick/<pool>-<wallet>.json`
  // (a vercel.json rewrite): the island draws its brick and add pictures from it alone (the island's
  // answer forty-two). Made from the chain on each ask, like the position link. See _lib/brick.js.
  if (req.query.resource === "brick") {
    const { handleBrick } = await import("./_lib/brick.js");
    return handleBrick(req, res);
  }

  // `?resource=mint` answers a pool share's link, `/mint/:mint.json` (a vercel.json rewrite),
  // for a share with no committed file in public/mint/: its pair's words and picture, read
  // from chain. Every pool share keeps that link forever, and anything that is not one of our
  // shares answers the default file, as every unknown link did before. See _lib/share-name.js.
  if (req.query.resource === "mint") {
    const { handleShareName } = await import("./_lib/share-name.js");
    return handleShareName(req, res);
  }

  // `?resource=referrals` is the short-code store behind `/?r=code` referral links:
  // one code in, at most one wallet out. It is NOT the referral ledger — earnings,
  // referee counts and claimable balances are ReferralSplitter's state and are read
  // from chain, never mirrored here. It is also not a referrer directory: the single
  // public read is service-role with a pinned one-row filter, because a list of
  // every referrer's wallet is a wallet-targeting database. The whole store being
  // absent degrades to a working feature — `/?ref=0x…` links need no server at all.
  // Lazy import, same as the branches above; also above `const provider`. See
  // _lib/referrals.js.
  if (req.query.resource === "referrals") {
    const { handleReferrals } = await import("./_lib/referrals.js");
    return handleReferrals(req, res);
  }

  // `?resource=commerce` is the merchant invoice store and the settlement record
  // behind /checkout: one id in, one invoice out, plus a claimed-payment row.
  // It is NOT custodial and cannot become so — no key is held or accepted
  // anywhere on that path; the buyer signs both legs in their own wallet. It is
  // also not an oracle: a settlement row is written `client-reported` because
  // nothing there reads a receipt, and the webhook is ONE inline attempt with no
  // retry, because this venue runs no keeper to make a second one. Lazy import,
  // same as the branches above; also above `const provider`. See
  // _lib/commerce.js.
  if (req.query.resource === "commerce") {
    const { handleCommerce } = await import("./_lib/commerce.js");
    return handleCommerce(req, res);
  }

  // `?resource=bot-link` is the Telegram chat ↔ wallet binding, and the only server
  // surface the bot has. It is what lets the bot answer read-only questions without
  // holding anything: a chat is bound by the user SIGNING in the web app, and the
  // bot's own credential can mint a pending code, read one chat's state, and destroy
  // a binding — never create one. There is no field here, in either direction, that
  // carries key material, and api/__tests__/bot-noncustodial.test.js fails the build
  // if one appears. Lazy import, same as the branches above; also above
  // `const provider`. See _lib/botLink.js.
  if (req.query.resource === "bot-link") {
    const { handleBotLink } = await import("./_lib/botLink.js");
    return handleBotLink(req, res);
  }

  // `?resource=tape` names the buyers on a room's trade tape (wave seven,
  // element N). One call per tape, fanning out to the island's heat oracle with
  // four reads in flight; the browser cannot do this itself because the oracle
  // is CORS-locked, and doing it row-by-row would spend heat's own bucket twelve
  // at a time. Its own rate-limit identifier for exactly that reason.
  //
  // MUST stay above the `const provider` line below — same placement law as
  // heat and flames: a ?resource= call carries no provider, so a branch placed
  // after it never runs and falls into the 404.
  if (req.query.resource === "tape") {
    const { handleTape } = await import("./_lib/tape.js");
    return handleTape(req, res);
  }

  // `?resource=venue-volume`: the all-time volume api/venue-volume-count.js counts every
  // five minutes, summed from Supabase and cached at the edge. Above `const provider`, like the rest.
  if (req.query.resource === "venue-volume") {
    const { handleVenueVolume } = await import("./_lib/venueVolume.js");
    return handleVenueVolume(req, res);
  }
  // `?resource=venue-tvl`: what our pools hold on every chain, read live, cached a minute.
  if (req.query.resource === "venue-tvl") {
    const { handleVenueTvl } = await import("./_lib/venueTvl.js");
    return handleVenueTvl(req, res);
  }
  // `?resource=wallet-coins`: which ERC-20s a wallet holds on Ethereum or Base, and their prices.
  if (req.query.resource === "wallet-coins") {
    const { handleWalletCoins } = await import("./_lib/walletCoins.js");
    return handleWalletCoins(req, res);
  }

  // FLAT function at /api/aggregator. AUDIT FIX 2026-07-10: Vercel's nested /
  // catch-all dynamic function routing under /api/aggregator (both
  // `[provider]/[...path]` and a single `[...slug]`) did NOT route reliably with
  // this project's vercel.json rewrites — multi-segment API paths (all real
  // Jupiter/EVM endpoints) 404'd at the platform level. Flat functions route
  // 100% reliably here, so the vercel.json rewrites now map
  //   /api/<provider>/<path...>  ->  /api/aggregator?provider=<provider>&p=<path...>
  // and this handler reconstructs the path from `p` (slash-joined string).
  // Unit tests pass the normalized `provider` + `path` (array) shape directly.
  const provider = req.query.provider;
  let pathSegs;
  if (typeof req.query.p === "string") {
    pathSegs = req.query.p.split("/").filter(Boolean);
  } else {
    pathSegs = req.query.path;
  }
  if (!provider || typeof provider !== "string" || !CONFIGS[provider]) {
    res.status(404).json({ error: "Unknown aggregator provider" });
    return;
  }
  // Re-expose the remaining segments as `path` so runProxy's extractCatchAllPath
  // (which reads req.query.path) keeps working unchanged.
  req.query.path = pathSegs;
  return runProxy(req, res, CONFIGS[provider]);
}
