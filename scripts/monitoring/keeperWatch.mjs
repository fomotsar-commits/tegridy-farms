#!/usr/bin/env node
// The price robot's alarm (roadmap item 13): reads the robot's last heartbeat from the venue
// (GET /api/keeper-heartbeat), judges it (lib/keeperHeartbeat.mjs), and tells the owner on
// Telegram when the robot stops, runs low on SOL, keeps failing, is paused, or leaves a pool off
// the market. Run by .github/workflows/synthetic-monitor.yml every 30 minutes.
//
// One open GitHub issue labelled `keeper-alert` holds the alarm's state (a marker line in its
// body), so a Telegram goes out when the alarm starts, when it changes, every 6 hours while it
// lasts, and once when it clears; the issue closes itself then. With no Telegram settings the issue
// is the alarm. The run fails (red) while anything is wrong, so the Actions page shows it too.
//
// Settings: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (secrets), VENUE_SITE_URL and the
// KEEPER_ALERT_* limits (repository variables, optional), GH_TOKEN + GITHUB_REPOSITORY (Actions).
// It holds no heartbeat secret: reading needs none, and it never posts one.

import { pathToFileURL } from 'node:url';
import { alertText, judge, limitsFrom, notifyPlan, parseState, sendTelegram, stateMarker } from './lib/keeperHeartbeat.mjs';

const LABEL = 'keeper-alert';
const TITLE = 'Price robot needs attention';
const MAX_BODY_BYTES = 256 * 1024;

function github({ env, fetchImpl, log }) {
  const token = String(env.GH_TOKEN ?? env.GITHUB_TOKEN ?? '').trim();
  const repo = String(env.GITHUB_REPOSITORY ?? '').trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  const api = String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${api}/repos/${repo}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  const warn = (what, e) => log(`::warning title=keeper-alert issue::${what} failed (${e instanceof Error ? e.message.slice(0, 120) : String(e)}): the alarm itself is unaffected.`);
  return {
    async openAlert() {
      const r = await call('GET', `/issues?labels=${LABEL}&state=open&per_page=10`);
      if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`HTTP ${r.status}`);
      const it = r.json.find((i) => !i.pull_request);
      return it ? { number: it.number, body: it.body ?? '' } : null;
    },
    async open(body) {
      try {
        await call('POST', '/labels', { name: LABEL, color: 'B60205', description: 'The price robot needs attention (keeperWatch.mjs)' });
        const r = await call('POST', '/issues', { title: TITLE, body, labels: [LABEL] });
        if (r.status !== 201) throw new Error(`HTTP ${r.status}`);
      } catch (e) {
        warn('Opening the issue', e);
      }
    },
    async update(number, body, comment) {
      try {
        await call('PATCH', `/issues/${number}`, { body });
        await call('POST', `/issues/${number}/comments`, { body: comment });
      } catch (e) {
        warn('Updating the issue', e);
      }
    },
    async close(number, comment) {
      try {
        await call('POST', `/issues/${number}/comments`, { body: comment });
        await call('PATCH', `/issues/${number}`, { state: 'closed' });
      } catch (e) {
        warn('Closing the issue', e);
      }
    },
  };
}

async function readHeartbeat(site, fetchImpl) {
  let status = null;
  let body = null;
  try {
    const res = await fetchImpl(`${site}/api/keeper-heartbeat`, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    status = res.status;
    const text = await res.text();
    body = text.length > MAX_BODY_BYTES ? null : JSON.parse(text);
  } catch {
    // status stays null when nothing answered; a 200 with no JSON keeps its status and no body.
  }
  return { status, body };
}

/** One look. Returns the problems, what was decided, and the exit code (1 while anything is wrong). */
export async function run({ env = process.env, fetchImpl = fetch, now = Date.now, log = console.log } = {}) {
  const { limits, notes } = limitsFrom(env);
  for (const n of notes) log(`::warning title=Keeper alarm setting::${n}`);
  const site = String(env.VENUE_SITE_URL || 'https://memetics.finance').replace(/\/+$/, '');
  const t = now();

  const { status, body } = await readHeartbeat(site, fetchImpl);
  const { problems, facts } = judge({ status, body, now: t, limits });

  const gh = github({ env, fetchImpl, log });
  let open = null;
  let issueRead = !!gh;
  if (gh) {
    try {
      open = await gh.openAlert();
    } catch (e) {
      issueRead = false;
      log(`::warning title=keeper-alert issue::The open alert could not be read (${e instanceof Error ? e.message.slice(0, 120) : String(e)}): any alarm is sent, and no issue is opened or changed this run.`);
    }
  }
  const plan = notifyPlan({ problems, previous: open ? parseState(open.body) : null, now: t });
  const runUrl = String(env.RUN_URL ?? '').trim() || null;
  const text = alertText({ kind: plan.kind, problems, facts, runUrl });

  log(problems.length ? text : `Price robot: nothing wrong. ${facts.join('; ')}.`);
  if (plan.send) {
    const said = await sendTelegram({ token: env.TELEGRAM_BOT_TOKEN, chat: env.TELEGRAM_CHAT_ID, text, fetchImpl, log });
    log(`Telegram: ${said} (${plan.kind}).`);
  } else if (problems.length) {
    log('Telegram: nothing new to say (the same alarm was sent less than 6 hours ago).');
  }

  if (gh && issueRead) {
    const body = (at) => `${text}\n\nThe robot runs on the server only; its runbook is dev/keeper-server/RUNBOOK.md on the owner's PC. This issue closes itself once the heartbeat is healthy again.\n\n${stateMarker(plan.keys, at)}\n`;
    if (problems.length && !open) await gh.open(body(t));
    else if (problems.length && open && plan.send) await gh.update(open.number, body(t), text);
    else if (!problems.length && open) await gh.close(open.number, text);
  }
  return { problems, facts, plan, exitCode: problems.length ? 1 : 0 };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  run()
    .then((r) => {
      process.exitCode = r.exitCode;
    })
    .catch((e) => {
      console.log(`::error title=Keeper alarm crashed::${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 2;
    });
}
