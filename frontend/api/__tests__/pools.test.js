// The pool index (api/_lib/pool-index.js, ?resource=pools behind the /api/pools rewrite):
// a token's pools with each pairing coin (SOL, USDC and the island's five coins), ranked within a coin by how
// much of that coin each holds, addresses only, never an empty or partial list on
// failure, strict input, a token-mint check before any scan, cached, rate-limited on misses.
//
// Two groups. "api/pools" is the index as it was when SOL was the only coin: its token
// (MINT) is USDC's own mint, itself a pairing coin searched with SOL only, so those tests
// still see the single scan they always saw. "api/pools: the pairing coins" asks about an
// ordinary token, which is scanned with all three.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { base58 } from "@scure/base";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const rate = vi.hoisted(() => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));
vi.mock("../_lib/ratelimit.js", () => rate);

const WSOL = "So11111111111111111111111111111111111111112";
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const LP = "BHMteE8u5bGJkVfsZhY7FL7ZsGTTYkQiA3Hy1u7DgP1H";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** A distinct valid 32-byte key; `first` byte chooses where it sorts. */
const k = (i, first = 9) => { const b = new Uint8Array(32); b[0] = first; b[1] = i & 255; b[2] = i >> 8; b[31] = 7; return base58.encode(b); };
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
function mintBytes(len = 82) { const d = new Uint8Array(len); d[45] = 1; if (len > 165) d[165] = 1; return d; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }

function makeReq(query, { method = "GET", headers = {} } = {}) {
  return { method, query, headers };
}
function makeRes() {
  const r = { statusCode: null, body: null, headers: {} };
  r.setHeader = (h, v) => { r.headers[h] = v; return r; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (p) => { r.body = p; return r; };
  r.end = vi.fn();
  return r;
}
const reply = (result) => ({ ok: true, status: 200, headers: { get: () => null }, body: null, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }) });

/**
 * A fake chain. `mint`: the account at the asked key ({owner, data} or null). `pools`:
 * [{ address, solVault, sol }] for TOKEN/SOL scans; `lpPools`: addresses for LP-mint
 * scans. `fail`: a method name (or "all") that errors, or a status/body to return.
 */
function chain({ mint = { owner: TOKEN, data: mintBytes() }, pools = [], lpPools = [], fail = null } = {}) {
  return vi.fn(async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (fail && (fail.method === method || fail.method === "all")) {
      if (fail.throws) throw new Error("down");
      if (typeof fail.status === "number") return { ok: false, status: fail.status, headers: { get: () => null }, body: null, text: async () => "" };
      return { ok: true, status: 200, headers: { get: () => null }, body: null, text: async () => JSON.stringify(fail.body) };
    }
    if (method === "getAccountInfo") return reply({ context: { slot: 1 }, value: mint && { owner: mint.owner, lamports: 1, data: [b64(mint.data), "base64"] } });
    if (method === "getProgramAccounts") {
      const lpScan = params[1].filters.some((f) => f.memcmp && f.memcmp.offset === 136);
      if (lpScan) return reply(lpPools.map((pubkey) => ({ pubkey, account: { data: ["", "base64"], owner: "x", lamports: 1 } })));
      return reply(pools.map((p) => {
        // the slice is token0Vault | token1Vault; SOL sits on the side the scan put it
        const [t0] = params[1].filters.filter((f) => f.memcmp && f.memcmp.offset === 168).map((f) => f.memcmp.bytes);
        const solVault = base58.decode(p.solVault);
        const other = base58.decode(k(0, 200));
        const slice = t0 === WSOL ? [...solVault, ...other] : [...other, ...solVault];
        return { pubkey: p.address, account: { data: [b64(Uint8Array.from(slice)), "base64"], owner: "x", lamports: 1 } };
      }));
    }
    if (method === "getMultipleAccounts") {
      return reply({ context: { slot: 1 }, value: params[0].map((v) => { const p = pools.find((x) => x.solVault === v); return p ? { owner: TOKEN, lamports: 1, data: [b64(u64(p.sol)), "base64"] } : null; }) });
    }
    throw new Error(`unexpected ${method}`);
  });
}
const calls = (f, method) => f.mock.calls.map(([, init]) => JSON.parse(init.body)).filter((b) => b.method === method);

let mod;
beforeEach(async () => {
  vi.resetModules();
  rate.checkRateLimit.mockClear();
  rate.checkGlobalLimit.mockClear();
  process.env.NODE_ENV = "test";
  mod = await import("../_lib/pool-index.js");
  mod.__resetPoolIndexCache();
});
afterEach(() => {
  delete process.env.NODE_ENV;
  delete process.env.SOLANA_RPC_URL;
});

