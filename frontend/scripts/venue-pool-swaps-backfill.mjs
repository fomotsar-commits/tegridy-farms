#!/usr/bin/env node
// Keep every swap of each of our Solana pools' lives in venue_pool_swaps (migration 034), so the
// brick's count of trades (api/_lib/brick.js) reaches back past the day the counter began.
//
// The volume counter (venue-volume.mjs) keeps the swaps it reads from then on, and marks each
// pool in its cursor with the time it began (cursor.kept, venue-volume-chain.mjs KEPT). This
// reads a pool's whole history and keeps its swaps, then moves the pool's mark to its first day
// (0) in one write at the version it read, and only when the history it read reaches past that
// mark. A pool the counter has not marked yet, or whose mark moved meanwhile, is left for a later
// run. A row is a fact read from the chain, so a run read twice, or stopped partway, writes
// nothing wrong. Exit 1 while any pool is not whole: run it again after the next count.
//
// Once, after migration 034 and the counter's first runs: Actions > "Venue pool swaps backfill"
// > Run workflow. By hand, from the repo root, with SUPABASE_URL and SUPABASE_SERVICE_KEY set:
//   node frontend/scripts/venue-pool-swaps-backfill.mjs [--pool <address>]
// `--dry-run` needs no secrets: it reads every pool's swaps and writes nothing.

import { pathToFileURL } from "node:url";
import { solanaRpcUpstreams } from "../api/_lib/solanaUpstreams.js";
import { KEPT, getTx, keptMarks, listSolanaPools, newSignatures, poolSwap, solanaRpc } from "./lib/venue-volume-chain.mjs";
import { postgrest } from "./venue-volume.mjs";

const KEEP_PAGE = 500;
const TRIES = 5;

/** A pool's whole history: its swaps as rows, and the time of its newest transaction read (null when the node gave none). */
export async function poolHistory(call, pool) {
  const sigs = await newSignatures(call, pool.address, undefined);
  const rows = [];
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await getTx(call, s.signature);
    if (!poolSwap(tx, pool)) continue;
    const at = Number.isSafeInteger(tx.blockTime) ? tx.blockTime : s.blockTime;
    if (!Number.isSafeInteger(at)) throw new Error(`the swap ${s.signature} has no time`);
    rows.push({ pool: pool.address, signature: s.signature, block_time: at });
  }
  const top = sigs.at(-1)?.blockTime;
  return { rows, top: Number.isSafeInteger(top) ? top : null };
}

async function counterRow(db) {
  const r = await db("venue_volume?source=eq.solana-pools&select=cursor,version");
  if (r.status !== 200 || !Array.isArray(r.body) || r.body.length !== 1) throw new Error(`the counter's row could not be read (HTTP ${r.status})`);
  return r.body[0];
}

/** One pool: "whole" when every swap of its life is kept and its mark says so, else "later". */
export async function backfillPool({ call, db, pool, log }) {
  const start = await counterRow(db);
  const mark = keptMarks(start.cursor)[pool.address];
  if (!mark || mark.at !== start.cursor[pool.address]) {
    log(`${pool.address}: not marked by the counter yet; left for a later run`);
    return "later";
  }
  if (mark.from === 0) {
    log(`${pool.address}: every swap already kept`);
    return "whole";
  }
  const { rows, top } = await poolHistory(call, pool);
  for (let i = 0; i < rows.length; i += KEEP_PAGE) {
    const r = await db("venue_pool_swaps?on_conflict=pool,signature", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(rows.slice(i, i + KEEP_PAGE)),
    });
    if (r.status !== 201) throw new Error(`the swaps could not be kept (HTTP ${r.status})`);
  }
  // Kept: every swap up to `top` (this read), and every one after `mark.from` (the counter's).
  // Whole only when the two meet, a second apart at least, so no swap falls between them.
  if (top === null || !(mark.from < top)) {
    log(`${pool.address}: ${rows.length} swaps kept; the history read does not reach past the counter's mark yet`);
    return "later";
  }
  for (let t = 0; t < TRIES; t++) {
    const row = await counterRow(db);
    const m = keptMarks(row.cursor)[pool.address];
    if (m?.from === 0 && m.at === row.cursor[pool.address]) {
      log(`${pool.address}: every swap already kept`);
      return "whole";
    }
    if (!m || m.at !== row.cursor[pool.address] || m.from !== mark.from) {
      log(`${pool.address}: ${rows.length} swaps kept; the counter's mark moved meanwhile, left for a later run`);
      return "later";
    }
    // Only this pool's mark changes; the counter's totals and every cursor entry stay as read.
    const cursor = { ...row.cursor, [KEPT]: { ...row.cursor[KEPT], [pool.address]: { from: 0, at: m.at } } };
    const r = await db(`venue_volume?source=eq.solana-pools&version=eq.${row.version}`, { method: "PATCH", body: JSON.stringify({ cursor, version: row.version + 1 }) });
    if (r.status === 200 && Array.isArray(r.body) && r.body.length === 1) {
      log(`${pool.address}: ${rows.length} swaps kept, every swap of its life`);
      return "whole";
    }
    // A count wrote first: read its row again and try once more.
    if (!(r.status === 200 && Array.isArray(r.body) && r.body.length === 0)) throw new Error(`the mark could not be written (HTTP ${r.status})`);
  }
  log(`${pool.address}: ${rows.length} swaps kept; the counter wrote first ${TRIES} times, left for a later run`);
  return "later";
}

export async function main({ env = process.env, fetchImpl = globalThis.fetch, call = null, argv = [], log = console.log, error = console.error } = {}) {
  const dryRun = argv.includes("--dry-run");
  const only = argv.includes("--pool") ? argv[argv.indexOf("--pool") + 1] : null;
  if (!dryRun && (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY)) {
    error("::error title=Backfill not configured::SUPABASE_URL and SUPABASE_SERVICE_KEY are needed. Nothing was kept.");
    return 1;
  }
  const rpc = call ?? solanaRpc({ fetchImpl, urls: solanaRpcUpstreams(env) });
  const db = dryRun ? null : postgrest(env, fetchImpl);
  const pools = (await listSolanaPools(rpc)).filter((p) => !only || p.address === only);
  if (only && !pools.length) {
    error(`${only} is not one of our pools`);
    return 1;
  }
  let left = 0;
  for (const pool of pools) {
    try {
      if (dryRun) {
        log(`${pool.address}: ${(await poolHistory(rpc, pool)).rows.length} swaps`);
        continue;
      }
      if ((await backfillPool({ call: rpc, db, pool, log })) !== "whole") left++;
    } catch (e) {
      left++;
      error(`${pool.address}: ${e?.message ?? e}`);
    }
  }
  if (!dryRun) log(`${pools.length - left} of ${pools.length} pools whole`);
  return left ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main({ argv: process.argv.slice(2) });
}
