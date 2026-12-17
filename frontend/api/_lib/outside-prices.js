// The outside price of every listed pool's token, read on a clock for everyone. Vercel's cron
// calls `handleOutsidePricesRun` (api/outside-prices-run.js); one run at a time holds the lock,
// prices each token as outsidePrice.ts does (0.05 SOL in, the sale back at `probeAmount`, the
// geometric mean) and stores the list (outside-prices-store.js). A visitor's request never comes
// here. Jupiter's calls are PACED to the key's plan, one after another, never a burst. A token
// the loop cannot price is `unread` with its last good read beside it.

import { randomUUID, timingSafeEqual } from "node:crypto";
import { base58 } from "@scure/base";
import { readBoundedText } from "./bodycap.js";
import { defaultStore } from "./outside-prices-store.js";
import { logSafe } from "./logSafe.js";
import { solanaRpcFetch, solanaRpcUpstreams } from "./solanaUpstreams.js";
import { CP_SWAP_PROGRAM, OFFSETS, POOL_DISCRIMINATOR_B58, POOL_STATE_LEN, WSOL_MINT, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./pool-index.js";
import { RANGE_PROGRAM } from "./venueTvl.js";
import { PRICE_IDS_MAX } from "../../scripts/lib/venue-volume-chain.mjs";

/** The buy's size, as outsidePrice.ts has it. */
export const PROBE_LAMPORTS = 50_000_000n;
/** A price older than this is said with its age, never compared (the browser's rule too, FRESH_FOR_MS in sharedPrices.ts). */
export const FRESH_FOR_MS = 10 * 60_000;
/** More tokens than this is a venue the loop cannot price in one function run. */
export const MAX_MINTS = 24;
export const MAX_POOLS = 200;
export const MAX_ROUTE_POOLS = 40;
/** The loop stops asking Jupiter after this long (vercel.json gives the run 90 s); what is left is said as unread. */
export const LOOP_BUDGET_MS = 50_000;
const RPC_TIMEOUT_MS = 8_000;
const JUPITER_TIMEOUT_MS = 8_000;
const SCAN_CAP_BYTES = 2 * 1024 * 1024;
/** Jupiter's own "no market" codes, as api/aggregator.js reads them. */
const NO_ROUTE_CODES = ["TOKEN_NOT_TRADABLE", "NO_ROUTES_FOUND", "COULD_NOT_FIND_ANY_ROUTE"];
const OUR_PROGRAMS = new Set([CP_SWAP_PROGRAM, RANGE_PROGRAM]);
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);

/** This instance's last good read per token. A run seeds it from the stored list first (`seedOutsidePrices`). */
const lastGood = new Map();
/** When this instance last asked Jupiter for each token, whatever the answer. */
const lastAsked = new Map();
/** The last dollar prices this instance read (price/v3, one call for every token and SOL), with when. */
let lastUsd = null;
/** Tests only. */
export function __resetOutsidePrices() {
  lastGood.clear();
  lastAsked.clear();
  lastUsd = null;
}

/**
 * The order one loop prices in. The tokens this instance asked about longest ago go first, a
 * token never asked counting as longest ago, so the tail the budget cut off in one loop is first
 * in the next. Before this the order was the pool list's, every loop, and the same tail ran out
 * of time every loop: BAYLA's Add form never opened (the walk of 2026-11-05). Where tokens tie
 * (every token, on a cold instance) the island's coins go first, in FIRST_MINTS order (island
 * answer twenty-seven, cut 2), and the rest keep the list's order turned to start at a place that
 * moves each minute, so cold instances do not starve the same tail either.
 */