describe("api/pools", () => {
  // S1-R01 / F2: TOKEN/JUNK pools cannot crowd the answer; one scan matches BOTH sides.
  it("scans for TOKEN/SOL pools only: both mint slots in one filtered scan, the vault keys in the slice", async () => {
    const f = chain({ pools: [{ address: k(1), solVault: k(2), sol: 5 }] });
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ mint: MINT, program: mod.CP_SWAP_PROGRAM, pools: [k(1)], truncated: false });
    const [scan] = calls(f, "getProgramAccounts");
    expect(scan.params[0]).toBe(mod.CP_SWAP_PROGRAM);
    expect(scan.params[1].dataSlice).toEqual({ offset: 72, length: 64 });
    const fl = scan.params[1].filters;
    expect(fl).toContainEqual({ dataSize: 637 });
    expect(fl).toContainEqual({ memcmp: { offset: 0, bytes: mod.POOL_DISCRIMINATOR_B58 } });
    // token0 < token1 by BYTES (initialize.rs:54), not by base58 text: WSOL's first byte
    // is 6 and this mint's is 198, so SOL is token0 although "E" < "S".
    expect(fl.filter((x) => x.memcmp && x.memcmp.offset !== 0).map((x) => x.memcmp)).toEqual([{ offset: 168, bytes: WSOL }, { offset: 200, bytes: MINT }]);
    expect(calls(f, "getProgramAccounts")).toHaveLength(1);
  });

  it("ranks by the SOL each pool holds, never by address, and cuts only after ranking", async () => {
    // 100 cheap pools whose addresses sort first, and the real pool sorting last.
    const junk = Array.from({ length: 100 }, (_, i) => ({ address: k(i, 1), solVault: k(i, 2), sol: 1_000 + i }));
    const real = { address: k(0, 250), solVault: k(0, 251), sol: 10n ** 12n };
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, chain({ pools: [...junk, real] }));
    expect(res.body.pools[0]).toBe(real.address);
    expect(res.body.pools).toHaveLength(mod.MAX_POOLS);
    expect(res.body.truncated).toBe(true);
    // the rest deepest first
    expect(res.body.pools[1]).toBe(junk[99].address);
  });

  // Review 2026-09-30: only the first 1000 pools BY ADDRESS used to be weighed, so 1000+
  // ground low-sorting dust pools kept a deep pool from ever being ranked.
  it("weighs every pool the scan found: over 1000 ground addresses cannot hide a deep pool", async () => {
    const junk = Array.from({ length: 1_001 }, (_, i) => ({ address: k(i, 1), solVault: k(i, 2), sol: 1 }));
    const real = { address: k(0, 250), solVault: k(0, 251), sol: 10n ** 12n };
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, chain({ pools: [...junk, real] }));
    expect(res.statusCode).toBe(200);
    expect(res.body.pools[0]).toBe(real.address);
  });

  it("more pools than it can rank is a 502, never a cut list", async () => {
    const flood = Array.from({ length: mod.MAX_SCANNED + 1 }, (_, i) => ({ address: k(i, 1), solVault: k(i, 2), sol: 1 }));
    const f = chain({ pools: flood });
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
    expect(res.statusCode).toBe(502);
    expect(calls(f, "getMultipleAccounts")).toHaveLength(0);
  });

  it("gives every chain call a deadline", async () => {
    const f = chain({ pools: [{ address: k(1), solVault: k(2), sol: 5 }] });
    await mod.handlePoolIndex(makeReq({ mint: MINT }), makeRes(), f);
    expect(f.mock.calls.length).toBeGreaterThan(0);
    for (const [, init] of f.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("finds a pool by its LP mint with one scan at the lp_mint offset", async () => {
    const f = chain({ lpPools: [k(5)] });
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ lpMint: LP }), res, f);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ lpMint: LP, pools: [k(5)] });
    expect(calls(f, "getProgramAccounts")[0].params[1].filters[2]).toEqual({ memcmp: { offset: 136, bytes: LP } });
  });

  // F8: a random key costs one cheap read on its own budget, never a scan.
  it("a key that is not a token mint gets a 404 before any scan, and is remembered", async () => {
    for (const mint of [null, { owner: "11111111111111111111111111111111", data: new Uint8Array(0) }, { owner: TOKEN, data: mintBytes(165) }]) {
      mod.__resetPoolIndexCache();
      rate.checkGlobalLimit.mockClear();
      const f = chain({ mint });
      const res = makeRes();
      await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
      expect(res.statusCode).toBe(404);
      expect(calls(f, "getProgramAccounts")).toHaveLength(0);
      // only the pre-check budget was charged, never the scan budget
      expect(rate.checkGlobalLimit.mock.calls.map(([, o]) => o.identifier)).toEqual(["pools-precheck"]);
      const again = makeRes();
      await mod.handlePoolIndex(makeReq({ mint: MINT }), again, f);
      expect(again.statusCode).toBe(404);
      expect(calls(f, "getAccountInfo")).toHaveLength(1);
    }
  });

  it("a Token-2022 mint is a mint for ?mint=, but an LP mint must be a classic one", async () => {
    const t22 = { owner: TOKEN22, data: mintBytes(300) };
    const ok = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), ok, chain({ mint: t22 }));
    expect(ok.statusCode).toBe(200);
    const lp = makeRes();
    await mod.handlePoolIndex(makeReq({ lpMint: LP }), lp, chain({ mint: t22 }));
    expect(lp.statusCode).toBe(404);
  });

  it("never answers 'no pools' when a read failed: HTTP error, thrown fetch, JSON-RPC error, missing result, bad vault answer", async () => {
    const bad = [
      { method: "all", status: 500 },
      { method: "all", throws: true },
      { method: "getProgramAccounts", body: { jsonrpc: "2.0", id: 1, error: { code: -32010, message: "x" } } },
      { method: "getProgramAccounts", body: { jsonrpc: "2.0", id: 1 } },
      { method: "getAccountInfo", body: { jsonrpc: "2.0", id: 1, result: {} } },
      { method: "getMultipleAccounts", body: { jsonrpc: "2.0", id: 1, result: { value: [] } } },
    ];
    for (const fail of bad) {
      mod.__resetPoolIndexCache();
      const res = makeRes();
      await mod.handlePoolIndex(makeReq({ mint: MINT }), res, chain({ pools: [{ address: k(1), solVault: k(2), sol: 1 }], fail }));
      expect(res.statusCode, JSON.stringify(fail)).toBe(502);
      expect(res.body.pools).toBeUndefined();
    }
  });

  it("refuses an upstream answer carrying a bad address rather than passing it on", async () => {
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, chain({ pools: [{ address: "not-a-key", solVault: k(2), sol: 1 }] }));
    expect(res.statusCode).toBe(502);
  });

  it("rejects bad input before any upstream call, SOL itself included", async () => {
    const f = chain();
    const bad = [{}, { mint: "abc" }, { mint: `${MINT}x` }, { mint: [MINT, MINT] }, { mint: MINT, lpMint: LP }, { mint: MINT, extra: "1" }, { owner: MINT },
      // valid base58, wrong length (31 bytes)
      { mint: "1111111111111111111111111111111" },
      { mint: WSOL }];
    for (const q of bad) {
      const res = makeRes();
      await mod.handlePoolIndex(makeReq(q), res, f);
      expect(res.statusCode, JSON.stringify(q)).toBe(400);
    }
    expect(f).not.toHaveBeenCalled();
    expect(rate.checkRateLimit).not.toHaveBeenCalled();
  });

  it("is GET only", async () => {
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }, { method: "POST" }), res, chain());
    expect(res.statusCode).toBe(405);
  });

  it("refuses a cross-site request in production", async () => {
    process.env.NODE_ENV = "production";
    const res = makeRes();
    const f = chain();
    await mod.handlePoolIndex(makeReq({ mint: MINT }, { headers: { "sec-fetch-site": "cross-site" } }), res, f);
    expect(res.statusCode).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it("serves a repeat question from cache without the upstream or the rate limiter", async () => {
    const f = chain({ pools: [{ address: k(1), solVault: k(2), sol: 1 }] });
    await mod.handlePoolIndex(makeReq({ mint: MINT }), makeRes(), f);
    const n = f.mock.calls.length;
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
    expect(res.body.pools).toEqual([k(1)]);
    expect(f.mock.calls.length).toBe(n);
    expect(rate.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(res.headers["Cache-Control"]).toMatch(/s-maxage=30/);
  });

  it("stops at the rate limit before touching the upstream", async () => {
    rate.checkRateLimit.mockImplementationOnce(async (_req, res) => { res.status(429).json({ error: "slow" }); return false; });
    const f = chain();
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
    expect(res.statusCode).toBe(429);
    expect(f).not.toHaveBeenCalled();
  });

  it("stops at the scan budget after the mint check, before any scan", async () => {
    rate.checkGlobalLimit.mockImplementation(async (res, o) => { if (o.identifier === "pools") { res.status(503).json({ error: "busy" }); return false; } return true; });
    const f = chain();
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), res, f);
    rate.checkGlobalLimit.mockImplementation(async () => true);
    expect(res.statusCode).toBe(503);
    expect(calls(f, "getProgramAccounts")).toHaveLength(0);
  });

  it("reads the upstream from the server-only SOLANA_RPC_URL", async () => {
    process.env.SOLANA_RPC_URL = "http://127.0.0.1:8899";
    const f = chain();
    await mod.handlePoolIndex(makeReq({ mint: MINT }), makeRes(), f);
    expect(f.mock.calls[0][0]).toBe("http://127.0.0.1:8899");
  });

  it("accepts the catchall's own routing key and nothing else beside the one question", async () => {
    const f = chain();
    const res = makeRes();
    await mod.handlePoolIndex(makeReq({ resource: "pools", mint: MINT }), res, f);
    expect(res.statusCode).toBe(200);
    const bad = makeRes();
    await mod.handlePoolIndex(makeReq({ resource: "pools", mint: MINT, provider: "jupiter" }), bad, f);
    expect(bad.statusCode).toBe(400);
  });
});

