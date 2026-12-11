// sharedOnly against the REAL ratelimit.js, with Upstash configured and failing or slow.
//
// ratelimit.test.js runs with no Upstash configured. Here it is configured, and the store
// either throws or is too slow: @upstash/ratelimit 2.0.8 answers a call that outlasts its
// timeout (five seconds by default) with success: true and reason "timeout", not an error.
// A bucket only the shared store can hold (sharedOnly, the split's asks of Jupiter) is
// refused either way, and any other is admitted as before.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";

const store = vi.hoisted(() => ({ mode: "throw", redis: "ok", sets: new Map(), construct: "ok", configs: [], zremMs: 0, prefixes: new Set() }));

// The store's sorted sets, for takeGlobalToken's log: each command as Redis does it, one
// transaction applied whole. "throw" fails the transaction; "slow" never answers; "late" applies
// it at once and answers 1.5 seconds later; "notCount" answers with a count that is not a number.
// A client given a `signal` (the budget's) gives up on a request after a second, as the real one
// does with AbortSignal.timeout. `zremMs` is how long a removal takes to land. `construct:
// "throw"` is a URL the client cannot be made from (the real constructor throws on an invalid
// URL); each client's config is kept.
vi.mock("@upstash/redis", () => ({
  Redis: class FakeRedis {
    constructor(config) {
      // As the real client says it: its message quotes the URL as received.
      if (store.construct === "throw") throw new TypeError('Upstash Redis client was passed an invalid URL. You should pass a URL starting with https. Received: "not a url". ');
      store.configs.push(config);
      this.config = config;
    }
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
          const cut = (p) => (this.config?.signal ? Promise.race([p, new Promise((_, no) => setTimeout(() => no(new DOMException("This operation was aborted", "AbortError")), 1_000))]) : p);
          if (store.redis === "slow") return cut(new Promise(() => {}));
          if (store.redis === "pastDeadline") {
            // Answers at once, but only after the clock has passed the deadline: the timer's turn has not come.
            const out = ops.map((op) => op());
            vi.setSystemTime(Date.now() + 1_500);
            return out;
          }
          if (store.redis === "late") {
            const out = ops.map((op) => op());
            return cut(new Promise((ok) => setTimeout(() => ok(out), 1_500)));
          }
          const out = ops.map((op) => op());
          if (store.redis === "notCount") out[2] = String(out[2]);
          return out;
        },
      };
      return tx;
    }
    async zrem(k, m) {
      if (store.zremMs) await new Promise((ok) => setTimeout(ok, store.zremMs));
      return store.sets.get(k)?.delete(m) ? 1 : 0;
    }
  },
}));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class FakeRatelimit {
    static slidingWindow(n, window) { return { n, window }; }
    constructor(config) {
      store.prefixes.add(config.prefix);
    }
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
    store.zremMs = 0;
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
    vi.setSystemTime(T0 + 120_901); // the first six are now more than 61 seconds old (the window, and the second a reply may take)
    expect(await take("edge", 7)).toEqual([true, true, true, true, true, true, false]);
  });

  it("the limit counts the refreshes started: six asked at 0 whose answers come near the second's end leave none at 60.001 seconds, and free the budget after 61", async () => {
    // CodeRabbit (2026-12-10): scored when asked, a refresh starts when the answer comes, up to a
    // second later. Scores held only 60 seconds let six more start 60.001 seconds after the first
    // six were asked: twelve starts in 59 seconds.
    vi.setSystemTime(T0);
    expect(await take("starts", 6)).toEqual([true, true, true, true, true, true]);
    vi.setSystemTime(T0 + 60_001);
    expect(await take("starts", 6)).toEqual([false, false, false, false, false, false]);
    vi.setSystemTime(T0 + 61_001);
    expect(await take("starts", 7)).toEqual([true, true, true, true, true, true, false]);
  });

  it("a store that writes an admission but answers after the second: refused, and the admission taken out before the refusal is given", async () => {
    // CodeRabbit (2026-12-10): six such writes held the budget with no refresh run. The removal is
    // awaited (the independent read, N7): a function frozen as soon as it answers cannot lose it.
    store.redis = "late";
    store.zremMs = 200;
    vi.setSystemTime(T0);
    const key = "tegridy:late-budget-budget:log";
    let got = "pending";
    let heldWhenRefused = null;
    const p = rl.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "late-budget" }).then((v) => {
      got = v;
      heldWhenRefused = store.sets.get(key).size;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.sets.get(key).size).toBe(1); // written all the same, and the client gave up
    await vi.advanceTimersByTimeAsync(200); // the removal lands
    await p;
    expect(got).toBe(false);
    expect(heldWhenRefused).toBe(0);
    store.redis = "ok";
    store.zremMs = 0;
    expect(await take("late", 7)).toEqual([true, true, true, true, true, true, false]);
  });

  it("a count that arrives after the deadline, before the timer's turn: refused, and its admission taken back", async () => {
    // CodeRabbit (2026-12-11): the answer can win the race after the deadline when the event loop is busy.
    store.redis = "pastDeadline";
    vi.setSystemTime(T0);
    const key = "tegridy:past-deadline-budget:log";
    expect(await rl.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "past-deadline" })).toBe(false);
    expect(store.sets.get(key).size).toBe(0);
  });

  it("over the limit: the admission is taken back before the refusal is given (awaited, inside the second)", async () => {
    // The independent read, N6: a take-back left running could be lost, and each lost one counts
    // against the next minute: six in the first minute, then none for four.
    vi.setSystemTime(T0);
    const key = "tegridy:over-budget:log";
    expect(await take("over", 6)).toEqual([true, true, true, true, true, true]);
    store.zremMs = 200;
    let heldWhenRefused = null;
    const p = rl.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "over" }).then((v) => {
      heldWhenRefused = store.sets.get(key).size;
      return v;
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toBe(false);
    expect(heldWhenRefused).toBe(6);
  });

  it("an answer whose count is not a number is refused, and its admission taken back", async () => {
    // The independent read, M26: the isSafeInteger guard had no test.
    store.redis = "notCount";
    vi.setSystemTime(T0);
    expect(await rl.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "odd" })).toBe(false);
    expect(store.sets.get("tegridy:odd-budget:log").size).toBe(0);
  });

  it("the budget asks once, cut off at the second: no retries running on after it has answered", async () => {
    await take("bounded", 1);
    const budget = store.configs.filter((c) => c.signal);
    expect(budget).toHaveLength(1);
    expect(budget[0].retry).toEqual({ retries: 0 });
    expect(typeof budget[0].signal).toBe("function");
  });

  it("keeps a budget of its own: a request breaker of the same name, used up, never spends it, nor it the breaker", async () => {
    // CodeRabbit (2026-12-10): restored from the test e5762486c had, on the fake store.
    const identifier = "same-name";
    store.mode = "full"; // the request breaker "same-name" is used up
    expect(await rl.checkGlobalLimit(makeRes().res, { limit: 1, windowSec: 60, identifier })).toBe(false);
    expect(await rl.takeGlobalToken({ limit: 1, windowSec: 60, identifier })).toBe(true);
    store.mode = "ok"; // the budget is used up now: the breaker is as it was
    expect(await rl.takeGlobalToken({ limit: 1, windowSec: 60, identifier })).toBe(false);
    expect(await rl.checkGlobalLimit(makeRes().res, { limit: 1, windowSec: 60, identifier })).toBe(true);
    // Their keys never meet: the breaker's under its own prefix, the budget's beside it.
    const budgetKeys = [...store.sets.keys()];
    expect(budgetKeys).toEqual([`tegridy:${identifier}-budget:log`]);
    expect(store.prefixes.has(`tegridy:${identifier}-global`)).toBe(true);
    for (const prefix of store.prefixes) for (const k of budgetKeys) expect(k.startsWith(`${prefix}:`)).toBe(false);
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

// A URL the Upstash client cannot be made from: its constructor throws. The request limiters keep
// their degraded path and a budget only the store may hold refuses: never an error out of either.
describe("a shared store whose client cannot be made", () => {
  it("the refresh budget refuses, a shared-only bucket refuses, and a request limiter takes its degraded path", async () => {
    // CodeRabbit (2026-12-10): getRedis() ran before the try, so the budget threw.
    store.construct = "throw";
    vi.resetModules();
    try {
      const fresh = await import("../_lib/ratelimit.js");
      await expect(fresh.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "unmade-budget" })).resolves.toBe(false);
      const shared = makeRes();
      await expect(fresh.checkGlobalLimit(shared.res, { limit: 5, windowSec: 60, identifier: "unmade-shared", sharedOnly: true })).resolves.toBe(false);
      expect(shared.state.statusCode).toBe(503);
      const route = makeRes();
      await expect(fresh.checkRateLimit(req, route.res, { limit: 5, windowSec: 60, identifier: "unmade-route" })).resolves.toBe(true);
    } finally {
      store.construct = "ok";
    }
  });

  it("says the settings are invalid, once, and never the URL or the client's message that quotes it", async () => {
    // The independent read (2026-12-11): the line printed the bad URL as received.
    store.construct = "throw";
    vi.resetModules();
    const said = vi.mocked(console.error);
    said.mockClear();
    try {
      const fresh = await import("../_lib/ratelimit.js");
      await fresh.takeGlobalToken({ limit: 6, windowSec: 60, identifier: "unmade-said" });
      await fresh.checkRateLimit(req, makeRes().res, { limit: 5, windowSec: 60, identifier: "unmade-said-route" });
      const lines = said.mock.calls.map((c) => c.join(" "));
      const made = lines.filter((l) => /client could not be made/.test(l));
      expect(made).toEqual(["[ratelimit] the Upstash client could not be made: UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN is invalid. The shared store is unavailable on this instance."]);
      for (const l of lines) {
        expect(l).not.toContain("not a url");
        expect(l).not.toContain("upstash.example.invalid");
        expect(l).not.toContain("Received");
      }
    } finally {
      store.construct = "ok";
    }
  });
});
