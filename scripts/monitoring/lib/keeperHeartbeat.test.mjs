// node --test scripts/monitoring/lib/keeperHeartbeat.test.mjs
//
// The price robot's alarm (roadmap item 13). What is asserted: every way the robot can fail
// silently reaches the owner (no heartbeat, low SOL, failures that repeat, a pool left off the
// market, a pause), a gap the robot judged not real at real quotes does not, an alarm is sent once
// and again only when it changes or every few hours, "all clear" is said once, and the Telegram
// token is never printed.

import { strict as assert } from 'node:assert';
import test from 'node:test';

import { DEFAULT_LIMITS, judge, limitsFrom, notifyPlan, parseState, sendTelegram, stateMarker } from './keeperHeartbeat.mjs';
import { run } from '../keeperWatch.mjs';

const T0 = Date.UTC(2026, 11, 7, 20, 0, 0);
const WALLET = '9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const TOKEN = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const TOKEN_BOT = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';

const beat = (over = {}) => ({
  v: 1,
  sentAt: T0 - 60_000,
  seq: 30,
  upSec: 7200,
  wallet: WALLET,
  hold: null,
  sol: 0.021,
  wsol: 0.95,
  spentTodaySol: 0.004,
  maxDailySol: 0.05,
  lastPass: { agoSec: 4, ok: true },
  hour: { passes: 60, failedPasses: 0, trips: 3, reverted: 0 },
  pools: [],
  ...over,
});
const ok = (hb = beat()) => ({ status: 200, body: { ok: true, receivedAt: hb.sentAt + 300, heartbeat: hb } });
const keys = (j) => j.problems.map((p) => p.key);

test('a healthy robot raises nothing, and the facts say what it saw', () => {
  const j = judge({ ...ok(), now: T0, limits: DEFAULT_LIMITS });
  assert.deepEqual(j.problems, []);
  assert.match(j.facts.join('\n'), /last heartbeat 60 s ago/);
  assert.match(j.facts.join('\n'), /0\.021 SOL plain \+ 0\.95 wrapped/);
});

test('no heartbeat for longer than the limit is the alarm, and stale figures raise nothing else', () => {
  const late = beat({ sentAt: T0 - 11 * 60_000, sol: 0.0001, wsol: 0, hold: 'stop-file' });
  const j = judge({ ...ok(late), now: T0, limits: DEFAULT_LIMITS });
  assert.deepEqual(keys(j), ['silent']);
  assert.match(j.problems[0].text, /No heartbeat for 11 min/);
  assert.deepEqual(keys(judge({ ...ok(beat({ sentAt: T0 - 9 * 60_000 })), now: T0, limits: DEFAULT_LIMITS })), []);
});

test("a robot that never sent one, a route that is not set up, one that does not answer, or one that says nonsense, are each alarms", () => {
  assert.deepEqual(keys(judge({ status: 404, body: { ok: false, code: 'never' }, now: T0, limits: DEFAULT_LIMITS })), ['silent']);
  assert.match(judge({ status: 404, body: { ok: false, code: 'never' }, now: T0, limits: DEFAULT_LIMITS }).problems[0].text, /never sent/);
  for (const r of [{ status: 503, body: { code: 'not-configured' } }, { status: 502, body: { code: 'store' } }, { status: 500, body: null }, { status: null, body: null }, { status: 200, body: { ok: true } }, { status: 200, body: { ok: true, heartbeat: { v: 9 } } }]) {
    assert.deepEqual(keys(judge({ ...r, now: T0, limits: DEFAULT_LIMITS })), ['route'], JSON.stringify(r));
  }
});

test('SOL under the limit (plain and wrapped together) is the alarm; an unread balance is not a zero', () => {
  assert.deepEqual(keys(judge({ ...ok(beat({ sol: 0.01, wsol: 0.05 })), now: T0, limits: DEFAULT_LIMITS })), ['low-sol']);
  assert.match(judge({ ...ok(beat({ sol: 0.01, wsol: 0.05 })), now: T0, limits: DEFAULT_LIMITS }).problems[0].text, new RegExp(WALLET));
  assert.deepEqual(keys(judge({ ...ok(beat({ sol: 0.06, wsol: 0.05 })), now: T0, limits: DEFAULT_LIMITS })), []);
  const unread = judge({ ...ok(beat({ sol: null, wsol: null })), now: T0, limits: DEFAULT_LIMITS });
  assert.deepEqual(keys(unread), []);
  assert.match(unread.facts.join('\n'), /SOL not read/);
});