// ── The pairing coins: SOL, USDC and the island's five ─────────────────────────────
const USDC = MINT;
const BAYLA = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const BOBO = "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump";
const SOY = "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump";
const BRAINLET = "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump";
const RIZZ = "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k";
/** In rank order, each with the token program its vaults are under. */
const COINS = [WSOL, USDC, BAYLA, BOBO, SOY, BRAINLET, RIZZ];
const COIN_PROGRAM = { [WSOL]: TOKEN, [USDC]: TOKEN, [BAYLA]: TOKEN22, [BOBO]: TOKEN, [SOY]: TOKEN, [BRAINLET]: TOKEN, [RIZZ]: TOKEN };
/** What each coin is promised of the list when every coin is scanned (pool-index.js: floor(MAX_POOLS / coins)). */
const promiseOf = (M) => Math.floor(M / COINS.length);
/** An ordinary token: not a pairing coin, so it is searched with all seven. */
const TOKEN_X = k(1, 77);
/** Some other token nobody pairs with on this site. */
const JUNK = k(1, 99);
/** token0 < token1 by BYTES, as the pool program orders every pair. */
const byteOrder = (a, b) => (Buffer.compare(Buffer.from(base58.decode(a)), Buffer.from(base58.decode(b))) < 0 ? [a, b] : [b, a]);
/** `n` pools paired with `quote`, pool i holding `amount(i)` of it. `first` chooses where their addresses sort. */
const poolsOf = (quote, n, amount, first) => Array.from({ length: n }, (_, i) => ({ address: k(i, first), quote, vault: k(i, first + 1), amount: amount(i) }));

/** A pool account's 637 bytes, as the pool program writes them: its tag, vaults, LP mint and mints. */
function poolBytes({ vaults, mints, lp = k(0, 201) }) {
  const d = Buffer.alloc(637);
  Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(d, 0);
  for (const [at, key] of [[72, vaults[0]], [104, vaults[1]], [136, lp], [168, mints[0]], [200, mints[1]]]) Buffer.from(base58.decode(key)).copy(d, at);
  return d;
}
/**
 * getProgramAccounts as the RPC answers it: the accounts every filter matches (`dataSize`,
 * `memcmp` at its offset), each as the `dataSlice` it asked for.
 */
function scanAnswer(params, accounts) {
  const { dataSlice, filters } = params[1];
  const tests = filters.map((f) => {
    if (f.dataSize !== undefined) return (d) => d.length === f.dataSize;
    const want = Buffer.from(base58.decode(f.memcmp.bytes));
    return (d) => want.equals(d.subarray(f.memcmp.offset, f.memcmp.offset + want.length));
  });
  return accounts
    .filter((a) => tests.every((t) => t(a.data)))
    .map((a) => ({ pubkey: a.pubkey, account: { data: [b64(a.data.subarray(dataSlice.offset, dataSlice.offset + dataSlice.length)), "base64"], owner: "x", lamports: 1 } }));
}

/**
 * A fake chain that knows which PAIR each pool is. `pools`: [{ address, quote, vault,
 * amount, token?, vaultOwner?, tokenVault?, tokenAmount?, tokenVaultOwner? }]: `quote` is
 * the other side's mint (a pairing coin, or not), `token` the token's side (the chain's
 * `token` unless given), `vaultOwner` the program the `quote` side's vault is under (the
 * coin's own unless given; null = no such account), and `tokenVault` the token side's
 * vault, holding `tokenAmount` under `tokenVaultOwner` (the token's mint program unless
 * given; null = no such account; no `tokenVault`: one shared key the chain does not hold).
 * Each pool is its real bytes, both mints in byte order, and a scan gets the pools its
 * filters match, as the real RPC answers. `failScan`: a mint whose scans error;
 * `failSlot`: a mint slot's offset whose scans error; `failRank`: a mint whose vault reads error.
 */
function pairChain({ token = TOKEN_X, mint = { owner: TOKEN, data: mintBytes() }, pools = [], failScan = null, failSlot = null, failRank = null } = {}) {
  const down = { ok: false, status: 500, headers: { get: () => null }, body: null, text: async () => "" };
  const other = k(0, 200);
  const vaults = new Map();
  const accounts = pools.map((p) => {
    const t = p.token ?? token;
    const [m0, m1] = byteOrder(t, p.quote);
    const tokenVault = p.tokenVault ?? other;
    vaults.set(p.vault, { mint: p.quote, owner: p.vaultOwner === null ? null : (p.vaultOwner ?? COIN_PROGRAM[p.quote]), amount: p.amount });
    if (p.tokenVault) vaults.set(p.tokenVault, { mint: t, owner: p.tokenVaultOwner === null ? null : (p.tokenVaultOwner ?? mint.owner), amount: p.tokenAmount ?? 0 });
    const vaultOf = (m) => (m === p.quote ? p.vault : tokenVault);
    return { pubkey: p.address, data: poolBytes({ vaults: [vaultOf(m0), vaultOf(m1)], mints: [m0, m1] }) };
  });
  return vi.fn(async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "getAccountInfo") return reply({ context: { slot: 1 }, value: { owner: mint.owner, lamports: 1, data: [b64(mint.data), "base64"] } });
    if (method === "getProgramAccounts") {
      const slots = params[1].filters.filter((f) => f.memcmp && (f.memcmp.offset === 168 || f.memcmp.offset === 200)).map((f) => f.memcmp);
      if (slots.some((m) => m.bytes === failScan || m.offset === failSlot)) return down;
      return reply(scanAnswer(params, accounts));
    }
    if (method === "getMultipleAccounts") {
      const asked = params[0].map((v) => vaults.get(v));
      if (failRank && asked.some((v) => v && v.mint === failRank)) return down;
      return reply({ context: { slot: 1 }, value: asked.map((v) => (v && v.owner !== null ? { owner: v.owner, lamports: 1, data: [b64(u64(v.amount)), "base64"] } : null)) });
    }
    throw new Error(`unexpected ${method}`);
  });
}
async function ask(query, f) {
  const res = makeRes();
  await mod.handlePoolIndex(makeReq(query), res, f);
  return res;
}
/** The two mint slots each scan filtered on. */
const scannedPairs = (f) => calls(f, "getProgramAccounts").map((c) => c.params[1].filters.filter((x) => x.memcmp && x.memcmp.offset !== 0).map((x) => x.memcmp));
/** The coin each scan was for: the mint in its filter that is not the token asked about. */
const scannedCoins = (f, token) => scannedPairs(f).map((pair) => pair.map((m) => m.bytes).find((b) => b !== token));
const budgetCharges = () => rate.checkGlobalLimit.mock.calls.map(([, o]) => o.identifier);
/** What each per-IP check charged the visitor, in scans. */
const visitorCharges = () => rate.checkRateLimit.mock.calls.map(([, , o]) => o.cost ?? 1);
const addresses = (list) => list.map((p) => p.address);

