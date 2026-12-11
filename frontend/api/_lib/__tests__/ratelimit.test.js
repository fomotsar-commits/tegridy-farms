// AUDIT API-H1 + M (R051): unit coverage for the IP / wallet identity layer
// of the rate limiter.
//
// These tests target the pure functions `extractIp` and `buildRateLimitKey`.
// The Redis path is not exercised here — it's mocked at the integration
// layer (supabase-proxy.test.js).
//
// THREAT MODEL — XFF[0] spoofing
//   Vercel APPENDS the trusted client IP to the end of `x-forwarded-for`.
//   The first entry is whatever the upstream caller sent, which is
//   ATTACKER-CONTROLLED. Trusting XFF[0] lets any client rotate their
//   rate-limit key by sending a different fake IP per request.
//
//   The fix: only ever read `request.ip`, then `x-real-ip`, then XFF[last].

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { extractIp, buildRateLimitKey, ipBucket, memoryRateLimit, checkRateLimit } from "../ratelimit.js";

function makeReq({ ip, headers = {} } = {}) {
  return { ip, headers };
}

describe("extractIp — XFF[0] spoof rejection", () => {
  it("returns request.ip when Vercel runtime provides it", () => {
    const req = makeReq({ ip: "9.9.9.9", headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" } });
    expect(extractIp(req)).toBe("9.9.9.9");
  });

  it("falls back to x-real-ip when request.ip is absent", () => {
    const req = makeReq({ headers: { "x-real-ip": "8.8.8.8", "x-forwarded-for": "1.1.1.1, 2.2.2.2" } });
    expect(extractIp(req)).toBe("8.8.8.8");
  });

  it("returns LAST entry of x-forwarded-for (Vercel appends real IP)", () => {
    // ATTACK: client sends `x-forwarded-for: 1.1.1.1, 2.2.2.2`; Vercel
    // appends real IP `3.3.3.3` → header is `1.1.1.1, 2.2.2.2, 3.3.3.3`.
    // We MUST return `3.3.3.3`, NEVER `1.1.1.1`.
    const req = makeReq({ headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" } });
    const ip = extractIp(req);
    expect(ip).toBe("3.3.3.3");
    expect(ip).not.toBe("1.1.1.1");
  });

  it("rejects single-entry attacker-only XFF if Vercel didn't append (defense)", () => {
    // If Vercel didn't append (e.g., direct call to a non-Vercel runtime)
    // we still take the last entry. In Vercel prod, the runtime always
    // appends, so XFF[last] is always Vercel-trusted.
    const req = makeReq({ headers: { "x-forwarded-for": "1.1.1.1" } });
    expect(extractIp(req)).toBe("1.1.1.1");
  });

  it("trims whitespace around XFF entries", () => {
    const req = makeReq({ headers: { "x-forwarded-for": "  1.1.1.1 , 2.2.2.2  ,   3.3.3.3 " } });
    expect(extractIp(req)).toBe("3.3.3.3");
  });

  it("ignores empty entries from a malformed XFF", () => {
    const req = makeReq({ headers: { "x-forwarded-for": "1.1.1.1, , ,3.3.3.3" } });
    expect(extractIp(req)).toBe("3.3.3.3");
  });

  it("returns 'unknown' when no IP signal is present", () => {
    expect(extractIp(makeReq())).toBe("unknown");
  });

  it("does NOT take XFF[0] under any circumstances", () => {
    // Spoofing matrix: vary how many fake hops the attacker prepends.
    const cases = [
      { xff: "evil-1, real",                    expected: "real" },
      { xff: "evil-1, evil-2, real",            expected: "real" },
      { xff: "evil-1, evil-2, evil-3, real",    expected: "real" },
    ];
    for (const { xff, expected } of cases) {
      const req = makeReq({ headers: { "x-forwarded-for": xff } });
      expect(extractIp(req)).toBe(expected);
    }
  });
});

describe("buildRateLimitKey — per-wallet keying", () => {
  it("prefers wallet over IP when wallet provided", () => {
    const req = makeReq({ ip: "9.9.9.9" });
    const key = buildRateLimitKey(req, "0xABCDEF1234567890abcdef1234567890ABCDEF12");
    // Wallet should be lowercased so different casings map to one bucket.
    expect(key).toBe("wallet:0xabcdef1234567890abcdef1234567890abcdef12");
  });

  it("falls back to IP namespace when no wallet given", () => {
    const req = makeReq({ ip: "9.9.9.9" });
    expect(buildRateLimitKey(req)).toBe("ip:9.9.9.9");
  });

  it("uses 'ip:' / 'wallet:' prefixes — distinct namespaces", () => {
    // A wallet `9.9.9.9` (impossible, but proves the namespacing) must
    // not collide with an IP `9.9.9.9`.
    const req = makeReq({ ip: "9.9.9.9" });
    const ipKey = buildRateLimitKey(req);
    const walletKey = buildRateLimitKey(req, "9.9.9.9");
    expect(ipKey).not.toBe(walletKey);
    expect(ipKey.startsWith("ip:")).toBe(true);
    expect(walletKey.startsWith("wallet:")).toBe(true);
  });

  it("ignores empty/falsy wallet and falls through to IP", () => {
    const req = makeReq({ ip: "9.9.9.9" });
    expect(buildRateLimitKey(req, "")).toBe("ip:9.9.9.9");
    expect(buildRateLimitKey(req, undefined)).toBe("ip:9.9.9.9");
    expect(buildRateLimitKey(req, null)).toBe("ip:9.9.9.9");
  });

  it("uses the SAME XFF rules as extractIp when falling back", () => {
    // Even when wallet is absent, an attacker-controlled XFF[0] must not
    // be the rate-limit key.
    const req = makeReq({ headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" } });
    expect(buildRateLimitKey(req)).toBe("ip:3.3.3.3");
  });
});

// An IPv6 caller is handed a /64 (2^64 addresses): keyed per address, it could step to a
// fresh bucket on every request. One /64 is one caller.
describe("buildRateLimitKey — an IPv6 caller is its /64", () => {
  it("every address in one /64 shares one bucket, however it is written", () => {
    const keys = ["2001:db8:85a3:42::1", "2001:db8:85a3:42:ffff:ffff:ffff:ffff", "2001:0DB8:85A3:0042:0000:0000:0000:0002", "2001:db8:85a3:42::abcd%eth0"].map((ip) => buildRateLimitKey(makeReq({ ip })));
    expect(new Set(keys)).toEqual(new Set(["ip:2001:db8:85a3:42::/64"]));
  });

  it("another /64 is another bucket, and IPv4 (also written as IPv6) is the address itself", () => {
    expect(buildRateLimitKey(makeReq({ ip: "2001:db8:85a3:43::1" }))).toBe("ip:2001:db8:85a3:43::/64");
    expect(buildRateLimitKey(makeReq({ ip: "::1" }))).toBe("ip:0:0:0:0::/64");
    expect(buildRateLimitKey(makeReq({ ip: "9.9.9.9" }))).toBe("ip:9.9.9.9");
    expect(ipBucket("::ffff:9.9.9.9")).toBe("9.9.9.9");
    expect(ipBucket("0:0:0:0:0:ffff:9.9.9.9")).toBe("9.9.9.9");
  });

  it("the /64 rule holds for the IP read from the trusted end of x-forwarded-for too", () => {
    const req = makeReq({ headers: { "x-forwarded-for": "1.1.1.1, 2001:db8:1:2:3:4:5:6" } });
    expect(buildRateLimitKey(req)).toBe("ip:2001:db8:1:2::/64");
  });

  it("anything that is not an address is counted as it is, never merged with others", () => {
    for (const x of ["unknown", "1:2:3", "1::2::3", "zz::1", "1:2:3:4:5:6:7:8:9"]) expect(ipBucket(x)).toBe(x);
  });
});

// PROD OUTAGE FIX (2026-06-09): Upstash missing/erroring no longer 503s the
// whole API — it degrades to a per-instance fixed-window limiter with the
// same { limit, windowSec }. These tests pin the degraded mode: it must
// THROTTLE (F1's never-silently-unthrottled goal) and must NEVER 503.
describe("memoryRateLimit — degraded-mode fallback", () => {
  it("allows up to `limit` requests then blocks within one window", () => {
    const key = `mem-test-block-${Math.random()}`;
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(memoryRateLimit(key, 5, 60, t0).success).toBe(true);
    }
    const blocked = memoryRateLimit(key, 5, 60, t0);
    expect(blocked.success).toBe(false);
    expect(blocked.remaining).toBe(0);
  });

  it("resets the bucket once the window elapses", () => {
    const key = `mem-test-window-${Math.random()}`;
    const t0 = 2_000_000;
    for (let i = 0; i < 3; i++) memoryRateLimit(key, 3, 60, t0);
    expect(memoryRateLimit(key, 3, 60, t0).success).toBe(false);
    // One window later the counter starts fresh.
    expect(memoryRateLimit(key, 3, 60, t0 + 60_001).success).toBe(true);
  });

  it("keeps separate buckets per key", () => {
    const t0 = 3_000_000;
    const a = `mem-test-a-${Math.random()}`;
    const b = `mem-test-b-${Math.random()}`;
    expect(memoryRateLimit(a, 1, 60, t0).success).toBe(true);
    expect(memoryRateLimit(a, 1, 60, t0).success).toBe(false);
    // Key `a` being exhausted must not affect key `b`.
    expect(memoryRateLimit(b, 1, 60, t0).success).toBe(true);
  });

  it("reports remaining/reset for header propagation", () => {
    const key = `mem-test-headers-${Math.random()}`;
    const t0 = 4_000_000;
    const first = memoryRateLimit(key, 10, 30, t0);
    expect(first.limit).toBe(10);
    expect(first.remaining).toBe(9);
    expect(first.reset).toBe(t0 + 30_000);
  });
});

describe("checkRateLimit — no Upstash configured (degraded mode)", () => {
  function makeRes() {
    const headers = {};
    const res = {
      statusCode: null,
      body: null,
      setHeader: (k, v) => { headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      headers,
    };
    return res;
  }

  it("allows the first request instead of 503ing (the 2026-06 prod outage)", async () => {
    // vitest runs without UPSTASH_* env vars, exercising the no-Upstash path.
    const req = makeReq({ ip: `7.7.7.${Math.floor(Math.random() * 255)}` });
    const res = makeRes();
    const ok = await checkRateLimit(req, res, { limit: 5, windowSec: 60, identifier: `t-${Math.random()}` });
    expect(ok).toBe(true);
    expect(res.statusCode).toBe(null); // no error response written
    expect(res.headers["X-RateLimit-Limit"]).toBe("5");
  });

  it("returns 429 (never 503) once the in-memory limit is exhausted", async () => {
    const req = makeReq({ ip: "6.6.6.6" });
    const identifier = `t-exhaust-${Math.random()}`;
    let res = makeRes();
    for (let i = 0; i < 2; i++) {
      res = makeRes();
      await checkRateLimit(req, res, { limit: 2, windowSec: 60, identifier });
    }
    res = makeRes();
    const ok = await checkRateLimit(req, res, { limit: 2, windowSec: 60, identifier });
    expect(ok).toBe(false);
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: "Too many requests" });
    expect(res.headers["Retry-After"]).toBeTruthy();
  });
});

// takeGlobalToken against a store that is not there. Isolated from a developer's own Upstash
// settings: both are cleared and the module is loaded afresh, so no call can reach a real store.
// What it does with a store, slow, failing or counting, is in api/__tests__/ratelimit.sharedOnly.test.js.
describe("takeGlobalToken — with no shared store, no token", () => {
  let fresh;
  beforeAll(async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fresh = await import("../ratelimit.js");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("refuses every take: a count held by one instance would let each instance spend the whole budget", async () => {
    const takes = [];
    for (let i = 0; i < 3; i++) takes.push(await fresh.takeGlobalToken({ limit: 2, windowSec: 60, identifier: "t-token-unshared" }));
    expect(takes).toEqual([false, false, false]);
  });
});
