// sharedOnly against the REAL ratelimit.js, with Upstash configured and failing or slow.
//
// ratelimit.test.js runs with no Upstash configured. Here it is configured, and the store
// either throws or is too slow: @upstash/ratelimit 2.0.8 answers a call that outlasts its
// timeout (five seconds by default) with success: true and reason "timeout", not an error.
// A bucket only the shared store can hold (sharedOnly, the split's asks of Jupiter) is
// refused either way, and any other is admitted as before.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";

const store = vi.hoisted(() => ({ mode: "throw" }));

vi.mock("@upstash/redis", () => ({ Redis: class FakeRedis {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class FakeRatelimit {
    static slidingWindow(n, window) { return { n, window }; }
    async limit() {
      if (store.mode === "throw") throw new Error("upstash unreachable");
      // The SDK's own answer when the store outlasts its timeout (dist/index.js applyTimeout).
      if (store.mode === "timeout") return { success: true, limit: 0, remaining: 0, reset: 0, pending: Promise.resolve(), reason: "timeout" };
      return { success: true, limit: 5, remaining: 4, reset: Date.now() + 60_000, pending: Promise.resolve() };
    }
  },
}));

function makeRes() {
  const state = { headers: {}, statusCode: null, jsonBody: null };
  const res = {
    setHeader: (k, v) => { state.headers[k] = v; return res; },
    status: (c) => { state.statusCode = c; return res; },
    json: (p) => { state.jsonBody = p; return res; },
  };
  return { res, state };
}

let rl;
beforeAll(async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://upstash.example.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "not-a-real-token");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  rl = await import("../_lib/ratelimit.js");
});
afterEach(() => {
  store.mode = "throw";
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const req = { headers: { "x-real-ip": "203.0.113.9" } };

describe("sharedOnly, with the shared store failing", () => {
  it("is refused (503), per caller and in total", async () => {
    const one = makeRes();
    expect(await rl.checkRateLimit(req, one.res, { limit: 5, windowSec: 60, identifier: "erroring-ip", sharedOnly: true })).toBe(false);
    expect(one.state.statusCode).toBe(503);
    const all = makeRes();
    expect(await rl.checkGlobalLimit(all.res, { limit: 5, windowSec: 60, identifier: "erroring-all", sharedOnly: true })).toBe(false);
    expect(all.state.statusCode).toBe(503);
  });

  it("without sharedOnly, falls back to this instance's count, as before", async () => {
    expect(await rl.checkRateLimit(req, makeRes().res, { limit: 5, windowSec: 60, identifier: "erroring-ip-2" })).toBe(true);
    expect(await rl.checkGlobalLimit(makeRes().res, { limit: 5, windowSec: 60, identifier: "erroring-all-2" })).toBe(true);
  });
});

describe("sharedOnly, with the shared store too slow (the SDK's timeout answers success: true)", () => {
  it("is refused (503), per caller and in total: a timeout is no count", async () => {
    store.mode = "timeout";
    const one = makeRes();
    expect(await rl.checkRateLimit(req, one.res, { limit: 5, windowSec: 60, identifier: "slow-ip", sharedOnly: true })).toBe(false);
    expect(one.state.statusCode).toBe(503);
    const all = makeRes();
    expect(await rl.checkGlobalLimit(all.res, { limit: 5, windowSec: 60, identifier: "slow-all", sharedOnly: true })).toBe(false);
    expect(all.state.statusCode).toBe(503);
  });

  it("without sharedOnly, is admitted, as before", async () => {
    store.mode = "timeout";
    expect(await rl.checkRateLimit(req, makeRes().res, { limit: 5, windowSec: 60, identifier: "slow-ip-2" })).toBe(true);
    expect(await rl.checkGlobalLimit(makeRes().res, { limit: 5, windowSec: 60, identifier: "slow-all-2" })).toBe(true);
  });

  it("an answer the store counted admits a sharedOnly bucket", async () => {
    store.mode = "ok";
    const one = makeRes();
    expect(await rl.checkRateLimit(req, one.res, { limit: 5, windowSec: 60, identifier: "counted-ip", sharedOnly: true })).toBe(true);
    expect(one.state.statusCode).toBeNull();
    const all = makeRes();
    expect(await rl.checkGlobalLimit(all.res, { limit: 5, windowSec: 60, identifier: "counted-all", sharedOnly: true })).toBe(true);
    expect(all.state.statusCode).toBeNull();
  });
});