test('failures that repeat within the hour are the alarm: failed passes, and trips the chain refused', () => {
  const lim = { ...DEFAULT_LIMITS, failuresPerHour: 3 };
  assert.deepEqual(keys(judge({ ...ok(beat({ hour: { passes: 50, failedPasses: 3, trips: 0, reverted: 0 } })), now: T0, limits: lim })), ['failing']);
  assert.deepEqual(keys(judge({ ...ok(beat({ hour: { passes: 50, failedPasses: 2, trips: 9, reverted: 3 } })), now: T0, limits: lim })), ['reverted']);
  assert.deepEqual(keys(judge({ ...ok(beat({ hour: { passes: 50, failedPasses: 2, trips: 9, reverted: 2 } })), now: T0, limits: lim })), []);
});

test('a pause is said: the stop file, the day\'s fee cap, or another hold', () => {
  assert.deepEqual(keys(judge({ ...ok(beat({ hold: 'stop-file' })), now: T0, limits: DEFAULT_LIMITS })), ['paused']);
  assert.deepEqual(keys(judge({ ...ok(beat({ hold: 'daily-cap', spentTodaySol: 0.05 })), now: T0, limits: DEFAULT_LIMITS })), ['capped']);
  assert.deepEqual(keys(judge({ ...ok(beat({ hold: 'other' })), now: T0, limits: DEFAULT_LIMITS })), ['held']);
});

test('a pool left off the market past the band for the limit is the alarm; a gap the robot priced out at real quotes is not', () => {
  const pool = (over) => ({ pool: POOL, token: TOKEN, coin: 'SOL', gapPct: 4.2, openSec: 31 * 60, passes: 40, pricedOut: 3, ...over });
  const j = judge({ ...ok(beat({ pools: [pool()] })), now: T0, limits: DEFAULT_LIMITS });
  assert.deepEqual(keys(j), [`drift:${POOL}`]);
  assert.match(j.problems[0].text, /4\.2% off the market for 31 min/);
  assert.match(j.problems[0].text, new RegExp(TOKEN));
  // Not yet long enough.
  assert.deepEqual(keys(judge({ ...ok(beat({ pools: [pool({ openSec: 29 * 60 })] })), now: T0, limits: DEFAULT_LIMITS })), []);
  // Most of its passes found a real round trip loses: the listed price lies on a thin coin.
  assert.deepEqual(keys(judge({ ...ok(beat({ pools: [pool({ pricedOut: 21 })] })), now: T0, limits: DEFAULT_LIMITS })), []);
  assert.deepEqual(keys(judge({ ...ok(beat({ pools: [pool({ pricedOut: 20 })] })), now: T0, limits: DEFAULT_LIMITS })), [`drift:${POOL}`]);
  // No drift figure that pass: still said, without one.
  assert.match(judge({ ...ok(beat({ pools: [pool({ gapPct: null })] })), now: T0, limits: DEFAULT_LIMITS }).problems[0].text, /off the market for 31 min/);
});

test('the limits come from the repository variables, and a bad one keeps its default with a note', () => {
  const { limits, notes } = limitsFrom({ KEEPER_ALERT_SILENT_MIN: '20', KEEPER_ALERT_MIN_SOL: '0.25', KEEPER_ALERT_FAILURES_PER_HOUR: 'lots', KEEPER_ALERT_BAND_MIN: '' });
  assert.deepEqual(limits, { ...DEFAULT_LIMITS, silentMin: 20, minSol: 0.25 });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /KEEPER_ALERT_FAILURES_PER_HOUR/);
});

