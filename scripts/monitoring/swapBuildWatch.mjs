#!/usr/bin/env node
// The swap alarm: can the production site still build a Solana swap that pays the venue's fee?
// Asks the site's own /api/jupiter proxy for a quote and a build of three pairs, the way the
// swap page does, and judges them with lib/swapBuild.mjs and the site's own check of Jupiter's
// transaction (lib/siteSwapGuard.mjs). Nothing is signed or sent. Run by
// .github/workflows/synthetic-monitor.yml every 30 minutes.
//
// Six calls at most, one at a time, two seconds apart: the site's Jupiter key is a free one,
// about one call a second for the whole site. An answer carrying Vercel's firewall header stops
// the run there, and what was not asked reads as unknown.
//
// One open GitHub issue labelled `swap-build-alert` remembers what was already sent (as the price
// robot's `keeper-alert` does), and Telegram hears when the alarm starts, changes, every 6 hours
// while it lasts, and once when it clears. The runs in a row are remembered in the file named by
// SWAP_ALERT_MEMORY (the job keeps it in the Actions cache). The run is red while the alarm is on.
//
// Settings: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (secrets), VENUE_SITE_URL (repository
// variable, optional), GH_TOKEN + GITHUB_REPOSITORY (Actions), SWAP_ALERT_MEMORY (a file path).

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { alertIssue } from './lib/alertIssue.mjs';
import { notifyPlan, parseState, sendTelegram, stateMarker } from './lib/keeperHeartbeat.mjs';
import { loadSiteSwapCheck } from './lib/siteSwapGuard.mjs';
import {
  CALL_GAP_MS,
  LABEL,
  MAX_CALLS,
  SWAP_PATH,
  alarmKeys,
  alertText,
  judgeBuild,
  judgeQuote,
  nextMemory,
  pairLine,
  probePairs,
  quotePath,
  readRegistry,
  swapBody,
} from './lib/swapBuild.mjs';