export function pricingOrder(all, asked, nowMs) {
  if (all.length === 0) return [];
  const first = FIRST_MINTS.filter((m) => all.includes(m));
  const rest = all.filter((m) => !FIRST_MINTS.includes(m));
  const turn = rest.length === 0 ? 0 : Math.floor(nowMs / 60_000) % rest.length;
  const turned = [...first, ...rest.slice(turn), ...rest.slice(0, turn)];
  const at = (mint) => asked.get(mint) ?? -Infinity;
  return turned
    .map((mint, i) => ({ mint, i }))
    .sort((a, b) => (at(a.mint) === at(b.mint) ? a.i - b.i : at(a.mint) < at(b.mint) ? -1 : 1))
    .map((x) => x.mint);
}

/** The sale's amount: the buy's return rounded to two significant figures, so the sale's quote repeats. */
export function probeAmount(out) {
  if (typeof out !== "bigint" || out <= 0n) return 0n;
  const s = out.toString();
  if (s.length <= 2) return out;
  const head = BigInt(s.slice(0, 2));
  const rest = s.slice(2);
  const rounded = rest.charCodeAt(0) >= 53 /* '5' */ ? head + 1n : head;
  return rounded * 10n ** BigInt(rest.length);
}

/** SOL a whole token: the geometric mean of the buy's price and the sale's, each at its own amount. */
export function midPrice({ tokensOut, probe, lamportsBack, decimals }) {
  const bought = Number(tokensOut) / 10 ** decimals;
  const sold = Number(probe) / 10 ** decimals;
  if (!(bought > 0) || !(sold > 0)) return null;
  const buyPrice = Number(PROBE_LAMPORTS) / 1e9 / bought;
  const sellPrice = Number(lamportsBack) / 1e9 / sold;
  const mid = Math.sqrt(buyPrice * sellPrice);
  return Number.isFinite(mid) && mid > 0 ? mid : null;
}

/** Milliseconds between two Jupiter calls on this key's plan, with a tenth of a second to spare. */
export function spacingMs(env = process.env) {
  const rate = Number(env.JUPITER_RATE_PER_SEC);
  const perSec = Number.isFinite(rate) && rate > 0 ? Math.min(rate, 50) : 1;
  return Math.ceil(1000 / perSec) + 100;
}

/** Jupiter's two hosts, by the names the run's log uses: `keyed` carries the key, `keyless` none. */
function jupiterUpstream(env) {
  const key = (env.JUPITER_API_KEY || "").trim();
  const keyless = { name: "keyless", base: "https://lite-api.jup.ag", headers: {}, fallback: null };
  if (!key) return keyless;
  return { name: "keyed", base: "https://api.jup.ag", headers: { "x-api-key": key }, fallback: keyless };
}

/** What one call's answer was, for the log: never the answer's body, never a header. */
function saidOf(answer) {
  if (answer.kind === "ok") return "answered";
  if (answer.kind === "no-route") return "no route";
  if (answer.status === 0) return "did not answer";
  return answer.status >= 400 ? `refused ${answer.status}` : "answered nothing usable";
}

/** One log line for one quote or dollar read: each host asked and what it said, in order. */
function triesLine(what, tries) {
  return `${what}: ${tries.map((t) => `${t.host} ${t.said}`).join(", then ")}`;
}

function isAddress(s) {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  try {
    return base58.decode(s).length === 32;
  } catch {
    return false;
  }
}