test('notifyPlan: once when it starts, again when it changes or every 6 hours, and all clear once', () => {
  const p = (...k) => k.map((key) => ({ key, text: key }));
  assert.equal(notifyPlan({ problems: [], previous: null, now: T0 }).send, false);
  assert.deepEqual([notifyPlan({ problems: p('silent'), previous: null, now: T0 }).send, notifyPlan({ problems: p('silent'), previous: null, now: T0 }).kind], [true, 'new']);
  const prev = { keys: ['silent'], at: T0 - 60 * 60_000 };
  assert.equal(notifyPlan({ problems: p('silent'), previous: prev, now: T0 }).send, false);
  assert.equal(notifyPlan({ problems: p('silent', 'low-sol'), previous: prev, now: T0 }).kind, 'changed');
  assert.equal(notifyPlan({ problems: p('silent'), previous: { ...prev, at: T0 - 6 * 3600_000 }, now: T0 }).kind, 'reminder');
  assert.equal(notifyPlan({ problems: [], previous: prev, now: T0 }).kind, 'recovered');
  assert.equal(notifyPlan({ problems: [], previous: { keys: [], at: T0 }, now: T0 }).send, false);
});

test('the state rides in the alert issue as one marker line, and a missing or broken one reads as none', () => {
  const m = stateMarker(['silent', 'low-sol'], T0);
  assert.deepEqual(parseState(`report\n\n${m}\n`), { keys: ['low-sol', 'silent'], at: T0 });
  assert.equal(parseState('no marker'), null);
  assert.equal(parseState('<!-- keeper-alert-state {nope} -->'), null);
  assert.equal(parseState(null), null);
});

test('sendTelegram posts to the bot API and never prints the token, whatever comes back', async () => {
  const calls = [];
  const lines = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response('{"ok":true}', { status: 200 });
  };
  assert.equal(await sendTelegram({ token: TOKEN_BOT, chat: '-1001234', text: 'x'.repeat(5000), fetchImpl, log: (l) => lines.push(l) }), 'sent');
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN_BOT}/sendMessage`);
  assert.equal(calls[0].body.chat_id, '-1001234');
  assert.ok(calls[0].body.text.length <= 4000);
  assert.equal(await sendTelegram({ token: TOKEN_BOT, chat: '-1', text: 't', fetchImpl: async () => new Response('', { status: 401 }), log: (l) => lines.push(l) }), 'refused');
  assert.equal(await sendTelegram({ token: TOKEN_BOT, chat: '-1', text: 't', fetchImpl: async () => { throw new Error(`fetch failed for https://api.telegram.org/bot${TOKEN_BOT}/x`); }, log: (l) => lines.push(l) }), 'unsent');
  assert.equal(await sendTelegram({ token: '', chat: '-1', text: 't', fetchImpl, log: (l) => lines.push(l) }), 'not-configured');
  assert.equal(await sendTelegram({ token: 'not a token', chat: '-1', text: 't', fetchImpl, log: (l) => lines.push(l) }), 'not-configured');
  assert.ok(!lines.join('\n').includes(TOKEN_BOT), 'the token was printed');
});

/** The site, Telegram and GitHub's issue API, stood in for, with every call recorded. */
function world({ heartbeat = { status: 200, body: ok().body }, issue = null } = {}) {
  const calls = [];
  const issues = issue ? [issue] : [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: u.host, path: u.pathname, search: u.search, method, body });
    const json = (status, b) => new Response(JSON.stringify(b), { status });
    if (u.host === 'memetics.finance') return heartbeat.status === null ? Promise.reject(new Error('down')) : json(heartbeat.status, heartbeat.body);
    if (u.host === 'api.telegram.org') return json(200, { ok: true });
    if (u.host === 'api.github.com') {
      if (method === 'GET' && u.pathname === '/repos/o/r/issues') return json(200, issues.filter((i) => i.state === 'open'));
      if (method === 'POST' && u.pathname === '/repos/o/r/labels') return json(422, {});
      if (method === 'POST' && u.pathname === '/repos/o/r/issues') {
        const made = { number: 77, state: 'open', ...body };
        issues.push(made);
        return json(201, made);
      }
      const m = u.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)(\/comments)?$/);
      if (m) {
        const it = issues.find((i) => i.number === Number(m[1]));
        if (!m[2] && method === 'PATCH') Object.assign(it, body);
        return json(200, it ?? {});
      }
    }
    return json(404, {});
  };
  return { calls, issues, fetchImpl };
}
const env = (over = {}) => ({ GH_TOKEN: 'ghs_x', GITHUB_REPOSITORY: 'o/r', TELEGRAM_BOT_TOKEN: TOKEN_BOT, TELEGRAM_CHAT_ID: '-1001', RUN_URL: 'https://github.com/o/r/actions/runs/1', ...over });
const telegrams = (w) => w.calls.filter((c) => c.host === 'api.telegram.org');

