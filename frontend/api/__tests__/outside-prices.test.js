// The outside price list's loop and its run on a clock (api/outside-prices-run.js, Vercel's
// cron only). These pin: the loop prices each token the way outsidePrice.ts does (0.05 SOL in,
// the sale back at the buy's return rounded to two figures), paces Jupiter to the key's plan
// and never bursts, says a token it could not price as unread with the last good read beside
// it, and refuses a price through our own pools. And the run: one at a time behind a lock that
// counts only on the store's exact OK, the list stored for the visitor's read, a loop that
// priced nothing leaving the stored list standing, and a log line for every quote.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("../_lib/ratelimit.js", () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));

import handler from "../outside-prices.js";
import runHandler from "../outside-prices-run.js";
import { __resetOutsidePrices, probeAmount, midPrice, spacingMs, tokensOf, pricingOrder, readUsd, FIRST_MINTS, FRESH_FOR_MS, LOOP_BUDGET_MS } from "../_lib/outside-prices.js";
import { __resetOutsidePricesStore, listStore, defaultStore, clientOptions, LIST_KEY, LOCK_KEY, LOCK_TTL_MS, LIST_TTL_SEC, READ_TIMEOUT_MS, WRITE_TIMEOUT_MS } from "../_lib/outside-prices-store.js";
import { Redis } from "@upstash/redis";
import { BUNGALOWS } from "../../src/lib/bungalows.ts";
import { CP_SWAP_PROGRAM, WSOL_MINT, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, OFFSETS } from "../_lib/pool-index.js";
import { base58 } from "@scure/base";

const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const OTHER_DEX = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
const ROUTE_POOL = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";
const SECRET = "cron-secret-for-tests";
const API = join(dirname(fileURLToPath(import.meta.url)), "..");

function makeReq({ method = "GET", query = {}, headers = { origin: "https://tegridyfarms.vercel.app" } } = {}) {
  return { method, query, headers };
}
/** The cron's own call: Vercel sends CRON_SECRET as the bearer. */
const cron = (authorization = `Bearer ${SECRET}`, method = "GET") => ({ method, query: {}, headers: authorization ? { authorization } : {} });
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

/**
 * The Upstash client's three calls as the store uses them, over a map: SET with NX and a
 * lifetime, GET, and the one script the store sends (delete the lock while it holds my token).
 * `replies` overrides what one call answers, to stand in for a store that misbehaves.
 */
function fakeRedis({ now = () => Date.now(), replies = {} } = {}) {
  const data = new Map();
  const calls = [];
  const live = (k) => {
    const e = data.get(k);
    if (e && e.until !== null && now() >= e.until) data.delete(k);
    return data.get(k) ?? null;
  };
  return {
    data,
    calls,
    replies,
    get: async (k) => {
      calls.push(["get", k]);
      if (replies.get) return replies.get(k);
      return live(k)?.value ?? null;
    },
    set: async (k, v, o = {}) => {
      calls.push(["set", k, o]);
      if (replies.set) {
        const said = await replies.set(k, v, o);
        if (said !== undefined) return said;
      }
      if (o.nx && live(k)) return null;
      data.set(k, { value: v, until: o.px ? now() + o.px : o.ex ? now() + o.ex * 1000 : null });
      return "OK";
    },
    eval: async (script, keys, args) => {
      calls.push(["eval", script, keys, args]);
      if (replies.eval) return replies.eval(script, keys, args);
      if (!script.includes('redis.call("get", KEYS[1]) == ARGV[1]') || !script.includes('redis.call("del", KEYS[1])')) throw new Error("not the script the fake knows");
      if (live(keys[0])?.value !== args[0]) return 0;
      data.delete(keys[0]);
      return 1;
    },
  };
}

/** What Vercel's logs would hold after a run. */
const lines = [];

/** A pool slice: 64 bytes holding token0Mint then token1Mint, as the scan asks for them. */
function poolSlice(mint0, mint1) {
  const d = Buffer.alloc(64);
  Buffer.from(base58.decode(mint0)).copy(d, 0);
  Buffer.from(base58.decode(mint1)).copy(d, 32);
  return d.toString("base64");
}

/**
 * The chain and Jupiter behind one loop. `pools` lists the venue; `price` prices a mint in SOL
 * (or 'no-route', or an HTTP status to refuse with); `owners` is who owns each route pool.
 */
