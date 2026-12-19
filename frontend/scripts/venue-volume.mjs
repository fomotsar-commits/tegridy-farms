#!/usr/bin/env node
// Add the swaps that are new since the last run to the venue's all-time volume.
//
// Run every five minutes by Vercel (api/venue-volume-count.js), and every hour by
// .github/workflows/venue-volume.yml as the backup, with SUPABASE_URL and
// SUPABASE_SERVICE_KEY. By hand, from the repo root, with those two set:
//   node frontend/scripts/venue-volume.mjs
// `--dry-run` needs no secrets: it counts every source from zero and writes nothing.
//
// One venue_volume row per source (migration 028) holds its totals and its cursor, written
// together in one request, so a run that fails leaves the row as it was and the next run
// reads the same swaps again. Each new swap is valued in dollars here, once, at the price
// of the run that first sees it, and never revalued. Exit 1 when any source did not finish.
// Our Solana pools' swaps are also kept one row each (venue_pool_swaps, migration 034), before
// their cursor moves, for the brick's count of trades (api/_lib/brick.js).

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { volumeSources } from "../api/_lib/venueVolumePolicy.js";
import { createHouseRegistry } from "../src/lib/house/houseRegistryCore.js";
import {
  EVM_CHAINS,
  HYPEREVM_V3,
  ISLAND_COINS,
  KEPT,
  PRICE_IDS_MAX,
  SOLANA_BOTS,
  SOL_MINT,
  USDC_MINT,
  USDT_MINT,
  evmRpc,
  hyperEvmCounted,
  readEvmChain,
  readHyperEvm,
  readJupiter,
  readNftLoans,
  readSolanaPools,
  solanaRpc,
} from "./lib/venue-volume-chain.mjs";

const REQUIRED = ["SUPABASE_URL", "SUPABASE_SERVICE_KEY"];

/** Each source's reader: (cursor, deps) => { swaps, cursor, countedTo }. */
export const READERS = {
  "solana-pools": async (cursor, d) => keepPoolSwaps(d.db, await readSolanaPools(d.solana, cursor ?? {})),
  jupiter: (cursor, d) => readJupiter(d.solana, cursor ?? {}),
  ethereum: (cursor, d) => readEvmChain(d.evm("ethereum"), EVM_CHAINS.ethereum, cursor, d),
  base: (cursor, d) => readEvmChain(d.evm("base"), EVM_CHAINS.base, cursor, d),
  robinhood: (cursor, d) => readEvmChain(d.evm("robinhood"), EVM_CHAINS.robinhood, cursor, d),
  // Our Uniswap V3 pools on HyperEVM; a source only once deployed (volumeSources).
  hyperevm: (cursor, d) => readHyperEvm(d.evm("hyperevm"), cursor, d),
  "nft-lending": (cursor, d) => readNftLoans(d.evm("ethereum"), cursor, d),
  "nft-orderbook": (cursor, d) => readOrderBookFills(d.db, cursor),
};

const KEEP_PAGE = 500;
const missingTable = (r) => r.status === 404 || r.body?.code === "PGRST205" || r.body?.code === "42P01";

/**
 * A row for each swap in our pools, its pool, signature and time (venue_pool_swaps, migration
 * 034), for the brick's count (api/_lib/brick.js). Kept before the cursor moves past them, and
 * kept again harmlessly when two runs read the same swaps. Any refusal stops the source, so the
 * cursor never moves past a swap that is not kept. Before 034 there is nowhere to keep them: the
 * volume counts as always, and the cursor carries no marks, so the brick says its trades are
 * not counted. With no database (the dry run) nothing is kept.
 */