async function solanaRpc(method, params, fetchImpl, env, capBytes = SCAN_CAP_BYTES) {
  // The keyed upstream, then the spares when it cannot answer (solanaUpstreams.js).
  const res = await solanaRpcFetch(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    { fetchImpl, urls: solanaRpcUpstreams(env), timeoutMs: RPC_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`the chain answered HTTP ${res.status}`);
  const { text, truncated } = await readBoundedText(res, capBytes);
  if (truncated) throw new Error("the chain's answer was over the cap");
  const parsed = JSON.parse(text);
  if (parsed?.error) throw new Error(`the chain answered an error (${String(parsed.error.code ?? "")})`);
  if (!parsed || !("result" in parsed)) throw new Error("the chain's answer carried no result");
  return parsed.result;
}

/** Every venue pool's two mints (the cp-swap program; range pools read their own coins' prices from this list too). */
export async function listPoolMints(fetchImpl, env) {
  const start = Math.min(OFFSETS.token0Mint, OFFSETS.token1Mint);
  const length = 64;
  const result = await solanaRpc(
    "getProgramAccounts",
    [
      CP_SWAP_PROGRAM,
      {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: start, length },
        filters: [{ dataSize: POOL_STATE_LEN }, { memcmp: { offset: 0, bytes: POOL_DISCRIMINATOR_B58 } }],
      },
    ],
    fetchImpl,
    env,
  );
  if (!Array.isArray(result)) throw new Error("the pool list carried no list");
  if (result.length > MAX_POOLS) throw new Error(`more than ${MAX_POOLS} pools`);
  const key = (d, at) => base58.encode(Uint8Array.from(d.subarray(at - start, at - start + 32)));
  return result.map((item) => {
    const b64 = item?.account?.data?.[0];
    const d = typeof b64 === "string" ? Buffer.from(b64, "base64") : null;
    if (!d || d.length !== length) throw new Error("the pool list carried a wrong-sized slice");
    return { pool: String(item?.pubkey ?? ""), mints: [key(d, OFFSETS.token0Mint), key(d, OFFSETS.token1Mint)] };
  });
}

/**
 * Read before any other token (island answer twenty-seven, cut 2): the Solana rooms' coins
 * with a venue pool, in src/lib/bungalows.ts's order (BAYLA, BOBO, SOY, BRAINLET, RIZZ; a test
 * pins the list), then USDC and USDT. The loop ran out of time on whatever the chain listed
 * last, and the island's own coin was among them every run.
 */
export const FIRST_MINTS = Object.freeze([
  "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump", // BAYLA
  "4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump", // BOBO
  "8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump", // SOY
  "4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump", // BRAINLET
  "5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k", // RIZZ
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

/** The tokens to price: every mint in a pool that is not SOL, each once; FIRST_MINTS first, then the rest in the order first seen. */
export function tokensOf(pools) {
  const seen = new Set();
  const out = [];
  for (const p of pools) {
    for (const m of p.mints) {
      if (m === WSOL_MINT || seen.has(m)) continue;
      seen.add(m);
      out.push(m);
    }
  }
  const first = FIRST_MINTS.filter((m) => seen.has(m));
  return [...first, ...out.filter((m) => !FIRST_MINTS.includes(m))];
}

/** Each mint's decimals, read from its account; a mint not under a token program is left out. */
async function readDecimals(mints, fetchImpl, env) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const result = await solanaRpc("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 44, length: 1 } }], fetchImpl, env);
    const value = result?.value;
    if (!Array.isArray(value) || value.length !== chunk.length) throw new Error("the mints' accounts were not all read");
    chunk.forEach((mint, j) => {
      const acc = value[j];
      const b64 = acc?.data?.[0];
      if (!acc || !TOKEN_PROGRAMS.has(acc.owner) || typeof b64 !== "string") return;
      const d = Buffer.from(b64, "base64");
      if (d.length === 1) out.set(mint, d[0]);
    });
  }
  return out;
}

/** The owner program of each route pool, or null for one the chain does not hold. */
async function readOwners(pools, fetchImpl, env) {
  const out = new Map();
  for (let i = 0; i < pools.length; i += 100) {
    const chunk = pools.slice(i, i + 100);
    const result = await solanaRpc("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }], fetchImpl, env);
    const value = result?.value;
    if (!Array.isArray(value) || value.length !== chunk.length) throw new Error("the route's pools were not all read");
    chunk.forEach((p, j) => out.set(p, value[j]?.owner ?? null));
  }
  return out;
}

/** One ExactIn quote. `ok` with the amount out and the pools it came through; `no-route` is Jupiter's own answer; `refused` is anything else. */
async function quote(up, inputMint, outputMint, amount, fetchImpl) {
  const qs = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amount.toString(),
    slippageBps: "50",
    swapMode: "ExactIn",
    restrictIntermediateTokens: "true",
    instructionVersion: "V2",
  });
  let res;
  try {
    res = await fetchImpl(`${up.base}/swap/v1/quote?${qs.toString()}`, { headers: { Accept: "application/json", ...up.headers }, signal: AbortSignal.timeout(JUPITER_TIMEOUT_MS) });
  } catch (e) {
    return { kind: "refused", status: 0, detail: `Jupiter did not answer (${logSafe(e?.message ?? String(e))})` };
  }
  const { text } = await readBoundedText(res, 256 * 1024);
  if (res.status === 400) {
    try {
      const b = JSON.parse(text);
      if (typeof b?.errorCode === "string" && NO_ROUTE_CODES.includes(b.errorCode)) return { kind: "no-route" };
    } catch {
      /* not JSON: refused below */
    }
  }
  if (!res.ok) return { kind: "refused", status: res.status, detail: `Jupiter did not give a price (HTTP ${res.status})` };
  let q;
  try {
    q = JSON.parse(text);
  } catch {
    return { kind: "refused", status: res.status, detail: "Jupiter's answer was not JSON" };
  }
  if (q?.inputMint !== inputMint || q?.outputMint !== outputMint || q?.inAmount !== amount.toString()) return { kind: "refused", status: res.status, detail: "Jupiter answered for a different trade" };
  if (typeof q.outAmount !== "string" || !/^\d{1,30}$/.test(q.outAmount)) return { kind: "refused", status: res.status, detail: "Jupiter answered without an amount" };
  const out = BigInt(q.outAmount);
  if (out <= 0n) return { kind: "refused", status: res.status, detail: "Jupiter quoted nothing back" };
  if (!Array.isArray(q.routePlan) || q.routePlan.length === 0) return { kind: "refused", status: res.status, detail: "Jupiter answered without the pools its price came from" };
  const pools = [];
  for (const step of q.routePlan) {
    const key = step?.swapInfo?.ammKey;
    if (!isAddress(key)) return { kind: "refused", status: res.status, detail: "Jupiter named a pool its price came from that is not an address" };
    pools.push(key);
  }
  return { kind: "ok", out, pools };
}

