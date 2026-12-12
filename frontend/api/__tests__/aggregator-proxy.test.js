// AUDIT FE-CRIT-01: regression tests for the gated aggregator proxy
// wrappers that replaced the open `vercel.json` rewrites. Each rewrite was
// previously a free open proxy onto the upstream aggregator. The tests
// cover the four security gates per provider:
//   (a) wrong method  → 405
//   (b) bad path      → 404
//   (c) bad origin    → 403 (production mode)
//   (d) happy path    → 200 + body passthrough
//
// We test both the shared `aggregator-proxy.js` invariants AND each of the
// 7 provider files end-to-end; that way any future drift between the
// shared runner and a specific wrapper is caught by the wrapper's tests.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Rate-limiter is pass-through unless a test overrides it. Each test gets a
// fresh import via vi.resetModules() so module-init env reads are honored.
vi.mock("../_lib/ratelimit.js", () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));

function makeReq({ method = "GET", query = {}, body = null, headers = {} } = {}) {
  return {
    method,
    query,
    body,
    headers: { origin: "https://tegridyfarms.vercel.app", ...headers },
  };
}

function makeRes() {
  const headerSpy = vi.fn();
  const statusSpy = vi.fn();
  const jsonSpy = vi.fn();
  const sendSpy = vi.fn();
  const res = {
    setHeader: (k, v) => { headerSpy(k, v); return res; },
    status: (c) => { statusSpy(c); return res; },
    json: (p) => { jsonSpy(p); return res; },
    send: (p) => { sendSpy(p); return res; },
    end: vi.fn(),
  };
  return { res, headerSpy, statusSpy, jsonSpy, sendSpy };
}

function mockUpstreamOk(payload = { ok: true }) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (k === "content-type" ? "application/json" : null) },
    body: null,
    text: async () => JSON.stringify(payload),
  }));
}

// 2026-05-27: the 7 per-provider catchalls (api/<provider>/[...path].js) were
// consolidated into ONE serverless function to stay under the Vercel Hobby
// 12-function cap. 2026-07-10: the function was flattened from the doubly-nested
// `[provider]/[...path]` to a single `[...slug]` catch-all, because Vercel
// compiled the nested form to match provider + exactly ONE path segment (not a
// true catch-all), 404ing every multi-segment API path on production. The
// handler still accepts the normalized `provider` + `path` query shape these
// tests pass (prod supplies `slug` = [provider, ...path]). Per-provider security
// policy (matchPath / allowedQuery / method / origin) is preserved verbatim.
const AGG_HANDLER = "../aggregator.js";

// ─── Provider matrix: name → expected good path/method ──────
// Each row: [identifier, validQuery (object), validMethod, validBody]
const MATRIX = [
  {
    id: "odos",
    mod: AGG_HANDLER,
    okPath: ["sor", "quote", "v2"],
    badPath: ["sor", "swap"],
    okMethod: "POST",
    badMethod: "GET",
    okQuery: {},
    okBody: { chainId: 1, inputTokens: [], outputTokens: [] },
  },
  {
    id: "cow",
    mod: AGG_HANDLER,
    okPath: ["mainnet", "api", "v1", "quote"],
    badPath: ["polygon", "api", "v1", "quote"],
    okMethod: "POST",
    // cow allows GET (orders/{uid} status polling, added 2026-06-02), so a
    // disallowed-method probe must use a verb that's genuinely not allowlisted.
    badMethod: "DELETE",
    okQuery: {},
    okBody: { sellToken: "0x", buyToken: "0x" },
  },
  {
    id: "lifi",
    mod: AGG_HANDLER,
    okPath: ["v1", "quote"],
    badPath: ["v1", "connections"],
    okMethod: "GET",
    badMethod: "DELETE",
    okQuery: { fromChain: "1", toChain: "1", fromToken: "0xeee", toToken: "0xeee", fromAmount: "1", fromAddress: "0xeee" },
    okBody: null,
  },
  {
    id: "kyber",
    mod: AGG_HANDLER,
    okPath: ["ethereum", "api", "v1", "routes"],
    badPath: ["polygon", "api", "v1", "routes"],
    okMethod: "GET",
    badMethod: "POST",
    okQuery: { tokenIn: "0xeee", tokenOut: "0xeee", amountIn: "100" },
    okBody: null,
  },
  {
    id: "openocean",
    mod: AGG_HANDLER,
    okPath: ["v4", "eth", "quote"],
    badPath: ["v4", "bsc", "quote"],
    okMethod: "GET",
    badMethod: "PUT",
    okQuery: { inTokenAddress: "0xeee", outTokenAddress: "0xeee", amount: "0.001" },
    okBody: null,
  },
  {
    id: "paraswap",
    mod: AGG_HANDLER,
    okPath: ["prices"],
    badPath: ["transactions", "1"],
    okMethod: "GET",
    badMethod: "POST",
    okQuery: { srcToken: "0xeee", destToken: "0xeee", amount: "1", side: "SELL", network: "1" },
    okBody: null,
  },
  {
    id: "swapapi",
    mod: AGG_HANDLER,
    okPath: ["v1", "swap", "1"],
    badPath: ["v1", "swap", "999"],
    okMethod: "GET",
    badMethod: "POST",
    okQuery: { tokenIn: "0xeee", tokenOut: "0xeee", amount: "1", sender: "0xeee", maxSlippage: "0.005" },
    okBody: null,
  },
  {
    // Jupiter Swap API (Solana fee-capture, Surface A). Quote is GET; the
    // /swap POST path is exercised separately below. badMethod must be a verb
    // that is genuinely NOT allowlisted (jupiter allows GET + POST + OPTIONS).
    id: "jupiter",
    mod: AGG_HANDLER,
    okPath: ["swap", "v1", "quote"],
    badPath: ["swap", "v1", "transaction"],
    okMethod: "GET",
    badMethod: "DELETE",
    okQuery: { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "1000000", slippageBps: "50", platformFeeBps: "100" },
    okBody: null,
  },
];

