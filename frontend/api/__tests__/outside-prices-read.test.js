// GET /api/outside-prices answers every visitor from the stored copy of the list. These pin:
// a visitor's request reads the store and nothing else (never the chain, never Jupiter), says
// the list's age, answers an empty or unreadable store at once as unread, and that the browser's
// own reader (sharedPrices.ts) takes each of those answers the way it always has.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../_lib/ratelimit.js", () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));

import handler from "../outside-prices.js";
import { __resetOutsidePricesStore } from "../_lib/outside-prices-store.js";
import { __resetSharedPrices, readSharedPrices, fromShared } from "../../src/lib/solana/lp/sharedPrices.ts";

const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const ROUTE_POOL = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";
const T0 = 1_765_000_000_000;

/** The list as a run stores it: BAYLA priced 20 s before the loop ended, USDC refused with an older good read beside it. */
const stored = () => ({
  v: 1,
  read_at: T0,
  fresh_for_ms: 600_000,
  probe_lamports: "50000000",
  prices: {
    [BAYLA]: { state: "ok", sol_per_token: 7.5e-6, read_at: T0 - 20_000, probe: "6600000000", pools: [ROUTE_POOL] },
    [USDC]: { state: "unread", detail: "Jupiter did not give a price (HTTP 429)", last: { sol_per_token: 0.0055, read_at: T0 - 140_000, probe: "9000000", pools: [ROUTE_POOL] } },
  },
  usd: { [BAYLA]: 0.0011, [WSOL]: 147.2 },
  usd_read_at: T0 - 30_000,
  usd_asked: [BAYLA, USDC, WSOL],
  asked: { [BAYLA]: T0 - 21_000, [USDC]: T0 - 15_000 },
});

function makeReq({ method = "GET", headers = { origin: "https://tegridyfarms.vercel.app" } } = {}) {
  return { method, query: {}, headers };
}
function makeRes() {
  const out = { status: 0, body: undefined, headers: {} };
  const res = {
    setHeader: (k, v) => ((out.headers[k] = v), res),
    status: (c) => ((out.status = c), res),
    json: (b) => ((out.body = b), res),
    end: () => res,
  };
  return { res, out };
}

/** Everything a loop would ask: the chain and Jupiter. A visitor's request must reach none of it. */
const outside = vi.fn(async () => new Response("down", { status: 503 }));
const sleep = vi.fn(async () => {});
const ask = async (store, nowMs = () => T0 + 45_000) => {
  const { res, out } = makeRes();
  await handler(makeReq(), res, { store, nowMs, fetchImpl: outside, sleep });
  return out;
};
/** The browser's own reader, handed one answer of ours. */
const browserReads = (out) => readSharedPrices(async () => new Response(JSON.stringify(out.body), { status: out.status }), T0);

beforeEach(() => {
  outside.mockClear();
  sleep.mockClear();
  vi.stubGlobal("fetch", outside);
  __resetSharedPrices();
  __resetOutsidePricesStore();
  process.env.SOLANA_RPC_URL = "https://keyed.test/?api-key=k";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.SOLANA_RPC_URL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/outside-prices: the stored list, and nothing else", () => {
  it("answers the stored list with its age, and asks neither the chain nor Jupiter", async () => {
    const store = { read: vi.fn(async () => stored()) };
    const out = await ask(store);
    expect(outside).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(store.read).toHaveBeenCalledTimes(1);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({
      state: "ok",
      read_at: T0,
      age_ms: 45_000,
      fresh_for_ms: 600_000,
      probe_lamports: "50000000",
      prices: stored().prices,
      usd: stored().usd,
      usd_read_at: T0 - 30_000,
      usd_asked: [BAYLA, USDC, WSOL],
    });
    // The edge may hold it for a minute at most: the loop is no longer behind this request, so there is nothing to spare it.
    expect(out.headers["Cache-Control"]).toBe("s-maxage=15, stale-while-revalidate=45");
  });

  it("an empty store is 503 unread, kept out of the edge, and still asks nothing", async () => {
    const out = await ask({ read: vi.fn(async () => null) });
    expect(outside).not.toHaveBeenCalled();
    expect(out.status).toBe(503);
    expect(out.headers["Cache-Control"]).toBe("private, no-store");
    expect(out.body).toEqual({ state: "unread", detail: "The price list has not been read yet" });
  });

  it("with no store set up it is the same 503, and asks nothing", async () => {
    const out = await ask(null);
    expect(outside).not.toHaveBeenCalled();
    expect(out.status).toBe(503);
    expect(out.body.state).toBe("unread");
  });

  it("a store that cannot be read answers this instance's last copy, and a cold instance answers 503", async () => {
    const down = { read: vi.fn(async () => Promise.reject(new Error("reading the stored price list took over 1500 ms"))) };
    const cold = await ask(down);
    expect(cold.status).toBe(503);
    expect(cold.headers["Cache-Control"]).toBe("private, no-store");
    expect(cold.body).toEqual({ state: "unread", detail: "The price list could not be read from its store" });

    await ask({ read: async () => stored() });
    const warm = await ask(down, () => T0 + 90_000);
    expect(warm.status).toBe(200);
    expect(warm.body.read_at).toBe(T0);
    expect(warm.body.age_ms).toBe(90_000);
    expect(outside).not.toHaveBeenCalled();
  });

  it("says a list of any age as it is: the age is the reader's to judge, never a reason to run a loop", async () => {
    const out = await ask({ read: async () => stored() }, () => T0 + 3 * 3600_000);
    expect(out.status).toBe(200);
    expect(out.body.age_ms).toBe(3 * 3600_000);
    expect(outside).not.toHaveBeenCalled();
  });

  it("is GET only, same-origin only, and neither reaches the store", async () => {
    const store = { read: vi.fn(async () => stored()) };
    const was = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "production";
    try {
      for (const req of [makeReq({ method: "POST" }), makeReq({ headers: { origin: "https://evil.example" } })]) {
        const { res, out } = makeRes();
        await handler(req, res, { store, fetchImpl: outside, sleep });
        expect([403, 405]).toContain(out.status);
      }
    } finally {
      if (was === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = was;
    }
    expect(store.read).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
  });
});

describe("the browser's own reader takes each answer as it always has", () => {
  it("a stored list: a price read in the last ten minutes is a price, and a refused coin shows its last good read", async () => {
    const list = await browserReads(await ask({ read: async () => stored() }));
    expect(list.read_at).toBe(T0);
    expect(fromShared(list.prices[BAYLA], BAYLA, T0 + 60_000)).toEqual({ kind: "ok", solPerToken: 7.5e-6, source: "Jupiter", readAtMs: T0 - 20_000 });
    expect(fromShared(list.prices[USDC], USDC, T0 + 60_000)).toMatchObject({ kind: "ok", solPerToken: 0.0055 });
    expect(list.usd[WSOL]).toBe(147.2);
  });

  it("a list the clock has left behind is one row with its age, never a price to compare", async () => {
    const list = await browserReads(await ask({ read: async () => stored() }, () => T0 + 3600_000));
    expect(fromShared(list.prices[BAYLA], BAYLA, T0 + 12 * 60_000 - 20_000)).toEqual({ kind: "unread", detail: "Outside price 0.0000075 SOL, read 12 min ago", row: true });
  });

  it("an empty store reads as no list, so the page reads the price itself as it does when the list fails", async () => {
    expect(await browserReads(await ask({ read: async () => null }))).toBeNull();
  });
});