/** After a 429 the key is shared with the site's other calls: one more try, after at least this long. */
export const RETRY_AFTER_429_MS = 2000;

/**
 * A quote on the keyed host, then once on the keyless one when the keyed gateway refuses it
 * (as api/aggregator.js falls back); a 429 from either host is tried once more after a pause.
 */
async function quoteWithFallback(up, inputMint, outputMint, amount, fetchImpl, pace, tries = []) {
  const ask = async (host, atLeast = 0) => {
    await pace(atLeast);
    const answer = await quote(host, inputMint, outputMint, amount, fetchImpl);
    tries.push({ host: host.name, said: saidOf(answer) });
    return answer;
  };
  let answer = await ask(up);
  if (answer.kind === "refused" && up.fallback && [401, 403, 404, 429].includes(answer.status)) {
    answer = await ask(up.fallback);
    if (answer.kind !== "refused" || answer.status !== 429) return answer;
    return ask(up.fallback, RETRY_AFTER_429_MS);
  }
  if (answer.kind === "refused" && answer.status === 429) return ask(up, RETRY_AFTER_429_MS);
  return answer;
}

/**
 * Every token's dollar price and SOL's, for the list's $ figures (poolList.ts readMarketPrices):
 * one price/v3 call, or one per PRICE_IDS_MAX ids for a longer list, paced like every other call.
 * Null when any call could not be read, so a list half read is never taken for a whole one; a
 * 429 is tried once more after a pause.
 */
export async function readUsd(up, ids, fetchImpl, pace, tries = []) {
  const out = {};
  for (let i = 0; i < ids.length; i += PRICE_IDS_MAX) {
    const usd = await readUsdTurn(up, ids.slice(i, i + PRICE_IDS_MAX), fetchImpl, pace, tries);
    if (!usd) return null;
    Object.assign(out, usd);
  }
  return out;
}

