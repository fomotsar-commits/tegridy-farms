// Tests for /api/analytics — the first-party analytics sink.
//
// The privacy assertions here are the load-bearing ones. PrivacyPage §3 tells
// every visitor that event records "do NOT include your wallet address"; these
// pin that as behaviour rather than intention.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { analyticsRetentionCutoff } from "../_lib/errorPolicy.js";
import { ANALYTICS_CHANGE_STARTS_AT_MS } from "../_lib/analyticsPolicy.js";
import { checkGlobalLimit, checkRateLimit } from "../_lib/ratelimit.js";

vi.mock("../_lib/ratelimit.js", () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));

// The table as 038 leaves it: one row per client_event_id (a unique index), so an upsert
// that ignores duplicates stores a repeat no more. insertError fails any write;
// upsertError fails only the upsert, as PostgREST does while 038 is not applied.
const inserted = [];
let insertError = null;
let upsertError = null;
const upserts = [];
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      insert: async (rows) => {
        if (insertError) return { error: insertError };
        inserted.push(...rows);
        return { error: null };
      },
      upsert: async (rows, opts) => {
        upserts.push(opts);
        if (insertError) return { error: insertError };
        if (upsertError) return { error: upsertError };
        for (const r of rows) {
          const taken = r.client_event_id && inserted.some((x) => x.client_event_id === r.client_event_id);
          if (taken && opts?.ignoreDuplicates) continue;
          if (taken) return { error: { code: "23505", message: "duplicate key" } };
          inserted.push(r);
        }
        return { error: null };
      },
    }),
  }),
}));

function makeReq({ method = "POST", body = {}, headers = {}, query = {} } = {}) {
  return { method, body, query, headers: { origin: "https://memetics.finance", ...headers } };
}

function makeRes() {
  const out = { status: 0, payload: null, headers: {} };
  const res = {
    setHeader: (k, v) => { out.headers[k] = v; return res; },
    status: (c) => { out.status = c; return res; },
    json: (p) => { out.payload = p; return res; },
    end: () => res,
  };
  return { res, out };
}

const EVENT = (over = {}) => ({
  event: "page_view",
  properties: { page: "home" },
  sessionId: "sess-abc123",
  timestamp: "2026-08-02T12:00:00.000Z",
  ...over,
});

async function load() {
  vi.resetModules();
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  return import("../analytics.js");
}

/** The backstop purge talks to PostgREST with fetch. Each call is recorded here, and no
 *  test in this file reaches the network. */
let purgeCalls = [];
let purgeReply = () => new Response(null, { status: 204, headers: { "Content-Range": "*/0" } });

