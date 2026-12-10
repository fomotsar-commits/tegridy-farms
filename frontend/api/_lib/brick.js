// THE BRICK'S READ: `GET /brick/<pool>-<wallet>.json` (the island's answer forty-two).
//
// The island draws a wallet's brick on a floor from this answer alone, and takes no figure from
// the ask. Made from the chain on each ask, like the position link: lit, the day it went in, what
// the floor keeps and the coin, each by the rule the page uses in the browser. The trades since
// the day are the volume counter's rows for the pool (countTrades), or null when it has not kept
// them all. A failed read is a 503, never a 200 with a guess and never a partial document.
// brick.test.js holds each copy here.

import { checkGlobalLimit, checkRateLimit } from "./ratelimit.js";
import { logSafe } from "./logSafe.js";
import { solanaRpcFetch, solanaRpcUpstreams } from "./solanaUpstreams.js";
import { base58, isAddress } from "./position.js";
import { CP_SWAP_PROGRAM, QUOTE_COINS, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./pool-index.js";

export const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111";
const SYSVAR_OWNER = "Sysvar1111111111111111111111111111111111111";

/** PoolState and AmmConfig as the pool program writes them (cpswap/program.ts, held by brick.test.js). */
export const CP_POOL = { len: 637, disc: [247, 237, 227, 245, 215, 195, 222, 70], ammConfig: 8, token0Vault: 72, token1Vault: 104, lpMint: 136, token0Mint: 168, token1Mint: 200 };
export const CP_CONFIG = { len: 236, disc: [218, 244, 33, 104, 203, 203, 43, 111], tradeFeeRate: 12, protocolFeeRate: 20, fundFeeRate: 28 };
export const FEE_DENOMINATOR = 1_000_000n;

/** The instruction marks the day's proof reads (cpswap/program.ts). */
export const IX = {
  initialize: [175, 175, 109, 31, 13, 152, 155, 237],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
  createLpMetadata: [148, 193, 160, 116, 87, 25, 123, 103],
};
/** The share units every new pool keeps (liquidityMath.ts LOCKED_LP). */
export const LOCKED_LP = 100n;

/** The share account's transactions read for the day, newest first, as one page of the ledger (txHistory.ts). */
export const HISTORY_PAGE = 20;
/** Pages the day's walk reads before it answers none: the page's own five (txHistory.ts HISTORY_PAGES_MAX). */
export const HISTORY_PAGES = 5;
/** Transactions asked at once: a page in four rounds stays under the public node's limit. */
const TX_ROUND = 5;
/** The whole read, every call in it. The island waits 6 s. */
export const READ_BUDGET_MS = 5000;
/** One try of one call: a hung upstream leaves the spares time to answer (solanaUpstreams.js). */
export const TRY_MS = 1500;

const isKind = (buf, layout) => buf.length >= layout.len && layout.disc.every((b, i) => buf[i] === b);
const view = (buf) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const key = (buf, at) => base58(buf.subarray(at, at + 32));

/** The pool's fields the read uses, or null when the bytes are not one of the pool program's pools. */
export function decodeFloorPool(buf) {
  if (!isKind(buf, CP_POOL)) return null;
  return {
    ammConfig: key(buf, CP_POOL.ammConfig),
    token0Vault: key(buf, CP_POOL.token0Vault),
    token1Vault: key(buf, CP_POOL.token1Vault),
    lpMint: key(buf, CP_POOL.lpMint),
    token0Mint: key(buf, CP_POOL.token0Mint),
    token1Mint: key(buf, CP_POOL.token1Mint),
  };
}

/** The tier's three rates, or null when the bytes are not a fee tier. */
export function decodeFloorConfig(buf) {
  if (!isKind(buf, CP_CONFIG)) return null;
  const d = view(buf);
  return { tradeFeeRate: d.getBigUint64(CP_CONFIG.tradeFeeRate, true), protocolFeeRate: d.getBigUint64(CP_CONFIG.protocolFeeRate, true), fundFeeRate: d.getBigUint64(CP_CONFIG.fundFeeRate, true) };
}

/** What the floor keeps of each trade, in percent: venue.ts feeSplit().lpKeepsPct, the same whole numbers. */
export function floorKeepsPct(config) {
  const venueShare = config.protocolFeeRate + config.fundFeeRate;
  if (venueShare > FEE_DENOMINATOR) return null;
  return Number(config.tradeFeeRate * (FEE_DENOMINATOR - venueShare)) / Number(10_000n * FEE_DENOMINATOR);
}

/** The pool's coin that is not its quote, by the page's pair rule (quotes.ts readPair); null when neither side is a quote. */
export function floorCoin(token0Mint, token1Mint) {
  if (token0Mint === token1Mint) return null;
  const rank = (m) => QUOTE_COINS.findIndex((q) => q.mint === m);
  const r0 = rank(token0Mint);
  const r1 = rank(token1Mint);
  if (r0 < 0 && r1 < 0) return null;
  const quoteIsToken0 = r1 < 0 || (r0 >= 0 && r0 < r1);
  return quoteIsToken0 ? token1Mint : token0Mint;
}

/** The pool and the wallet asked, or null for anything else. Array params are refused, as the position's are. */
export function resolveBrick(query) {
  let id = query?.id;
  if (typeof id !== "string") return null;
  id = id.trim();
  if (id.endsWith(".json")) id = id.slice(0, -5);
  const parts = id.split("-");
  if (parts.length !== 2 || !isAddress(parts[0]) || !isAddress(parts[1])) return null;
  return { pool: parts[0], wallet: parts[1] };
}

// ── the day: ledger.ts's entry rule and poolDays.ts, only what the day needs ──────────

const startsWith = (data, disc) => data.length >= 8 && disc.every((b, i) => data[i] === b);

function fromBase58(s) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of s) {
    const v = A.indexOf(ch);
    if (v < 0) throw new Error("getTransaction: instruction data is not base58");
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) {
    out.push(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== "1") break;
    out.push(0);
  }
  return Uint8Array.from(out.reverse());
}

