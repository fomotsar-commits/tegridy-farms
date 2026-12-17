// The swap proxy's day totals (_lib/aggregator-proxy.js, migration 039): each failed quote or
// build by provider, call and reason ("proxy-fail"), and each Jupiter build with or without
// the venue's fee ("proxy-build"). Read here at bumpUsageCount, the one door to the table;
// the answer to the browser is pinned beside each, so a count never changes it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../_lib/ratelimit.js", () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));
vi.mock("../_lib/usageCount.js", () => ({ bumpUsageCount: vi.fn(async () => ({ ok: true })) }));

const SOL = "So11111111111111111111111111111111111111112";
const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const FEE_ACCOUNT = "8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv";
const QUOTE = { inputMint: SOL, outputMint: BAYLA, amount: "50000000" };
const PARASWAP = { srcToken: "0xeee", destToken: "0xeee", amount: "1", side: "SELL", network: "1" };

function makeReq({ method = "GET", query = {}, body = null } = {}) {
  return { method, query, body, headers: { origin: "https://tegridyfarms.vercel.app" } };
}
function makeRes() {
  const out = { status: 0 };
  const res = { setHeader: () => res, status: (c) => { out.status = c; return res; }, json: () => res, send: () => res, end: () => res };
  return { res, out };
}
const upstream = (status, payload = {}) =>
  vi.fn(async () => ({ ok: status < 400, status, headers: { get: (k) => (k === "content-type" ? "application/json" : null) }, body: null, text: async () => JSON.stringify(payload) }));

let handler;
let bump;
let limits;
beforeEach(async () => {
  vi.resetModules();
  process.env.NODE_ENV = "test";
  handler = (await import("../aggregator.js")).default;
  bump = vi.mocked((await import("../_lib/usageCount.js")).bumpUsageCount);
  limits = await import("../_lib/ratelimit.js");
  bump.mockClear();
});
afterEach(() => {
  delete process.env.NODE_ENV;
});

const run = async (provider, path, { method = "GET", query = {}, body = null } = {}) => {
  const { res, out } = makeRes();
  await handler(makeReq({ method, query: { provider, path, ...query }, body }), res);
  return out.status;
};
const counted = () => bump.mock.calls.map(([name, key]) => `${name} ${key}`);