beforeEach(() => {
  inserted.length = 0;
  upserts.length = 0;
  insertError = null;
  upsertError = null;
  purgeCalls = [];
  purgeReply = () => new Response(null, { status: 204, headers: { "Content-Range": "*/0" } });
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    purgeCalls.push({ url: String(url), init });
    return purgeReply();
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("privacy — no wallet address may be stored", () => {
  it("rejects an EVM address anywhere in properties", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT({ properties: { wallet: "0x14898258122C0740106391E6e8E4F17F3b6d456E" } })] },
    }), res);
    expect(out.status).toBe(200);
    expect(out.payload.accepted).toBe(0);
    expect(out.payload.reasons["address-shaped-value"]).toBe(1);
    expect(inserted).toHaveLength(0);
  });

  it("rejects a Solana pubkey as a whole value", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT({ properties: { payer: "11111111111111111111111111111112" } })] },
    }), res);
    expect(out.payload.accepted).toBe(0);
    expect(out.payload.reasons["address-shaped-value"]).toBe(1);
  });

  it("finds an address NESTED inside objects and arrays", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT({ properties: { a: { b: [{ c: "0x" + "a".repeat(40) }] } } })] },
    }), res);
    expect(out.payload.accepted).toBe(0);
  });

  // AUDIT TF-033. PrivacyPage §3 promises event records carry no wallet
  // address. The promise is about the RECORD, not about one column, and the
  // `event` name is a caller-supplied string stored verbatim — 64 chars is
  // room enough for any address. Pinned as behaviour because the properties-
  // only DB backstop cannot see this column at all.
  it("rejects an EVM address in the EVENT NAME, not just in properties", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT({ event: "buy:0x14898258122C0740106391E6e8E4F17F3b6d456E" })] },
    }), res);
    expect(out.payload.accepted).toBe(0);
    expect(out.payload.reasons["address-shaped-value"]).toBe(1);
    expect(inserted).toHaveLength(0);
  });

  // AUDIT TF-034. `properties` is caller-shaped, so nothing stops an address
  // being the KEY. Walking Object.values alone left that route wide open.
  it("rejects an address used as an object KEY", async () => {
    const { containsAddress } = await load();
    expect(containsAddress({ ["0x" + "a".repeat(40)]: 1 })).toBe(true);
  });

  it("rejects an address key nested under an ordinary key", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT({ properties: { holders: { ["0x" + "b".repeat(40)]: 3 } } })] },
    }), res);
    expect(out.payload.accepted).toBe(0);
    expect(out.payload.reasons["address-shaped-value"]).toBe(1);
  });

  it("does NOT reject ordinary long strings — the false positive that would break the sink", async () => {
    const { containsAddress } = await load();
    // 40 chars of base58-legal alphanumerics INSIDE a longer value. A substring
    // regex trips on this; the whole-value test must not. This is precisely the
    // case that made a base58 CHECK constraint unsafe in migration 013.
    expect(containsAddress("route=uniswapV3ThenCurveThenBalancerFallbackPath")).toBe(false);
    expect(containsAddress("nakamigos")).toBe(false);
    expect(containsAddress({ page: "/launch", route: "native" })).toBe(false);
  });

  it("still catches a bare pubkey with surrounding whitespace", async () => {
    const { containsAddress } = await load();
    expect(containsAddress("  11111111111111111111111111111112  ")).toBe(true);
  });

  it("is bounded against deeply nested hostile payloads", async () => {
    const { containsAddress } = await load();
    let deep = "0x" + "a".repeat(40);
    for (let i = 0; i < 40; i++) deep = { nested: deep };
    // Bounded at depth 6 — it returns false rather than blowing the stack. The
    // database CHECK is the backstop for exactly this case.
    expect(() => containsAddress(deep)).not.toThrow();
  });
});

describe("gating", () => {
  it("refuses a non-allowlisted origin", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({ headers: { origin: "https://evil.example" }, body: { events: [EVENT()] } }), res);
    expect(out.status).toBe(403);
    expect(inserted).toHaveLength(0);
  });

  it("never sets Access-Control-Allow-Credentials", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: [EVENT()] } }), res);
    expect(out.headers["Access-Control-Allow-Credentials"]).toBeUndefined();
  });

  it("rejects non-POST", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({ method: "GET" }), res);
    expect(out.status).toBe(405);
  });
});