const need = (ok, what) => {
  if (!ok) throw new Error(what);
};

/** A `getTransaction` (json) answer as the day reads it (txHistory.ts parseTx). Any other shape throws. */
export function parseTx(raw) {
  need(raw && typeof raw === "object" && raw.transaction?.message && raw.meta && "err" in raw.meta, "getTransaction: an answer of another shape");
  const { message } = raw.transaction;
  const { meta } = raw;
  need(Array.isArray(message.accountKeys) && message.accountKeys.every((k) => typeof k === "string"), "getTransaction: no account keys");
  const keys = [...message.accountKeys];
  if (meta.loadedAddresses) for (const side of ["writable", "readonly"]) keys.push(...(meta.loadedAddresses[side] ?? []));
  const signers = message.header?.numRequiredSignatures;
  need(Number.isInteger(signers) && signers >= 1 && signers <= keys.length, "getTransaction: numRequiredSignatures outside the keys");
  const at = (i) => {
    need(Number.isInteger(i) && typeof keys[i] === "string", "getTransaction: an index outside the keys");
    return keys[i];
  };
  const ix = (o) => {
    need(o && typeof o.data === "string" && Array.isArray(o.accounts), "getTransaction: an instruction of another shape");
    return { programId: at(o.programIdIndex), accounts: o.accounts.map(at), data: fromBase58(o.data) };
  };
  const bal = (o) => {
    const amount = o?.uiTokenAmount?.amount;
    need(typeof amount === "string" && /^\d+$/.test(amount) && typeof o.mint === "string", "getTransaction: a token balance of another shape");
    at(o.accountIndex);
    return { accountIndex: o.accountIndex, mint: o.mint, amount: BigInt(amount) };
  };
  const list = (v) => (v === undefined || v === null ? [] : (need(Array.isArray(v), "getTransaction: a list of another shape"), v));
  need(raw.blockTime === undefined || raw.blockTime === null || Number.isFinite(raw.blockTime), "getTransaction: blockTime");
  return {
    blockTime: raw.blockTime ?? null,
    err: meta.err,
    keys,
    signers: keys.slice(0, signers),
    steps: [...list(message.instructions).map(ix), ...list(meta.innerInstructions).flatMap((g) => list(g?.instructions).map(ix))],
    pre: list(meta.preTokenBalances).map(bal),
    post: list(meta.postTokenBalances).map(bal),
  };
}