describe("api/pools: the pairing coins", () => {
  it("finds a token's pools with every coin: SOL's first, then USDC's, then BAYLA's (then each other island coin's), deepest first within each", async () => {
    const sol = [{ address: k(1, 10), quote: WSOL, vault: k(1, 11), amount: 5 }, { address: k(2, 10), quote: WSOL, vault: k(2, 11), amount: 9 }];
    // The USDC pools hold far bigger numbers than any SOL pool and still come second:
    // amounts of different coins are never compared.
    const usdc = [{ address: k(1, 20), quote: USDC, vault: k(1, 21), amount: 10n ** 15n }, { address: k(2, 20), quote: USDC, vault: k(2, 21), amount: 10n ** 12n }];
    const bayla = [{ address: k(1, 30), quote: BAYLA, vault: k(1, 31), amount: 3 }, { address: k(2, 30), quote: BAYLA, vault: k(2, 31), amount: 7 }];
    // A TOKEN/JUNK pool, an outside pair since 2026-12-15 (any token with any token): listed
    // after every coin's pools, its huge JUNK amount weighing nothing.
    const junk = { address: k(1, 40), quote: JUNK, vault: k(1, 41), amount: 10n ** 18n };
    const f = pairChain({ pools: [junk, ...bayla, ...usdc, ...sol] });
    const res = await ask({ mint: TOKEN_X }, f);
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toEqual([sol[1].address, sol[0].address, usdc[0].address, usdc[1].address, bayla[1].address, bayla[0].address, junk.address]);
    expect(res.body.truncated).toBe(false);
    // Two scans, the token in either mint slot (the pair has one order), each reading the vaults and the mints.
    expect(scannedPairs(f)).toEqual([[{ offset: 168, bytes: TOKEN_X }], [{ offset: 200, bytes: TOKEN_X }]]);
    for (const scan of calls(f, "getProgramAccounts")) expect(scan.params[1].dataSlice).toEqual({ offset: 72, length: 160 });
    for (const scan of calls(f, "getProgramAccounts")) {
      expect(scan.params[0]).toBe(mod.CP_SWAP_PROGRAM);
      expect(scan.params[1].filters).toContainEqual({ dataSize: 637 });
      expect(scan.params[1].filters).toContainEqual({ memcmp: { offset: 0, bytes: mod.POOL_DISCRIMINATOR_B58 } });
    }
    // A small answer is ranked by one vault read for all the coins.
    expect(calls(f, "getMultipleAccounts")).toHaveLength(1);
  });

  it("a pairing coin is searched only with the coins that outrank it: BAYLA with SOL and USDC, USDC with SOL", async () => {
    const half = Math.floor(mod.MAX_POOLS / 2);
    const baylaSol = poolsOf(WSOL, 100, (i) => 1 + i, 10);
    const baylaUsdc = poolsOf(USDC, 100, (i) => 1 + i, 20);
    const f = pairChain({ token: BAYLA, mint: { owner: TOKEN22, data: mintBytes(300) }, pools: [...baylaSol, ...baylaUsdc] });
    const res = await ask({ mint: BAYLA }, f);
    expect(res.statusCode).toBe(200);
    expect(scannedCoins(f, BAYLA).sort()).toEqual([WSOL, USDC].sort());
    // Two coins scanned, so each is promised half the list (an odd slot would be SOL's).
    expect(res.body.pools).toEqual([...addresses(baylaSol).reverse().slice(0, mod.MAX_POOLS - half), ...addresses(baylaUsdc).reverse().slice(0, half)]);
    expect(res.body.truncated).toBe(true);
    expect(budgetCharges()).toEqual(["pools-precheck", "pools", "pools"]);

    rate.checkGlobalLimit.mockClear();
    const usdcSol = poolsOf(WSOL, 2, (i) => 1 + i, 10);
    const g = pairChain({ token: USDC, pools: usdcSol });
    const own = await ask({ mint: USDC }, g);
    expect(scannedCoins(g, USDC)).toEqual([WSOL]);
    expect(own.body.pools).toEqual(addresses(usdcSol).reverse());
    expect(budgetCharges()).toEqual(["pools-precheck", "pools"]);
  });

  it("promises each coin an equal share of the list, and hands unused slots on in coin order", () => {
    const M = mod.MAX_POOLS;
    const third = Math.floor(M / 3);
    // every coin over its promise: each gets its promise (slots left by the division go to SOL)
    expect(mod.shareSlots([500, 500, 500])).toEqual([M - 2 * third, third, third]);
    // everything fits: nothing is cut
    expect(mod.shareSlots([3, 2, 1])).toEqual([3, 2, 1]);
    // one coin alone takes the whole list, as before the other coins existed
    expect(mod.shareSlots([500, 0, 0])).toEqual([M, 0, 0]);
    expect(mod.shareSlots([0, 0, 500])).toEqual([0, 0, M]);
    // unused slots go to the highest-ranked coin that still has pools, then the next
    expect(mod.shareSlots([40, 300, 5])).toEqual([40, M - 45, 5]);
    expect(mod.shareSlots([300, 300, 5])).toEqual([M - third - 5, third, 5]);
    expect(mod.shareSlots([10, 20, 300])).toEqual([10, 20, M - 30]);
    // two coins scanned (BAYLA's own search), and one (USDC's)
    expect(mod.shareSlots([100, 100])).toEqual([M - Math.floor(M / 2), Math.floor(M / 2)]);
    expect(mod.shareSlots([10, 100])).toEqual([10, M - 10]);
    expect(mod.shareSlots([M + 1])).toEqual([M]);
  });

  it("for any pool counts: never over the cap, never more than a coin has, never under a coin's promise, and full whenever there are enough pools", () => {
    const M = mod.MAX_POOLS;
    const counts = [0, 1, 31, 32, 33, 47, 48, 49, 95, 96, 97, 500];
    const combos = (n) => (n === 0 ? [[]] : combos(n - 1).flatMap((rest) => counts.map((c) => [...rest, c])));
    for (const coins of [1, 2, 3]) {
      const promise = Math.floor(M / coins);
      for (const totals of combos(coins)) {
        const given = mod.shareSlots(totals);
        const listed = given.reduce((a, b) => a + b, 0);
        const label = JSON.stringify(totals);
        expect(listed, label).toBe(Math.min(M, totals.reduce((a, b) => a + b, 0)));
        given.forEach((g, i) => {
          expect(g, label).toBeLessThanOrEqual(totals[i]);
          expect(g, label).toBeGreaterThanOrEqual(Math.min(totals[i], promise));
        });
      }
    }
  });

  // The flood, one way: junk paired with a LOWER coin, holding "more" in raw numbers.
  it("hundreds of junk USDC pools leave every real SOL pool that fits SOL's promise in the list", async () => {
    const promise = promiseOf(mod.MAX_POOLS);
    const real = poolsOf(WSOL, promise, (i) => 1_000 + i, 250);
    const junk = poolsOf(USDC, 300, (i) => 10n ** 15n + BigInt(i), 1);
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...junk, ...real] }));
    expect(res.body.pools).toHaveLength(mod.MAX_POOLS);
    expect(res.body.pools.slice(0, promise)).toEqual(addresses(real).reverse());
    // The junk gets what is left, the island coins' unused shares included: its own deepest, in order.
    expect(res.body.pools.slice(promise)).toEqual(addresses(junk).reverse().slice(0, mod.MAX_POOLS - promise));
    expect(res.body.truncated).toBe(true);
  });

  // The flood, the other way: junk paired with the TOP coin must not take the whole list.
  it("hundreds of junk SOL pools leave a real USDC pool and a real BAYLA pool in the list", async () => {
    const junk = poolsOf(WSOL, 300, (i) => 10n ** 15n + BigInt(i), 1);
    const [usdc] = poolsOf(USDC, 1, () => 5, 250);
    const [bayla] = poolsOf(BAYLA, 1, () => 5, 252);
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...junk, usdc, bayla] }));
    expect(res.body.pools).toHaveLength(mod.MAX_POOLS);
    expect(res.body.pools.slice(-2)).toEqual([usdc.address, bayla.address]);
    expect(res.body.pools.slice(0, -2)).toEqual(addresses(junk).reverse().slice(0, mod.MAX_POOLS - 2));
    expect(res.body.truncated).toBe(true);
  });

  it("when every coin is flooded, each coin's deepest pool still leads its own share", async () => {
    const M = mod.MAX_POOLS;
    const promise = promiseOf(M);
    const flood = COINS.flatMap((coin, c) => poolsOf(coin, 300, (i) => 1 + i, 1 + 2 * c));
    const real = COINS.map((coin, c) => ({ address: k(c, 250), quote: coin, vault: k(c, 251), amount: 10n ** 12n }));
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...flood, ...real] }));
    expect(res.body.pools).toHaveLength(M);
    // SOL's share starts the list (with the slots the division left over), the last coin's
    // ends it, and each other coin's sits in rank order between, each exactly its promise.
    const starts = COINS.map((_, c) => (c === 0 ? 0 : M - (COINS.length - c) * promise));
    expect(starts.map((at) => res.body.pools[at])).toEqual(addresses(real));
    expect(res.body.truncated).toBe(true);
  });

  it("slots one coin does not use go to the coin above it first", async () => {
    const M = mod.MAX_POOLS;
    // SOL has eight pools more than its promise, USDC is flooded, BAYLA has five, the other island coins none.
    const sol = poolsOf(WSOL, promiseOf(M) + 8, (i) => 1 + i, 10);
    const usdc = poolsOf(USDC, 300, (i) => 1 + i, 20);
    const bayla = poolsOf(BAYLA, 5, (i) => 1 + i, 30);
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...bayla, ...usdc, ...sol] }));
    // Every SOL pool is listed: SOL is first in line for the slots BAYLA left. USDC gets the rest.
    expect(res.body.pools).toEqual([...addresses(sol).reverse(), ...addresses(usdc).reverse().slice(0, M - sol.length - bayla.length), ...addresses(bayla).reverse()]);
    expect(res.body.truncated).toBe(true);
  });

  it("a token with SOL pools only is answered as it always was: every pool by SOL depth, cut at the cap", async () => {
    const junk = poolsOf(WSOL, 100, (i) => 1_000 + i, 1);
    const real = { address: k(0, 250), quote: WSOL, vault: k(0, 251), amount: 10n ** 12n };
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...junk, real] }));
    expect(res.body.pools).toEqual([real.address, ...addresses(junk).reverse().slice(0, mod.MAX_POOLS - 1)]);
    expect(res.body.truncated).toBe(true);

    // Exactly the cap: all of them, and nothing was cut.
    mod.__resetPoolIndexCache();
    const fits = await ask({ mint: TOKEN_X }, pairChain({ pools: junk.slice(0, mod.MAX_POOLS) }));
    expect(fits.body.pools).toEqual(addresses(junk.slice(0, mod.MAX_POOLS)).reverse());
    expect(fits.body.truncated).toBe(false);
  });

  it("says truncated exactly when a coin had more pools than it was given", async () => {
    const M = mod.MAX_POOLS;
    const share = promiseOf(M);
    const n = COINS.length;
    /** Pool counts per coin in rank order: `at` sets one coin's, the rest hold `rest`. */
    const counts = (rest, at = {}) => COINS.map((_, c) => at[c] ?? rest);
    const cases = [
      // [pools per coin, SOL first] → addresses listed, truncated
      [counts(2), 2 * n, false],
      [counts(share), n * share, false],
      // Every coin at its promise and SOL one over what the division left it: one too many.
      [counts(share, { 0: M - (n - 1) * share + 1 }), M, true],
      [counts(0, { 1: M }), M, false],
      [counts(0, { 1: M + 1 }), M, true],
      [counts(0, { [n - 1]: M + 1 }), M, true],
      [counts(1, { [n - 1]: M }), M, true],
      [counts(0), 0, false],
    ];
    for (const [counts, listed, truncated] of cases) {
      mod.__resetPoolIndexCache();
      const pools = COINS.flatMap((coin, c) => poolsOf(coin, counts[c], (i) => 1 + i, 10 + 10 * c));
      const res = await ask({ mint: TOKEN_X }, pairChain({ pools }));
      expect(res.statusCode, JSON.stringify(counts)).toBe(200);
      expect(res.body.pools, JSON.stringify(counts)).toHaveLength(listed);
      expect(res.body.truncated, JSON.stringify(counts)).toBe(truncated);
    }
  });

  it("ranks a BAYLA pool by its Token-2022 vault, and a vault under the wrong token program last", async () => {
    const deep = { address: k(1, 30), quote: BAYLA, vault: k(1, 31), amount: 9 };
    const shallow = { address: k(2, 30), quote: BAYLA, vault: k(2, 31), amount: 5 };
    // A real, empty vault: a zero that was read still outranks a vault that does not
    // count, although its address sorts after theirs.
    const empty = { address: k(9, 30), quote: BAYLA, vault: k(9, 31), amount: 0 };
    // Holds the biggest number of all, but under the classic token program: not a BAYLA vault.
    const wrong = { address: k(4, 30), quote: BAYLA, vault: k(4, 31), amount: 10n ** 15n, vaultOwner: TOKEN };
    const missing = { address: k(5, 30), quote: BAYLA, vault: k(5, 31), amount: 0, vaultOwner: null };
    // And the other way round: a USDC vault must be under the classic program.
    const usdcReal = { address: k(1, 20), quote: USDC, vault: k(1, 21), amount: 1 };
    const usdcWrong = { address: k(2, 20), quote: USDC, vault: k(2, 21), amount: 10n ** 15n, vaultOwner: TOKEN22 };
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [missing, wrong, empty, shallow, deep, usdcWrong, usdcReal] }));
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toEqual([usdcReal.address, usdcWrong.address, deep.address, shallow.address, empty.address, ...[wrong.address, missing.address].sort()]);
  });

  it("either scan or one coin's ranking failing is a 502, never the other coins' pools as if they were all", async () => {
    // 150 SOL pools, so ranking takes two vault reads and only ONE of them fails.
    const pools = [...poolsOf(WSOL, 150, (i) => 1 + i, 10), ...poolsOf(USDC, 1, () => 1, 20), ...poolsOf(BAYLA, 1, () => 1, 30)];
    // An ordinary token's two scans (one per mint slot), then each coin's vault read.
    for (const fail of [{ failSlot: 168 }, { failSlot: 200 }, ...[USDC, BAYLA, WSOL].map((coin) => ({ failRank: coin }))]) {
      mod.__resetPoolIndexCache();
      const res = await ask({ mint: TOKEN_X }, pairChain({ pools, ...fail }));
      expect(res.statusCode, JSON.stringify(fail)).toBe(502);
      expect(res.body.pools, JSON.stringify(fail)).toBeUndefined();
      // The failure was not remembered: the next question reads the chain again.
      const again = await ask({ mint: TOKEN_X }, pairChain({ pools: pools.slice(-2) }));
      expect(again.statusCode).toBe(200);
      expect(again.body.pools).toEqual(addresses(pools.slice(-2)));
    }
    // A pairing coin is still one scan per coin above it: one of them failing is a 502 too.
    mod.__resetPoolIndexCache();
    const coin = await ask({ mint: BAYLA }, pairChain({ token: BAYLA, mint: { owner: TOKEN22, data: mintBytes(300) }, pools: poolsOf(WSOL, 1, () => 1, 10), failScan: USDC }));
    expect(coin.statusCode).toBe(502);
    expect(coin.body.pools).toBeUndefined();
  });

  it("more pools than it can rank with ONE coin is a 502; the limit is per coin, not on the sum", async () => {
    const over = poolsOf(USDC, mod.MAX_SCANNED + 1, () => 1, 1);
    const f = pairChain({ pools: [...over, ...poolsOf(WSOL, 1, () => 1, 10)] });
    const res = await ask({ mint: TOKEN_X }, f);
    expect(res.statusCode).toBe(502);
    expect(res.body.pools).toBeUndefined();
    expect(calls(f, "getMultipleAccounts")).toHaveLength(0);

    // Two coins under the limit whose sum is over it: still answered.
    mod.__resetPoolIndexCache();
    const each = mod.MAX_SCANNED / 2 + 1;
    const ok = await ask({ mint: TOKEN_X }, pairChain({ pools: [...poolsOf(WSOL, each, () => 1, 1), ...poolsOf(USDC, each, () => 1, 3)] }));
    expect(ok.statusCode).toBe(200);
    expect(ok.body.pools).toHaveLength(mod.MAX_POOLS);
    expect(ok.body.truncated).toBe(true);
  }, 60_000);

  it("charges the scan budget once per scan, all of it before the first scan, and the visitor every scan at once", async () => {
    const pools = COINS.flatMap((coin, c) => poolsOf(coin, 1, () => 1, 10 + 10 * c));
    const f = pairChain({ pools });
    const res = await ask({ mint: TOKEN_X }, f);
    expect(res.statusCode).toBe(200);
    // An ordinary token is two scans (its mint in either slot), whatever it is paired with.
    expect(budgetCharges()).toEqual(["pools-precheck", "pools", "pools"]);
    expect(rate.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(visitorCharges()).toEqual([2]);

    // A repeat question is a cache hit: no upstream call and no charge, however many coins.
    const n = f.mock.calls.length;
    const again = await ask({ mint: TOKEN_X }, f);
    expect(again.body.pools).toEqual(res.body.pools);
    expect(f.mock.calls.length).toBe(n);
    expect(budgetCharges()).toHaveLength(3);
    expect(rate.checkRateLimit).toHaveBeenCalledTimes(1);

    // An LP-mint lookup is one scan: one charge, to the budget and to the visitor.
    rate.checkGlobalLimit.mockClear();
    rate.checkRateLimit.mockClear();
    await ask({ lpMint: LP }, chain({ lpPools: [k(5)] }));
    expect(budgetCharges()).toEqual(["pools-precheck", "pools"]);
    expect(visitorCharges()).toEqual([1]);

    // A pairing coin is searched with fewer coins, and charged only those scans: BAYLA with SOL and USDC.
    rate.checkRateLimit.mockClear();
    await ask({ mint: BAYLA }, pairChain({ token: BAYLA }));
    expect(visitorCharges()).toEqual([2]);

    // The budget runs out on the SECOND scan's charge: no scan at all is sent.
    mod.__resetPoolIndexCache();
    let charged = 0;
    rate.checkGlobalLimit.mockImplementation(async (r, o) => {
      if (o.identifier === "pools" && ++charged === 2) { r.status(503).json({ error: "busy" }); return false; }
      return true;
    });
    const g = pairChain({ pools });
    let shed;
    try {
      shed = await ask({ mint: TOKEN_X }, g);
    } finally {
      rate.checkGlobalLimit.mockImplementation(async () => true);
    }
    expect(shed.statusCode).toBe(503);
    expect(calls(g, "getProgramAccounts")).toHaveLength(0);
  });

  // A ?mint= miss is seven scans, but the limit per address counted requests: 30 a minute let one
  // address send 210 scans, so two or three addresses asking about random real tokens spent the
  // site's whole budget of 600 and every other visitor got "busy".
  it("counts each address's limit in scans: a fifth of the site's scan budget, so it takes at least five addresses to spend it", async () => {
    const actual = await vi.importActual("../_lib/ratelimit.js");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    rate.checkRateLimit.mockImplementation(actual.checkRateLimit);
    rate.checkGlobalLimit.mockImplementation(actual.checkGlobalLimit);
    const from = (ip, mint) => {
      const res = makeRes();
      return mod.handlePoolIndex({ method: "GET", query: { mint }, headers: { "x-real-ip": ip } }, res, pairChain({ token: mint })).then(() => res.statusCode);
    };
    try {
      const statuses = [];
      for (let i = 0; i < 61; i++) statuses.push(await from("203.0.113.7", k(i, 30)));
      // 60 ordinary tokens are 120 scans of the 120 (two each); the 61st would be 122.
      expect(statuses).toEqual([...Array(60).fill(200), 429]);
      // Another address has its own 120, and the site's budget is far from spent.
      expect(await from("198.51.100.9", k(99, 30))).toBe(200);
    } finally {
      rate.checkRateLimit.mockImplementation(async () => true);
      rate.checkGlobalLimit.mockImplementation(async () => true);
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("answers in the shape it always had, so a browser on older code keeps working", async () => {
    const pools = COINS.flatMap((coin, c) => poolsOf(coin, 1, () => 1, 10 + 10 * c));
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools }));
    expect(Object.keys(res.body).sort()).toEqual(["mint", "pools", "program", "readAt", "truncated"]);
    expect(res.body).toMatchObject({ mint: TOKEN_X, program: mod.CP_SWAP_PROGRAM, pools: addresses(pools), truncated: false });
    expect(res.body.pools.every((p) => typeof p === "string")).toBe(true);
    const lp = await ask({ lpMint: LP }, chain({ lpPools: [k(5)] }));
    expect(Object.keys(lp.body).sort()).toEqual(["lpMint", "pools", "program", "readAt", "truncated"]);
  });
});