test('run: a healthy robot sends nothing, opens nothing, and passes', async () => {
  const w = world();
  const r = await run({ env: env(), fetchImpl: w.fetchImpl, now: () => T0, log: () => {} });
  assert.equal(r.problems.length, 0);
  assert.equal(telegrams(w).length, 0);
  assert.equal(w.issues.length, 0);
  assert.equal(r.exitCode, 0);
});

test('run: a silent robot is a Telegram and an alert issue, and the run goes red', async () => {
  const w = world({ heartbeat: { status: 200, body: ok(beat({ sentAt: T0 - 40 * 60_000 })).body } });
  const lines = [];
  const r = await run({ env: env(), fetchImpl: w.fetchImpl, now: () => T0, log: (l) => lines.push(l) });
  assert.equal(r.exitCode, 1);
  assert.equal(telegrams(w).length, 1);
  assert.match(telegrams(w)[0].body.text, /Price robot.*\n.*No heartbeat for 40 min/s);
  assert.equal(w.issues.length, 1);
  assert.deepEqual(w.issues[0].labels, ['keeper-alert']);
  assert.deepEqual(parseState(w.issues[0].body), { keys: ['silent'], at: T0 });
  assert.ok(!lines.join('\n').includes(TOKEN_BOT));
});

test('run: the same alarm half an hour later sends nothing more; a new one does, and updates the issue', async () => {
  const issue = { number: 5, state: 'open', body: `old\n${stateMarker(['silent'], T0 - 30 * 60_000)}` };
  const same = world({ heartbeat: { status: 404, body: { ok: false, code: 'never' } }, issue: { ...issue } });
  await run({ env: env(), fetchImpl: same.fetchImpl, now: () => T0, log: () => {} });
  assert.equal(telegrams(same).length, 0);
  const more = world({ heartbeat: { status: 200, body: ok(beat({ sol: 0, wsol: 0.01 })).body }, issue: { ...issue } });
  await run({ env: env(), fetchImpl: more.fetchImpl, now: () => T0, log: () => {} });
  assert.equal(telegrams(more).length, 1);
  assert.deepEqual(parseState(more.issues[0].body), { keys: ['low-sol'], at: T0 });
});

test('run: recovery says all clear once and closes the issue', async () => {
  const w = world({ issue: { number: 5, state: 'open', body: stateMarker(['silent'], T0 - 3600_000) } });
  const r = await run({ env: env(), fetchImpl: w.fetchImpl, now: () => T0, log: () => {} });
  assert.equal(r.exitCode, 0);
  assert.equal(telegrams(w).length, 1);
  assert.match(telegrams(w)[0].body.text, /all clear/i);
  assert.equal(w.issues[0].state, 'closed');
});

test('run: with no Telegram settings the issue still carries the alarm, and the run says Telegram is not set', async () => {
  const w = world({ heartbeat: { status: null, body: null } });
  const lines = [];
  const r = await run({ env: env({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' }), fetchImpl: w.fetchImpl, now: () => T0, log: (l) => lines.push(l) });
  assert.equal(r.exitCode, 1);
  assert.equal(telegrams(w).length, 0);
  assert.equal(w.issues.length, 1);
  assert.match(lines.join('\n'), /TELEGRAM_BOT_TOKEN/);
});