function tokenDelta(tx, address) {
  const index = tx.keys.indexOf(address);
  if (index < 0) return 0n;
  const side = (s) => s.find((b) => b.accountIndex === index)?.amount ?? 0n;
  return side(tx.post) - side(tx.pre);
}

export function isqrt(n) {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/**
 * One transaction of the share account as the wallet's entry into the pool (ledger.ts classifyLedgerTx):
 * { kind, blockTime, lp, lpBefore } for a proven deposit, withdrawal or opening; else 'failed', 'other',
 * 'mixed' or 'unread'. `share` is { pool, vault0, vault1, lpAccount, lpMint, owner, programId }.
 */
export function classifyEntry(tx, share) {
  if (tx === null) return { kind: "unread", blockTime: null };
  const at = { blockTime: tx.blockTime };
  if (tx.err !== null) return { kind: "failed", ...at };
  const steps = tx.steps.filter((s) => s.programId === share.programId && s.accounts.includes(share.pool) && !startsWith(s.data, IX.createLpMetadata));
  if (steps.length > 1) return { kind: "mixed", ...at };
  const index = tx.keys.indexOf(share.lpAccount);
  const pre = index < 0 ? undefined : tx.pre.find((b) => b.accountIndex === index);
  const held = index < 0 ? undefined : (tx.post.find((b) => b.accountIndex === index) ?? pre);
  if (!held) return { kind: "unread", ...at };
  if (steps.length === 0) return { kind: "other", ...at };
  const s = steps[0];
  const kind = startsWith(s.data, IX.deposit) ? "deposit" : startsWith(s.data, IX.withdraw) ? "withdrawal" : startsWith(s.data, IX.initialize) ? "opening" : null;
  if (kind === null) return { kind: "other", ...at };
  const [ownerSlot, poolSlot, lpSlot] = kind === "opening" ? [0, 3, 9] : [0, 2, 3];
  if (s.accounts[ownerSlot] !== share.owner || !tx.signers.includes(share.owner)) return { kind: "other", ...at };
  if (s.accounts[poolSlot] !== share.pool || s.accounts[lpSlot] !== share.lpAccount || held.mint !== share.lpMint) return { kind: "other", ...at };
  const d0 = tokenDelta(tx, share.vault0);
  const d1 = tokenDelta(tx, share.vault1);
  if (kind === "withdrawal" ? d0 >= 0n || d1 >= 0n : d0 <= 0n || d1 <= 0n) return { kind: "other", ...at };
  const lpDelta = tokenDelta(tx, share.lpAccount);
  let expected = null;
  if (kind === "opening") expected = isqrt(d0 * d1) - LOCKED_LP;
  else if (s.data.length >= 16) {
    const arg = view(s.data).getBigUint64(8, true);
    expected = kind === "deposit" ? arg : -arg;
  }
  if (expected === null || lpDelta !== expected) return { kind: "other", ...at };
  return { kind, ...at, lp: lpDelta < 0n ? -lpDelta : lpDelta, lpBefore: pre?.amount ?? 0n };
}

/**
 * When the shares held now last went in from an empty share account (poolDays.ts, by the same walk): its
 * time, or null when the entries refuse it, or undefined when they have not reached it yet (read on).
 */
export function litSince(entries, lpAmount, chainNow) {
  if (chainNow === null || lpAmount <= 0n) return null;
  let after = lpAmount;
  for (const e of entries) {
    if (e.kind === "failed") continue;
    if (e.kind !== "deposit" && e.kind !== "withdrawal" && e.kind !== "opening") return null;
    const before = e.kind === "withdrawal" ? after + e.lp : after - e.lp;
    if (before !== e.lpBefore) return null;
    if (before === 0n) return e.blockTime === null || e.blockTime > chainNow ? null : e.blockTime;
    after = before;
  }
  return undefined;
}

// ── the chain ─────────────────────────────────────────────────────────────────────────

/**
 * A JSON-RPC call through the venue's upstreams, inside what is left of the read's budget. The upstream
 * that answers goes first for the rest of this read, so a hung one costs one try, once, not one a call.
 */
function rpcWithin(deadline) {
  let urls = solanaRpcUpstreams();
  const call = async (method, params) => {
    const left = deadline - Date.now();
    if (left < 250) throw new Error("the read ran out of time");
    const tried = urls;
    const res = await solanaRpcFetch(
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) },
      // With no spare to save time for, the one upstream has all that is left.
      { urls: tried, timeoutMs: tried.length > 1 ? Math.min(left, TRY_MS) : left, budgetMs: left },
    );
    if (res.upstream > 1) urls = [...tried.slice(res.upstream - 1), ...tried.slice(0, res.upstream - 1)];
    if (!res.ok) throw new Error(`solana rpc ${res.status}`);
    const json = await res.json();
    if (json.error || !("result" in json)) throw new Error(`solana rpc did not answer ${method}`);
    return json.result;
  };
  /** What is left of the read's budget, for a walk that must not begin what it cannot finish. */
  call.left = () => deadline - Date.now();
  return call;
}