function world({ pools, price, owners = { [ROUTE_POOL]: OTHER_DEX }, decimals = { [BAYLA]: 6, [USDC]: 6 }, usd = {} } = {}) {
  const jupiterCalls = [];
  const chainCalls = [];
  const fetchImpl = vi.fn(async (url, init) => {
    const u = String(url);
    if (u.includes("jup.ag")) {
      jupiterCalls.push({ at: Date.now(), url: u, headers: init?.headers ?? {} });
      if (u.includes("/price/v3?ids=")) {
        if (usd === "refused") return new Response("refused", { status: 429 });
        const ids = new URL(u).searchParams.get("ids").split(",");
        return new Response(JSON.stringify(Object.fromEntries(ids.map((id) => [id, { usdPrice: usd[id] ?? 1.5 }]))), { status: 200 });
      }
      const q = new URL(u).searchParams;
      const input = q.get("inputMint");
      const output = q.get("outputMint");
      const amount = BigInt(q.get("amount"));
      const mint = input === WSOL_MINT ? output : input;
      const p = typeof price === "function" ? price(mint, input === WSOL_MINT ? "buy" : "sell") : price[mint];
      if (p === "no-route") return new Response(JSON.stringify({ errorCode: "NO_ROUTES_FOUND" }), { status: 400 });
      if (typeof p === "number" && p >= 100) return new Response("refused", { status: p });
      const dec = decimals[mint] ?? 6;
      const fee = 0.01;
      const out = input === WSOL_MINT ? BigInt(Math.floor((Number(amount) / 1e9 / p) * 10 ** dec * (1 - fee))) : BigInt(Math.floor((Number(amount) / 10 ** dec) * p * 1e9 * (1 - fee)));
      return new Response(JSON.stringify({ inputMint: input, outputMint: output, inAmount: amount.toString(), outAmount: out.toString(), routePlan: [{ swapInfo: { ammKey: ROUTE_POOL } }] }), { status: 200 });
    }
    // The chain.
    const body = JSON.parse(init.body);
    chainCalls.push(body.method);
    if (body.method === "getProgramAccounts") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: pools.map(([mint0, mint1], i) => ({ pubkey: `pool${i}`, account: { data: [poolSlice(mint0, mint1), "base64"] } })) }));
    }
    if (body.method === "getMultipleAccounts") {
      const [keys, opts] = body.params;
      const value = keys.map((k) => {
        if (opts.dataSlice.offset === 44) {
          const d = decimals[k];
          return d === undefined ? null : { owner: k === BAYLA ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM, data: [Buffer.from([d]).toString("base64"), "base64"] };
        }
        return k in owners ? { owner: owners[k], data: ["", "base64"] } : null;
      });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value } }));
    }
    return new Response("nope", { status: 500 });
  });
  return { fetchImpl, jupiterCalls, chainCalls };
}

const sleep = vi.fn(async () => {});

/** One run on the cron's call, then what a visitor is answered from the same store. */
async function runThenAsk(w, store, extra = {}) {
  const ran = makeRes();
  await runHandler(cron(), ran.res, { store, fetchImpl: w.fetchImpl, sleep, ...extra });
  const seen = makeRes();
  await handler(makeReq(), seen.res, { store, ...(extra.nowMs ? { nowMs: extra.nowMs } : {}) });
  return { ran: ran.out, out: seen.out };
}

