// sharedOnly against the REAL ratelimit.js, with Upstash configured and failing.
//
// ratelimit.test.js runs with no Upstash configured. Here it is configured and every
// call to it throws: a bucket only the shared store can hold (sharedOnly, the split's
// swap-instructions asks) is refused, and any other falls back to this instance's count.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.mock("@upstash/redis", () => ({ Redis: class FakeRedis {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class FailingRatelimit {
    static slidingWindow(n, window) { return { n, window }; }
    async limit() { throw new Error("upstash unreachable"); }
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
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sharedOnly, with the shared store failing", () => {
  const req = { headers: { "x-real-ip": "203.0.113.9" } };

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