export async function keepPoolSwaps(db, got) {
  if (!db) return got;
  const rows = got.swaps.filter((s) => s.pool && Number.isSafeInteger(s.at)).map((s) => ({ pool: s.pool, signature: s.id, block_time: s.at }));
  const pages = [];
  for (let i = 0; i < rows.length; i += KEEP_PAGE) pages.push(rows.slice(i, i + KEEP_PAGE));
  // With no swap to keep, the table is still asked for: its marks must not outlive it.
  const asks = pages.length
    ? pages.map((page) => () => db("venue_pool_swaps?on_conflict=pool,signature", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(page) }))
    : [() => db("venue_pool_swaps?select=pool&limit=1")];
  for (const ask of asks) {
    const r = await ask();
    if (missingTable(r)) return { ...got, cursor: { ...got.cursor, [KEPT]: {} }, note: "venue_pool_swaps does not exist yet (migration 034): no swap kept for the brick's count" };
    if (r.status !== (pages.length ? 201 : 200)) throw new Error(`the pool swaps could not be kept (HTTP ${r.status})`);
  }
  return got;
}

// Native ETH, or each chain's WETH: an order-book sale paid in either is ETH-priced.
const ETH_CURRENCIES = new Set([
  "0x0000000000000000000000000000000000000000",
  EVM_CHAINS.ethereum.weth.toLowerCase(),
  EVM_CHAINS.base.weth.toLowerCase(),
]);
const FILL_PAGE = 1000;

// The venue's own wallets (src/lib/house/houseRegistry.json, the list the site labels "House").
// Plain Node will not import a JSON file without an import attribute the repo's lint cannot
// parse yet, so the file is read and handed to the site's own registry logic.
const HOUSE_REGISTRY = new URL("../src/lib/house/houseRegistry.json", import.meta.url);

/** The house wallets, lowercase. Throws when the list cannot be read: the order book then waits. */
export function readHouseWallets(read = () => readFileSync(HOUSE_REGISTRY, "utf8")) {
  return new Set(createHouseRegistry(JSON.parse(read())).houseWallets());
}

/**
 * Sales on our own NFT order book (native_orders, migration 002) since the cursor: each row
 * the order book marked filled, which it does only after reading the sale's OrderFulfilled
 * on chain (api/orderbook.js "fill"). The sale's price is the leg. The cursor is the last
 * fill time read and the orders filled at that very time, so a fill landing in the same
 * millisecond as the last one read is neither skipped nor counted twice. Buying an OpenSea
 * listing here is not on this book and leaves no mark on chain that says it was bought
 * here, so it is not counted.
 *
 * Only a LISTING sold to SOMEONE ELSE is a sale (2026-11-16). The book stored bids as
 * order_type "offer" until that day and could mark one filled, and a listing bought by its
 * own maker moves nothing: either one would let anyone pad the public figure. Such rows are
 * read past (the cursor moves on) and never counted. A sale the venue's own wallet made, as
 * maker or buyer, counts in the one public figure like any other (owner, 2026-11-10: one
 * figure, bots included) and is marked `bot`, so it is also in the internal bot totals.
 */
export async function readOrderBookFills(db, cursor, { houseWallets } = {}) {
  if (!db) throw new Error("the order book needs the database");
  const house = houseWallets ?? readHouseWallets();
  const countedTo = new Date().toISOString();
  let at = cursor?.at ?? null;
  let seen = new Set(cursor?.orders ?? []);
  const swaps = [];
  for (;;) {
    const where = at ? `filled_at=gte.${encodeURIComponent(at)}` : "filled_at=not.is.null";
    const r = await db(
      `native_orders?select=order_hash,price_wei,currency,filled_at,filled_by,maker,order_type&status=eq.filled&${where}&order=filled_at.asc,order_hash.asc&limit=${FILL_PAGE}`,
    );
    if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(`the order book could not be read (HTTP ${r.status})`);
    let fresh = 0;
    for (const row of r.body) {
      if (row.filled_at === at && seen.has(row.order_hash)) continue;
      fresh++;
      if (row.filled_at !== at) {
        at = row.filled_at;
        seen = new Set();
      }
      seen.add(row.order_hash);
      const maker = String(row.maker ?? "").toLowerCase();
      const buyer = String(row.filled_by ?? "").toLowerCase();
      if (row.order_type !== "listing" || !maker || !buyer || maker === buyer) continue;
      const raw = /^[0-9]+$/.test(String(row.price_wei ?? "")) ? BigInt(row.price_wei) : null;
      const eth = ETH_CURRENCIES.has(String(row.currency ?? "").toLowerCase());
      const swap = { leg: raw !== null && eth ? { mint: "WETH", raw } : null, payer: String(row.filled_by ?? ""), id: row.order_hash };
      swaps.push(house.has(maker) || house.has(buyer) ? { ...swap, bot: true } : swap);
    }
    // A full page that was all seen before means more than a page filled in one millisecond.
    if (r.body.length === FILL_PAGE && fresh === 0) throw new Error(`more than ${FILL_PAGE} sales filled at ${at}`);
    if (r.body.length < FILL_PAGE) break;
  }
  // No sale yet: an empty cursor, never null (venue_volume.cursor is NOT NULL; a null made
  // Postgres refuse the first write, and the home page showed no volume, 2026-11-14).
  return { swaps, cursor: at ? { at, orders: [...seen] } : {}, countedTo };
}

