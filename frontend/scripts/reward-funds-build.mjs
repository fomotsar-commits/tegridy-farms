#!/usr/bin/env node
// The public reward funds' monthly claim lists (owner decisions 2026-12-09).
//
// Reads one month of hourly records (reward_fund_snapshots, written by
// reward-funds-record.mjs), what each fund holds right now, and market prices; applies the
// rules in src/lib/rewardFunds/allocate.js; writes the month into frontend/public/reward-funds/:
//
//   <period>/manifest.json         every coin of the staker fund: paid how, how much, to how many
//   <period>/<fund>-<mint>.json    one claim list: its root and each wallet's amount and proof
//   <period>/shares.json           each pool's share x hours per wallet, to recheck
//
// The LP fund has no lists (owner, 2026-12-10): it is paid by reward rounds the owner starts on
// range pools, dripped every second (scripts/lp-reward-round.mjs). Its manifest entry says so.
//   index.json                     every month, newest first (the site reads this)
//   ledger.json                    what is set aside for wallets still under the minimum
//
// It moves nothing and signs nothing. Next: the owner's `reward-funds-payout.mjs create`, then
// `propose` (docs/TODO_OPERATOR.md, "Reward funds").
//
//   node scripts/reward-funds-build.mjs --period 2026-12 [--snapshots rows.json] [--rpc URL] [--out DIR] [--rebuild]
//
// --rebuild builds the month waiting to be paid again (new balances, new prices), only while
// none of its lists has been created on chain.
//
// Records come from --snapshots (a JSON array of rows) or from Supabase with the site's
// public key (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY, or SUPABASE_URL / SUPABASE_ANON_KEY).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { islandPrices } from "./venue-volume.mjs";
import { solanaRpc } from "./lib/venue-volume-chain.mjs";
import { FUNDS, LADDER_POOLS, NATIVE_MINT, RULES, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, periodBounds } from "../src/lib/rewardFunds/constants.js";
import { LP_FUND_PAID_BY, allocateFund, freeToPay, settle, shareHours } from "../src/lib/rewardFunds/allocate.js";
import { buildTree, verifyClaim } from "../src/lib/rewardFunds/merkle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = join(HERE, "..", "public", "reward-funds");

/** A wallet that can sign a claim: an ordinary key, not a program's account. */
export const canClaim = (owner) => {
  try {
    return PublicKey.isOnCurve(new PublicKey(owner).toBytes());
  } catch {
    return false;
  }
};