async function readUsdTurn(up, ids, fetchImpl, pace, tries) {
  const read = async (host) => {
    let res;
    try {
      res = await fetchImpl(`${host.base}/price/v3?ids=${ids.join(",")}`, { headers: { Accept: "application/json", ...host.headers }, signal: AbortSignal.timeout(JUPITER_TIMEOUT_MS) });
    } catch {
      return { kind: "refused", status: 0 };
    }
    if (!res.ok) return { kind: "refused", status: res.status };
    const { text } = await readBoundedText(res, 256 * 1024);
    try {
      const body = JSON.parse(text);
      const out = {};
      for (const [mint, v] of Object.entries(body ?? {})) {
        if (v && typeof v.usdPrice === "number" && Number.isFinite(v.usdPrice) && v.usdPrice > 0) out[mint] = v.usdPrice;
      }
      return { kind: "ok", usd: out };
    } catch {
      return { kind: "refused", status: res.status };
    }
  };
  const ask = async (host, atLeast = 0) => {
    await pace(atLeast);
    const answer = await read(host);
    tries.push({ host: host.name, said: saidOf(answer) });
    return answer;
  };
  let a = await ask(up);
  if (a.kind === "refused" && up.fallback && [401, 403, 404, 429].includes(a.status)) a = await ask(up.fallback);
  if (a.kind === "refused" && a.status === 429) a = await ask(up.fallback ?? up, RETRY_AFTER_429_MS);
  return a.kind === "ok" ? a.usd : null;
}