describe.each(MATRIX)("aggregator proxy — $id", ({ id, mod, okPath, badPath, okMethod, badMethod, okQuery: _okQuery, okBody }) => {
  // The consolidated handler routes on req.query.provider (the `[provider]`
  // path segment). Inject it into every request, the way Vercel's rewrites do.
  const okQuery = { ..._okQuery, provider: id };
  let handler;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test"; // origin gate is permissive in non-prod
    fetchMock = mockUpstreamOk({ source: id });
    globalThis.fetch = fetchMock;
    handler = (await import(mod)).default;
  });

  afterEach(() => {
    delete process.env.NODE_ENV;
    delete process.env.VERCEL_ENV;
  });

  it("(d) happy path: forwards to upstream and returns 200 with body", async () => {
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: okPath },
      body: okBody,
    });
    const { res, statusSpy, sendSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0];
    // Path is rebuilt from validated segments — must contain all segments.
    for (const seg of okPath) {
      expect(String(calledUrl)).toContain(seg);
    }
    // Body roundtrip: upstream returned `{ source: id }`.
    const sentBody = sendSpy.mock.calls[0]?.[0];
    expect(sentBody).toContain(`"${id}"`);
  });

  it("(e) global circuit-breaker gates the upstream fetch", async () => {
    // Grab the SAME mocked ratelimit instance the freshly-imported handler
    // holds (beforeEach already reset modules), force the breaker to shed, and
    // assert the handler never reaches upstream — proving checkGlobalLimit sits
    // in the request path, keyed by this provider's identifier.
    const { checkGlobalLimit } = await import("../_lib/ratelimit.js");
    checkGlobalLimit.mockResolvedValueOnce(false);
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: okPath },
      body: okBody,
    });
    const { res } = makeRes();
    await handler(req, res);
    expect(checkGlobalLimit).toHaveBeenCalledWith(
      res, expect.objectContaining({ identifier: id }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("(a) rejects wrong HTTP method with 405", async () => {
    const req = makeReq({
      method: badMethod,
      query: { ...okQuery, path: okPath },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(405);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/Method/) }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("(b) rejects non-allowlisted path with 404", async () => {
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: badPath },
      body: okBody,
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(404);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/Not found/i) }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("(b) rejects URL-encoded path components (decode-then-check)", async () => {
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: ["%2e%2e", ...okPath] },
      body: okBody,
    });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("(c) rejects bad origin in production mode with 403", async () => {
    vi.resetModules();
    process.env.NODE_ENV = "production";
    handler = (await import(mod)).default;
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: okPath },
      body: okBody,
      headers: { origin: "https://attacker.example" },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/Origin/) }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("(c) accepts allowed origin in production mode", async () => {
    vi.resetModules();
    process.env.NODE_ENV = "production";
    fetchMock = mockUpstreamOk({ source: id });
    globalThis.fetch = fetchMock;
    handler = (await import(mod)).default;
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: okPath },
      body: okBody,
      headers: { origin: "https://tegridyfarms.vercel.app" },
    });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
  });

  // AUDIT FIX F1 (2026-05-25): Vercel preview deploys inherit prod secrets but
  // DO NOT set NODE_ENV=production. The pre-fix `NODE_ENV !== "production"`
  // origin gate therefore failed OPEN on every preview URL. The gate must now
  // treat VERCEL_ENV=preview as prod-like and reject non-allowlisted origins.
  it("(c) rejects bad origin in Vercel preview env (VERCEL_ENV=preview) with 403", async () => {
    vi.resetModules();
    delete process.env.NODE_ENV; // preview is NOT NODE_ENV=production
    process.env.VERCEL_ENV = "preview";
    handler = (await import(mod)).default;
    const req = makeReq({
      method: okMethod,
      query: { ...okQuery, path: okPath },
      body: okBody,
      headers: { origin: "https://attacker.example" },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/Origin/) }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns OPTIONS preflight as 200", async () => {
    const req = makeReq({ method: "OPTIONS", query: { ...okQuery, path: okPath } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("aggregator proxy — jupiter swap (POST path)", () => {
  let handler;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    fetchMock = mockUpstreamOk({ swapTransaction: "base64-tx" });
    globalThis.fetch = fetchMock;
    handler = (await import(AGG_HANDLER)).default;
  });

  it("accepts POST /swap/v1/swap and forwards the body upstream", async () => {
    const req = makeReq({
      method: "POST",
      query: { provider: "jupiter", path: ["swap", "v1", "swap"] },
      body: { userPublicKey: "abc", feeAccount: "def", quoteResponse: { x: 1 } },
    });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("swap/v1/swap");
  });

  it("accepts POST /swap/v1/swap-instructions (a split order's one aggregator instruction)", async () => {
    const req = makeReq({
      method: "POST",
      query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] },
      body: { userPublicKey: "abc", feeAccount: "def", quoteResponse: { x: 1 }, wrapAndUnwrapSol: false },
    });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("swap/v1/swap-instructions");
  });

  it("holds swap-instructions to a bucket of its own, per visitor and in all; swap does not touch it", async () => {
    const { checkRateLimit, checkGlobalLimit } = await import("../_lib/ratelimit.js");
    const body = { userPublicKey: "abc", quoteResponse: { x: 1 } };
    const own = expect.objectContaining({ identifier: "jupiter-split", limit: 12, windowSec: 60 });
    // Its own per-visitor bucket says no: nothing reaches Jupiter.
    checkRateLimit.mockImplementation(async (_req, _res, o) => o.identifier !== "jupiter-split");
    try {
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body }), makeRes().res);
      expect(checkRateLimit).toHaveBeenCalledWith(expect.anything(), expect.anything(), own);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      checkRateLimit.mockImplementation(async () => true);
    }
    // Its own total says no: nothing reaches Jupiter either.
    checkGlobalLimit.mockImplementation(async (_res, o) => o.identifier !== "jupiter-split");
    try {
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body }), makeRes().res);
      expect(checkGlobalLimit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ identifier: "jupiter-split", limit: 20 }));
      expect(fetchMock).not.toHaveBeenCalled();
      // A whole swap is held to Jupiter's buckets only, and goes through.
      checkRateLimit.mockClear();
      checkGlobalLimit.mockClear();
      const whole = makeRes();
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap"] }, body }), whole.res);
      expect(whole.statusSpy).toHaveBeenCalledWith(200);
      expect([...checkRateLimit.mock.calls.map((c) => c[2].identifier), ...checkGlobalLimit.mock.calls.map((c) => c[1].identifier)]).toEqual(["jupiter", "jupiter"]);
    } finally {
      checkGlobalLimit.mockImplementation(async () => true);
    }
  });

  it("split asks its own bucket refuses spend nothing of Jupiter's: the visitor's next swap still goes through", async () => {
    // Counting buckets, as Upstash keeps them: per IP per identifier, and in total.
    const { checkRateLimit, checkGlobalLimit } = await import("../_lib/ratelimit.js");
    const used = new Map();
    const take = (key, limit) => {
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      return n <= limit;
    };
    checkRateLimit.mockImplementation(async (_req, _res, o) => take(`ip:${o.identifier}`, o.limit));
    checkGlobalLimit.mockImplementation(async (_res, o) => take(`all:${o.identifier}`, o.limit));
    try {
      const body = { userPublicKey: "abc", quoteResponse: { x: 1 } };
      const split = () => handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body }), makeRes().res);
      // Twelve reach Jupiter; the next 48 are refused by the split's own bucket.
      for (let i = 0; i < 60; i++) await split();
      expect(fetchMock).toHaveBeenCalledTimes(12);
      // The visitor's Jupiter allowance (60 a minute) holds only the twelve that went through.
      expect(used.get("ip:jupiter")).toBe(12);
      const whole = makeRes();
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap"] }, body }), whole.res);
      expect(whole.statusSpy).toHaveBeenCalledWith(200);
      expect(fetchMock).toHaveBeenCalledTimes(13);
    } finally {
      checkRateLimit.mockImplementation(async () => true);
      checkGlobalLimit.mockImplementation(async () => true);
    }
  });

  // A quote as lib/jupiter.ts asks for it; `split: "1"` marks one of a split's.
  const quoteQuery = (extra = {}) => ({
    provider: "jupiter",
    path: ["swap", "v1", "quote"],
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: "1000",
    slippageBps: "50",
    ...extra,
  });

  it("holds a split's quotes (marked split=1) to the split's bucket, and never sends the marker on; an ordinary quote is not held to it", async () => {
    const { checkRateLimit, checkGlobalLimit } = await import("../_lib/ratelimit.js");
    // The split's own per-visitor bucket says no: its quote does not reach Jupiter.
    checkRateLimit.mockImplementation(async (_req, _res, o) => o.identifier !== "jupiter-split");
    try {
      await handler(makeReq({ query: quoteQuery({ split: "1", maxAccounts: "40" }) }), makeRes().res);
      expect(checkRateLimit).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ identifier: "jupiter-split", limit: 12, sharedOnly: true }));
      expect(fetchMock).not.toHaveBeenCalled();
      // An ordinary quote is held to Jupiter's buckets only, and goes through.
      checkRateLimit.mockClear();
      checkGlobalLimit.mockClear();
      const plain = makeRes();
      await handler(makeReq({ query: quoteQuery() }), plain.res);
      expect(plain.statusSpy).toHaveBeenCalledWith(200);
      expect([...checkRateLimit.mock.calls.map((c) => c[2].identifier), ...checkGlobalLimit.mock.calls.map((c) => c[1].identifier)]).toEqual(["jupiter", "jupiter"]);
    } finally {
      checkRateLimit.mockImplementation(async () => true);
    }
    // Admitted, a split's quote reaches Jupiter without its marker.
    const marked = makeRes();
    await handler(makeReq({ query: quoteQuery({ split: "1" }) }), marked.res);
    expect(marked.statusSpy).toHaveBeenCalledWith(200);
    const sent = String(fetchMock.mock.calls.at(-1)[0]);
    expect(sent).toContain("swap/v1/quote?");
    expect(sent).toContain("amount=1000");
    expect(sent).not.toContain("split");
  });

  it("a split's quotes and its swap-instructions are one count: four presses go (three asks each), the fifth reaches Jupiter with nothing, and an ordinary quote still goes", async () => {
    const { checkRateLimit, checkGlobalLimit } = await import("../_lib/ratelimit.js");
    const used = new Map();
    const take = (key, limit) => {
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      return n <= limit;
    };
    checkRateLimit.mockImplementation(async (_req, _res, o) => take(`ip:${o.identifier}`, o.limit));
    checkGlobalLimit.mockImplementation(async (_res, o) => take(`all:${o.identifier}`, o.limit));
    try {
      // A press asks for the whole order's quote, its part's quote, then its part's instruction.
      const press = async () => {
        await handler(makeReq({ query: quoteQuery({ split: "1" }) }), makeRes().res);
        await handler(makeReq({ query: quoteQuery({ split: "1", maxAccounts: "40" }) }), makeRes().res);
        await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body: { userPublicKey: "abc", quoteResponse: { x: 1 } } }), makeRes().res);
      };
      for (let i = 0; i < 5; i++) await press();
      expect(fetchMock).toHaveBeenCalledTimes(12);
      expect(used.get("ip:jupiter")).toBe(12);
      const plain = makeRes();
      await handler(makeReq({ query: quoteQuery() }), plain.res);
      expect(plain.statusSpy).toHaveBeenCalledWith(200);
      expect(fetchMock).toHaveBeenCalledTimes(13);
    } finally {
      checkRateLimit.mockImplementation(async () => true);
      checkGlobalLimit.mockImplementation(async () => true);
    }
  });

  it("with the shared counter down (Upstash missing or failing), split asks are refused before Jupiter; a quote or swap still goes", async () => {
    // What ratelimit.js does then: a sharedOnly bucket is refused (503); any other is counted on this instance.
    const { checkRateLimit, checkGlobalLimit } = await import("../_lib/ratelimit.js");
    const down = (res, o) => {
      if (!o.sharedOnly) return true;
      res.status(503).json({ error: "Service temporarily unavailable" });
      return false;
    };
    checkRateLimit.mockImplementation(async (_req, res, o) => down(res, o));
    checkGlobalLimit.mockImplementation(async (res, o) => down(res, o));
    try {
      const body = { userPublicKey: "abc", quoteResponse: { x: 1 } };
      const split = makeRes();
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body }), split.res);
      expect(split.statusSpy).toHaveBeenCalledWith(503);
      const splitQuote = makeRes();
      await handler(makeReq({ query: quoteQuery({ split: "1", maxAccounts: "40" }) }), splitQuote.res);
      expect(splitQuote.statusSpy).toHaveBeenCalledWith(503);
      expect(fetchMock).not.toHaveBeenCalled();
      const whole = makeRes();
      await handler(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap"] }, body }), whole.res);
      expect(whole.statusSpy).toHaveBeenCalledWith(200);
      const plain = makeRes();
      await handler(makeReq({ query: quoteQuery() }), plain.res);
      expect(plain.statusSpy).toHaveBeenCalledWith(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      checkRateLimit.mockImplementation(async () => true);
      checkGlobalLimit.mockImplementation(async () => true);
    }
  });

  it("still refuses any other swap/v1 path", async () => {
    const req = makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions-x"] }, body: {} });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).not.toHaveBeenCalledWith(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses swap-instructions while swaps in our own pools are off (no split asks for it), and still admits swap", async () => {
    vi.resetModules();
    vi.doMock("../../src/lib/solana/swap/ownPoolSwapMode.js", () => ({ OWN_POOL_SWAPS: "off" }));
    try {
      const off = (await import(AGG_HANDLER)).default;
      const body = { userPublicKey: "abc", quoteResponse: { x: 1 } };
      const split = makeRes();
      await off(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap-instructions"] }, body }), split.res);
      expect(split.statusSpy).toHaveBeenCalledWith(404);
      expect(fetchMock).not.toHaveBeenCalled();
      const whole = makeRes();
      await off(makeReq({ method: "POST", query: { provider: "jupiter", path: ["swap", "v1", "swap"] }, body }), whole.res);
      expect(whole.statusSpy).toHaveBeenCalledWith(200);
    } finally {
      vi.doUnmock("../../src/lib/solana/swap/ownPoolSwapMode.js");
    }
  });
});