/** The month before `nowMs`, as YYYY-MM. */
export function lastMonth(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Every record of the month, from Supabase's public read, a page at a time. */
export async function readRecords(env, fetchImpl, period) {
  const url = env.VITE_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("no records: pass --snapshots, or set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY");
  const [start, end] = periodBounds(period).map((ms) => new Date(ms).toISOString());
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const q = `reward_fund_snapshots?select=hour,pool,kind,mints,holders,fees,rates,decimals&hour=gte.${start}&hour=lt.${end}&order=hour.asc,pool.asc&limit=1000&offset=${offset}`;
    const r = await fetchImpl(`${url}/rest/v1/${q}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`records refused (HTTP ${r.status})`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

/** What one fund vault holds: SOL (less the rent it must keep) and every token, by mint. */
export async function readFund(call, address) {
  const coins = new Map();
  const put = (mint, raw, decimals, tokenProgram) => {
    const c = coins.get(mint) ?? { mint, raw: 0n, decimals, tokenProgram };
    c.raw += raw;
    coins.set(mint, c);
  };
  const lamports = BigInt((await call("getBalance", [address, { commitment: "finalized" }])).value);
  if (lamports > RULES.solReserveLamports) put(NATIVE_MINT, lamports - RULES.solReserveLamports, 9, TOKEN_PROGRAM);
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const res = await call("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed", commitment: "finalized" }]);
    for (const a of res.value) {
      const info = a.account.data.parsed.info;
      if (info.state && info.state !== "initialized") continue;
      put(info.mint, BigInt(info.tokenAmount.amount), info.tokenAmount.decimals, programId);
    }
  }
  return [...coins.values()];
}

const readJson = (path, fallback) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : fallback);
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 1) + "\n");
};
const symbolOf = (mint) => LADDER_POOLS.find((l) => l.mint === mint)?.symbol ?? (mint === NATIVE_MINT ? "SOL" : null);
const mapToObj = (m) => Object.fromEntries([...m].map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));

/**
 * Build one month. Pure apart from what is passed in: records, both funds' coins, prices and
 * last month's ledger. Returns the files to write (path relative to OUT_DIR → JSON).
 */
export async function buildMonth({ period, rows, funds, prices, ledger, builtAt = new Date().toISOString() }) {
  if (ledger.lastPeriod && ledger.lastPeriod >= period) throw new Error(`${period} is not after the last month built, ${ledger.lastPeriod}`);
  if (ledger.pending) throw new Error(`${ledger.pending} is built but not yet marked paid out (reward-funds-payout.mjs confirm): building again would count its coins twice`);
  // Coins an earlier month set aside for LPs would be owed to them: never dropped quietly.
  const owedLps = Object.keys(ledger.carry?.lps ?? {});
  if (owedLps.length) throw new Error(`the ledger sets aside LP-fund coins from an earlier month (${owedLps.join(", ")}): the LP fund has no lists any more, so pay those first`);
  const pools = shareHours(rows, canClaim);
  const files = {};
  const carryOut = { stakers: {}, lps: {} };
  const manifest = { period, builtAt, rules: { minPayoutUsd: RULES.minPayoutUsd, minListUsd: RULES.minListUsd, clawbackDays: RULES.clawbackDays }, funds: {} };
  for (const fund of ["stakers"]) {
    const carried = ledger.carry?.[fund] ?? {};
    const held = funds[fund];
    const coins = held.map((c) => ({ ...c, raw: freeToPay(c.raw, carried[c.mint]) }));
    // A mint set aside for but no longer held at all would be a coin that left some other way.
    for (const mint of Object.keys(carried)) {
      if (!held.some((c) => c.mint === mint)) throw new Error(`${fund}: ${mint} is set aside for earlier months but the fund holds none`);
    }
    const lines = allocateFund({ fund, coins, pools });
    const out = [];
    for (const line of lines) {
      const coin = held.find((c) => c.mint === line.mint);
      const price = prices[line.mint];
      const entry = { mint: line.mint, symbol: symbolOf(line.mint), decimals: coin.decimals, tokenProgram: coin.tokenProgram, held: coin.raw.toString(), route: line.route, why: line.why, amount: "0", wallets: 0, toPools: mapToObj(line.toPools) };
      out.push(entry);
      carryOut[fund][line.mint] = carried[line.mint] ?? {};
      if (line.route === "ladder") {
        entry.amount = line.raw.toString();
        continue;
      }
      if (line.route !== "claim") continue;
      const worth = price > 0 ? (Number(line.raw) / 10 ** coin.decimals) * price : 0;
      if (!(price > 0) || worth < RULES.minListUsd) {
        entry.route = "wait";
        entry.why = price > 0 ? `worth under $${RULES.minListUsd} so far` : "no market price";
        entry.toPools = {};
        continue;
      }
      const { pay, carry } = settle(line.toWallets, carried[line.mint], { price, decimals: coin.decimals, minUsd: RULES.minPayoutUsd });
      carryOut[fund][line.mint] = carry;
      if (!pay.length) {
        entry.route = "wait";
        entry.why = `every share is under $${RULES.minPayoutUsd} so far`;
        continue;
      }
      const tree = await buildTree(pay);
      let total = 0n;
      for (const c of tree.claims) {
        if (!(await verifyClaim(tree.root, c.claimant, c.amount, c.proof))) throw new Error(`the list for ${line.mint} does not prove ${c.claimant}`);
        total += BigInt(c.amount);
      }
      // Never list more than the fund holds of this coin.
      if (total > coin.raw) throw new Error(`the list for ${line.mint} pays ${total}, more than the fund's ${coin.raw}`);
      entry.amount = total.toString();
      entry.wallets = tree.claims.length;
      entry.root = tree.root;
      entry.list = `${period}/${fund}-${line.mint}.json`;
      entry.version = null;
      entry.distributor = null;
      files[entry.list] = { period, fund, mint: line.mint, decimals: coin.decimals, root: tree.root, amount: entry.amount, claims: tree.claims };
    }
    manifest.funds[fund] = { vault: FUNDS[fund].address, vaultIndex: FUNDS[fund].vaultIndex, coins: out };
  }
  manifest.funds.lps = { vault: FUNDS.lps.address, vaultIndex: FUNDS.lps.vaultIndex, coins: [], paidBy: LP_FUND_PAID_BY };
  // Drop empty set-asides.
  for (const fund of ["stakers", "lps"]) for (const [m, v] of Object.entries(carryOut[fund])) if (!Object.keys(v).length) delete carryOut[fund][m];
  manifest.pools = Object.fromEntries(
    [...pools.values()].map((p) => [p.pool, { kind: p.kind, mints: p.mints, hours: p.hours, holders: p.byOwner.size }]),
  );
  manifest.prices = prices;
  files[`${period}/manifest.json`] = manifest;
  files[`${period}/shares.json`] = Object.fromEntries([...pools.values()].map((p) => [p.pool, { kind: p.kind, hours: p.hours, total: p.total.toString(), byOwner: mapToObj(p.byOwner) }]));
  // `before` lets a month be rebuilt (--rebuild) until its first list is created.
  files["ledger.json"] = { lastPeriod: period, pending: period, carry: carryOut, before: { lastPeriod: ledger.lastPeriod, carry: ledger.carry } };
  return files;
}