describe("a failed quote or build is counted by its reason", () => {
  it.each([
    [500, {}, "http-5xx", 502],
    [503, {}, "http-5xx", 502],
    [429, {}, "http-429", 502],
    [400, { errorCode: "INVALID_AMOUNT" }, "http-4xx", 502],
    [400, { errorCode: "NO_ROUTES_FOUND" }, "no-route", 404],
  ])("Jupiter answers %s: %s", async (status, payload, reason, answered) => {
    globalThis.fetch = upstream(status, payload);
    expect(await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE })).toBe(answered);
    expect(counted()).toEqual([`proxy-fail jupiter:quote:${reason}`]);
  });

  it("no answer in time, or no network", async () => {
    globalThis.fetch = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    expect(await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE })).toBe(502);
    globalThis.fetch = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE })).toBe(502);
    expect(counted()).toEqual(["proxy-fail jupiter:quote:timeout", "proxy-fail jupiter:quote:network"]);
  });

  it("an answer too large to pass on", async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: (k) => (k === "content-length" ? "10000000" : "application/json") }, body: { cancel: vi.fn() } }));
    expect(await run("paraswap", ["prices"], { query: PARASWAP })).toBe(502);
    expect(counted()).toEqual(["proxy-fail paraswap:quote:too-large"]);
  });

  it("refused before Jupiter: the visitor's limit, or everyone's", async () => {
    globalThis.fetch = upstream(200);
    vi.mocked(limits.checkRateLimit).mockResolvedValueOnce(false);
    await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE });
    vi.mocked(limits.checkGlobalLimit).mockResolvedValueOnce(false);
    await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE });
    expect(counted()).toEqual(["proxy-fail jupiter:quote:limited", "proxy-fail jupiter:quote:busy"]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("an LP price check and a build fail under their own names", async () => {
    globalThis.fetch = upstream(500);
    await run("jupiter", ["swap", "v1", "quote"], { query: { ...QUOTE, priceCheck: "1" } });
    await run("jupiter", ["swap", "v1", "swap"], { method: "POST", body: { userPublicKey: "x", feeAccount: FEE_ACCOUNT, quoteResponse: { platformFee: { feeBps: 50 } } } });
    expect(counted()).toEqual(["proxy-fail jupiter:check:http-5xx", "proxy-build jupiter:build:fee", "proxy-fail jupiter:build:http-5xx"]);
  });

  it("an EVM aggregator's quote too", async () => {
    globalThis.fetch = upstream(503);
    expect(await run("paraswap", ["prices"], { query: PARASWAP })).toBe(502);
    expect(counted()).toEqual(["proxy-fail paraswap:quote:http-5xx"]);
  });

  it("a call that is not a trade (a price, a token list) is never counted, failed or not", async () => {
    globalThis.fetch = upstream(500);
    await run("jupiter", ["price", "v3"], { query: { ids: SOL } });
    await run("jupiter", ["tokens", "v2", "toptrending", "24h"], { query: { limit: "10" } });
    expect(counted()).toEqual([]);
  });

  it("a quote that is answered is not counted", async () => {
    globalThis.fetch = upstream(200, { outAmount: "1" });
    expect(await run("jupiter", ["swap", "v1", "quote"], { query: QUOTE })).toBe(200);
    expect(await run("paraswap", ["prices"], { query: PARASWAP })).toBe(200);
    expect(counted()).toEqual([]);
  });
});

describe("each Jupiter build is counted with or without the venue's fee", () => {
  const build = (body) => run("jupiter", ["swap", "v1", "swap"], { method: "POST", body: { userPublicKey: "x", ...body } });

  it("with a fee account and a quote that carries a fee: fee", async () => {
    globalThis.fetch = upstream(200, { swapTransaction: "tx" });
    expect(await build({ feeAccount: FEE_ACCOUNT, quoteResponse: { platformFee: { feeBps: 50 } } })).toBe(200);
    expect(counted()).toEqual(["proxy-build jupiter:build:fee"]);
  });

  it("no fee account, or a quote with no fee (the retry after 6014): no-fee", async () => {
    globalThis.fetch = upstream(200, { swapTransaction: "tx" });
    await build({ quoteResponse: { platformFee: { feeBps: 50 } } });
    await build({ feeAccount: FEE_ACCOUNT, quoteResponse: { platformFee: { feeBps: 0 } } });
    await build({ feeAccount: FEE_ACCOUNT, quoteResponse: {} });
    await build({ feeAccount: "", quoteResponse: { platformFee: { feeBps: 50 } } });
    expect(counted()).toEqual(Array(4).fill("proxy-build jupiter:build:no-fee"));
  });

  it("a split's one instruction is counted apart", async () => {
    globalThis.fetch = upstream(200, { swapInstruction: {} });
    await run("jupiter", ["swap", "v1", "swap-instructions"], { method: "POST", body: { userPublicKey: "x", feeAccount: FEE_ACCOUNT, quoteResponse: { platformFee: { feeBps: 50 } } } });
    expect(counted()).toEqual(["proxy-build jupiter:split:fee"]);
  });

  it("the key never holds the fee account or any other address", async () => {
    globalThis.fetch = upstream(500);
    await build({ feeAccount: FEE_ACCOUNT, quoteResponse: { platformFee: { feeBps: 50 } } });
    for (const [, key] of bump.mock.calls) {
      expect(key).toMatch(/^[a-z0-9:_.-]{0,31}$/);
      expect(key).not.toContain(FEE_ACCOUNT.slice(0, 8));
    }
  });
});