// ── Any two tokens (owner, 2026-12-15): a token's pools with tokens that are no pairing coin ──
/** A pool of the chain's token with `other`, no pairing coin: it ranks by `tokenAmount`, the token's own side. */
const outsidePool = (other, i, first, tokenAmount, more = {}) => ({ address: k(i, first), quote: other, vault: k(i, first + 1), amount: 1, tokenVault: k(i, first + 2), tokenAmount, ...more });
/** Some other token that is no pairing coin either. */
const MEME = k(2, 99);

describe("api/pools: any two tokens, the outside pairs", () => {
  it("finds a token's pools with ANY other token, after every coin's, ranked by how much of the token each holds, never by the other side or by address", async () => {
    const sol = { address: k(1, 10), quote: WSOL, vault: k(1, 11), amount: 5 };
    // The other side's amount weighs nothing: JUNK is free to mint.
    const thin = outsidePool(JUNK, 1, 40, 50, { amount: 10n ** 18n });
    const deep = outsidePool(JUNK, 2, 40, 500);
    const meme = outsidePool(MEME, 3, 40, 100);
    // Its address sorts first and it holds the least of the token: it ranks last of those read.
    const ground = outsidePool(JUNK, 0, 1, 1, { amount: 10n ** 18n });
    // The token's vault under the wrong token program, or no account at all: last.
    const wrong = outsidePool(MEME, 4, 40, 10n ** 15n, { tokenVaultOwner: TOKEN22 });
    const missing = outsidePool(JUNK, 5, 40, 0, { tokenVaultOwner: null });
    const f = pairChain({ pools: [missing, wrong, ground, meme, deep, thin, sol] });
    const res = await ask({ mint: TOKEN_X }, f);
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toEqual([sol.address, deep.address, meme.address, thin.address, ground.address, ...[wrong.address, missing.address].sort()]);
    expect(res.body.truncated).toBe(false);
    // Ranked by the token's own vault in each pool, never the other side's.
    const asked = calls(f, "getMultipleAccounts").flatMap((c) => c.params[0]);
    for (const p of [thin, deep, meme, ground, wrong, missing]) {
      expect(asked).toContain(p.tokenVault);
      expect(asked).not.toContain(p.vault);
    }
  });

  it("ranks a Token-2022 token's outside pairs by its vault under Token-2022, the program its mint check read", async () => {
    const right = outsidePool(JUNK, 1, 40, 5);
    const wrong = outsidePool(JUNK, 2, 40, 10n ** 15n, { tokenVaultOwner: TOKEN });
    const res = await ask({ mint: TOKEN_X }, pairChain({ mint: { owner: TOKEN22, data: mintBytes(300) }, pools: [wrong, right] }));
    expect(res.body.pools).toEqual([right.address, wrong.address]);
  });

  it("the outside pairs are ONE group with one promise: a SOL flood leaves them theirs, and their flood leaves every coin's pools theirs", async () => {
    const M = mod.MAX_POOLS;
    // Seven coins and the outside pairs: eight groups, each promised floor(M / 8).
    const promise = Math.floor(M / (COINS.length + 1));
    const solFlood = poolsOf(WSOL, 300, (i) => 1 + i, 1);
    const [usdc] = poolsOf(USDC, 1, () => 5, 250);
    // Each holds far more of the token than any SOL pool holds SOL: never compared.
    const outsideFlood = Array.from({ length: 300 }, (_, i) => outsidePool(i % 2 ? JUNK : MEME, i, 60, 10n ** 15n + BigInt(i)));
    const res = await ask({ mint: TOKEN_X }, pairChain({ pools: [...outsideFlood, usdc, ...solFlood] }));
    expect(res.statusCode).toBe(200);
    // SOL takes every slot the empty coins left; USDC's one pool and the outside pairs' promise stay.
    expect(res.body.pools).toEqual([...addresses(solFlood).reverse().slice(0, M - 1 - promise), usdc.address, ...addresses(outsideFlood).reverse().slice(0, promise)]);
    expect(res.body.truncated).toBe(true);

    // The other way round: real SOL pools within SOL's promise all stay, the outside flood gets the rest.
    mod.__resetPoolIndexCache();
    const real = poolsOf(WSOL, promise, (i) => 1_000 + i, 250);
    const other = await ask({ mint: TOKEN_X }, pairChain({ pools: [...outsideFlood, ...real] }));
    expect(other.body.pools).toEqual([...addresses(real).reverse(), ...addresses(outsideFlood).reverse().slice(0, M - promise)]);
    expect(other.body.truncated).toBe(true);
  });

  it("refuses a scan answer carrying a pool that does not hold the token in the slot asked: a 502, never a list", async () => {
    // An upstream that ignores the filter and answers with a JUNK/MEME pool.
    const [m0, m1] = byteOrder(JUNK, MEME);
    const data = poolBytes({ vaults: [k(1, 41), k(1, 42)], mints: [m0, m1] });
    const f = vi.fn(async (_url, init) => {
      const { method, params } = JSON.parse(init.body);
      if (method === "getAccountInfo") return reply({ context: { slot: 1 }, value: { owner: TOKEN, lamports: 1, data: [b64(mintBytes()), "base64"] } });
      if (method === "getProgramAccounts") return reply([{ pubkey: k(1, 40), account: { data: [b64(data.subarray(params[1].dataSlice.offset, params[1].dataSlice.offset + params[1].dataSlice.length)), "base64"], owner: "x", lamports: 1 } }]);
      if (method === "getMultipleAccounts") return reply({ context: { slot: 1 }, value: params[0].map(() => null) });
      throw new Error(`unexpected ${method}`);
    });
    const res = await ask({ mint: TOKEN_X }, f);
    expect(res.statusCode).toBe(502);
    expect(res.body.pools).toBeUndefined();
  });
});