/**
 * The ledger as it was before `period` was built, so the month can be built again: only while
 * it is the month waiting to be paid and none of its lists has been created on chain yet.
 */
export function rebuildFrom(ledger, period, manifest) {
  if (ledger.pending !== period || !ledger.before) throw new Error(`only the month waiting to be paid can be rebuilt, and that is ${ledger.pending ?? "none"}`);
  const created = manifest ? ["stakers", "lps"].flatMap((f) => manifest.funds[f].coins.filter((c) => c.distributor)) : [];
  if (created.length) throw new Error(`${period} has lists created on chain already (${created.map((c) => c.distributor).join(", ")}): it cannot be rebuilt`);
  return { lastPeriod: ledger.before.lastPeriod, pending: null, carry: ledger.before.carry };
}

function arg(name, argv) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main({ argv = process.argv.slice(2), env = process.env, fetchImpl = globalThis.fetch, log = console.log, error = console.error } = {}) {
  const period = arg("--period", argv) ?? lastMonth();
  const out = arg("--out", argv) ?? OUT_DIR;
  const rpc = arg("--rpc", argv);
  const call = solanaRpc({ fetchImpl, ...(rpc ? { urls: [rpc] } : {}) });
  try {
    const snapshots = arg("--snapshots", argv);
    const rows = snapshots ? JSON.parse(readFileSync(snapshots, "utf-8")) : await readRecords(env, fetchImpl, period);
    if (!rows.length) throw new Error(`no records for ${period}`);
    const funds = { stakers: await readFund(call, FUNDS.stakers.address) };
    const mints = new Set(funds.stakers.map((c) => c.mint));
    for (const r of rows) for (const m of r.mints) mints.add(m);
    const prices = Object.fromEntries(Object.entries(await islandPrices(fetchImpl, (env.JUPITER_API_KEY || "").trim(), [...mints].map((mint) => ({ mint })))).filter(([, v]) => v > 0));
    let ledger = readJson(join(out, "ledger.json"), { lastPeriod: null, pending: null, carry: { stakers: {}, lps: {} } });
    if (argv.includes("--rebuild")) ledger = rebuildFrom(ledger, period, readJson(join(out, period, "manifest.json"), null));
    const files = await buildMonth({ period, rows, funds, prices, ledger });
    for (const [path, value] of Object.entries(files)) writeJson(join(out, path), value);
    const index = readJson(join(out, "index.json"), { periods: [] });
    index.periods = [period, ...index.periods.filter((p) => p !== period)].sort().reverse();
    writeJson(join(out, "index.json"), index);
    const m = files[`${period}/manifest.json`];
    log(`stakers (${m.funds.stakers.vault}):`);
    for (const c of m.funds.stakers.coins) log(`  ${(c.symbol ?? c.mint).padEnd(12)} ${c.route.padEnd(6)} ${c.amount} of ${c.held}${c.wallets ? ` to ${c.wallets} wallets` : ""}${c.why ? ` (${c.why})` : ""}`);
    log(`lps (${m.funds.lps.vault}): no lists; paid by ${m.funds.lps.paidBy}`);
    log(`wrote ${Object.keys(files).length + 1} files under ${out}`);
    return 0;
  } catch (e) {
    error(`not built: ${e.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code));
}