describe("validation + storage", () => {
  it("stores a well-formed event, in the server's time, the browser's kept beside it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-08-02T11:59:00.000Z"));
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: [EVENT()] } }), res);
    expect(out.status).toBe(200);
    expect(out.payload.accepted).toBe(1);
    expect(inserted[0]).toEqual({
      event: "page_view",
      properties: { page: "home" },
      session_id: "sess-abc123",
      occurred_at: "2026-08-02T11:59:00.000Z",
      client_occurred_at: "2026-08-02T12:00:00.000Z",
      client_event_id: null,
    });
    expect(upserts).toEqual([{ onConflict: "client_event_id", ignoreDuplicates: true }]);
    // There must be no wallet column written, ever.
    expect(Object.keys(inserted[0])).not.toContain("wallet");
  });

  it("an event sent twice, in one batch or in two, is stored once", async () => {
    const { default: handler } = await load();
    const id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
    const other = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const send = async (events) => {
      const { res, out } = makeRes();
      await handler(makeReq({ body: { events } }), res);
      return out;
    };
    expect((await send([EVENT({ eventId: id }), EVENT({ eventId: id }), EVENT({ eventId: other })])).status).toBe(200);
    expect((await send([EVENT({ eventId: id.toLowerCase() })])).status).toBe(200);
    expect(inserted.map((r) => r.client_event_id)).toEqual([id.toLowerCase(), other]);
  });

  it("an event id that is not a UUID is refused, never stored as given", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    const wallet = "8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv";
    await handler(makeReq({ body: { events: [EVENT({ eventId: wallet }), EVENT({ eventId: 7 }), EVENT()] } }), res);
    expect(out.payload).toMatchObject({ accepted: 1, rejected: 2 });
    expect(JSON.stringify(inserted)).not.toContain(wallet);
  });

  it("before migration 038, the old shape is stored and the answer is still 200", async () => {
    const { default: handler } = await load();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    upsertError = { code: "PGRST204", message: "Could not find the 'client_event_id' column of 'analytics_events' in the schema cache" };
    for (let i = 0; i < 2; i++) {
      const { res, out } = makeRes();
      await handler(makeReq({ body: { events: [EVENT({ eventId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" })] } }), res);
      expect(out.status).toBe(200);
    }
    expect(inserted[0]).toEqual({ event: "page_view", properties: { page: "home" }, session_id: "sess-abc123", occurred_at: "2026-08-02T12:00:00.000Z" });
    expect(log.mock.calls.filter((c) => String(c[0]).includes("038"))).toHaveLength(1);
  });

  it("any other write failure is not retried in the old shape", async () => {
    const { default: handler } = await load();
    vi.spyOn(console, "error").mockImplementation(() => {});
    upsertError = { code: "23514", message: "violates check constraint" };
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: [EVENT()] } }), res);
    expect(out.status).toBe(503);
    expect(inserted).toHaveLength(0);
  });

  it("accepts the good events in a mixed batch and reports the rest", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({
      body: { events: [EVENT(), EVENT({ event: "" }), EVENT({ timestamp: "not-a-date" })] },
    }), res);
    expect(out.payload.accepted).toBe(1);
    expect(out.payload.rejected).toBe(2);
    expect(inserted).toHaveLength(1);
  });

  it("rejects an oversized batch rather than truncating it", async () => {
    const { default: handler } = await load();
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: Array.from({ length: 201 }, () => EVENT()) } }), res);
    expect(out.status).toBe(413);
  });

  it("503s when the sink is unconfigured — never a silent 200", async () => {
    vi.resetModules();
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_KEY;
    const { default: handler } = await import("../analytics.js");
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: [EVENT()] } }), res);
    expect(out.status).toBe(503);
  });

  it("503s on an insert failure so the client re-queues", async () => {
    const { default: handler } = await load();
    insertError = { message: "relation \"analytics_events\" does not exist" };
    const { res, out } = makeRes();
    await handler(makeReq({ body: { events: [EVENT()] } }), res);
    expect(out.status).toBe(503);
  });
});

// Kept 90 days, then deleted automatically (owner, 2026-10-03). The hourly retention
// workflow is the main purge; this one, after a stored batch and at most once an hour per
// instance, keeps the promise when GitHub's scheduler is late or down.
describe("the backstop purge after a stored batch", () => {
  const NOW = Date.UTC(2027, 0, 20, 12);
  const HOUR = 60 * 60 * 1000;
  const post = async (handler, body = { events: [EVENT()] }) => {
    const { res, out } = makeRes();
    await handler(makeReq({ body }), res);
    return out;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  it("deletes events received more than 90 days ago, with the service key, on the configured project", async () => {
    const { default: handler } = await load();
    const out = await post(handler);
    expect(out.status).toBe(200);
    expect(purgeCalls).toHaveLength(1);
    const u = new URL(purgeCalls[0].url);
    expect(u.origin).toBe("https://example.supabase.co");
    expect(u.pathname).toBe("/rest/v1/analytics_events");
    expect([...u.searchParams.keys()]).toEqual(["received_at"]);
    expect(u.searchParams.get("received_at")).toBe(`lt.${analyticsRetentionCutoff(NOW)}`);
    expect(purgeCalls[0].init.method).toBe("DELETE");
    expect(purgeCalls[0].init.headers).toMatchObject({ apikey: "service-key", Authorization: "Bearer service-key" });
  });

  it("runs at most once an hour per instance", async () => {
    const { default: handler } = await load();
    await post(handler);
    await post(handler);
    vi.setSystemTime(NOW + HOUR - 1);
    await post(handler);
    expect(purgeCalls).toHaveLength(1);
    vi.setSystemTime(NOW + HOUR);
    await post(handler);
    expect(purgeCalls).toHaveLength(2);
    expect(new URL(purgeCalls[1].url).searchParams.get("received_at")).toBe(`lt.${analyticsRetentionCutoff(NOW + HOUR)}`);
  });

  it("a purge that is refused does not touch the answer to the browser, and logs no key", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    purgeReply = () => new Response(JSON.stringify({ code: "42501" }), { status: 403 });
    const { default: handler } = await load();
    const out = await post(handler);
    expect(out.status).toBe(200);
    expect(out.payload.accepted).toBe(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("service-key");
  });

  it("a purge that throws does not either", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    purgeReply = () => { throw new TypeError("fetch failed"); };
    const { default: handler } = await load();
    const out = await post(handler);
    expect(out.status).toBe(200);
    expect(out.payload.accepted).toBe(1);
  });

  it("even a purge function that breaks its never-throw contract leaves the stored batch at 200", async () => {
    vi.doMock("../_lib/errorPurge.js", () => ({
      purgeExpiredAnalyticsEvents: async () => { throw new Error("contract broken"); },
    }));
    try {
      const { default: handler } = await load();
      const out = await post(handler);
      expect(out.status).toBe(200);
      expect(out.payload.accepted).toBe(1);
    } finally {
      vi.doUnmock("../_lib/errorPurge.js");
    }
  });

  it("does not run after a failed insert, or when nothing was stored", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { default: handler } = await load();
    insertError = { code: "PGRST205", message: "no table" };
    expect((await post(handler)).status).toBe(503);
    insertError = null;
    expect((await post(handler, { events: [EVENT({ event: "" })] })).payload.accepted).toBe(0);
    expect((await post(handler, { events: [] })).payload.accepted).toBe(0);
    expect(purgeCalls).toEqual([]);
  });
});