const PRICE_SOURCES = {
  SOL: [
    ["https://api.coinbase.com/v2/prices/SOL-USD/spot", (j) => j?.data?.amount],
    ["https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd", (j) => j?.solana?.usd],
  ],
  ETH: [
    ["https://api.coinbase.com/v2/prices/ETH-USD/spot", (j) => j?.data?.amount],
    ["https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd", (j) => j?.ethereum?.usd],
  ],
  // HyperEVM gas and WHYPE, both answered 2026-11-20.
  HYPE: [
    ["https://api.coinbase.com/v2/prices/HYPE-USD/spot", (j) => j?.data?.amount],
    ["https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd", (j) => j?.hyperliquid?.usd],
  ],
};

/**
 * Today's USD price of SOL or ETH from two keyless quotes. One answer is enough; two that
 * differ by more than 3% are refused, because a wrong price would be stored for good.
 */
export async function spotPrice(symbol, fetchImpl) {
  const quotes = [];
  for (const [url, pick] of PRICE_SOURCES[symbol]) {
    try {
      const r = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      const v = Number(pick(r.ok ? await r.json() : null));
      if (Number.isFinite(v) && v > 0) quotes.push(v);
    } catch {
      // the other quote may still answer
    }
  }
  if (!quotes.length) throw new Error(`no ${symbol} price could be read`);
  if (quotes.length === 2 && Math.abs(quotes[0] - quotes[1]) / Math.min(...quotes) > 0.03) {
    throw new Error(`${symbol} quotes disagree: ${quotes.join(" vs ")}`);
  }
  return quotes[0];
}

const ISLAND_BY_MINT = new Map(ISLAND_COINS.map((c) => [c.mint, c]));

/**
 * The island coins' market prices from Jupiter (the keyed host when its server-only key is
 * set), at most PRICE_IDS_MAX coins a read: `{ mint: usd | null }`, null for a coin Jupiter has
 * no price for. Throws when Jupiter cannot be read, so the source is counted on the next run instead.
 */