describe("aggregator proxy — jupiter trending + price paths", () => {
  let handler;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    fetchMock = mockUpstreamOk({ ok: true });
    globalThis.fetch = fetchMock;
    handler = (await import(AGG_HANDLER)).default;
  });

  it("allows GET tokens/v2/toptrending/24h with limit", async () => {
    const req = makeReq({ method: "GET", query: { provider: "jupiter", path: ["tokens", "v2", "toptrending", "24h"], limit: "12" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("toptrending/24h");
  });

  it("allows GET price/v3 with ids", async () => {
    const req = makeReq({ method: "GET", query: { provider: "jupiter", path: ["price", "v3"], ids: "So111,EPjF" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("price/v3");
    expect(url).toContain("ids=");
  });

  it("rejects a bad trending interval with 404", async () => {
    const req = makeReq({ method: "GET", query: { provider: "jupiter", path: ["tokens", "v2", "toptrending", "99x"] } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows GET ultra/v1/shield with mints", async () => {
    const req = makeReq({ method: "GET", query: { provider: "jupiter", path: ["ultra", "v1", "shield"], mints: "So111,EPjF" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("ultra/v1/shield");
    expect(url).toContain("mints=");
  });

  it("allows GET trigger/v1/getTriggerOrders with user", async () => {
    const req = makeReq({ method: "GET", query: { provider: "jupiter", path: ["trigger", "v1", "getTriggerOrders"], user: "abc", orderStatus: "active" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("getTriggerOrders");
  });

  it("allows POST trigger/v1/createOrder", async () => {
    const req = makeReq({ method: "POST", query: { provider: "jupiter", path: ["trigger", "v1", "createOrder"] }, body: { inputMint: "x", outputMint: "y" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("trigger/v1/createOrder");
  });
});

describe("aggregator proxy — jupiter recurring (DCA) paths", () => {
  let handler;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    fetchMock = mockUpstreamOk({ ok: true });
    globalThis.fetch = fetchMock;
    handler = (await import(AGG_HANDLER)).default;
  });

  it("allows GET recurring/v1/getRecurringOrders and forwards recurringType + includeFailedTx", async () => {
    // Both params are REQUIRED by the upstream (it 400s without them) — a
    // stripped param here is a dead DCA tab, not a narrower surface.
    const req = makeReq({
      method: "GET",
      query: {
        provider: "jupiter",
        path: ["recurring", "v1", "getRecurringOrders"],
        user: "abc",
        orderStatus: "active",
        recurringType: "time",
        includeFailedTx: "false",
      },
    });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("recurring/v1/getRecurringOrders");
    expect(url).toContain("recurringType=time");
    expect(url).toContain("includeFailedTx=false");
  });

  it("allows POST recurring/v1/createOrder", async () => {
    const req = makeReq({ method: "POST", query: { provider: "jupiter", path: ["recurring", "v1", "createOrder"] }, body: { user: "abc", inputMint: "x", outputMint: "y" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("recurring/v1/createOrder");
  });

  it("allows POST recurring/v1/cancelOrder", async () => {
    const req = makeReq({ method: "POST", query: { provider: "jupiter", path: ["recurring", "v1", "cancelOrder"] }, body: { user: "abc", order: "ord", recurringType: "time" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain("recurring/v1/cancelOrder");
  });

  // The surface is time-based only: the price-based strategy and BOTH
  // deposit/withdraw legs must stay refused, along with any segment-count
  // variant of an allowed endpoint.
  it.each([
    ["deposit leg", ["recurring", "v1", "deposit"]],
    ["withdraw leg", ["recurring", "v1", "withdraw"]],
    ["priceDeposit leg", ["recurring", "v1", "priceDeposit"]],
    ["priceWithdraw leg", ["recurring", "v1", "priceWithdraw"]],
    ["execute (wallet signs+sends itself)", ["recurring", "v1", "execute"]],
    ["2-segment prefix", ["recurring", "v1"]],
    ["4-segment suffix", ["recurring", "v1", "getRecurringOrders", "extra"]],
  ])("refuses %s with 404", async (_label, path) => {
    const req = makeReq({ method: "POST", query: { provider: "jupiter", path }, body: { user: "abc" } });
    const { res, statusSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("aggregator proxy — body cap (32 KB)", () => {
  let handler;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    globalThis.fetch = mockUpstreamOk();
    handler = (await import(AGG_HANDLER)).default;
  });

  it("rejects POST body over 32 KB with 413", async () => {
    // Use a body that stringifies to > 32_768 bytes.
    const bigPadding = "x".repeat(40_000);
    const req = makeReq({
      method: "POST",
      query: { provider: "odos", path: ["sor", "quote", "v2"] },
      body: { padding: bigPadding },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(413);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/too large/i) }));
  });
});

describe("aggregator proxy — query allowlist", () => {
  let handler;
  let fetchMock;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    fetchMock = mockUpstreamOk();
    globalThis.fetch = fetchMock;
    handler = (await import(AGG_HANDLER)).default;
  });

  it("forwards only allowlisted query params upstream (no key smuggling)", async () => {
    const req = makeReq({
      method: "GET",
      query: {
        provider: "paraswap",
        path: ["prices"],
        srcToken: "0xeee",
        destToken: "0xeee",
        amount: "1",
        side: "SELL",
        network: "1",
        // Smuggled keys MUST NOT be forwarded.
        apiKey: "secret-leaked-key",
        cookie: "session=evil",
        authorization: "Bearer x",
      },
    });
    const { res } = makeRes();
    await handler(req, res);
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain("srcToken=");
    expect(calledUrl).not.toContain("apiKey");
    expect(calledUrl).not.toContain("secret-leaked-key");
    expect(calledUrl).not.toContain("cookie=");
    expect(calledUrl).not.toContain("authorization=");
  });
});

describe("aggregator proxy — upstream over-cap defends against gzip-bomb", () => {
  let handler;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    handler = (await import(AGG_HANDLER)).default;
  });

  it("returns 502 when upstream Content-Length exceeds the body cap", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k === "content-length" ? "10000000" : k === "content-type" ? "application/json" : null) },
      body: { cancel: vi.fn() },
    }));
    const req = makeReq({
      method: "GET",
      query: { provider: "paraswap", path: ["prices"], srcToken: "0xeee", destToken: "0xeee", amount: "1", side: "SELL", network: "1" },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(502);
    expect(jsonSpy).toHaveBeenCalledWith({ error: "Upstream response too large" });
  });
});

describe("aggregator proxy — upstream error collapse", () => {
  let handler;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    handler = (await import(AGG_HANDLER)).default;
  });

  it("collapses upstream non-2xx into opaque 502 (no leakage of upstream body)", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => "application/json" },
      body: null,
      text: async () => JSON.stringify({ secret: "upstream-internal-detail" }),
    }));
    const req = makeReq({
      method: "GET",
      query: { provider: "paraswap", path: ["prices"], srcToken: "0xeee", destToken: "0xeee", amount: "1", side: "SELL", network: "1" },
    });
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(req, res);
    expect(statusSpy).toHaveBeenCalledWith(502);
    expect(jsonSpy).toHaveBeenCalledWith({ error: "Upstream service error" });
  });
});

describe("aggregator proxy — Jupiter's 'no route' is an answer, not an outage", () => {
  let handler;

  beforeEach(async () => {
    vi.resetModules();
    process.env.NODE_ENV = "test";
    handler = (await import(AGG_HANDLER)).default;
  });

  const upstream = (status, payload) =>
    vi.fn(async () => ({
      ok: status < 400,
      status,
      headers: { get: () => "application/json" },
      body: null,
      text: async () => JSON.stringify(payload),
    }));
  const run = async (provider, path, query) => {
    const { res, statusSpy, jsonSpy } = makeRes();
    await handler(makeReq({ method: "GET", query: { provider, path, ...query } }), res);
    return { statusSpy, jsonSpy };
  };
  const quote = { inputMint: "So11111111111111111111111111111111111111112", outputMint: "64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2", amount: "50000000" };

  it("answers Jupiter's own no-route codes as 404 NO_ROUTE, with a fixed body", async () => {
    for (const errorCode of ["TOKEN_NOT_TRADABLE", "NO_ROUTES_FOUND", "COULD_NOT_FIND_ANY_ROUTE"]) {
      globalThis.fetch = upstream(400, { error: "upstream wording", errorCode });
      const { statusSpy, jsonSpy } = await run("jupiter", ["swap", "v1", "quote"], quote);
      expect(statusSpy).toHaveBeenCalledWith(404);
      expect(jsonSpy).toHaveBeenCalledWith({ error: "No route", code: "NO_ROUTE" });
    }
  });

  it("any other Jupiter failure stays an opaque 502", async () => {
    for (const [status, payload] of [[400, { errorCode: "INVALID_AMOUNT" }], [400, { error: "no code" }], [500, { errorCode: "NO_ROUTES_FOUND" }], [429, { errorCode: "TOKEN_NOT_TRADABLE" }]]) {
      globalThis.fetch = upstream(status, payload);
      const { statusSpy } = await run("jupiter", ["swap", "v1", "quote"], quote);
      expect(statusSpy).toHaveBeenCalledWith(502);
    }
  });

  it("is opt-in per provider: another aggregator's 400 with the same code is a 502", async () => {
    globalThis.fetch = upstream(400, { errorCode: "TOKEN_NOT_TRADABLE" });
    const { statusSpy } = await run("paraswap", ["prices"], { srcToken: "0xeee", destToken: "0xeee", amount: "1", side: "SELL", network: "1" });
    expect(statusSpy).toHaveBeenCalledWith(502);
  });
});