beforeEach(() => {
  __resetOutsidePrices();
  __resetOutsidePricesStore();
  process.env.SOLANA_RPC_URL = "https://keyed.test/?api-key=k";
  process.env.CRON_SECRET = SECRET;
  delete process.env.JUPITER_API_KEY;
  delete process.env.JUPITER_RATE_PER_SEC;
  sleep.mockClear();
  lines.length = 0;
  vi.spyOn(console, "log").mockImplementation((l) => void lines.push(String(l)));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ["SOLANA_RPC_URL", "CRON_SECRET", "JUPITER_API_KEY", "JUPITER_RATE_PER_SEC"]) delete process.env[k];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("probeAmount: the sale's amount repeats", () => {
  it("rounds the buy's return to two significant figures", () => {
    expect(probeAmount(13_371_337n)).toBe(13_000_000n);
    expect(probeAmount(13_571_337n)).toBe(14_000_000n);
    expect(probeAmount(99_900n)).toBe(100_000n);
    expect(probeAmount(42n)).toBe(42n);
    expect(probeAmount(0n)).toBe(0n);
  });
  it("the mid cancels a route's fee each way, at two different amounts", () => {
    // 1% off each way: the mid lands within a hair of the true price.
    const mid = midPrice({ tokensOut: 6_600_000_000n, probe: 6_600_000_000n, lamportsBack: 49_005_000n, decimals: 6 });
    expect(Math.abs(mid / 7.5e-6 - 1)).toBeLessThan(0.011);
  });
  it("paces to the key's plan: one a second on the free key, ten on the Developer plan", () => {
    expect(spacingMs({})).toBe(1100);
    expect(spacingMs({ JUPITER_RATE_PER_SEC: "10" })).toBe(200);
    expect(spacingMs({ JUPITER_RATE_PER_SEC: "nonsense" })).toBe(1100);
  });
  it("prices every mint in a pool that is not SOL, once each", () => {
    expect(tokensOf([{ mints: [WSOL_MINT, BAYLA] }, { mints: [USDC, BAYLA] }, { mints: [WSOL_MINT, USDC] }])).toEqual([BAYLA, USDC]);
  });
  // Answer twenty-seven, cut 2: the loop ran out of time on the coins the chain lists last,
  // and $BAYLA was one of them every run. The island's coins go first, then USDC and USDT.
  it("reads $BAYLA first whatever order the chain lists the pools in", () => {
    const OTHER = "6Rwcmkz9yiYVhPp9LBBMuTtNgXc6Bi2MjePQ5nJNtnUt";
    const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const BOBO = "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump";
    const pools = [{ mints: [WSOL_MINT, OTHER] }, { mints: [USDT, WSOL_MINT] }, { mints: [WSOL_MINT, BOBO] }, { mints: [USDC, OTHER] }, { mints: [BAYLA, WSOL_MINT] }];
    expect(tokensOf(pools)).toEqual([BAYLA, BOBO, USDC, USDT, OTHER]);
    expect(tokensOf([...pools].reverse())[0]).toBe(BAYLA);
  });
  // Twenty-seven's order with trunk's turns (1126): a token asked longest ago still goes first, and
  // where tokens tie (every token, on a cold instance) the island's coins go first, in its order;
  // only the rest turn with the minute.
  it("on a cold instance prices the island's coins first, $BAYLA at index 0, and turns only the rest each minute", () => {
    const BOBO = "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump";
    const all = [BAYLA, BOBO, "O1", "O2", "O3"];
    for (let minute = 0; minute < 6; minute++) {
      expect(pricingOrder(all, new Map(), minute * 60_000).slice(0, 2)).toEqual([BAYLA, BOBO]);
    }
    expect(pricingOrder(all, new Map(), 0)).toEqual([BAYLA, BOBO, "O1", "O2", "O3"]);
    expect(pricingOrder(all, new Map(), 60_000)).toEqual([BAYLA, BOBO, "O2", "O3", "O1"]);
  });
  it("still puts a token asked longer ago ahead of the island's coins, so none is cut off every time", () => {
    const asked = new Map([[BAYLA, 5_000], ["O1", 1_000]]);
    expect(pricingOrder([BAYLA, "O1", "O2"], asked, 0)).toEqual(["O2", "O1", BAYLA]);
  });
  it("the first coins are the Solana rooms with a venue pool, in the registry's order, then USDC and USDT", () => {
    const rooms = BUNGALOWS.filter((b) => b.chain === "solana" && b.address && b.venueSolPool).map((b) => b.address);
    expect(rooms[0]).toBe(BAYLA);
    expect(FIRST_MINTS).toEqual([...rooms, USDC, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
  });
});

describe("a run prices the list and stores it; the visitor is answered from the store", () => {
  it("prices every listed token in one list, which the visitor's read then answers", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA], [USDC, BAYLA]], price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055 } });
    const store = listStore(fakeRedis());
    const { ran, out } = await runThenAsk(w, store);
    expect(ran.status).toBe(200);
    expect(ran.body).toMatchObject({ ok: true, ran: true, wrote: true, mints: 2, priced: 2 });
    expect(ran.headers["Cache-Control"]).toBe("no-store");
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ok");
    expect(out.body.fresh_for_ms).toBe(FRESH_FOR_MS);
    expect(out.body.probe_lamports).toBe("50000000");
    expect(Object.keys(out.body.prices).sort()).toEqual([USDC, BAYLA].sort());
    const bayla = out.body.prices[BAYLA];
    expect(bayla.state).toBe("ok");
    expect(Math.abs(bayla.sol_per_token / 7.5e-6 - 1)).toBeLessThan(0.011);
    expect(typeof bayla.read_at).toBe("number");
    expect(bayla.pools).toEqual([ROUTE_POOL]);
    // The run's own notes (when each token was last asked) are not a visitor's to read.
    expect(out.body).not.toHaveProperty("asked");
    // The dollar prices ride the same loop: one price/v3 call for every token and SOL.
    expect(out.body.usd[BAYLA]).toBe(1.5);
    expect(out.body.usd[WSOL_MINT]).toBe(1.5);
    expect(typeof out.body.usd_read_at).toBe("number");
    const v3 = w.jupiterCalls.filter((c) => c.url.includes("/price/v3?ids="));
    expect(v3).toHaveLength(1);
    // First in the loop: the cheapest read, and the list's $ figures, before any quote.
    expect(w.jupiterCalls[0].url).toContain("/price/v3?ids=");
    expect(new URL(v3[0].url).searchParams.get("ids").split(",").sort()).toEqual([USDC, BAYLA, WSOL_MINT].sort());
    // Two quotes a token, the sale at the rounded probe, through the keyless host with no key set.
    expect(w.jupiterCalls.filter((c) => c.url.includes("/swap/v1/quote?"))).toHaveLength(4);
    const quotes = w.jupiterCalls.filter((c) => c.url.includes("/swap/v1/quote?"));
    const sale = quotes.map((c) => new URL(c.url).searchParams).find((q) => q.get("inputMint") === BAYLA);
    expect(sale.get("inputMint")).toBe(BAYLA);
    expect(sale.get("amount")).toBe(bayla.probe);
    expect(bayla.probe).toMatch(/^\d\d0+$/);
    expect(w.jupiterCalls.every((c) => c.url.startsWith("https://lite-api.jup.ag/"))).toBe(true);
    // The marker that shares a browser quote at our edge never goes to Jupiter.
    expect(w.jupiterCalls.every((c) => !c.url.includes("priceCheck"))).toBe(true);
    // A second visitor is answered the same list, and Jupiter and the chain hear nothing more.
    const asked = w.fetchImpl.mock.calls.length;
    const again = makeRes();
    await handler(makeReq(), again.res, { store });
    expect(again.out.body.prices).toEqual(out.body.prices);
    expect(w.fetchImpl.mock.calls.length).toBe(asked);
  });

  it("paces Jupiter's calls one after another on the key's plan, never a burst", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055 } });
    await runThenAsk(w, listStore(fakeRedis()));
    // Five calls (four quotes and the dollar read): the first waits for nothing, each of the next four waits the plan's spacing (the stubs answer in 0 ms).
    expect(sleep).toHaveBeenCalledTimes(4);
    for (const [ms] of sleep.mock.calls) expect(ms).toBeGreaterThan(1000);
  });

  describe("a loop the budget cuts short", () => {
    // Four tokens; every quote takes ten seconds on this clock, so a loop prices three and the fourth runs out of time.
    const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const four = () => {
      const w = world({
        pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC], [WSOL_MINT, USDT], [WSOL_MINT, JUP]],
        price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055, [USDT]: 0.0055, [JUP]: 0.003 },
        decimals: { [BAYLA]: 6, [USDC]: 6, [USDT]: 6, [JUP]: 6 },
      });
      const clock = { now: 0 };
      const fetchImpl = async (url, init) => {
        if (String(url).includes("/swap/v1/quote?")) clock.now += 10_000;
        return w.fetchImpl(url, init);
      };
      const store = listStore(fakeRedis({ now: () => clock.now }));
      const run = async () => {
        const { out } = await runThenAsk({ fetchImpl }, store, { nowMs: () => clock.now });
        return out.body.prices;
      };
      return { clock, run };
    };

    it("the token it cut off goes first in the next loop, so none is cut off every time", async () => {
      const { run } = four();
      const first = await run();
      expect(first[JUP]).toMatchObject({ state: "unread", detail: "the loop ran out of time before this token" });
      expect([BAYLA, USDC, USDT].map((m) => first[m].state)).toEqual(["ok", "ok", "ok"]);
      const second = await run();
      expect(second[JUP].state).toBe("ok");
      // The one cut off now is the one asked longest ago, with its last good read beside it.
      expect(second[USDT]).toMatchObject({ state: "unread", detail: "the loop ran out of time before this token" });
      expect(second[USDT].last).not.toBeNull();
    });

    // The run before may have been on another instance: the order and the last good reads come from the stored list.
    it("a cold instance picks the order up from the stored list, and keeps a last good read it never made itself", async () => {
      const { run } = four();
      await run();
      __resetOutsidePrices();
      const second = await run();
      expect(second[JUP].state).toBe("ok");
      expect(second[USDT]).toMatchObject({ state: "unread", detail: "the loop ran out of time before this token" });
      expect(second[USDT].last).toMatchObject({ sol_per_token: expect.any(Number), read_at: expect.any(Number) });
    });

    it("a cold instance with an empty store prices the island's coins first at any minute; the rest wait their turn", async () => {
      for (let minute = 0; minute < 4; minute++) {
        __resetOutsidePrices();
        const { clock, run } = four();
        clock.now = minute * 60_000;
        const prices = await run();
        expect([BAYLA, USDC, USDT].map((m) => prices[m].state)).toEqual(["ok", "ok", "ok"]);
        expect(prices[JUP]).toMatchObject({ state: "unread", detail: "the loop ran out of time before this token" });
      }
    });
  });

  it("with the key set, asks the keyed host with the key in x-api-key and the Developer plan's spacing", async () => {
    process.env.JUPITER_API_KEY = "k-test";
    process.env.JUPITER_RATE_PER_SEC = "10";
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 } });
    const { ran } = await runThenAsk(w, listStore(fakeRedis()));
    expect(ran.status).toBe(200);
    expect(w.jupiterCalls.every((c) => c.url.startsWith("https://api.jup.ag/") && c.headers["x-api-key"] === "k-test")).toBe(true);
    for (const [ms] of sleep.mock.calls) expect(ms).toBeLessThan(300);
  });

  it("a token Jupiter refuses is unread with the last good read beside it, and the others still price", async () => {
    const store = listStore(fakeRedis());
    const good = world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055 } });
    await runThenAsk(good, store);
    const w = world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 429, [USDC]: 0.0055 } });
    const { out } = await runThenAsk(w, store);
    expect(out.status).toBe(200);
    expect(out.body.prices[USDC].state).toBe("ok");
    const b = out.body.prices[BAYLA];
    expect(b.state).toBe("unread");
    expect(b.detail).toContain("HTTP 429");
    expect(b.last).not.toBeNull();
    expect(Math.abs(b.last.sol_per_token / 7.5e-6 - 1)).toBeLessThan(0.011);
    // Refused a second time, on an instance that never priced it: the good read is still beside it.
    __resetOutsidePrices();
    const third = await runThenAsk(world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 429, [USDC]: 0.0055 } }), store);
    expect(third.out.body.prices[BAYLA].last).toEqual(b.last);
  });

  it("a 429 is tried once more after a pause of at least two seconds, and prices when the second answer does", async () => {
    let asked = 0;
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: (mint, leg) => (leg === "buy" && asked++ === 0 ? 429 : 7.5e-6) });
    const { out } = await runThenAsk(w, listStore(fakeRedis()));
    expect(out.status).toBe(200);
    expect(out.body.prices[BAYLA].state).toBe("ok");
    // Three quotes: the refused buy, the buy again after the pause, the sale (and then the dollar read).
    expect(w.jupiterCalls.filter((c) => c.url.includes("/swap/v1/quote?"))).toHaveLength(3);
    expect(sleep.mock.calls.some(([ms]) => ms >= 2000)).toBe(true);
  });

  it("a refused dollar read keeps the stored list's last good dollar prices, and with none stored answers none", async () => {
    const store = listStore(fakeRedis());
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 }, usd: "refused" });
    const { out } = await runThenAsk(w, store);
    expect(out.status).toBe(200);
    expect(out.body.prices[BAYLA].state).toBe("ok");
    expect(out.body.usd).toBeNull();
    expect(out.body.usd_read_at).toBeNull();
    const good = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 }, usd: { [BAYLA]: 0.001 } });
    await runThenAsk(good, store);
    // The next run lands on an instance that never read a dollar price.
    __resetOutsidePrices();
    const again = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 }, usd: "refused" });
    const second = await runThenAsk(again, store);
    expect(second.out.body.usd[BAYLA]).toBe(0.001);
  });

  it("Jupiter's own no-route answer is no-route, never unread", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: "no-route" } });
    const { out } = await runThenAsk(w, listStore(fakeRedis()));
    expect(out.status).toBe(200);
    expect(out.body.prices[BAYLA]).toEqual({ state: "no-route", read_at: expect.any(Number) });
  });

  it("a price that came through our own pool program is not an outside price", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 }, owners: { [ROUTE_POOL]: CP_SWAP_PROGRAM } });
    const { ran, out } = await runThenAsk(w, listStore(fakeRedis()));
    // The one token priced nothing: a refusal, and nothing stored.
    expect(ran.status).toBe(502);
    expect(ran.body).toMatchObject({ ok: false, ran: true, wrote: false });
    expect(lines.some((l) => l.includes(`unread ${BAYLA}: `) && /our own pools/.test(l))).toBe(true);
    expect(out.status).toBe(503);
  });

  it("a loop that priced nothing leaves the stored list standing; a chain that will not list pools does too", async () => {
    const redis = fakeRedis();
    const store = listStore(redis);
    const first = await runThenAsk(world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055 } }), store);
    const kept = redis.data.get(LIST_KEY).value;

    const w = world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 429, [USDC]: 502 } });
    const refused = await runThenAsk(w, store);
    expect(refused.ran.status).toBe(502);
    expect(refused.ran.body).toEqual({ ok: false, ran: true, wrote: false, reason: "Jupiter priced none of the venue's tokens this time." });
    expect(redis.data.get(LIST_KEY).value).toBe(kept);
    expect(refused.out.status).toBe(200);
    expect(refused.out.body.read_at).toBe(first.out.body.read_at);
    expect(refused.out.body.prices[BAYLA].state).toBe("ok");

    const dead = { fetchImpl: vi.fn(async () => new Response("down", { status: 503 })) };
    const down = await runThenAsk(dead, store);
    expect(down.ran.status).toBe(502);
    expect(down.ran.body).toEqual({ ok: false, ran: true, wrote: false, reason: expect.stringContaining("HTTP 503") });
    expect(redis.data.get(LIST_KEY).value).toBe(kept);
    // Each of the three runs freed the lock behind it.
    expect(redis.data.has(LOCK_KEY)).toBe(false);
  });

  it("a venue with no pools stores an empty list and asks Jupiter nothing", async () => {
    const w = world({ pools: [], price: {} });
    const { ran, out } = await runThenAsk(w, listStore(fakeRedis()));
    expect(ran.status).toBe(200);
    expect(out.status).toBe(200);
    expect(out.body.prices).toEqual({});
    expect(w.jupiterCalls).toHaveLength(0);
  });
});