export async function islandPrices(fetchImpl, key = (process.env.JUPITER_API_KEY || "").trim(), coins = ISLAND_COINS) {
  const hosts = key ? [["https://api.jup.ag", { "x-api-key": key }], ["https://lite-api.jup.ag", {}]] : [["https://lite-api.jup.ag", {}]];
  const out = {};
  for (let i = 0; i < coins.length; i += PRICE_IDS_MAX) {
    const turn = coins.slice(i, i + PRICE_IDS_MAX);
    const ids = turn.map((c) => c.mint).join(",");
    let j;
    let last = "";
    for (const [host, headers] of hosts) {
      try {
        const r = await fetchImpl(`${host}/price/v3?ids=${ids}`, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        j = await r.json();
        break;
      } catch (e) {
        last = `${new URL(host).host} ${e?.message ?? e}`;
      }
    }
    if (j === undefined) throw new Error(`no island coin price could be read (${last})`);
    for (const c of turn) out[c.mint] = Number(j?.[c.mint]?.usdPrice) > 0 ? Number(j[c.mint].usdPrice) : null;
  }
  return out;
}

/**
 * The dollars of one leg. USDC and USDT are dollars; SOL and WETH take today's price, an
 * island coin its market price at its own decimals (null when it has no price).
 */
export function legUsd(leg, prices, coins = ISLAND_COINS) {
  if (!leg) return null;
  if (leg.mint === USDC_MINT || leg.mint === USDT_MINT) return Number(leg.raw) / 1e6;
  if (leg.mint === SOL_MINT) return (Number(leg.raw) / 1e9) * prices.SOL;
  if (leg.mint === "WETH") return (Number(leg.raw) / 1e18) * prices.ETH;
  // HyperEVM: WHYPE at HYPE's price; USD₮0 and USDC (6 decimals) are dollars.
  if (leg.mint === "HYPE") return (Number(leg.raw) / 1e18) * prices.HYPE;
  if (leg.mint === "USD6") return Number(leg.raw) / 1e6;
  const island = coins.find((c) => c.mint === leg.mint);
  if (island) return prices[leg.mint] > 0 ? (Number(leg.raw) / 10 ** island.decimals) * prices[leg.mint] : null;
  return null;
}

/** The price `priceOf` is asked for to value a leg: SOL, ETH, HYPE or an island coin's mint. */
const priceKey = (leg) => (leg?.mint === SOL_MINT ? "SOL" : leg?.mint === "WETH" ? "ETH" : leg?.mint === "HYPE" ? "HYPE" : ISLAND_BY_MINT.has(leg?.mint) ? leg.mint : null);

/**
 * New totals for one source: its old row plus the new swaps, each valued once. `repriced`
 * are swaps already in the row with no dollars (readEvmChain): each one that now has a
 * price adds its dollars and leaves the unpriced count, and none is counted again.
 * A swap is a bot's when its payer is one of `bots`, or when its reader marked it `bot`
 * (the order book marks the venue's own sales, whichever side the house was on).
 */
export async function addUp(row, swaps, priceOf, bots, repriced = []) {
  const prices = {};
  for (const s of [...swaps, ...repriced]) {
    const sym = priceKey(s.leg);
    if (sym && prices[sym] === undefined) prices[sym] = await priceOf(sym);
  }
  let usd = Number(row?.usd ?? 0);
  let botUsd = Number(row?.bot_usd ?? 0);
  let n = Number(row?.swaps ?? 0);
  let unpriced = Number(row?.unpriced ?? 0);
  let botSwaps = Number(row?.bot_swaps ?? 0);
  for (const s of swaps) {
    const v = legUsd(s.leg, prices);
    n++;
    if (v === null) unpriced++;
    else usd += v;
    if (s.bot === true || bots.has(s.payer)) {
      botSwaps++;
      if (v !== null) botUsd += v;
    }
  }
  let found = 0;
  for (const s of repriced) {
    const v = legUsd(s.leg, prices);
    if (v === null) continue;
    found++;
    usd += v;
    if (s.bot === true || bots.has(s.payer)) botUsd += v;
  }
  // More than were counted with no dollars would be counting some twice.
  if (found > Number(row?.unpriced ?? 0)) throw new Error(`${found} swaps to reprice, but only ${Number(row?.unpriced ?? 0)} were counted with no dollars`);
  unpriced -= found;
  const round = (x) => Math.round(x * 1e6) / 1e6;
  return { swaps: n, usd: round(usd), unpriced, bot_swaps: botSwaps, bot_usd: round(botUsd) };
}

function botsOf(source) {
  if (source === "solana-pools" || source === "jupiter") return SOLANA_BOTS;
  return EVM_CHAINS[source]?.bots ?? new Set();
}

// The longest one database call waits: the run's time limit leaves room for two after it.
export const DB_TIMEOUT_MS = 30_000;

export function postgrest(env, fetchImpl) {
  return async (path, init = {}) => {
    const r = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: env.SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(DB_TIMEOUT_MS),
    });
    const text = await r.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // a non-JSON answer is reported by its status below
    }
    return { status: r.status, body };
  };
}

/**
 * Write one source's new row. An existing row is replaced only at the version this run
 * read, so two runs at once cannot both add the same swaps; the loser is refused. A refusal
 * that matched no row is that lost race (`lostRace`): the other run read these swaps too.
 */