/**
 * A fake chain for `?all=1`: `pools`: [{ address, mints: [a, b], vaults: [va, vb], amounts:
 * [na, nb] }], put in byte order here as the pool program stores them, each its real bytes;
 * a scan gets the pools its filters match, as the real RPC answers. `failScan`: true for
 * every scan to error, or a mint whose scans error; `failRank`: a coin whose vault reads error.
 */
function allChain({ pools = [], failScan = null, failRank = null } = {}) {
  const down = { ok: false, status: 500, headers: { get: () => null }, body: null, text: async () => "" };
  const stored = pools.map((p) => {
    const flip = byteOrder(p.mints[0], p.mints[1])[0] !== p.mints[0];
    const o = (arr) => (flip ? [arr[1], arr[0]] : arr);
    return { address: p.address, mints: o(p.mints), vaults: o(p.vaults), amounts: o(p.amounts) };
  });
  const byVault = new Map(stored.flatMap((p) => p.vaults.map((v, i) => [v, { mint: p.mints[i], amount: p.amounts[i] }])));
  const accounts = stored.map((p) => ({ pubkey: p.address, data: poolBytes({ vaults: p.vaults, mints: p.mints }) }));
  return vi.fn(async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === "getProgramAccounts") {
      const m = params[1].filters.filter((f) => f.memcmp && f.memcmp.offset !== 0).map((f) => f.memcmp);
      if (failScan === true || m.some((x) => x.bytes === failScan)) return down;
      return reply(scanAnswer(params, accounts));
    }
    if (method === "getMultipleAccounts") {
      const asked = params[0].map((v) => byVault.get(v));
      if (failRank && asked.some((a) => a && a.mint === failRank)) return down;
      return reply({ context: { slot: 1 }, value: asked.map((a) => (a ? { owner: COIN_PROGRAM[a.mint] ?? TOKEN, lamports: 1, data: [b64(u64(a.amount)), "base64"] } : null)) });
    }
    throw new Error(`unexpected ${method}`);
  });
}
/** A pool of `token` with `coin`, holding `amount` of the coin. `first` chooses where its keys sort. */
const pairPool = (token, coin, amount, i, first) => ({ address: k(i, first), mints: [token, coin], vaults: [k(i, first + 1), k(i, first + 2)], amounts: [1, amount] });

