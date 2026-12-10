// sharedOnly against the REAL ratelimit.js, with Upstash configured and failing or slow.
//
// ratelimit.test.js runs with no Upstash configured. Here it is configured, and the store
// either throws or is too slow: @upstash/ratelimit 2.0.8 answers a call that outlasts its
// timeout (five seconds by default) with success: true and reason "timeout", not an error.
// A bucket only the shared store can hold (sharedOnly, the split's asks of Jupiter) is
// refused either way, and any other is admitted as before.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";

const store = vi.hoisted(() => ({ mode: "throw", redis: "ok", sets: new Map() }));

// The store's sorted sets, for takeGlobalToken's log: each command as Redis does it, one
// transaction applied whole. "throw" fails the transaction; "slow" never answers.
vi.mock("@upstash/redis", () => ({
  Redis: class FakeRedis {
    multi() {
      const ops = [];
      const set = (k) => store.sets.get(k) ?? store.sets.set(k, new Map()).get(k);
      const tx = {
        zremrangebyscore: (k, min, max) => (ops.push(() => { let n = 0; for (const [m, sc] of set(k)) if (sc >= min && sc <= max) (set(k).delete(m), n++); return n; }), tx),
        zadd: (k, { score, member }) => (ops.push(() => (set(k).set(member, score), 1)), tx),
        zcard: (k) => (ops.push(() => set(k).size), tx),
        pexpire: () => (ops.push(() => 1), tx),
        exec: async () => {
          if (store.redis === "throw") throw new Error("upstash unreachable");
          if (store.redis === "slow") return new Promise(() => {});
          return ops.map((op) => op());
        },
      };
      return tx;
    }
    async zrem(k, m) {
      return store.sets.get(k)?.delete(m) ? 1 : 0;
    }
  },
}));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class FakeRatelimit {
    static slidingWindow(n, window) { return { n, window }; }
    async limit() {
      if (store.mode === "throw") throw new Error("upstash unreachable");
      // The SDK's own answer when the store outlasts its timeout (dist/index.js applyTimeout).
      if (store.mode === "timeout") return { success: true, limit: 0, remaining: 0, reset: 0, pending: Promise.resolve(), reason: "timeout" };
      if (store.mode === "full") return { success: false, limit: 5, remaining: 0, reset: Date.now() + 60_000, pending: Promise.resolve() };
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

// takeGlobalToken: the vault reader's refresh budget (vault-queue.js). Held by the shared store
// only: with the store failing or slow it refuses, and no instance counts on its own. With the
// store, it is exact: no more than `limit` admissions in any `windowSec`, across a window's edge too.
describe("takeGlobalToken, against the shared store", () => {
  const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    store.redis = "ok";
    store.mode = "ok"; // the request limiters' store answers yes: the budget must not lean on it
  });
  afterEach(() => {
    vi.useRealTimers();
    store.redis = "ok";
    store.sets.clear();
  });
  const take = async (identifier, n, limit = 6) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push(await rl.takeGlobalToken({ limit, windowSec: 60, identifier }));
    return out;
  };

  it("six in any 60 seconds, across a window's edge too: six just before a minute's end leave none 55 seconds later", async () => {
    vi.setSystemTime(T0 + 59_900);
    expect(await take("edge", 7)).toEqual([true, true, true, true, true, true, false]);
    vi.setSystemTime(T0 + 115_000);
    expect(await take("edge", 6)).toEqual([false, false, false, false, false, false]);
    vi.setSystemTime(T0 + 119_901); // the first six are now more than 60 seconds old
    expect(await take("edge", 7)).toEqual([true, true, true, true, true, true, false]);
  });

  it("keeps only what it admitted: a refused take is taken out of the log again", async () => {
    vi.setSystemTime(T0);
    await take("log", 10, 3);
    expect([...store.sets.keys()]).toEqual(["tegridy:log-budget:log"]);
    expect(store.sets.get("tegridy:log-budget:log").size).toBe(3);
  });

  it("a store that fails is a refusal, not this instance's own count", async () => {
    store.redis = "throw";
    vi.setSystemTime(T0);
    expect(await take("erroring-budget", 3)).toEqual([false, false, false]);
  });

  it("a store slower than one second is a refusal, given within that second", async () => {
    store.redis = "slow";
    store.mode = "timeout";
    vi.setSystemTime(T0);
    let got = "pending";
    const p = rl.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "slow-budget" }).then((v) => (got = v));
    await vi.advanceTimersByTimeAsync(999);
    expect(got).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(got).toBe(false);
  });
});
