#!/usr/bin/env node
// node scripts/monitoring/anonWriteProbe.mjs [--fails-only]
//
// Asks the live database, with the public key the live site ships, whether an anonymous visitor
// may INSERT into each table people write to (lib/anonWrites.mjs says why and which). Run every
// 30 minutes by .github/workflows/synthetic-monitor.yml, step 7.
//
// --fails-only prints ONE LINE PER FAILURE and nothing when healthy, and exits 0 either way
// (a crash prints itself as a failure), exactly like venueHealth.mjs, so its output drops into the
// monitor's list of failures and a prod-incident issue. Without it, it also says what passed.
//
// It needs no setting: the key and the project address are read out of the site's own scripts,
// the way an attacker reads them. Requests: the app shell, the script(s) until the key is found
// (the entry script carries it today), and one INSERT per table that can never store a row.

import { TABLES, findPublicConfig, judge, scriptsInShell } from './lib/anonWrites.mjs';

const DEFAULT_SITE = 'https://memetics.finance';
const MAX_SCRIPTS = 20;
const TIMEOUT_MS = 20_000;

async function text(fetchImpl, url) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
  return r.text();
}

/** @returns {Promise<{ lines: string[], passed: string[] }>} */
export async function run({ fetchImpl = fetch, site = DEFAULT_SITE } = {}) {
  const base = site.replace(/\/+$/, '');
  let config = null;
  try {
    const scripts = scriptsInShell(await text(fetchImpl, `${base}/`)).slice(0, MAX_SCRIPTS);
    for (const path of scripts) {
      config = findPublicConfig(await text(fetchImpl, `${base}${path}`));
      if (config) break;
    }
  } catch (err) {
    return { lines: [`- anon-write probe: could not read the live site's scripts (${err.message})`], passed: [] };
  }
  if (!config) {
    return { lines: ['- anon-write probe: no single Supabase public key and project address in the live site\'s scripts, so nothing was asked'], passed: [] };
  }

  const lines = [];
  const passed = [];
  for (const { table, body } of TABLES) {
    let answer;
    try {
      const r = await fetchImpl(`${config.url}/rest/v1/${table}`, {
        method: 'POST',
        headers: { apikey: config.key, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const raw = await r.text();
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
      answer = { status: r.status, body: parsed };
    } catch (err) {
      answer = { error: err.message };
    }
    const verdict = judge(table, answer);
    if (verdict.ok) passed.push(table);
    else lines.push(verdict.line);
  }
  return { lines, passed };
}

const isMain = import.meta.url === new URL(`file://${process.argv[1]?.replace(/\\/g, '/')}`).href
  || process.argv[1]?.endsWith('anonWriteProbe.mjs');

if (isMain) {
  const failsOnly = process.argv.includes('--fails-only');
  try {
    const { lines, passed } = await run({ site: process.env.VENUE_SITE_URL || DEFAULT_SITE });
    if (!failsOnly) {
      for (const t of passed) console.log(`ok  ${t}: the public key may not INSERT (permission denied)`);
    }
    for (const l of lines) console.log(l);
    if (!failsOnly && lines.length) process.exitCode = 1;
  } catch (err) {
    console.log(`- anon-write probe: crashed (${err?.message ?? err})`);
    if (!failsOnly) process.exitCode = 1;
  }
}
