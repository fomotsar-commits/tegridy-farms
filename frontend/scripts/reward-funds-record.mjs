#!/usr/bin/env node
// The public reward funds' hourly record (.github/workflows/reward-funds-record.yml): who
// holds what in every staking pool, standard pool and range pool this hour, one row per pool
// in reward_fund_snapshots (migration 035). The monthly list builder sums the staking rows
// into share × hours (scripts/reward-funds-build.mjs); the standard and range rows tell it
// which coins our pools trade. The LP fund is paid by range-pool reward rounds instead
// (scripts/lp-reward-round.mjs, owner 2026-12-10). Anyone can read the rows back and redo
// the sums: the table is readable with the site's public key.
//
// All-or-nothing: an hour whose reads did not all finish writes nothing (a missing hour costs
// every holder of a pool the same, so the split inside a pool is unchanged), and a row already
// written for (hour, pool) is kept, never overwritten.
//
//   node scripts/reward-funds-record.mjs            write this hour (needs SUPABASE_URL, SUPABASE_SERVICE_KEY)
//   node scripts/reward-funds-record.mjs --dry-run  read and print, write nothing
import { pathToFileURL } from "node:url";
import { solanaRpc } from "./lib/venue-volume-chain.mjs";
import { readHour } from "./lib/reward-funds-chain.mjs";

const REQUIRED = ["SUPABASE_URL", "SUPABASE_SERVICE_KEY"];
const DB_TIMEOUT_MS = 30_000;

export async function writeRows(env, fetchImpl, rows) {
  const r = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/reward_fund_snapshots?on_conflict=hour,pool`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json",
      // One request, one statement: every row or none. A row already there is left alone.
      Prefer: "resolution=ignore-duplicates,return=minimal",
    },
    body: JSON.stringify(rows),
    signal: AbortSignal.timeout(DB_TIMEOUT_MS),
  });
  if (r.status !== 201 && r.status !== 200 && r.status !== 204) {
    const text = await r.text().catch(() => "");
    throw new Error(`write refused (HTTP ${r.status}) ${text.slice(0, 200)}`);
  }
}

export function summary(rows) {
  const count = (kind) => rows.filter((r) => r.kind === kind).length;
  const wallets = new Set(rows.flatMap((r) => Object.keys(r.holders)));
  return `${rows[0]?.hour ?? "?"}: ${count("ladder")} staking pools, ${count("cpswap")} standard pools, ${count("range")} range pools, ${wallets.size} wallets`;
}

export async function main({
  env = process.env,
  fetchImpl = globalThis.fetch,
  call = solanaRpc({ fetchImpl }),
  now = Date.now,
  log = console.log,
  error = console.error,
  dryRun = false,
} = {}) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (!dryRun && missing.length) {
    error(`::error title=Reward funds record not configured::Missing repo secrets: ${missing.join(" ")}. Nothing was recorded.`);
    return 1;
  }
  let rows;
  try {
    rows = await readHour(call, now());
  } catch (e) {
    error(`::error title=Reward funds record::This hour was not recorded: ${e.message}`);
    return 1;
  }
  if (dryRun) {
    log(summary(rows));
    for (const r of rows) log(`  ${r.kind.padEnd(6)} ${r.pool} ${Object.keys(r.holders).length} holders${r.fees ? `, protocol fees ${r.fees.join("/")}` : ""}`);
    return 0;
  }
  try {
    await writeRows(env, fetchImpl, rows);
  } catch (e) {
    error(`::error title=Reward funds record::This hour was read but not written: ${e.message}`);
    return 1;
  }
  log(`recorded ${summary(rows)}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main({ dryRun: process.argv.includes("--dry-run") }).then((code) => process.exit(code));
}
