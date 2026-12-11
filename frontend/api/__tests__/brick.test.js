// @vitest-environment node
// The brick's read, `/brick/<pool>-<wallet>.json` (the island's answer forty-two).
//
// The island draws a brick and an add from this answer alone, so the tests that matter are the
// ways it ships wrong: swallowed by the SPA fallback (200 HTML, which the island reads as a failed
// floor), a figure that drifts from what the page says for the same pool, a day guessed where the
// page says none, and a failed read answered as anything but a 503.

import { describe, it, expect, vi, afterEach } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("../_lib/ratelimit.js", () => ({
  checkRateLimit: vi.fn(async () => true),
  checkGlobalLimit: vi.fn(async () => true),
}));

import { checkGlobalLimit, checkRateLimit } from "../_lib/ratelimit.js";
import { CP_SWAP_PROGRAM, QUOTE_COINS as SERVER_QUOTES } from "../_lib/pool-index.js";
import {
  CLOCK_SYSVAR,
  CP_CONFIG,
  CP_POOL,
  FEE_DENOMINATOR,
  HISTORY_PAGE,
  HISTORY_PAGES,
  IX,
  LOCKED_LP,
  READ_BUDGET_MS,
  TRADES_FRESH_S,
  TRY_MS,
  classifyEntry,
  floorCoin,
  floorKeepsPct,
  handleBrick,
  historyPages,
  isqrt,
  litSince,
  parseTx,
  readFloor,
  resolveBrick,
} from "../_lib/brick.js";
import {
  ACCOUNT_AMM_CONFIG,
  ACCOUNT_POOL_STATE,
  AMM_CONFIG_LEN,
  AMM_CONFIG_OFFSETS,
  IX_CREATE_LP_METADATA,
  IX_DEPOSIT,
  IX_INITIALIZE,
  IX_WITHDRAW,
  POOL_STATE_LEN,
  POOL_STATE_OFFSETS,
  REGISTERED_PROGRAM_ID,
  deriveLpMint,
} from "../../src/lib/solana/cpswap/program";
import { FEE_RATE_DENOMINATOR } from "../../src/lib/solana/cpswap/math";
import { feeSplit } from "../../src/lib/solana/cpswap/venue";
import { LOCKED_LP as SITE_LOCKED_LP, isqrt as siteIsqrt } from "../../src/lib/solana/lp/liquidityMath";
import { QUOTE_COINS, USDC_QUOTE, readPair } from "../../src/lib/solana/lp/quotes";
import { CLOCK_SYSVAR as SITE_CLOCK } from "../../src/lib/solana/lp/poolFinder";
import { classifyLedgerTx } from "../../src/lib/solana/lp/ledger";
import { poolDays } from "../../src/lib/solana/lp/poolDays";
import { HISTORY_PAGE as SITE_PAGE, HISTORY_PAGES_MAX as SITE_PAGES, parseTx as siteParseTx } from "../../src/lib/solana/lp/txHistory";
import { PROGRAM, buildPool, clockAccount, configBytes, key, tokenAccountBytes, txJson, viewOf } from "../../src/lib/solana/lp/testkit.fixture";

const FE = process.cwd();
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const DAY = 86_400;
const NOW = 1_796_431_000;