describe("the run is the cron's alone, one at a time", () => {
  const twoPools = () => world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: 7.5e-6, [USDC]: 0.0055 } });

  it("runs nothing until CRON_SECRET is set, for a missing or wrong bearer, or a POST", async () => {
    const w = twoPools();
    const redis = fakeRedis();
    const store = listStore(redis);
    for (const req of [cron(""), cron("Bearer nope"), cron(SECRET), cron(`Bearer ${SECRET}`, "POST")]) {
      const { res, out } = makeRes();
      await runHandler(req, res, { store, fetchImpl: w.fetchImpl, sleep });
      expect([401, 405]).toContain(out.status);
    }
    delete process.env.CRON_SECRET;
    const { res, out } = makeRes();
    await runHandler(cron(), res, { store, fetchImpl: w.fetchImpl, sleep });
    expect(out.status).toBe(503);
    expect(w.fetchImpl).not.toHaveBeenCalled();
    expect(redis.calls).toEqual([]);
  });

  it("with no store set up it refuses, and asks Jupiter nothing", async () => {
    const w = twoPools();
    const { res, out } = makeRes();
    await runHandler(cron(), res, { store: null, fetchImpl: w.fetchImpl, sleep });
    expect(out.status).toBe(503);
    expect(out.body).toMatchObject({ ok: false, ran: false });
    expect(w.fetchImpl).not.toHaveBeenCalled();
  });

  it("two runs at once: the first loops, the second asks nothing, and the lock is free when the first is done", async () => {
    const w = twoPools();
    const redis = fakeRedis();
    const store = listStore(redis);
    let open;
    const gate = new Promise((r) => (open = r));
    const held = vi.fn(async (url, init) => {
      if (String(url).includes("jup.ag")) await gate;
      return w.fetchImpl(url, init);
    });
    const a = makeRes();
    const first = runHandler(cron(), a.res, { store, fetchImpl: held, sleep });
    await vi.waitFor(() => expect(held.mock.calls.some(([u]) => String(u).includes("jup.ag"))).toBe(true));

    const other = vi.fn((url, init) => w.fetchImpl(url, init));
    const b = makeRes();
    await runHandler(cron(), b.res, { store, fetchImpl: other, sleep });
    expect(b.out.status).toBe(200);
    expect(b.out.body).toEqual({ ok: true, ran: false, reason: "Another run holds the lock." });
    expect(other).not.toHaveBeenCalled();
    expect(redis.data.has(LIST_KEY)).toBe(false);

    open();
    await first;
    expect(a.out.body).toMatchObject({ ok: true, ran: true, wrote: true });
    expect(redis.data.has(LOCK_KEY)).toBe(false);
    const c = makeRes();
    await runHandler(cron(), c.res, { store, fetchImpl: w.fetchImpl, sleep });
    expect(c.out.body).toMatchObject({ ok: true, ran: true, wrote: true });
  });

  it("three runs begun in the same moment: exactly one loops", async () => {
    const w = twoPools();
    const store = listStore(fakeRedis());
    const outs = await Promise.all(
      [0, 1, 2].map(async () => {
        const { res, out } = makeRes();
        await runHandler(cron(), res, { store, fetchImpl: w.fetchImpl, sleep });
        return out.body;
      }),
    );
    expect(outs.filter((b) => b.ran)).toHaveLength(1);
    expect(outs.filter((b) => !b.ran).every((b) => b.reason === "Another run holds the lock.")).toBe(true);
    // One loop's worth of Jupiter: the dollar read and two quotes a token.
    expect(w.jupiterCalls).toHaveLength(5);
  });

  // @upstash/redis answers a call its abort signal cut off as if it had succeeded, the abort
  // reason as the result. Only the store's exact "OK" is a lock.
  it.each([
    ["nothing (another run holds it)", async () => null],
    ["the cut-off call's made-up result", async () => "Aborted"],
    ["an abort reason as an object", async () => ({ name: "TimeoutError" })],
    ["true", async () => true],
  ])("a lock the store answered with %s is not a lock: no loop runs", async (_name, reply) => {
    const w = twoPools();
    const redis = fakeRedis({ replies: { set: (k) => (k === LOCK_KEY ? reply() : undefined) } });
    const { res, out } = makeRes();
    await runHandler(cron(), res, { store: listStore(redis), fetchImpl: w.fetchImpl, sleep });
    expect(out.body).toMatchObject({ ran: false });
    expect(w.fetchImpl).not.toHaveBeenCalled();
    expect(redis.data.has(LIST_KEY)).toBe(false);
  });

  it("a store that throws on the lock, or never answers it, is 503 with no loop", async () => {
    const w = twoPools();
    const thrown = makeRes();
    await runHandler(cron(), thrown.res, { store: listStore(fakeRedis({ replies: { set: async () => Promise.reject(new Error("fetch failed")) } })), fetchImpl: w.fetchImpl, sleep });
    expect(thrown.out.status).toBe(503);
    expect(thrown.out.body).toMatchObject({ ok: false, ran: false });

    vi.useFakeTimers();
    const silent = makeRes();
    const pending = runHandler(cron(), silent.res, { store: listStore(fakeRedis({ replies: { set: () => new Promise(() => {}) } })), fetchImpl: w.fetchImpl, sleep });
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS + 1);
    await pending;
    expect(silent.out.status).toBe(503);
    expect(w.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["the cut-off call's made-up result", async () => "Aborted"],
    ["nothing", async () => null],
    ["an error", async () => Promise.reject(new Error("fetch failed"))],
  ])("a list the store answered with %s was not stored: the run says so, 502, and frees the lock", async (_name, reply) => {
    const w = twoPools();
    const redis = fakeRedis({ replies: { set: (k) => (k === LIST_KEY ? reply() : undefined) } });
    const { res, out } = makeRes();
    await runHandler(cron(), res, { store: listStore(redis), fetchImpl: w.fetchImpl, sleep });
    expect(out.status).toBe(502);
    expect(out.body).toEqual({ ok: false, ran: true, wrote: false, reason: "The store did not take the list." });
    expect(lines.some((l) => l.includes("the list was NOT stored"))).toBe(true);
    expect(redis.data.has(LOCK_KEY)).toBe(false);
  });

  it("the cron calls the run every three to four minutes, 17 times an hour (the owner's 3.5-minute dial, 2026-12-10)", () => {
    const vercel = JSON.parse(readFileSync(join(API, "..", "vercel.json"), "utf-8"));
    const runs = vercel.crons.filter((c) => c.path === "/api/outside-prices-run");
    expect(runs).toEqual([{ path: "/api/outside-prices-run", schedule: "0,3,7,10,14,17,21,24,28,31,35,38,42,45,49,52,56 * * * *" }]);
    const [minute, ...rest] = runs[0].schedule.split(" ");
    expect(rest).toEqual(["*", "*", "*", "*"]);
    const at = minute.split(",").map(Number);
    const gaps = at.map((m, i) => (at[(i + 1) % at.length] - m + 60) % 60);
    expect(Math.min(...gaps)).toBe(3);
    expect(Math.max(...gaps)).toBe(4);
    expect(at.length).toBe(17);
  });

  it("the lock outlives the longest run and is gone before the next cron call; the visitor's function has no loop's time", () => {
    const vercel = JSON.parse(readFileSync(join(API, "..", "vercel.json"), "utf-8"));
    const run = vercel.functions["api/outside-prices-run.js"].maxDuration * 1000;
    const at = vercel.crons.find((c) => c.path === "/api/outside-prices-run").schedule.split(" ")[0].split(",").map(Number);
    const shortestGapMs = Math.min(...at.map((m, i) => (at[(i + 1) % at.length] - m + 60) % 60)) * 60_000;
    expect(LOCK_TTL_MS).toBeGreaterThan(run);
    expect(LOCK_TTL_MS).toBeLessThan(shortestGapMs);
    // The loop's budget, a slow last token after it and the store's calls all end inside the run.
    expect(LOOP_BUDGET_MS + 30_000).toBeLessThan(run);
    expect(vercel.functions["api/outside-prices.js"].maxDuration).toBeLessThanOrEqual(15);
  });

  it("the visitor's function cannot reach the loop: neither it nor the store imports it, Jupiter or the chain", () => {
    for (const file of ["outside-prices.js", "_lib/outside-prices-store.js"]) {
      const src = readFileSync(join(API, file), "utf-8");
      expect(src).not.toMatch(/from\s+["'][^"']*\/outside-prices\.js["']/);
      expect(src).not.toMatch(/jup\.ag|solanaUpstreams|pool-index/);
    }
  });
});