/** Waits so that calls are at least `spacing` apart; `atLeast` asks for that long a pause before this one, from now. */
function pacer(spacing, sleep) {
  let last = 0;
  return async (atLeast = 0) => {
    const wait = Math.max(last + spacing - Date.now(), atLeast);
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}

/**
 * The loop: every listed token's price. Never throws for one token; throws when the pool
 * list or the chain cannot be read at all.
 */
export async function readOutsidePrices({ fetchImpl, env = process.env, nowMs = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const t0 = nowMs();
  // Each call to Jupiter, by host and what it said: one line a quote, and the run's totals.
  const tally = {};
  const noted = (what, tries) => {
    for (const t of tries) tally[`${t.host} ${t.said}`] = (tally[`${t.host} ${t.said}`] ?? 0) + 1;
    if (tries.length > 0) log(triesLine(what, tries));
  };
  const pools = await listPoolMints(fetchImpl, env);
  const all = tokensOf(pools);
  // The first MAX_MINTS in pricing order are priced; the rest are said as unread, never dropped in silence.
  const order = pricingOrder(all, lastAsked, t0);
  const mints = order.slice(0, MAX_MINTS);
  const decimals = await readDecimals(mints, fetchImpl, env);
  const up = jupiterUpstream(env);
  const pace = pacer(spacingMs(env), sleep);
  const prices = {};
  const unread = (mint, detail) => {
    const last = lastGood.get(mint) ?? null;
    prices[mint] = { state: "unread", detail, last };
  };
  // The dollar prices first: one call for every token and SOL, the cheapest read and the list's $ figures; the last good read stands when it fails.
  if (mints.length > 0) {
    const asked = [...mints, WSOL_MINT];
    const tries = [];
    const usd = await readUsd(up, asked, fetchImpl, pace, tries);
    noted(`dollar prices of ${asked.length} coins`, tries);
    if (usd && Object.keys(usd).length > 0) lastUsd = { usd, read_at: nowMs(), asked };
  }
  const fresh = [];
  for (const mint of order.slice(MAX_MINTS)) unread(mint, `beyond the ${MAX_MINTS} tokens one loop prices`);
  for (const mint of mints) {
    const d = decimals.get(mint);
    if (d === undefined) {
      unread(mint, "the token's decimals were not read");
      continue;
    }
    if (nowMs() - t0 > LOOP_BUDGET_MS) {
      unread(mint, "the loop ran out of time before this token");
      continue;
    }
    lastAsked.set(mint, nowMs());
    const buyTries = [];
    const buy = await quoteWithFallback(up, WSOL_MINT, mint, PROBE_LAMPORTS, fetchImpl, pace, buyTries);
    noted(`buy ${mint}`, buyTries);
    if (buy.kind === "no-route") {
      prices[mint] = { state: "no-route", read_at: nowMs() };
      continue;
    }
    if (buy.kind !== "ok") {
      unread(mint, buy.detail);
      continue;
    }
    const probe = probeAmount(buy.out);
    const sellTries = [];
    const sell = await quoteWithFallback(up, mint, WSOL_MINT, probe, fetchImpl, pace, sellTries);
    noted(`sell ${mint}`, sellTries);
    if (sell.kind === "no-route") {
      unread(mint, "Jupiter priced a buy but not the sale back");
      continue;
    }
    if (sell.kind !== "ok") {
      unread(mint, sell.detail);
      continue;
    }
    const routePools = [...new Set([...buy.pools, ...sell.pools])];
    if (routePools.length > MAX_ROUTE_POOLS) {
      unread(mint, "Jupiter's price came through more pools than we can check");
      continue;
    }
    const mid = midPrice({ tokensOut: buy.out, probe, lamportsBack: sell.out, decimals: d });
    if (mid === null) {
      unread(mint, "Jupiter's quotes did not give a usable price");
      continue;
    }
    fresh.push({ mint, mid, probe, routePools, read_at: nowMs() });
  }
  // The pools behind every fresh price, read from the chain in one go: ours is not an outside price.
  if (fresh.length > 0) {
    const all = [...new Set(fresh.flatMap((f) => f.routePools))];
    let owners;
    try {
      owners = await readOwners(all, fetchImpl, env);
    } catch (e) {
      for (const f of fresh) unread(f.mint, `the pools behind Jupiter's price could not be checked (${logSafe(e?.message ?? String(e))})`);
      owners = null;
    }
    if (owners) {
      for (const f of fresh) {
        if (f.routePools.some((p) => OUR_PROGRAMS.has(owners.get(p)))) {
          unread(f.mint, "Jupiter's price came through our own pools, so it is not an outside price");
          continue;
        }
        const entry = { sol_per_token: f.mid, read_at: f.read_at, probe: f.probe.toString(), pools: f.routePools };
        lastGood.set(f.mint, entry);
        prices[f.mint] = { state: "ok", ...entry };
      }
    }
  }
  const okCount = Object.values(prices).filter((p) => p.state === "ok" || p.state === "no-route").length;
  // When each listed token was last asked: the next run's order, on whichever instance it lands.
  const asked = Object.fromEntries(all.filter((m) => lastAsked.has(m)).map((m) => [m, lastAsked.get(m)]));
  return { read_at: nowMs(), mints: all.length, okCount, prices, usd: lastUsd?.usd ?? null, usd_read_at: lastUsd?.read_at ?? null, usd_asked: lastUsd?.asked ?? null, asked, tally };
}

/**
 * A run starts from the stored list, so a cold instance knows what a warm one did: each token's
 * last good read, when each was last asked, and the dollar prices. The newer of the two stands.
 */
export function seedOutsidePrices(doc) {
  if (!doc || typeof doc !== "object") return;
  for (const [mint, p] of Object.entries(doc.prices ?? {})) {
    const good = p?.state === "ok" ? { sol_per_token: p.sol_per_token, read_at: p.read_at, probe: p.probe, pools: p.pools } : p?.state === "unread" ? p.last : null;
    if (!good || !(good.sol_per_token > 0) || typeof good.read_at !== "number") continue;
    if (!(lastGood.get(mint)?.read_at >= good.read_at)) lastGood.set(mint, good);
  }
  for (const [mint, at] of Object.entries(doc.asked ?? {})) {
    if (typeof at === "number" && !(lastAsked.get(mint) >= at)) lastAsked.set(mint, at);
  }
  if (doc.usd && typeof doc.usd === "object" && typeof doc.usd_read_at === "number" && !(lastUsd?.read_at >= doc.usd_read_at)) {
    lastUsd = { usd: doc.usd, read_at: doc.usd_read_at, asked: Array.isArray(doc.usd_asked) ? doc.usd_asked : null };
  }
}

function bearerMatches(req, secret) {
  const got = Buffer.from(String(req.headers?.authorization || ""));
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * GET /api/outside-prices-run, Vercel's cron only (Authorization: Bearer CRON_SECRET): one loop,
 * stored. A run that does not get the lock reads nothing; without CRON_SECRET or the store it
 * refuses (503). A loop that priced nothing, or a list the store did not take, leaves the
 * stored list standing and answers 502.
 */
export async function handleOutsidePricesRun(req, res, { store = defaultStore(), fetchImpl = globalThis.fetch, env = process.env, nowMs = () => Date.now(), sleep, token = randomUUID() } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const secret = (env.CRON_SECRET || "").trim();
  if (!secret) return res.status(503).json({ error: "The price run is not set up." });
  if (!bearerMatches(req, secret)) return res.status(401).json({ error: "Not allowed." });
  const say = (line) => console.log(`[outside-prices-run] ${line}`);
  const why = (e) => logSafe(e?.message ?? String(e));
  if (!store) {
    say("no store is set up, so no loop ran");
    return res.status(503).json({ ok: false, ran: false, reason: "The price list's store is not set up." });
  }
  let mine;
  try {
    mine = await store.acquire(token);
  } catch (e) {
    say(`the lock could not be asked for, so no loop ran (${why(e)})`);
    return res.status(503).json({ ok: false, ran: false, reason: "The store did not answer." });
  }
  if (!mine) {
    say("another run holds the lock, so this one ran no loop");
    return res.status(200).json({ ok: true, ran: false, reason: "Another run holds the lock." });
  }
  const t0 = nowMs();
  try {
    try {
      seedOutsidePrices(await store.read());
    } catch (e) {
      say(`the stored list could not be read first (${why(e)})`);
    }
    let read;
    try {
      read = await readOutsidePrices({ fetchImpl, env, nowMs, log: say, ...(sleep ? { sleep } : {}) });
    } catch (e) {
      say(`the loop stopped: ${why(e)}`);
      return res.status(502).json({ ok: false, ran: true, wrote: false, reason: why(e) });
    }
    for (const [mint, p] of Object.entries(read.prices)) if (p.state === "unread") say(`unread ${mint}: ${p.detail}`);
    const calls = Object.entries(read.tally).map(([k, n]) => `${k} x${n}`).join(", ");
    say(`priced ${read.okCount} of ${read.mints} in ${Math.round((nowMs() - t0) / 1000)} s; ${calls || "Jupiter was not asked"}`);
    if (read.mints > 0 && read.okCount === 0) {
      say("nothing was priced, so the stored list stands");
      return res.status(502).json({ ok: false, ran: true, wrote: false, reason: "Jupiter priced none of the venue's tokens this time." });
    }
    const doc = { v: 1, read_at: read.read_at, fresh_for_ms: FRESH_FOR_MS, probe_lamports: PROBE_LAMPORTS.toString(), prices: read.prices, usd: read.usd, usd_read_at: read.usd_read_at, usd_asked: read.usd_asked, asked: read.asked };
    let wrote = false;
    try {
      wrote = await store.write(doc);
    } catch (e) {
      say(`the store refused the list (${why(e)})`);
    }
    if (!wrote) {
      say("the list was NOT stored; the last stored list stands");
      return res.status(502).json({ ok: false, ran: true, wrote: false, reason: "The store did not take the list." });
    }
    return res.status(200).json({ ok: true, ran: true, wrote: true, mints: read.mints, priced: read.okCount, ms: nowMs() - t0 });
  } finally {
    await store.release(token).catch((e) => say(`the lock was not freed and will lapse by itself (${why(e)})`));
  }
}