const TITLE = "Solana swaps with the venue's fee need attention";
const REGISTRY = new URL('../../frontend/scripts/addresses.json', import.meta.url);
const MAX_BODY_BYTES = 512 * 1024;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** One call to the site, read into what lib/swapBuild.mjs judges. Never throws. */
async function ask(fetchImpl, site, method, path, body) {
  try {
    const res = await fetchImpl(`${site}${path}`, {
      method,
      headers: { origin: site, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    const mitigated = res.headers.get('x-vercel-mitigated') !== null;
    const type = res.headers.get('content-type') ?? '';
    const text = await res.text();
    let parsed;
    if (text.length <= MAX_BODY_BYTES) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // not JSON: answerProblem says what that means
      }
    }
    return { status: res.status, mitigated, type, body: parsed };
  } catch (e) {
    return { status: null, mitigated: false, type: '', body: undefined, error: e?.name === 'TimeoutError' ? 'timed out after 20 s' : 'network error' };
  }
}

/** The three pairs, quoted and built in turn. */
export async function probe({ site, pairs, check, fetchImpl, sleep = wait }) {
  let calls = 0;
  let stopped = false;
  const call = async (method, path, body) => {
    if (stopped || calls >= MAX_CALLS) return null;
    if (calls > 0) await sleep(CALL_GAP_MS);
    calls += 1;
    const a = await ask(fetchImpl, site, method, path, body);
    if (a.mitigated) stopped = true;
    return a;
  };
  const notAsked = { status: 'unknown', why: "not asked: Vercel's firewall stopped this run earlier" };
  const quotes = {};
  const results = [];
  for (const pair of pairs) {
    const named = { id: pair.id, label: pair.label };
    const amount = (pair.amountFrom && quotes[pair.amountFrom]?.outAmount) || pair.amount;
    const qa = await call('GET', quotePath(pair, amount));
    if (!qa) {
      results.push({ ...named, ...notAsked });
      continue;
    }
    const q = judgeQuote(qa, pair);
    if (q.status !== 'ok') {
      results.push({ ...named, status: q.status, why: q.why });
      continue;
    }
    quotes[pair.id] = q.quote;
    const ba = await call('POST', SWAP_PATH, swapBody(q.quote, pair));
    if (!ba) {
      results.push({ ...named, ...notAsked });
      continue;
    }
    const b = judgeBuild(ba, pair, q.quote, check);
    results.push({ ...named, status: b.status, why: b.why, facts: b.status === 'ok' ? `${q.facts}; ${b.facts}` : undefined });
  }
  return { results, calls };
}

function readMemory(path) {
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** One look. Returns the verdicts, the alarm, and the exit code (1 while the alarm is on). */
export async function run({ env = process.env, fetchImpl = fetch, now = Date.now, log = console.log, sleep = wait, registry, check } = {}) {
  const site = String(env.VENUE_SITE_URL || 'https://memetics.finance').replace(/\/+$/, '');
  const pairs = probePairs(readRegistry(registry ?? JSON.parse(readFileSync(REGISTRY, 'utf8'))));
  const siteCheck = check ?? (await loadSiteSwapCheck());
  const t = now();

  const { results, calls } = await probe({ site, pairs, check: siteCheck, fetchImpl, sleep });
  log(`Swap build check of ${site} at ${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC (${calls} calls, ${CALL_GAP_MS / 1000} s apart):`);
  for (const r of results) log(`  ${pairLine(r)}`);

  const memoryPath = String(env.SWAP_ALERT_MEMORY ?? '').trim();
  const memory = nextMemory(readMemory(memoryPath), results, t);

  const gh = alertIssue({ env, fetchImpl, log, label: LABEL, title: TITLE, description: "A Solana swap can't be built with the venue's fee (swapBuildWatch.mjs)" });
  let open = null;
  let issueRead = !!gh;
  if (gh) {
    try {
      open = await gh.openAlert();
    } catch (e) {
      issueRead = false;
      log(`::warning title=${LABEL} issue::The open alert could not be read (${e instanceof Error ? e.message.slice(0, 120) : String(e)}): any alarm is sent, and no issue is opened or changed this run.`);
    }
  }
  const previous = open ? parseState(open.body, LABEL) : null;
  const keys = alarmKeys(memory, results, previous?.keys ?? []);
  const plan = notifyPlan({ problems: keys.map((key) => ({ key })), previous, now: t });
  const runUrl = String(env.RUN_URL ?? '').trim() || null;
  const text = alertText({ kind: plan.kind, keys, results, memory, runUrl, site });

  if (keys.length) log(`::error title=Swap alarm::${keys.join(', ')}`);
  else {
    const broken = results.filter((r) => r.status === 'broken');
    const unknown = results.filter((r) => r.status === 'unknown');
    if (broken.length) log(`::warning title=Swap build broken once::${broken.map((r) => r.label).join(', ')}: the alarm goes off if the next run agrees.`);
    if (unknown.length) log(`::warning title=Swap build not read::${unknown.map((r) => r.label).join(', ')}: no verdict this run (not counted as broken).`);
    if (!broken.length && !unknown.length) log('Alarm: none. Every pair builds with the venue fee.');
  }
  if (plan.send) {
    const said = await sendTelegram({ token: env.TELEGRAM_BOT_TOKEN, chat: env.TELEGRAM_CHAT_ID, text, fetchImpl, log, label: LABEL });
    log(`Telegram: ${said} (${plan.kind}).`);
  } else if (keys.length) {
    log('Telegram: nothing new to say (the same alarm was sent less than 6 hours ago).');
  }

  if (gh && issueRead) {
    const body = (at) =>
      `${text}\n\nWhat this checks, and how to read it: scripts/monitoring/lib/swapBuild.mjs. Nothing was signed or sent. This issue closes itself once every pair builds with the venue's fee again.\n\n${stateMarker(keys, at, LABEL)}\n`;
    if (keys.length && !open) await gh.open(body(t));
    else if (keys.length && open && plan.send) await gh.update(open.number, body(t), text);
    else if (!keys.length && open) await gh.close(open.number, text);
  }

  if (memoryPath) {
    try {
      writeFileSync(memoryPath, `${JSON.stringify(memory)}\n`);
    } catch (e) {
      log(`::warning title=Swap alarm memory::Not written (${e instanceof Error ? e.message.slice(0, 120) : String(e)}): the next run starts its count again.`);
    }
  }
  return { results, keys, plan, memory, calls, exitCode: keys.length ? 1 : 0 };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  run()
    .then((r) => {
      process.exitCode = r.exitCode;
    })
    .catch((e) => {
      console.log(`::error title=Swap alarm crashed::${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 2;
    });
}
