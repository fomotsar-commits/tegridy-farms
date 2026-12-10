// @vitest-environment node
//
// The Solana upstream list and the call that moves down it (api/_lib/solanaUpstreams.js).
//
// 2026-11-30: the keyed upstream's allowance ran out at 07:11Z and every Solana swap on the
// site stopped for 17 hours, because /api/solrpc and every server read had no other upstream.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { PUBLIC_SOLANA_RPC, solanaRpcFetch, solanaRpcUpstreams } from "../solanaUpstreams.js";

const KEYED = "https://keyed.test/?api-key=k1";
const SPARE = "https://spare.test/?api-key=k2";
const URLS = [KEYED, SPARE, PUBLIC_SOLANA_RPC];

const answer = (status, body = { jsonrpc: "2.0", id: 1, result: 1 }) => new Response(JSON.stringify(body), { status });
const INIT = { method: "POST", body: "{}" };

describe("solanaRpcUpstreams", () => {
  it("the keyed one, the spare, then the public one", () => {
    expect(solanaRpcUpstreams({ SOLANA_RPC_URL: KEYED, SOLANA_RPC_URL_FALLBACK: SPARE })).toEqual(URLS);
  });

  it("blanks and repeats are dropped; the public one is always there, and last", () => {
    expect(solanaRpcUpstreams({})).toEqual([PUBLIC_SOLANA_RPC]);
    expect(solanaRpcUpstreams({ SOLANA_RPC_URL: ` ${KEYED} `, SOLANA_RPC_URL_FALLBACK: "  " })).toEqual([KEYED, PUBLIC_SOLANA_RPC]);
    expect(solanaRpcUpstreams({ SOLANA_RPC_URL: KEYED, SOLANA_RPC_URL_FALLBACK: KEYED })).toEqual([KEYED, PUBLIC_SOLANA_RPC]);
    expect(solanaRpcUpstreams({ SOLANA_RPC_URL: PUBLIC_SOLANA_RPC })).toEqual([PUBLIC_SOLANA_RPC]);
  });

  it("a URL that would send its key in clear is never sent: only https, or plain http to this machine", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(solanaRpcUpstreams({ SOLANA_RPC_URL: "http://keyed.test/?api-key=k1", SOLANA_RPC_URL_FALLBACK: SPARE })).toEqual([SPARE, PUBLIC_SOLANA_RPC]);
      expect(solanaRpcUpstreams({ SOLANA_RPC_URL: "ws://keyed.test/?api-key=k1", SOLANA_RPC_URL_FALLBACK: "not a url" })).toEqual([PUBLIC_SOLANA_RPC]);
      expect(solanaRpcUpstreams({ SOLANA_RPC_URL: "http://127.0.0.1:8899", SOLANA_RPC_URL_FALLBACK: "http://localhost:8899" })).toEqual(["http://127.0.0.1:8899", "http://localhost:8899", PUBLIC_SOLANA_RPC]);
      expect(quiet.mock.calls.flat().join(" ")).not.toContain("api-key");
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("solanaRpcFetch", () => {
  it("asks the keyed upstream alone while it answers", async () => {
    const fetchImpl = vi.fn(async () => answer(200));
    const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(KEYED);
    expect(res.status).toBe(200);
    expect(res.upstream).toBe(1);
  });

  it("the 11-30 shape: a spent allowance (HTTP 429) moves the call to the spare", async () => {
    const onSkip = vi.fn();
    const fetchImpl = vi.fn(async (url) => (url === KEYED ? answer(429, { jsonrpc: "2.0", error: { code: -32429, message: "max usage reached" } }) : answer(200)));
    const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS, onSkip });
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([KEYED, SPARE]);
    expect(res.status).toBe(200);
    expect(res.upstream).toBe(2);
    // Named by place, never by URL: the URL carries the key.
    expect(onSkip).toHaveBeenCalledWith(1, "HTTP 429");
    expect(JSON.stringify(onSkip.mock.calls)).not.toContain("api-key");
  });

  it("an unreachable upstream, a revoked key or an outage moves it on too", async () => {
    for (const fail of [() => Promise.reject(new TypeError("fetch failed")), () => answer(401), () => answer(403), () => answer(503)]) {
      const fetchImpl = vi.fn(async (url) => (url === PUBLIC_SOLANA_RPC ? answer(200) : fail()));
      const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS });
      expect(res.upstream).toBe(3);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    }
  });

  it("a 200 is the chain's answer, JSON-RPC error and all: it is not asked again elsewhere", async () => {
    const fetchImpl = vi.fn(async () => answer(200, { jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction simulation failed" } }));
    const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await res.json()).error.code).toBe(-32002);
  });

  it("when none can answer, the caller gets the last one's answer, as it got one upstream's", async () => {
    const statuses = { [KEYED]: 429, [SPARE]: 502, [PUBLIC_SOLANA_RPC]: 403 };
    const res = await solanaRpcFetch(INIT, { fetchImpl: async (url) => answer(statuses[url]), urls: URLS });
    expect(res.status).toBe(403);
    expect(res.upstream).toBe(3);
    await expect(solanaRpcFetch(INIT, { fetchImpl: async (url) => Promise.reject(new Error(`down ${url === PUBLIC_SOLANA_RPC ? "public" : "keyed"}`)), urls: URLS })).rejects.toThrow("down public");
  });

  it("each try has its own deadline, so a hung upstream still leaves the next one a try", async () => {
    const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    const fetchImpl = vi.fn((url, init) => (url === KEYED ? hang(url, init) : Promise.resolve(answer(200))));
    const t0 = Date.now();
    const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS, timeoutMs: 600 });
    expect(res.upstream).toBe(2);
    expect(Date.now() - t0).toBeLessThan(3000);
    // The caller's init is not touched; each try gets a fresh signal.
    expect(fetchImpl.mock.calls[0][1].signal).not.toBe(fetchImpl.mock.calls[1][1].signal);
    expect(INIT.signal).toBeUndefined();
  });

  it("all tries together stay inside the budget: no try starts that could not finish", async () => {
    let clock = 0;
    const fetchImpl = vi.fn(async () => {
      clock += 9_000; // each failing try eats most of the budget
      return answer(429);
    });
    const res = await solanaRpcFetch(INIT, { fetchImpl, urls: URLS, timeoutMs: 8_000, budgetMs: 16_000, now: () => clock });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(res.status).toBe(429);
  });

  it("without a deadline of its own, the caller's signal is passed through unchanged", async () => {
    const signal = AbortSignal.timeout(60_000);
    const fetchImpl = vi.fn(async () => answer(200));
    await solanaRpcFetch({ ...INIT, signal }, { fetchImpl, urls: URLS });
    expect(fetchImpl.mock.calls[0][1].signal).toBe(signal);
  });
});

// Every server-side Solana read goes through the list: one reader left on SOLANA_RPC_URL
// alone is one more thing a single provider can stop. Only the list itself names the env
// vars or the public endpoint.
describe("no server code reads a Solana upstream on its own", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === "node_modules" || name === "__tests__" || name === "__fixtures__") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(name) && !/\.test\.m?js$/.test(name)) files.push(p);
    }
  };
  walk(join(root, "api"));
  walk(join(root, "scripts", "lib"));

  it("finds the server code it is meant to check", () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.endsWith("solrpc.js"))).toBe(true);
  });

  it("only solanaUpstreams.js reads SOLANA_RPC_URL", () => {
    const readers = files
      .filter((f) => /process\.env\.SOLANA_RPC_URL|env\.SOLANA_RPC_URL/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f).replace(/\\/g, "/"));
    expect(readers).toEqual(["api/_lib/solanaUpstreams.js"]);
  });
});