// The visit total (src/lib/visitCount.ts): counted with nothing kept about the request. No
// per-visitor limit (that reads the IP), one ceiling for everyone; nothing before the date.
describe("the visit count", () => {
  const rpcCalls = () => purgeCalls.filter((c) => c.url.includes("/rpc/bump_usage_count"));
  const visit = async (handler, over = {}) => {
    const { res, out } = makeRes();
    await handler(makeReq({ query: { visit: "1" }, body: undefined, ...over }), res);
    return out;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ANALYTICS_CHANGE_STARTS_AT_MS);
    vi.mocked(checkRateLimit).mockClear();
    vi.mocked(checkGlobalLimit).mockClear();
  });

  it("adds one to the day's total, and keeps nothing about who asked", async () => {
    const { default: handler } = await load();
    const out = await visit(handler, {
      headers: { origin: "https://memetics.finance", "x-forwarded-for": "203.0.113.7", "user-agent": "Mozilla/5.0 test", cookie: "a=b" },
      body: { wallet: "8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv" },
    });
    expect(out.status).toBe(204);
    expect(rpcCalls()).toHaveLength(1);
    expect(rpcCalls()[0].url).toBe("https://example.supabase.co/rest/v1/rpc/bump_usage_count");
    expect(JSON.parse(rpcCalls()[0].init.body)).toEqual({ p_name: "visit", p_key: "" });
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(checkGlobalLimit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ identifier: "visit" }));
    expect(inserted).toHaveLength(0);
    expect(out.headers["Cache-Control"]).toBe("no-store");
  });

  it("before the Privacy page's date, nothing is counted", async () => {
    vi.setSystemTime(ANALYTICS_CHANGE_STARTS_AT_MS - 1);
    const { default: handler } = await load();
    expect((await visit(handler)).status).toBe(204);
    expect(rpcCalls()).toHaveLength(0);
  });

  it("refused: another site, a GET, or past the ceiling", async () => {
    const { default: handler } = await load();
    expect((await visit(handler, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await visit(handler, { method: "GET" })).status).toBe(405);
    vi.mocked(checkGlobalLimit).mockResolvedValueOnce(false);
    await visit(handler);
    expect(rpcCalls()).toHaveLength(0);
  });

  it("a total that cannot be written (039 not applied) still answers 204", async () => {
    const { default: handler } = await load();
    vi.spyOn(console, "error").mockImplementation(() => {});
    purgeReply = () => new Response(JSON.stringify({ code: "PGRST202" }), { status: 404 });
    expect((await visit(handler)).status).toBe(204);
  });
});