describe("api/pools?all=1: every pool, before a token is picked", () => {
  it("lists every pool paired with a coin, SOL's first, then USDC's, then BAYLA's (then each other island coin's), deepest first in each, each pool once", async () => {
    const solShallow = pairPool(TOKEN_X, WSOL, 5, 1, 10);
    const solDeep = pairPool(JUNK, WSOL, 9, 2, 10);
    // BAYLA/SOL is a SOL pool (BAYLA is its token), and USDC/SOL is too: listed once, under SOL.
    const baylaSol = pairPool(BAYLA, WSOL, 7, 3, 10);
    const usdcSol = pairPool(USDC, WSOL, 1, 4, 10);
    const usdc = pairPool(TOKEN_X, USDC, 10n ** 15n, 1, 20);
    const baylaUsdc = pairPool(BAYLA, USDC, 3, 2, 20);
    const bayla = pairPool(TOKEN_X, BAYLA, 4, 1, 30);
    // TOKEN/JUNK: no coin on either side, an outside pair since 2026-12-15: listed after every coin's pools.
    const junk = { address: k(1, 40), mints: [TOKEN_X, JUNK], vaults: [k(1, 41), k(1, 42)], amounts: [10n ** 18n, 10n ** 18n] };
    const f = allChain({ pools: [junk, bayla, baylaUsdc, usdc, usdcSol, baylaSol, solShallow, solDeep] });
    const res = await ask({ all: "1" }, f);
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toEqual([solDeep, baylaSol, solShallow, usdcSol, usdc, baylaUsdc, bayla, junk].map((p) => p.address));
    expect(res.body.truncated).toBe(false);
    // ONE scan, every pool account, no token filter, reading the vaults and the mints.
    const scans = calls(f, "getProgramAccounts");
    expect(scans).toHaveLength(1);
    for (const s of scans) {
      expect(s.params[0]).toBe(mod.CP_SWAP_PROGRAM);
      expect(s.params[1].filters).toEqual([{ dataSize: 637 }, { memcmp: { offset: 0, bytes: mod.POOL_DISCRIMINATOR_B58 } }]);
      expect(s.params[1].dataSlice).toEqual({ offset: 72, length: 160 });
    }
    // No mint check: there is no key to check.
    expect(calls(f, "getAccountInfo")).toHaveLength(0);
  });

  it("ranks each pool by ITS coin's vault, on whichever side the coin sits", async () => {
    // Same coin, opposite slots: the vault read must be the coin's, not the token's.
    const lowSide = pairPool(k(1, 1), WSOL, 100, 1, 50);
    const highSide = pairPool(k(1, 250), WSOL, 200, 2, 50);
    const res = await ask({ all: "1" }, allChain({ pools: [lowSide, highSide] }));
    expect(res.body.pools).toEqual([highSide.address, lowSide.address]);
    const flipped = await (async () => {
      mod.__resetPoolIndexCache();
      return ask({ all: "1" }, allChain({ pools: [{ ...lowSide, amounts: [1, 300] }, highSide] }));
    })();
    expect(flipped.body.pools).toEqual([lowSide.address, highSide.address]);
  });

  it("shares the list between the coins: hundreds of junk SOL pools leave the USDC and BAYLA pools in it, and say truncated", async () => {
    const flood = Array.from({ length: 200 }, (_, i) => pairPool(k(i, 60), WSOL, 1 + i, i, 70));
    const usdc = pairPool(TOKEN_X, USDC, 1, 1, 20);
    const bayla = pairPool(TOKEN_X, BAYLA, 1, 1, 30);
    const res = await ask({ all: "1" }, allChain({ pools: [...flood, usdc, bayla] }));
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toHaveLength(mod.MAX_POOLS);
    expect(res.body.pools.slice(-2)).toEqual([usdc.address, bayla.address]);
    expect(res.body.pools[0]).toBe(flood[199].address);
    expect(res.body.truncated).toBe(true);
  });

  it("any scan or vault read failing is a 502, never a short list, and is not remembered", async () => {
    // One pool per coin, so a failing vault read for ANY coin is a read this answer needs.
    const pools = COINS.map((coin, c) => pairPool(TOKEN_X, coin, 1, 1, 10 + 10 * c));
    // The one scan, then each coin's vault read.
    for (const fail of [{ failScan: true }, ...COINS.map((coin) => ({ failRank: coin }))]) {
      mod.__resetPoolIndexCache();
      const res = await ask({ all: "1" }, allChain({ pools, ...fail }));
      expect(res.statusCode, JSON.stringify(fail)).toBe(502);
      expect(res.body.pools).toBeUndefined();
      const again = await ask({ all: "1" }, allChain({ pools }));
      expect(again.statusCode).toBe(200);
      expect(again.body.pools).toEqual(pools.map((p) => p.address));
    }
  });

  it("is cached for everyone, charges the scan budget once per scan before any scan, and the visitor every scan at once", async () => {
    const f = allChain({ pools: [pairPool(TOKEN_X, WSOL, 1, 1, 10)] });
    const res = await ask({ all: "1" }, f);
    // One scan, charged once.
    expect(budgetCharges()).toEqual(["pools"]);
    expect(rate.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(visitorCharges()).toEqual([1]);
    const n = f.mock.calls.length;
    const again = await ask({ all: "1" }, f);
    expect(again.body).toEqual(res.body);
    expect(f.mock.calls.length).toBe(n);
    expect(rate.checkRateLimit).toHaveBeenCalledTimes(1);

    mod.__resetPoolIndexCache();
    rate.checkGlobalLimit.mockImplementationOnce(async (r) => { r.status(503).json({ error: "busy" }); return false; });
    const g = allChain({ pools: [pairPool(TOKEN_X, WSOL, 1, 1, 10)] });
    const shed = await ask({ all: "1" }, g);
    expect(shed.statusCode).toBe(503);
    expect(calls(g, "getProgramAccounts")).toHaveLength(0);
  });

  it("answers { all, program, pools, truncated, readAt } and takes only all=1, alone", async () => {
    const res = await ask({ all: "1" }, allChain({ pools: [pairPool(TOKEN_X, WSOL, 1, 1, 10)] }));
    expect(Object.keys(res.body).sort()).toEqual(["all", "pools", "program", "readAt", "truncated"]);
    expect(res.body).toMatchObject({ all: true, program: mod.CP_SWAP_PROGRAM, truncated: false });
    for (const q of [{ all: "2" }, { all: "" }, { all: "1", mint: TOKEN_X }, { all: ["1", "1"] }]) {
      const f = allChain();
      const bad = await ask(q, f);
      expect(bad.statusCode, JSON.stringify(q)).toBe(400);
      expect(f).not.toHaveBeenCalled();
    }
  });
});

describe("api/pools?all=1: the outside pairs", () => {
  /** A pool of two tokens that are no pairing coin. */
  const outside = (i, first, amounts = [1, 1]) => ({ address: k(i, first), mints: [k(i, 80), k(i, 81)], vaults: [k(i, 82), k(i, 83)], amounts });

  it("lists pools of two tokens that are no pairing coin after every coin's pools, by address, and never reads their vaults", async () => {
    const sol = pairPool(TOKEN_X, WSOL, 5, 1, 10);
    const usdc = pairPool(TOKEN_X, USDC, 5, 1, 20);
    // Their amounts are of different tokens and say nothing: address order only.
    const big = outside(3, 45, [10n ** 18n, 10n ** 18n]);
    const small = outside(1, 45);
    const mid = outside(2, 45, [500, 7]);
    const f = allChain({ pools: [big, small, mid, usdc, sol] });
    const res = await ask({ all: "1" }, f);
    expect(res.statusCode).toBe(200);
    expect(res.body.pools).toEqual([sol.address, usdc.address, ...[small, mid, big].map((p) => p.address).sort()]);
    expect(res.body.truncated).toBe(false);
    const asked = calls(f, "getMultipleAccounts").flatMap((c) => c.params[0]);
    for (const p of [big, small, mid]) for (const v of p.vaults) expect(asked).not.toContain(v);
  });

  it("a flood of outside pairs never pushes out a coin's pool, and a SOL flood leaves the outside pairs their promise", async () => {
    const M = mod.MAX_POOLS;
    const flood = Array.from({ length: 300 }, (_, i) => outside(i, 1));
    const sol = pairPool(TOKEN_X, WSOL, 5, 1, 250);
    const bayla = pairPool(TOKEN_X, BAYLA, 5, 1, 252);
    const res = await ask({ all: "1" }, allChain({ pools: [...flood, sol, bayla] }));
    expect(res.body.pools).toEqual([sol.address, bayla.address, ...addresses(flood).sort().slice(0, M - 2)]);
    expect(res.body.truncated).toBe(true);

    mod.__resetPoolIndexCache();
    const solFlood = Array.from({ length: 300 }, (_, i) => pairPool(k(i, 60), WSOL, 1 + i, i, 70));
    const few = [outside(1, 45), outside(2, 45), outside(3, 45)];
    const other = await ask({ all: "1" }, allChain({ pools: [...solFlood, ...few] }));
    expect(other.body.pools).toEqual([...addresses(solFlood).reverse().slice(0, M - few.length), ...addresses(few).sort()]);
    expect(other.body.truncated).toBe(true);
  });
});

describe("routing: /api/pools costs no function of its own", () => {
  it("is rewritten to the catchall, above the SPA fallback", () => {
    const rewrites = JSON.parse(readFileSync(join(API_DIR, "..", "vercel.json"), "utf8")).rewrites;
    const at = rewrites.findIndex((r) => r.source === "/api/pools");
    expect(rewrites[at]?.destination).toBe("/api/aggregator?resource=pools");
    expect(at).toBeLessThan(rewrites.findIndex((r) => r.source === "/((?!api/).*)"));
  });

  it("dispatches ?resource=pools behind a lazy import, ABOVE const provider", () => {
    const src = readFileSync(join(API_DIR, "aggregator.js"), "utf8");
    const branch = src.indexOf('req.query.resource === "pools"');
    expect(branch).toBeGreaterThan(-1);
    expect(branch).toBeLessThan(src.indexOf("const provider = req.query.provider"));
    expect(src).toContain('await import("./_lib/pool-index.js")');
  });
});