describe("the run logs which host answered each quote", () => {
  it("names the host for every quote and the dollar read, a refusal by its status, and the run's totals; never the key", async () => {
    process.env.JUPITER_API_KEY = "k-test";
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 } });
    // The keyed host refuses the buy; the keyless one answers it.
    const fetchImpl = vi.fn(async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.jup.ag/swap/v1/quote?") && new URL(u).searchParams.get("outputMint") === BAYLA) return new Response("slow down", { status: 429 });
      return w.fetchImpl(url, init);
    });
    const { ran } = await runThenAsk({ fetchImpl }, listStore(fakeRedis()));
    expect(ran.status).toBe(200);
    expect(lines).toContain("[outside-prices-run] dollar prices of 2 coins: keyed answered");
    expect(lines).toContain(`[outside-prices-run] buy ${BAYLA}: keyed refused 429, then keyless answered`);
    expect(lines).toContain(`[outside-prices-run] sell ${BAYLA}: keyed answered`);
    expect(lines.some((l) => /^\[outside-prices-run\] priced 1 of 1 in \d+ s; /.test(l) && l.includes("keyed answered x2") && l.includes("keyed refused 429 x1") && l.includes("keyless answered x1"))).toBe(true);
    expect(lines.join("\n")).not.toContain("k-test");
  });

  it("a host that does not answer, and a token with no route, are each said in the quote's line", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA], [WSOL_MINT, USDC]], price: { [BAYLA]: "no-route", [USDC]: 0.0055 } });
    const fetchImpl = vi.fn(async (url, init) => {
      const u = String(url);
      if (u.includes("/swap/v1/quote?") && new URL(u).searchParams.get("inputMint") === USDC) throw new Error("socket hang up");
      return w.fetchImpl(url, init);
    });
    await runThenAsk({ fetchImpl }, listStore(fakeRedis()));
    expect(lines).toContain(`[outside-prices-run] buy ${BAYLA}: keyless no route`);
    expect(lines).toContain(`[outside-prices-run] sell ${USDC}: keyless did not answer`);
    expect(lines.some((l) => l.startsWith(`[outside-prices-run] unread ${USDC}: Jupiter did not answer`))).toBe(true);
  });
});