function mockRes() {
  return {
    statusCode: 0,
    body: undefined,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    removeHeader(k) {
      delete this.headers[k];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    end() {
      return this;
    },
  };
}
const req = (query, method = "GET") => ({ method, headers: {}, query });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the routing contract: the SPA fallback would otherwise eat this route", () => {
  const vercel = JSON.parse(readFileSync(join(FE, "vercel.json"), "utf8"));
  const toRegex = (source) =>
    new RegExp(
      "^" +
        source
          .split(/(:[A-Za-z_]+\*?)/)
          .map((part) => (/^:[A-Za-z_]+\*$/.test(part) ? "(.*)" : /^:[A-Za-z_]+$/.test(part) ? "([^/]+?)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
          .join("") +
        "$",
    );
  it("a brick's link reaches the function before the SPA fallback, with its id", () => {
    const url = "/brick/ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4-GFzq6HQWHi2hQFyyHqdTJSD7BE55R7LBY2Ldz6LmUQwZ.json";
    const idx = vercel.rewrites.findIndex((r) => !r.source.startsWith("/((?!") && toRegex(r.source).test(url));
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(vercel.rewrites.findIndex((r) => r.destination === "/index.html"));
    expect(vercel.rewrites[idx]).toEqual({ source: "/brick/:id.json", destination: "/api/aggregator?resource=brick&id=:id" });
  });

  it("is not in middleware's matcher, and its branch sits above `const provider` in the catchall", () => {
    expect(readFileSync(join(FE, "middleware.js"), "utf8")).not.toContain("/brick");
    const src = readFileSync(join(FE, "api", "aggregator.js"), "utf8");
    const branch = src.indexOf('req.query.resource === "brick"');
    expect(branch).toBeGreaterThan(-1);
    expect(branch).toBeLessThan(src.indexOf("const provider = req.query.provider"));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what the server says twice is the site's", () => {
  it("the pool program is the site's registered one", () => {
    expect(CP_SWAP_PROGRAM).toBe(REGISTERED_PROGRAM_ID.toBase58());
    expect(PROGRAM.toBase58()).toBe(CP_SWAP_PROGRAM);
  });

  it("the pool's shape and the fee tier's", () => {
    expect(CP_POOL.len).toBe(POOL_STATE_LEN);
    expect(CP_POOL.disc).toEqual([...ACCOUNT_POOL_STATE]);
    for (const f of ["ammConfig", "token0Vault", "token1Vault", "lpMint", "token0Mint", "token1Mint"]) expect(CP_POOL[f], f).toBe(POOL_STATE_OFFSETS[f]);
    expect(CP_CONFIG.len).toBe(AMM_CONFIG_LEN);
    expect(CP_CONFIG.disc).toEqual([...ACCOUNT_AMM_CONFIG]);
    for (const f of ["tradeFeeRate", "protocolFeeRate", "fundFeeRate"]) expect(CP_CONFIG[f], f).toBe(AMM_CONFIG_OFFSETS[f]);
    expect(FEE_DENOMINATOR).toBe(FEE_RATE_DENOMINATOR);
  });

  it("the pool's share token at its offset is the program's own address for it, the one the page derives", () => {
    const b = buildPool({ mint: key(), quoteReserve: 1_000n, tokenReserve: 1_000n });
    const data = b.accounts[b.address.toBase58()].data;
    expect(new PublicKey(data.subarray(CP_POOL.lpMint, CP_POOL.lpMint + 32)).toBase58()).toBe(deriveLpMint(PROGRAM, b.address).toBase58());
  });

  it("the quote list, in the page's order", () => {
    expect(SERVER_QUOTES.map((q) => q.mint)).toEqual(QUOTE_COINS.map((q) => q.mint));
  });

  it("the coin is the side that is not the quote, by the page's pair rule", () => {
    const mints = [...QUOTE_COINS.map((q) => q.mint), key().toBase58(), key().toBase58()];
    for (const a of mints) {
      for (const b of mints) {
        const pair = readPair(a, b);
        expect(floorCoin(a, b), `${a} ${b}`).toBe(pair ? pair.tokenMint : null);
      }
    }
  });

  it("the instruction marks the day's proof reads, the locked units and the root", () => {
    expect(IX.deposit).toEqual([...IX_DEPOSIT]);
    expect(IX.withdraw).toEqual([...IX_WITHDRAW]);
    expect(IX.initialize).toEqual([...IX_INITIALIZE]);
    expect(IX.createLpMetadata).toEqual([...IX_CREATE_LP_METADATA]);
    expect(LOCKED_LP).toBe(SITE_LOCKED_LP);
    for (const n of [0n, 1n, 2n, 3n, 4n, 99n, 100n, 10n ** 30n + 7n, 2n ** 127n - 1n]) expect(isqrt(n)).toBe(siteIsqrt(n));
    expect(HISTORY_PAGE).toBe(SITE_PAGE);
    expect(HISTORY_PAGES).toBe(SITE_PAGES);
    expect(CLOCK_SYSVAR).toBe(SITE_CLOCK);
  });

  it("what the floor keeps is feeSplit's lpKeepsPct over a table of tiers", () => {
    const tiers = [
      [10_000n, 160_000n, 0n],
      [10_000n, 104_000n, 56_000n],
      [2_500n, 120_000n, 40_000n],
      [3_000n, 250_000n, 0n],
      [1n, 0n, 0n],
      [100_000n, 333_333n, 1n],
      [40_000n, 1_000_000n, 0n],
      [0n, 0n, 0n],
    ];
    for (const [tradeFeeRate, protocolFeeRate, fundFeeRate] of tiers) {
      expect(floorKeepsPct({ tradeFeeRate, protocolFeeRate, fundFeeRate })).toBe(feeSplit({ tradeFeeRate, protocolFeeRate, fundFeeRate }).lpKeepsPct);
    }
    // The page prints 0.840% for the venue's live tier.
    expect(floorKeepsPct({ tradeFeeRate: 10_000n, protocolFeeRate: 104_000n, fundFeeRate: 56_000n })).toBe(0.84);
    // A venue cut past the whole fee is no tier the program writes: no figure.
    expect(floorKeepsPct({ tradeFeeRate: 10_000n, protocolFeeRate: 900_000n, fundFeeRate: 200_000n })).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// A floor with one wallet's share account, and its transactions as the node answers them.
function floor({ quote, lpHeld = 10_000n, accountsHeld = null, configRates = [10_000n, 104_000n, 56_000n] } = {}) {
  const mint = key();
  const b = buildPool({ mint, quote, quoteReserve: 1_000_000n, tokenReserve: 1_000_000n });
  const pool = b.address.toBase58();
  const data = b.accounts[pool].data;
  const at = (o) => new PublicKey(data.subarray(o, o + 32)).toBase58();
  const vault0 = at(CP_POOL.token0Vault);
  const vault1 = at(CP_POOL.token1Vault);
  const lpMint = b.lpMint.toBase58();
  const wallet = key().toBase58();
  const lpAccount = key().toBase58();
  const accounts = { ...b.accounts, [CLOCK_SYSVAR]: clockAccount(BigInt(NOW)) };
  const cfg = configBytes(1, configRates[0], configRates[1]);
  new DataView(cfg.buffer).setBigUint64(CP_CONFIG.fundFeeRate, configRates[2], true);
  accounts[b.config.toBase58()] = { owner: PROGRAM.toBase58(), data: cfg };
  const held = accountsHeld ?? [{ address: lpAccount, amount: lpHeld, program: TOKEN }];
  for (const h of held) accounts[h.address] = { owner: h.program ?? TOKEN, data: tokenAccountBytes(b.lpMint, new PublicKey(h.owner ?? wallet), h.amount) };
  const view = viewOf(b, { sol: 1_000_000n, tok: 1_000_000n });
  return { b, pool, wallet, mint: mint.toBase58(), lpMint, lpAccount, vault0, vault1, accounts, view };
}

const u64le = (n) => {
  const d = new Uint8Array(8);
  new DataView(d.buffer).setBigUint64(0, n, true);
  return d;
};
const ixData = (disc, n = 0n) => Uint8Array.from([...disc, ...u64le(n), ...u64le(0n), ...u64le(0n)]);

/** One transaction on the share account: a deposit, withdrawal or opening, or another kind it names. */
function tx(f, o) {
  const { kind, lp = 0n, before = 0n, daysAgo = 1, signer = f.wallet, failed = false, vaultSign = kind === "withdrawal" ? -1n : 1n } = o;
  const d0 = vaultSign * (o.d0 ?? 4_000n);
  const d1 = vaultSign * (o.d1 ?? 9_000n);
  const lpDelta = kind === "opening" ? isqrt(d0 * d1) - LOCKED_LP : kind === "withdrawal" ? -lp : lp;
  const keys = [signer, f.pool, f.lpAccount, f.vault0, f.vault1, PROGRAM.toBase58(), "11111111111111111111111111111111"];
  const disc = { deposit: IX_DEPOSIT, withdrawal: IX_WITHDRAW, opening: IX_INITIALIZE, transfer: null }[kind];
  const sys = "11111111111111111111111111111111";
  const accounts =
    kind === "opening" ? [signer, sys, sys, f.pool, sys, sys, sys, sys, sys, f.lpAccount, f.vault0, f.vault1] : [signer, sys, f.pool, f.lpAccount, f.vault0, f.vault1];
  const instructions = disc ? [{ program: PROGRAM.toBase58(), accounts, data: ixData(disc, kind === "opening" ? 0n : lp) }] : [];
  const after = before + (kind === "transfer" ? lp : lpDelta);
  return txJson({
    keys,
    instructions,
    balances: [
      { account: f.lpAccount, mint: f.lpMint, owner: f.wallet, pre: before === 0n && kind !== "withdrawal" ? null : before, post: after },
      { account: f.vault0, mint: "So11111111111111111111111111111111111111112", pre: 1_000_000n, post: 1_000_000n + (kind === "transfer" ? 0n : d0) },
      { account: f.vault1, mint: f.mint, pre: 1_000_000n, post: 1_000_000n + (kind === "transfer" ? 0n : d1) },
    ],
    err: failed ? { InstructionError: [0, "Custom"] } : null,
    slot: 100,
    blockTime: NOW - Math.round(daysAgo * DAY),
  });
}

/** A fetch that answers the read's JSON-RPC calls from `f`, with `history` newest first. */
function stubChain(f, history, { fail = new Set(), calls = [], pages = [], nullTx = new Set(), hang = false } = {}) {
  const sigs = history.map((_, i) => ({ signature: `${i + 1}`.padEnd(88, "s"), slot: 100 - i, blockTime: null, err: null, confirmationStatus: "finalized" }));
  const txs = Object.fromEntries(sigs.map((s, i) => [s.signature, nullTx.has(i) ? null : history[i]]));
  const fetch = vi.fn(async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push(method);
    if (hang) return new Promise(() => {});
    if (fail.has(method)) return { ok: false, status: 502, json: async () => ({}) };
    let result;
    if (method === "getMultipleAccounts") {
      result = { context: { slot: 1 }, value: params[0].map((a) => (f.accounts[a] ? { owner: f.accounts[a].owner, lamports: 1, data: [Buffer.from(f.accounts[a].data).toString("base64"), "base64"] } : null)) };
    } else if (method === "getTokenAccountsByOwner") {
      const [owner, { mint }] = params;
      const value = Object.entries(f.accounts)
        .filter(([, a]) => (a.owner === TOKEN || a.owner === TOKEN_2022) && a.data.length === 165 && new PublicKey(a.data.subarray(0, 32)).toBase58() === mint && new PublicKey(a.data.subarray(32, 64)).toBase58() === owner)
        .map(([pubkey, a]) => ({ pubkey, account: { owner: a.owner, lamports: 1, data: [Buffer.from(a.data).toString("base64"), "base64"] } }));
      result = { context: { slot: 1 }, value };
    } else if (method === "getSignaturesForAddress") {
      expect(params[0]).toBe(f.lpAccount);
      expect(params[1].limit).toBe(HISTORY_PAGE);
      // A page at a time, as the node answers it: the entries older than `before`, the limit at the most.
      const from = params[1].before === undefined ? 0 : sigs.findIndex((s) => s.signature === params[1].before) + 1;
      if (params[1].before !== undefined) expect(from, "`before` is a signature the node gave").toBeGreaterThan(0);
      pages.push(params[1].before ?? null);
      result = sigs.slice(from, from + HISTORY_PAGE);
    } else if (method === "getTransaction") {
      result = txs[params[0]];
    } else throw new Error(`not stubbed: ${method}`);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, sigs };
}

const ask = async (f, opts = {}) => {
  const res = mockRes();
  await handleBrick(req({ id: `${f.pool}-${f.wallet}` }), res, { programId: PROGRAM.toBase58(), ...opts });
  return res;
};

describe("the day is the page's day, over the same entries", () => {
  // Each case: the share account's history newest first, what it holds now, and the page's day.
  const cases = [
    ["one deposit into an empty account", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12.5 }], 10_000n, 12],
    ["a top-up keeps the first day", [{ kind: "deposit", lp: 5_000n, before: 5_000n, daysAgo: 2 }, { kind: "deposit", lp: 5_000n, before: 0n, daysAgo: 30 }], 10_000n, 30],
    ["a part taken out keeps it", [{ kind: "withdrawal", lp: 4_000n, before: 14_000n, daysAgo: 1 }, { kind: "deposit", lp: 14_000n, before: 0n, daysAgo: 20 }], 10_000n, 20],
    ["all out and back in starts again", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 3 }, { kind: "withdrawal", lp: 7_000n, before: 7_000n, daysAgo: 9 }, { kind: "deposit", lp: 7_000n, before: 0n, daysAgo: 40 }], 10_000n, 3],
    ["the opener's shares count from the opening", [{ kind: "opening", daysAgo: 9 }], isqrt(4_000n * 9_000n) - 100n, 9],
    ["a failed transaction is passed over", [{ kind: "deposit", lp: 1n, before: 10_000n, daysAgo: 0.5, failed: true }, { kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12 }], 10_000n, 12],
    ["the day of the deposit", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 0.2 }], 10_000n, 0],
    ["a transfer in: none", [{ kind: "transfer", lp: 1_000n, before: 10_000n, daysAgo: 1 }, { kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12 }], 11_000n, null],
    ["another wallet signed it: none", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12, signer: "So11111111111111111111111111111111111111112" }], 10_000n, null],
    ["the vaults moved the wrong way: none", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12, vaultSign: -1n }], 10_000n, null],
    ["balances that do not join up: none", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 12 }], 11_000n, null],
    // Two upstreams a moment apart: the count held came to zero at a deposit that went into shares already there.
    ["balances that join up at zero by chance: none", [{ kind: "deposit", lp: 10_000n, before: 5_000n, daysAgo: 12 }], 10_000n, null],
    ["a start older than the page: none", [{ kind: "deposit", lp: 5_000n, before: 5_000n, daysAgo: 3 }], 10_000n, null],
    ["a start after the clock: none", [{ kind: "deposit", lp: 10_000n, before: 0n, daysAgo: -2 }], 10_000n, null],
  ];

  for (const [name, specs, held, want] of cases) {
    it(name, async () => {
      const f = floor({ lpHeld: held });
      const raws = specs.map((s) => tx(f, s));
      // The page's own reading of the same transactions.
      const share = { lpAccount: f.lpAccount, lpMint: f.lpMint, owner: f.wallet, lpAmount: held };
      const sig = (i) => ({ signature: `${i + 1}`.padEnd(88, "s"), slot: 100, blockTime: null, err: null, confirmationStatus: "finalized" });
      const siteEntries = raws.map((r, i) => classifyLedgerTx(sig(i), siteParseTx(sig(i).signature, r), share, f.view, PROGRAM.toBase58()));
      const mine = { pool: f.pool, vault0: f.vault0, vault1: f.vault1, lpAccount: f.lpAccount, lpMint: f.lpMint, owner: f.wallet, programId: PROGRAM.toBase58() };
      const entries = raws.map((r) => classifyEntry(parseTx(r), mine));
      expect(entries.map((e) => e.kind)).toEqual(siteEntries.map((e) => e.kind));
      const since = litSince(entries, held, NOW) ?? null;
      const days = poolDays(siteEntries, held, BigInt(NOW));
      expect(days).toBe(want);
      expect(since === null ? null : Math.floor((NOW - since) / DAY)).toBe(days);

      stubChain(f, raws);
      const res = await ask(f);
      expect(res.statusCode).toBe(200);
      expect(res.body.lit_since_unix).toBe(since);
    });
  }

  it("a transaction the node has no record of: none", async () => {
    const f = floor();
    stubChain(f, [tx(f, { kind: "deposit", lp: 1n, before: 9_999n }), tx(f, { kind: "deposit", lp: 9_999n, before: 0n, daysAgo: 5 })], { nullTx: new Set([0]) });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBeNull();
  });

  it("reads newest first and stops at the start it finds", async () => {
    const f = floor();
    const history = [tx(f, { kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 1 })];
    for (let i = 0; i < 19; i++) history.push(tx(f, { kind: "transfer", lp: 1n, before: 0n, daysAgo: 2 + i }));
    const calls = [];
    stubChain(f, history, { calls });
    const res = await ask(f);
    expect(res.body.lit_since_unix).toBe(NOW - DAY);
    // One round of five transactions, never the whole page.
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(5);
  });

  // A wallet that adds often: `tops` top-ups, newest first, over the deposit that found the account empty.
  const often = (f, tops, { start = true, each = 100n, first = 1_000n, startDaysAgo = 67 } = {}) => {
    const history = [];
    for (let k = tops; k >= 1; k--) history.push(tx(f, { kind: "deposit", lp: each, before: first + BigInt(k - 1) * each, daysAgo: (startDaysAgo * (tops + 1 - k)) / (tops + 1) }));
    if (start) history.push(tx(f, { kind: "deposit", lp: first, before: 0n, daysAgo: startDaysAgo }));
    return history;
  };
  const heldAfter = (tops, { each = 100n, first = 1_000n } = {}) => first + BigInt(tops) * each;

  it("a start older than one page is read on for: the day is the deposit that found the account empty", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const calls = [];
    const pages = [];
    const { sigs } = stubChain(f, often(f, 24), { calls, pages });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit_since_unix).toBe(NOW - 67 * DAY);
    // The second page is asked from the last signature of the first, and only its one round is read.
    expect(pages).toEqual([null, sigs[HISTORY_PAGE - 1].signature]);
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(HISTORY_PAGE + 5);
  });

  it("a start on the last entry of a full page asks no other page", async () => {
    const f = floor({ lpHeld: heldAfter(HISTORY_PAGE - 1) });
    const pages = [];
    stubChain(f, often(f, HISTORY_PAGE - 1), { pages });
    const res = await ask(f);
    expect(res.body.lit_since_unix).toBe(NOW - 67 * DAY);
    expect(pages).toEqual([null]);
  });

  it("a short page is the whole history: no start in it is none, and no page is asked after it", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const pages = [];
    stubChain(f, often(f, 24, { start: false }), { pages });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBeNull();
    expect(pages).toHaveLength(2);
    // One entry short of a page is already the whole history: nothing is asked after it.
    const g = floor({ lpHeld: heldAfter(HISTORY_PAGE - 1) });
    const one = [];
    stubChain(g, often(g, HISTORY_PAGE - 1, { start: false }), { pages: one });
    expect((await ask(g)).body.lit_since_unix).toBeNull();
    expect(one).toEqual([null]);
  });

  it("a history that ends on a full page: the empty page after it ends the walk with none", async () => {
    const f = floor({ lpHeld: heldAfter(HISTORY_PAGE) });
    const pages = [];
    stubChain(f, often(f, HISTORY_PAGE, { start: false }), { pages });
    const res = await ask(f);
    expect(res.body.lit_since_unix).toBeNull();
    expect(pages).toHaveLength(2);
  });

  it(`a start older than ${HISTORY_PAGES} pages: none, and the walk asks ${HISTORY_PAGES} pages and no more`, async () => {
    const tops = HISTORY_PAGE * HISTORY_PAGES + 7;
    const f = floor({ lpHeld: heldAfter(tops) });
    const calls = [];
    const pages = [];
    stubChain(f, often(f, tops), { calls, pages });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBeNull();
    expect(pages).toHaveLength(HISTORY_PAGES);
    // The most a read costs: 3 calls for the floor and the shares, then a page's 21, five times.
    expect(calls).toHaveLength(3 + HISTORY_PAGES * (1 + HISTORY_PAGE));
    expect(calls).toHaveLength(108);
  });

  it("an entry the walk refuses on a later page is none, as on the first", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const history = often(f, 24);
    // The newest entry of the second page becomes a transfer in of the same size: the balances still join up.
    history[HISTORY_PAGE] = tx(f, { kind: "transfer", lp: 100n, before: heldAfter(3), daysAgo: 50 });
    const calls = [];
    stubChain(f, history, { calls });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBeNull();
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(HISTORY_PAGE + 5);
  });

  it("a later page is begun only with a whole try left of the budget: else none, never a failed read", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const pages = [];
    stubChain(f, often(f, 24), { pages });
    const program = { programId: PROGRAM.toBase58() };
    // Less than one try left when the first page ends: the second is not asked, and the floor still answers.
    const short = await readFloor(f.pool, f.wallet, { ...program, deadline: Date.now() + TRY_MS - 100 });
    expect(short.lit).toBe(true);
    expect(short.lit_since_unix).toBeNull();
    expect(pages).toEqual([null]);
    // The same floor with the whole budget: the day.
    const whole = await readFloor(f.pool, f.wallet, program);
    expect(whole.lit_since_unix).toBe(NOW - 67 * DAY);
    // The first page asks for no such margin: it is read as it always was.
    const g = floor({ lpHeld: heldAfter(3) });
    stubChain(g, often(g, 3));
    const first = await readFloor(g.pool, g.wallet, { ...program, deadline: Date.now() + TRY_MS - 100 });
    expect(first.lit_since_unix).toBe(NOW - 67 * DAY);
  });

  it("each round of a later page needs a whole try left too: a page whose list comes late ends the walk with none", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const calls = [];
    const { fetch } = stubChain(f, often(f, 24), { calls });
    const quick = fetch.getMockImplementation();
    // The second page is begun with a try left; its list comes back 300 ms later, and by then a round has none.
    fetch.mockImplementation((url, init) => (JSON.parse(init.body).params?.[1]?.before === undefined ? quick(url, init) : new Promise((resolve) => setTimeout(() => resolve(quick(url, init)), 300))));
    const out = await readFloor(f.pool, f.wallet, { programId: PROGRAM.toBase58(), deadline: Date.now() + TRY_MS + 150 });
    expect(out.lit).toBe(true);
    expect(out.lit_since_unix).toBeNull();
    expect(calls.filter((c) => c === "getTransaction")).toHaveLength(HISTORY_PAGE);
  });

  it("a failed call on a later page is a failed read, as on the first: a 503, never none", async () => {
    const f = floor({ lpHeld: heldAfter(24) });
    const { fetch } = stubChain(f, often(f, 24));
    const answer = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => (JSON.parse(init.body).params?.[1]?.before !== undefined ? { ok: false, status: 502, json: async () => ({}) } : answer(url, init)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await ask(f);
    expect(res.statusCode).toBe(503);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.body.pool).toBeUndefined();
  });

  it("BRICK_PAGES is the walk's knob: at 1 the read is one page, as it was; unset, or anything that is no count, is the five", async () => {
    expect(historyPages({})).toBe(HISTORY_PAGES);
    for (const [set, want] of [["1", 1], ["3", 3], ["5", 5], ["9", HISTORY_PAGES], ["0", HISTORY_PAGES], ["-2", HISTORY_PAGES], ["pages", HISTORY_PAGES], ["", HISTORY_PAGES], ["2.9", 2]]) expect(historyPages({ BRICK_PAGES: set }), set).toBe(want);
    vi.stubEnv("BRICK_PAGES", "1");
    const f = floor({ lpHeld: heldAfter(24) });
    const calls = [];
    const pages = [];
    stubChain(f, often(f, 24), { calls, pages });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit_since_unix).toBeNull();
    expect(pages).toEqual([null]);
    expect(calls).toHaveLength(24);
    vi.unstubAllEnvs();
  });

  it("shares held in more than one account: lit, and no day", async () => {
    const f0 = floor();
    const f = floor({ accountsHeld: [{ address: key().toBase58(), amount: 5n }, { address: key().toBase58(), amount: 6n, program: TOKEN_2022 }] });
    void f0;
    const calls = [];
    stubChain(f, [], { calls });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBeNull();
    expect(calls).not.toContain("getSignaturesForAddress");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the handler", () => {
  it("a lit brick answers every field, kept at the edge thirty seconds and no longer", async () => {
    const f = floor();
    stubChain(f, [tx(f, { kind: "deposit", lp: 10_000n, before: 0n, daysAgo: 3 })]);
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      pool: f.pool,
      wallet: f.wallet,
      coin: f.mint,
      lit: true,
      lit_since_unix: NOW - 3 * DAY,
      trades: null,
      floor_keeps_pct: 0.84,
      as_of_unix: NOW,
    });
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=30");
    expect(res.headers["Content-Type"]).toContain("application/json");
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("*");
  });

  it("a wallet that holds none, or holds an empty account, is dark and never kept", async () => {
    const f = floor({ accountsHeld: [] });
    const calls = [];
    stubChain(f, [], { calls });
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ lit: false, lit_since_unix: null, trades: null, coin: f.mint, floor_keeps_pct: 0.84, as_of_unix: NOW });
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(calls).not.toContain("getSignaturesForAddress");
    const g = floor({ lpHeld: 0n });
    stubChain(g, []);
    const empty = await ask(g);
    expect(empty.body.lit).toBe(false);
  });

  it("the coin is the pool's coin when it is paired with another quote coin", async () => {
    const f = floor({ quote: USDC_QUOTE, accountsHeld: [] });
    stubChain(f, []);
    const res = await ask(f);
    expect(res.body.coin).toBe(f.mint);
  });

  it("the pool's own tier gives what the floor keeps", async () => {
    const f = floor({ accountsHeld: [], configRates: [2_500n, 120_000n, 40_000n] });
    stubChain(f, []);
    const res = await ask(f);
    expect(res.body.floor_keeps_pct).toBe(feeSplit({ tradeFeeRate: 2_500n, protocolFeeRate: 120_000n, fundFeeRate: 40_000n }).lpKeepsPct);
  });

  it("an address that is no pool of the program is a 404 naming the program, never kept", async () => {
    const f = floor({ accountsHeld: [] });
    stubChain(f, []);
    const res = await ask(f, { programId: key().toBase58() });
    expect(res.statusCode).toBe(404);
    expect(res.body.program).not.toBe(PROGRAM.toBase58());
    expect(res.headers["Cache-Control"]).toBe("no-store");
    delete f.accounts[f.pool];
    const none = await ask(f);
    expect(none.statusCode).toBe(404);
    expect(none.body).toEqual({ error: "No pool at this address.", program: PROGRAM.toBase58() });
  });

  it("a failed read is a 503 that is never kept, and never a document with gaps", async () => {
    for (const method of ["getMultipleAccounts", "getTokenAccountsByOwner", "getSignaturesForAddress", "getTransaction"]) {
      const f = floor();
      stubChain(f, [tx(f, { kind: "deposit", lp: 10_000n, before: 0n })], { fail: new Set([method]) });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await ask(f);
      expect(res.statusCode, method).toBe(503);
      expect(res.headers["Cache-Control"]).toBe("no-store");
      expect(res.body.pool).toBeUndefined();
    }
    // A fee tier that does not read, and a clock that does not.
    const f = floor();
    delete f.accounts[f.b.config.toBase58()];
    stubChain(f, []);
    expect((await ask(f)).statusCode).toBe(503);
    const g = floor();
    delete g.accounts[CLOCK_SYSVAR];
    stubChain(g, []);
    expect((await ask(g)).statusCode).toBe(503);
  });

  it("an entry of another wallet or another token is a failed read, never none", async () => {
    const f = floor();
    const stranger = key().toBase58();
    f.accounts[stranger] = { owner: TOKEN, data: tokenAccountBytes(new PublicKey(f.lpMint), key(), 1n) };
    const fetch = stubChain(f, []).fetch;
    const real = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => {
      const r = await real(url, init);
      if (JSON.parse(init.body).method !== "getTokenAccountsByOwner") return r;
      const body = await r.json();
      const a = f.accounts[stranger];
      body.result.value.push({ pubkey: stranger, account: { owner: a.owner, lamports: 1, data: [Buffer.from(a.data).toString("base64"), "base64"] } });
      return { ok: true, status: 200, json: async () => body };
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await ask(f)).statusCode).toBe(503);
  });

  it("the whole read answers inside its budget or is a 503", async () => {
    vi.useFakeTimers();
    const f = floor();
    stubChain(f, [], { hang: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = mockRes();
    const done = handleBrick(req({ id: `${f.pool}-${f.wallet}` }), res, { programId: PROGRAM.toBase58() });
    await vi.advanceTimersByTimeAsync(READ_BUDGET_MS + 10);
    await done;
    expect(res.statusCode).toBe(503);
    expect(READ_BUDGET_MS).toBeLessThan(6000);
  });

  it("a hung upstream costs one try, once: the spare answers the rest of the read, a lit one too", async () => {
    vi.stubEnv("SOLANA_RPC_URL", "https://hung.invalid/");
    vi.stubEnv("SOLANA_RPC_URL_FALLBACK", "https://spare.invalid/");
    const f = floor({});
    const { fetch } = stubChain(f, [tx(f, { kind: "deposit", lp: 4_000n, before: 6_000n, daysAgo: 1 }), tx(f, { kind: "deposit", lp: 6_000n, before: 0n, daysAgo: 9 })]);
    const spare = fetch.getMockImplementation();
    const tried = [];
    fetch.mockImplementation((url, init) => {
      tried.push(url);
      if (url !== "https://hung.invalid/") return spare(url, init);
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    });
    const started = Date.now();
    const res = await ask(f);
    vi.unstubAllEnvs();
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(true);
    expect(res.body.lit_since_unix).toBe(NOW - 9 * DAY);
    // Six calls in this read: the first meets the hung upstream, and none after it does.
    expect(tried.filter((u) => u === "https://hung.invalid/")).toHaveLength(1);
    expect(tried.filter((u) => u === "https://spare.invalid/")).toHaveLength(6);
    expect(Date.now() - started).toBeLessThan(READ_BUDGET_MS);
    expect(TRY_MS).toBe(1500);
  }, 10_000);

  it("one upstream alone has all the time that is left: a slow answer is still an answer", async () => {
    // The keyed upstream set to the public one leaves a single upstream, with no spare to save time for.
    vi.stubEnv("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com");
    vi.stubEnv("SOLANA_RPC_URL_FALLBACK", "");
    const f = floor({ accountsHeld: [] });
    const { fetch } = stubChain(f, []);
    const quick = fetch.getMockImplementation();
    let first = true;
    fetch.mockImplementation((url, init) => {
      if (!first) return quick(url, init);
      first = false;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(quick(url, init)), TRY_MS + 200);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(init.signal.reason);
        });
      });
    });
    const started = Date.now();
    const res = await ask(f);
    vi.unstubAllEnvs();
    expect(res.statusCode).toBe(200);
    expect(res.body.lit).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(TRY_MS);
  }, 10_000);

  it("a malformed link is a 400 before any limiter is charged", async () => {
    const A = "ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4";
    const B = "GFzq6HQWHi2hQFyyHqdTJSD7BE55R7LBY2Ldz6LmUQwZ";
    for (const id of [A, `${A}-${B}-${A}`, `${A}-0x${"a".repeat(40)}`, `${A}-12`, `${A}_${B}`, `${A}-${B.replace("G", "0")}`, ""]) {
      const res = mockRes();
      await handleBrick(req({ id }), res);
      expect(res.statusCode, id).toBe(400);
      expect(res.headers["Cache-Control"]).toBe("no-store");
    }
    const arr = mockRes();
    await handleBrick(req({ id: [`${A}-${B}`, `${A}-${B}`] }), arr);
    expect(arr.statusCode).toBe(400);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(checkGlobalLimit).not.toHaveBeenCalled();
    expect(resolveBrick({ id: `${A}-${B}.json` })).toEqual({ pool: A, wallet: B });
  });

  it("each caller has its own bucket ahead of the shared breaker, under the brick's own names and caps (30 and 120)", async () => {
    const f = floor({ accountsHeld: [] });
    const { fetch } = stubChain(f, []);
    vi.mocked(checkRateLimit).mockImplementationOnce(async (_req, r) => {
      r.status(429).json({ error: "Too many requests" });
      return false;
    });
    const res = await ask(f);
    expect(res.statusCode).toBe(429);
    expect(vi.mocked(checkRateLimit).mock.calls[0][2]).toMatchObject({ identifier: "brick-ip", windowSec: 60, limit: 30 });
    expect(checkGlobalLimit).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await ask(f);
    expect(vi.mocked(checkGlobalLimit).mock.calls[0][1]).toMatchObject({ identifier: "brick", windowSec: 60, limit: 120 });
  });

  it("refuses other methods and answers a preflight", async () => {
    const f = floor({ accountsHeld: [] });
    const post = mockRes();
    await handleBrick(req({ id: `${f.pool}-${f.wallet}` }, "POST"), post);
    expect(post.statusCode).toBe(405);
    const pre = mockRes();
    await handleBrick(req({ id: `${f.pool}-${f.wallet}` }, "OPTIONS"), pre);
    expect(pre.statusCode).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// The trades: how many swaps crossed the brick since its day, from the volume counter's row for each
// swap (venue_pool_swaps, migration 034; scripts/venue-volume.mjs keepPoolSwaps). A count is given only
// when every swap since the day is a row: the island draws whatever number it is given.
describe("the trades: the volume counter's rows since the day", () => {
  const DB = "https://db.test";
  const DAYS = 3;
  const ENTRY = "E".repeat(88);
  const counterRow = (f, { from = 0, at = ENTRY, entry = ENTRY, ago = 120 } = {}) => [
    { counted_to: new Date((NOW - ago) * 1000).toISOString(), cursor: { [f.pool]: entry, kept: { [f.pool]: { from, at } } } },
  ];

  afterEach(() => vi.unstubAllEnvs());

  /** The chain as stubChain answers it, and the database as `db` says: what was asked of the database comes back. */
  function withDb(f, history, db = {}) {
    vi.stubEnv("SUPABASE_URL", DB);
    vi.stubEnv("SUPABASE_SERVICE_KEY", "service");
    const asked = [];
    const { fetch } = stubChain(f, history);
    const chain = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => {
      if (String(url).includes("/rest/v1/")) asked.push({ url: String(url), headers: init.headers });
      if (new URL(String(url)).origin !== DB) return chain(url, init);
      if (db.down) throw new Error("db down");
      if (String(url).includes("/venue_volume?")) return new Response(JSON.stringify(db.counter ?? counterRow(f)), { status: db.counterStatus ?? 200 });
      return new Response("[]", { status: db.swapsStatus ?? 206, headers: { "content-range": db.range ?? "0-0/7" } });
    });
    return asked;
  }
  const lit = (f, daysAgo = DAYS) => [tx(f, { kind: "deposit", lp: 10_000n, before: 0n, daysAgo })];
  const SINCE = NOW - DAYS * DAY;

  it("a brick with a day answers how many swaps the counter kept after that second", async () => {
    const f = floor();
    const asked = withDb(f, lit(f));
    const res = await ask(f);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ lit: true, lit_since_unix: SINCE, trades: 7 });
    const swaps = asked.find((a) => a.url.includes("/venue_pool_swaps?"));
    expect(swaps.url).toBe(`${DB}/rest/v1/venue_pool_swaps?pool=eq.${f.pool}&block_time=gt.${SINCE}&select=signature&limit=1`);
    expect(swaps.headers.Prefer).toBe("count=exact");
    expect(asked.find((a) => a.url.includes("/venue_volume?")).url).toBe(`${DB}/rest/v1/venue_volume?source=eq.solana-pools&select=counted_to,cursor`);
  });

  it("none since the day is a count of 0, not null", async () => {
    const f = floor();
    withDb(f, lit(f), { range: "*/0", swapsStatus: 200 });
    expect((await ask(f)).body.trades).toBe(0);
  });

  it("a mark from the very second of the day covers it; a mark from after it does not", async () => {
    const f = floor();
    withDb(f, lit(f), { counter: counterRow(f, { from: SINCE }) });
    expect((await ask(f)).body.trades).toBe(7);
    const g = floor();
    withDb(g, lit(g), { counter: counterRow(g, { from: SINCE + 1 }) });
    expect((await ask(g)).body.trades).toBeNull();
  });

  it("no count when the pool's mark is not at its own cursor entry: a counter that kept no rows moved it", async () => {
    const f = floor();
    withDb(f, lit(f), { counter: counterRow(f, { at: "F".repeat(88) }) });
    expect((await ask(f)).body.trades).toBeNull();
    const g = floor();
    withDb(g, lit(g), { counter: [{ counted_to: new Date(NOW * 1000).toISOString(), cursor: { [g.pool]: ENTRY } }] });
    expect((await ask(g)).body.trades).toBeNull();
    const h = floor();
    withDb(h, lit(h), { counter: counterRow(h, { from: -1 }) });
    expect((await ask(h)).body.trades).toBeNull();
  });

  it(`no count when the counter has not finished a run in ${TRADES_FRESH_S / 60} minutes`, async () => {
    const f = floor();
    withDb(f, lit(f), { counter: counterRow(f, { ago: TRADES_FRESH_S + 1 }) });
    expect((await ask(f)).body.trades).toBeNull();
    const g = floor();
    withDb(g, lit(g), { counter: counterRow(g, { ago: TRADES_FRESH_S - 60 }) });
    expect((await ask(g)).body.trades).toBe(7);
  });

  it("a database that cannot be read is no count, and the floor still answers in full", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const db of [{ down: true }, { counterStatus: 500 }, { swapsStatus: 500 }, { range: "" }, { counter: [] }]) {
      const f = floor();
      withDb(f, lit(f), db);
      const res = await ask(f);
      expect(res.statusCode, JSON.stringify(db)).toBe(200);
      expect(res.body, JSON.stringify(db)).toMatchObject({ lit: true, lit_since_unix: SINCE, trades: null, floor_keeps_pct: 0.84 });
    }
  });

  it("no day, no count: the database is not asked", async () => {
    const f = floor({ lpHeld: 11_000n });
    const asked = withDb(f, lit(f)); // balances that do not join up: lit, no day
    const res = await ask(f);
    expect(res.body).toMatchObject({ lit: true, lit_since_unix: null, trades: null });
    expect(asked).toEqual([]);
    const g = floor({ accountsHeld: [] });
    expect(withDb(g, [])).toEqual([]);
    expect((await ask(g)).body).toMatchObject({ lit: false, trades: null });
  });

  it("with no database set, the read is what it was: trades null", async () => {
    const f = floor();
    const asked = withDb(f, lit(f));
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_URL", "");
    expect((await ask(f)).body).toMatchObject({ lit: true, lit_since_unix: SINCE, trades: null });
    expect(asked).toEqual([]);
  });
});