async function writeRow(db, row, next) {
  if (row) {
    const r = await db(`venue_volume?source=eq.${encodeURIComponent(row.source)}&version=eq.${row.version}`, {
      method: "PATCH",
      body: JSON.stringify({ ...next, version: row.version + 1 }),
    });
    if (r.status === 200 && Array.isArray(r.body) && r.body.length === 0) {
      throw Object.assign(new Error("another run counted first"), { lostRace: true });
    }
    if (r.status !== 200 || !Array.isArray(r.body) || r.body.length !== 1) {
      throw new Error(`write refused (HTTP ${r.status})`);
    }
    return;
  }
  const r = await db("venue_volume", { method: "POST", body: JSON.stringify({ ...next, version: 1 }) });
  if (r.status !== 201) throw new Error(`first write refused (HTTP ${r.status})`);
}

// Each source stops reading after this long and saves what it read, so a long backfill
// spreads over hourly runs instead of hitting the job's 30-minute timeout. The Vercel run
// passes a shorter `budgetMs` (api/venue-volume-count.js).
const SOURCE_BUDGET_MS = 8 * 60 * 1000;

// The whole run's time, for all sources together. A source's budget above is checked only
// between reads (and the Solana readers never check it), so one stuck RPC call could carry
// the run past the job's limit and lose every source after it. Once this is up, the source
// still reading is let go unsaved and the rest wait for the next run; a reader only reads,
// so the next run reads those swaps again and none counts twice. The hourly job stops at
// 30 minutes; the Vercel run passes a shorter `runMs`.
export const RUN_BUDGET_MS = 25 * 60 * 1000;