describe("the store takes no answer on trust", () => {
  it("reads nothing as no list, a stored list as it was written, and anything else as unreadable", async () => {
    const redis = fakeRedis();
    const store = listStore(redis);
    expect(await store.read()).toBeNull();
    const doc = { v: 1, read_at: 5, prices: { [BAYLA]: { state: "no-route", read_at: 4 } } };
    expect(await store.write(doc)).toBe(true);
    expect(redis.calls.at(-1)).toEqual(["set", LIST_KEY, { ex: LIST_TTL_SEC }]);
    expect(await store.read()).toEqual(doc);
    // The client hands back a parsed object when it parses the value itself.
    redis.replies.get = async () => doc;
    expect(await store.read()).toEqual(doc);
    for (const junk of ["Aborted", { name: "TimeoutError" }, 42, { prices: {} }, { read_at: 5, prices: [] }, "{not json"]) {
      redis.replies.get = async () => junk;
      await expect(store.read()).rejects.toThrow();
    }
    await expect(store.write({ prices: {} })).rejects.toThrow();
  });

  it("a read the store never answers ends after a second and a half", async () => {
    vi.useFakeTimers();
    const store = listStore(fakeRedis({ replies: { get: () => new Promise(() => {}) } }));
    const read = store.read().then(
      () => "answered",
      (e) => e.message,
    );
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
    expect(await Promise.race([read, Promise.resolve("still waiting")])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(2);
    expect(await read).toBe("reading the stored price list took over 1500 ms");
  });

  it("the lock is one token's, lapses by itself, and only its holder can free it", async () => {
    const clock = { now: 1_000 };
    const redis = fakeRedis({ now: () => clock.now });
    const store = listStore(redis);
    expect(await store.acquire("a")).toBe(true);
    expect(redis.calls.at(-1)).toEqual(["set", LOCK_KEY, { nx: true, px: LOCK_TTL_MS }]);
    expect(await store.acquire("b")).toBe(false);
    // Not the holder: nothing is freed.
    expect(await store.release("b")).toBe(false);
    expect(await store.acquire("b")).toBe(false);
    clock.now += LOCK_TTL_MS;
    expect(await store.acquire("b")).toBe(true);
    // A run killed long ago wakes and frees "its" lock: the lock is another run's now, and stands.
    expect(await store.release("a")).toBe(false);
    expect(redis.data.get(LOCK_KEY).value).toBe("b");
    expect(await store.release("b")).toBe(true);
    expect(redis.data.has(LOCK_KEY)).toBe(false);
    const [, script, keys, args] = redis.calls.at(-1);
    expect(script).toBe('if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end');
    expect([keys, args]).toEqual([[LOCK_KEY], ["b"]]);
  });
});

// The store's calls through the real @upstash/redis client, over HTTP, to a server that speaks
// Upstash's REST shape in front of the fake above: the client sends its commands in lower case
// to /pipeline, a list at a time, and asks for strings back in base64.
describe("the store over the real Upstash client", () => {
  async function standIn(redis, { silent = false } = {}) {
    const b64 = (v) => (typeof v === "string" && v !== "OK" ? Buffer.from(v, "utf-8").toString("base64") : v);
    const one = async ([name, ...a]) => {
      const n = String(name).toLowerCase();
      if (n === "get") return { result: b64(await redis.get(a[0])) };
      if (n === "eval") return { result: await redis.eval(a[0], a.slice(2, 2 + Number(a[1])), a.slice(2 + Number(a[1]))) };
      if (n !== "set") return { error: `ERR unknown command '${n}'` };
      const o = {};
      for (let i = 2; i < a.length; i++) {
        const k = String(a[i]).toLowerCase();
        if (k === "nx") o.nx = true;
        else o[k] = Number(a[++i]);
      }
      return { result: await redis.set(a[0], a[1], o) };
    };
    const paths = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      paths.push(req.url);
      if (silent) return;
      const body = JSON.parse(raw);
      const outs = req.url === "/pipeline" ? await Promise.all(body.map(one)) : await one(body);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(outs));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const env = { UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${server.address().port}`, UPSTASH_REDIS_REST_TOKEN: "stand-in" };
    const close = () => new Promise((r) => (server.closeAllConnections(), server.close(r)));
    return { env, paths, close };
  }

  it("an empty store is null, the lock is given once, a list reads back as written, and only the holder frees the lock", async () => {
    const redis = fakeRedis();
    const up = await standIn(redis);
    try {
      const store = defaultStore(up.env);
      expect(await store.read()).toBeNull();
      expect(await store.acquire("a")).toBe(true);
      expect(await store.acquire("b")).toBe(false);
      expect(await store.release("b")).toBe(false);
      const doc = { v: 1, read_at: 5, prices: { [BAYLA]: { state: "ok", sol_per_token: 7.5e-6, read_at: 4, probe: "6600000000", pools: [ROUTE_POOL] } }, usd: null, asked: { [BAYLA]: 3 } };
      expect(await store.write(doc)).toBe(true);
      expect(await store.read()).toEqual(doc);
      expect(await store.release("a")).toBe(true);
      expect(redis.data.has(LOCK_KEY)).toBe(false);
      // What reached the server: the lock with NX and its lifetime, the list with its own.
      expect(redis.calls).toContainEqual(["set", LOCK_KEY, { nx: true, px: LOCK_TTL_MS }]);
      expect(redis.calls).toContainEqual(["set", LIST_KEY, { ex: LIST_TTL_SEC }]);
      expect(up.paths.length).toBeGreaterThan(0);
    } finally {
      await up.close();
    }
  });

  it("a server that never answers: every call ends at its limit by throwing, never by resolving", async () => {
    const up = await standIn(fakeRedis(), { silent: true });
    try {
      const store = listStore(new Redis(clientOptions(up.env)), { readMs: 150, writeMs: 150 });
      const t0 = Date.now();
      await expect(store.read()).rejects.toThrow("took over 150 ms");
      await expect(store.acquire("a")).rejects.toThrow("took over 150 ms");
      await expect(store.write({ v: 1, read_at: 5, prices: {} })).rejects.toThrow("took over 150 ms");
      await expect(store.release("a")).rejects.toThrow("took over 150 ms");
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      await up.close();
    }
  });

  it("the client's own limit is made fresh for each call, and there is no client without both settings", () => {
    const options = clientOptions({ UPSTASH_REDIS_REST_URL: " https://store.test ", UPSTASH_REDIS_REST_TOKEN: "t" });
    expect(options.url).toBe("https://store.test");
    expect(typeof options.signal).toBe("function");
    const [first, second] = [options.signal(), options.signal()];
    expect(first).not.toBe(second);
    expect(first.aborted).toBe(false);
    expect(options.retry.retries).toBe(1);
    expect(clientOptions({ UPSTASH_REDIS_REST_URL: "https://store.test" })).toBeNull();
    expect(clientOptions({ UPSTASH_REDIS_REST_TOKEN: "t" })).toBeNull();
    expect(defaultStore({})).toBeNull();
  });
});

describe("the dollar read asks Jupiter for at most 50 coins a call", () => {
  const ids = Array.from({ length: 60 }, (_, i) => base58.encode(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? i + 1 : 3))));
  const up = { name: "keyless", base: "https://lite-api.jup.ag", headers: {}, fallback: null };

  it("splits a longer list into calls of 50 at most, one after another, and puts the answers together", async () => {
    const w = world({ pools: [] });
    const paced = vi.fn(async () => {});
    const usd = await readUsd(up, ids, w.fetchImpl, paced);
    expect(w.jupiterCalls.map((c) => new URL(c.url).searchParams.get("ids").split(",").length)).toEqual([50, 10]);
    expect(paced).toHaveBeenCalledTimes(2);
    expect(Object.keys(usd).sort()).toEqual([...ids].sort());
  });

  it("is no answer at all when any one call is refused, never half a list read as whole", async () => {
    const fetchImpl = vi.fn(async (url) => {
      const asked = new URL(String(url)).searchParams.get("ids").split(",");
      if (asked.includes(ids[59])) return new Response("refused", { status: 500 });
      return new Response(JSON.stringify(Object.fromEntries(asked.map((m) => [m, { usdPrice: 1 }]))), { status: 200 });
    });
    expect(await readUsd(up, ids, fetchImpl, async () => {})).toBeNull();
  });
});

describe("the pool scan asks for the two mints only", () => {
  it("slices from token0Mint for 64 bytes", async () => {
    const w = world({ pools: [[WSOL_MINT, BAYLA]], price: { [BAYLA]: 7.5e-6 } });
    await runThenAsk(w, listStore(fakeRedis()));
    const scan = w.fetchImpl.mock.calls.map(([, init]) => init?.body && JSON.parse(init.body)).find((b) => b?.method === "getProgramAccounts");
    expect(scan.params[1].dataSlice).toEqual({ offset: OFFSETS.token0Mint, length: 64 });
  });
});