function account(v) {
  if (v === null) return null;
  if (!v || !Array.isArray(v.data) || v.data[1] !== "base64" || typeof v.owner !== "string") throw new Error("solana rpc answered an account without data");
  return { owner: v.owner, data: Uint8Array.from(Buffer.from(v.data[0], "base64")) };
}

async function accounts(rpc, addresses) {
  const r = await rpc("getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }]);
  if (!Array.isArray(r?.value) || r.value.length !== addresses.length) throw new Error("getMultipleAccounts: no value list");
  return r.value.map(account);
}

/** Every account of the share token the wallet owns (brickRead.ts lpShareHeld): any entry it did not expect throws. */
async function sharesHeld(rpc, wallet, lpMint) {
  const r = await rpc("getTokenAccountsByOwner", [wallet, { mint: lpMint }, { encoding: "base64", commitment: "confirmed" }]);
  if (!Array.isArray(r?.value)) throw new Error("getTokenAccountsByOwner: no value list");
  return r.value.map((item) => {
    if (typeof item?.pubkey !== "string") throw new Error("getTokenAccountsByOwner: an entry carried no pubkey");
    const a = account(item.account);
    if (!a || (a.owner !== TOKEN_PROGRAM && a.owner !== TOKEN_2022_PROGRAM)) throw new Error("getTokenAccountsByOwner: an entry is not a token account");
    if (a.data.length < 72) throw new Error("getTokenAccountsByOwner: an entry is too short to be a token account");
    if (key(a.data, 0) !== lpMint) throw new Error("getTokenAccountsByOwner: an entry is of another token");
    if (key(a.data, 32) !== wallet) throw new Error("getTokenAccountsByOwner: an entry belongs to another wallet");
    return { address: item.pubkey, amount: view(a.data).getBigUint64(64, true) };
  });
}

/** How many pages the walk may read: the BRICK_PAGES knob, from 1 (one page, the read as it was) to HISTORY_PAGES. */
export function historyPages(env = process.env) {
  const asked = Math.trunc(Number(env.BRICK_PAGES));
  return asked >= 1 ? Math.min(asked, HISTORY_PAGES) : HISTORY_PAGES;
}

/**
 * The day's proof over the share account's history, newest first: a page at a time, each read in rounds and
 * stopped at the start it finds. A wallet that adds often puts its start past the newest page, so the walk
 * reads on with `before`, to historyPages() pages or a short one. A later page, and each round of it, is begun
 * only with a whole try left of the read's budget: without it the day is none, as one page answered it, never
 * a failed read. The first page is read as it always was.
 */
async function readLitSince(rpc, share, held, chainNow) {
  const pages = historyPages();
  const entries = [];
  let before;
  for (let page = 0; page < pages; page++) {
    const later = page > 0;
    if (later && rpc.left() < TRY_MS) return null;
    const sigs = await rpc("getSignaturesForAddress", [share.lpAccount, { limit: HISTORY_PAGE, ...(later ? { before } : {}), commitment: "confirmed" }]);
    if (!Array.isArray(sigs) || sigs.length > HISTORY_PAGE) throw new Error("getSignaturesForAddress: no page");
    for (const s of sigs) if (typeof s?.signature !== "string") throw new Error("getSignaturesForAddress: an entry carried no signature");
    for (let i = 0; i < sigs.length; i += TX_ROUND) {
      if (later && rpc.left() < TRY_MS) return null;
      const round = sigs.slice(i, i + TX_ROUND);
      const raws = await Promise.all(round.map((s) => rpc("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }])));
      for (const raw of raws) entries.push(classifyEntry(raw === null ? null : parseTx(raw), share));
      const since = litSince(entries, held, chainNow);
      if (since !== undefined) return since;
    }
    // A short page is the account's whole history: there is no older start to find.
    if (sigs.length < HISTORY_PAGE) return null;
    before = sigs[sigs.length - 1].signature;
  }
  return null;
}

// ── the trades: the volume counter's row for each swap (migration 034) ────────────────────

/** The counter runs every five minutes: a count whose last finished run is older than this is not given. */
export const TRADES_FRESH_S = 15 * 60;
/** One try of the two database reads. */
export const DB_TRY_MS = 1500;

/**
 * The swaps through the pool after `since` (the second the shares went in: a swap in that same
 * second may have come before them, so it is not counted), from the volume counter's rows
 * (scripts/venue-volume.mjs keepPoolSwaps). Null, never a guess, unless every swap since then is
 * a row: no database, a pool the counter's marks do not cover since then, a counter with no
 * finished run in TRADES_FRESH_S, or a read that fails. A null is "not counted": the island
 * waits, and the add's picture does not need it.
 */
export async function countTrades(pool, since, chainNow, { deadline = Date.now() + READ_BUDGET_MS, fetchImpl = globalThis.fetch } = {}) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  const left = deadline - Date.now();
  if (!url || !key || left < 250) return null;
  const get = (path, headers = {}) =>
    fetchImpl(`${url}/rest/v1/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(Math.min(left, DB_TRY_MS)),
    });
  try {
    const p = encodeURIComponent(pool);
    const [counter, swaps] = await Promise.all([
      get("venue_volume?source=eq.solana-pools&select=counted_to,cursor"),
      get(`venue_pool_swaps?pool=eq.${p}&block_time=gt.${since}&select=signature&limit=1`, { Prefer: "count=exact" }),
    ]);
    if (counter.status !== 200 || (swaps.status !== 200 && swaps.status !== 206)) return null;
    const rows = await counter.json();
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    const countedTo = Math.floor(Date.parse(row?.counted_to ?? "") / 1000);
    if (!Number.isSafeInteger(countedTo) || chainNow - countedTo > TRADES_FRESH_S) return null;
    // The mark must be this pool's, still at its cursor entry, and from no later than the shares.
    const mark = row.cursor?.kept?.[pool];
    if (!mark || typeof mark.at !== "string" || mark.at !== row.cursor[pool] || !Number.isSafeInteger(mark.from) || mark.from < 0 || mark.from > since) return null;
    const total = /\/(\d+)$/.exec(swaps.headers.get("content-range") ?? "")?.[1];
    return total === undefined ? null : Number(total);
  } catch (err) {
    console.error("brick trades:", logSafe(err));
    return null;
  }
}

/** The answer for one pool and wallet, every field, or a throw. `{ notPool }` when the pool is not one of the program's. */
export async function readFloor(pool, wallet, { programId = CP_SWAP_PROGRAM, deadline = Date.now() + READ_BUDGET_MS } = {}) {
  const rpc = rpcWithin(deadline);
  const [poolAccount, clock] = await accounts(rpc, [pool, CLOCK_SYSVAR]);
  const p = poolAccount?.owner === programId ? decodeFloorPool(poolAccount.data) : null;
  if (!p) return { notPool: poolAccount ? "This address is not a pool of memetics.finance." : "No pool at this address." };
  if (!clock || clock.owner !== SYSVAR_OWNER || clock.data.length < 40) throw new Error("the chain's clock did not read");
  const chainNow = Number(view(clock.data).getBigInt64(32, true));
  const coin = floorCoin(p.token0Mint, p.token1Mint);
  if (!coin) return { notPool: "This pool pairs no coin the venue quotes." };
  const [[configAccount], shares] = await Promise.all([accounts(rpc, [p.ammConfig]), sharesHeld(rpc, wallet, p.lpMint)]);
  const config = configAccount?.owner === programId ? decodeFloorConfig(configAccount.data) : null;
  const keeps = config ? floorKeepsPct(config) : null;
  if (keeps === null || !Number.isFinite(keeps)) throw new Error("the pool's fee tier did not read");
  const lit = shares.some((s) => s.amount > 0n);
  let since = null;
  const holding = shares.filter((s) => s.amount > 0n);
  // Shares in more than one account have no one day: null, never a guess.
  if (holding.length === 1) {
    const share = { pool, vault0: p.token0Vault, vault1: p.token1Vault, lpAccount: holding[0].address, lpMint: p.lpMint, owner: wallet, programId };
    since = await readLitSince(rpc, share, holding[0].amount, chainNow);
  }
  const trades = since === null ? null : await countTrades(pool, since, chainNow, { deadline });
  return { pool, wallet, coin, lit, lit_since_unix: since, trades, floor_keeps_pct: keeps, as_of_unix: chainNow };
}

function setBrickHeaders(res) {
  // Public by design: the island reads it from its own server, with no Origin.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

/** `programId` is for tests; the site serves the live pool program only. */
export async function handleBrick(req, res, { programId = CP_SWAP_PROGRAM } = {}) {
  setBrickHeaders(res);
  // Dark, and every refusal, is never kept: an add lights a brick seconds later.
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }
  // A malformed link costs nothing: it is refused before any limiter is charged.
  const asked = resolveBrick(req.query);
  if (!asked) return res.status(400).json({ error: "Malformed brick link" });
  // A read costs at most 24 chain calls (a lit brick: 4, and one page of 20 transactions) and, with a day, two
  // database reads; a position's 3 calls, so
  // the caps are lower than the position's. Both are knobs: BRICK_IP_RPM (30) and BRICK_GLOBAL_RPM (120).
  // A start older than one page is read on for (readLitSince): 21 more chain calls a page, 108 at the most in a
  // read. BRICK_PAGES (5) is that knob; at 1 the read is one page, as the line above counts it.
  const perCaller = await checkRateLimit(req, res, { limit: Number(process.env.BRICK_IP_RPM) || 30, windowSec: 60, identifier: "brick-ip" });
  if (!perCaller) return;
  for (const h of ["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"]) res.removeHeader?.(h);
  const underCap = await checkGlobalLimit(res, { limit: Number(process.env.BRICK_GLOBAL_RPM) || 120, windowSec: 60, identifier: "brick" });
  if (!underCap) return;

  let timer;
  try {
    const out = await Promise.race([
      readFloor(asked.pool, asked.wallet, { programId }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("the read ran out of time")), READ_BUDGET_MS);
      }),
    ]);
    if (out.notPool) return res.status(404).json({ error: out.notPool, program: programId });
    if (out.lit) res.setHeader("Cache-Control", "public, s-maxage=30");
    return res.status(200).json(out);
  } catch (err) {
    console.error("brick:", logSafe(err));
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "The floor could not be read from the chain just now. Try again shortly." });
  } finally {
    clearTimeout(timer);
  }
}