/** `work`, or a refusal once `ms` have passed. The work carries on unheard: it only reads. */
function inTime(work, ms) {
  if (!(ms < 2 ** 31)) return work; // setTimeout fires at once for a longer wait, Infinity too
  let timer;
  const late = new Promise((_, reject) => {
    const e = new Error("out of time for this run: nothing saved, the next run reads it again");
    timer = setTimeout(() => reject(Object.assign(e, { outOfTime: true })), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * One run's prices, each read at most once: SOL and ETH from two quotes, the island coins
 * from Jupiter in one read. `used` is what was read, for the dry run's log.
 */
function pricer(fetchImpl) {
  const used = {};
  let island = null;
  const priceOf = async (sym) => {
    if (sym in used) return used[sym];
    if (ISLAND_BY_MINT.has(sym)) {
      island ??= islandPrices(fetchImpl);
      used[sym] = (await island)[sym];
    } else {
      used[sym] = await spotPrice(sym, fetchImpl);
    }
    return used[sym];
  };
  priceOf.used = used;
  return priceOf;
}

function defaultDeps(fetchImpl) {
  return {
    solana: solanaRpc({ fetchImpl }),
    evm: (name) => evmRpc({ fetchImpl, rpcs: name === "hyperevm" ? HYPEREVM_V3.rpcs : EVM_CHAINS[name].rpcs, pauseMs: 200 }),
    fetchImpl,
  };
}

export async function main({
  env = process.env,
  fetchImpl = globalThis.fetch,
  deps = null,
  sources = volumeSources(hyperEvmCounted()),
  readers = READERS,
  log = console.log,
  error = console.error,
  dryRun = false,
  budgetMs = SOURCE_BUDGET_MS,
  runMs = RUN_BUDGET_MS,
} = {}) {
  const stopBy = Date.now() + runMs;
  const missing = REQUIRED.filter((k) => !env[k]);
  if (dryRun) return dryRunAll({ fetchImpl, deps, sources, readers, log, error });
  if (missing.length) {
    error(`::error title=Volume counter not configured::Missing repo secrets: ${missing.join(" ")}. Nothing was counted.`);
    return 1;
  }
  const db = postgrest(env, fetchImpl);
  const read = await db("venue_volume?select=*").catch((e) => ({ status: 0, body: { message: e.message } }));
  if (read.status === 404 || read.body?.code === "PGRST205" || read.body?.code === "42P01") {
    log("::notice title=venue_volume does not exist yet::Migration 028 has not been applied, so there is nowhere to count into.");
    return 0;
  }
  if (read.status !== 200 || !Array.isArray(read.body)) {
    error(`::error title=Volume counter could not read its table::HTTP ${read.status}. Nothing was counted.`);
    return 1;
  }
  const rows = new Map(read.body.map((r) => [r.source, r]));
  const d = { ...(deps ?? defaultDeps(fetchImpl)), db };
  const priceOf = pricer(fetchImpl);

  let failed = 0;
  // A let-go ends the run. Node's timers keep their own clock and can fire a millisecond
  // before Date.now() reaches stopBy, and the next source would start in that sliver.
  let over = false;
  for (const source of sources) {
    const row = rows.get(source) ?? null;
    const left = stopBy - Date.now();
    if (over || left <= 0) {
      failed++;
      error(`::error title=Volume source ${source} not counted::the run was out of time before it began; the next run counts it`);
      continue;
    }
    try {
      const count = async () => {
        const got = await readers[source](row?.cursor ?? null, { ...d, deadline: Date.now() + Math.min(budgetMs, left) });
        return { got, totals: await addUp(row, got.swaps, priceOf, botsOf(source), got.repriced) };
      };
      const { got, totals } = await inTime(count(), left);
      if (got.repriced?.length) log(`${source}: ${got.repriced.length} swap(s) counted earlier with no dollars now priced`);
      if (got.note) log(`::notice title=Volume source ${source}::${got.note}`);
      const now = new Date().toISOString();
      if (got.incomplete) {
        // Keep what was read and resume from it next run; the source stays as counted as it
        // was (never, on a first backfill), so the site shows no figure for a partial read.
        const msg = `partly read, resumes next run: ${got.incomplete}`.slice(0, 300);
        await writeRow(db, row, {
          source,
          ...totals,
          cursor: got.cursor,
          counted_to: row?.counted_to ?? null,
          last_ok_at: row?.last_ok_at ?? null,
          last_error: msg,
          last_error_at: now,
        });
        failed++;
        error(`::error title=Volume source ${source} not finished::+${got.swaps.length} swap(s) saved; ${msg}`);
        continue;
      }
      await writeRow(db, row, {
        source,
        ...totals,
        cursor: got.cursor,
        counted_to: got.countedTo,
        last_ok_at: now,
        last_error: null,
      });
      log(`${source}: +${got.swaps.length} swap(s), now ${totals.swaps} swaps, $${totals.usd.toFixed(2)}`);
    } catch (e) {
      if (e?.lostRace) {
        // The other counter (Vercel every five minutes, this job hourly) wrote first, from
        // the same cursor: these swaps are counted, once. Nothing failed, so nothing is red.
        log(`${source}: another run counted first; nothing written`);
        continue;
      }
      if (e?.outOfTime) over = true;
      failed++;
      const msg = String(e?.message ?? e).slice(0, 300);
      error(`::error title=Volume source ${source} not counted::${msg}`);
      if (row) {
        // Only the error columns: the totals and cursor stay as the last good run left them.
        await db(`venue_volume?source=eq.${encodeURIComponent(source)}`, {
          method: "PATCH",
          body: JSON.stringify({ last_error: msg, last_error_at: new Date().toISOString() }),
        }).catch(() => {});
      }
    }
  }
  return failed ? 1 : 0;
}

async function dryRunAll({ fetchImpl, deps, sources, readers, log, error }) {
  const d = deps ?? defaultDeps(fetchImpl);
  const priceOf = pricer(fetchImpl);
  let failed = 0;
  for (const source of sources) {
    try {
      const got = await readers[source](null, { ...d, deadline: Date.now() + SOURCE_BUDGET_MS });
      const t = await addUp(null, got.swaps, priceOf, botsOf(source));
      log(`${source}: ${t.swaps} swaps, $${t.usd.toFixed(2)} (bots ${t.bot_swaps} / $${t.bot_usd.toFixed(2)}, unpriced ${t.unpriced}) to ${got.countedTo}`);
      if (got.incomplete) {
        failed++;
        error(`${source}: stopped at block ${got.cursor.block}: ${got.incomplete}`);
      }
    } catch (e) {
      failed++;
      error(`${source}: not counted: ${e?.message ?? e}`);
    }
  }
  log(`prices used: ${JSON.stringify(priceOf.used)}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ dryRun: process.argv.includes("--dry-run") });
}
