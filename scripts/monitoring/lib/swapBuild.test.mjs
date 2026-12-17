// The swap alarm's rules, proven before they are trusted. Run by ci.yml ("Monitoring rule unit
// tests") on every pull request, and by synthetic-monitor.yml before each probe.
//
// Real data where it matters: the Squads vault's fee accounts as frontend/scripts/addresses.json
// records them, and the swaps Jupiter really built (the site's own fixtures, and this alarm's own
// three answers from production in swapBuild.fixture.mjs), judged by the site's own check of
// Jupiter's transaction, loaded from the site's source.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run, probe } from '../swapBuildWatch.mjs';
import { parseState, stateMarker } from './keeperHeartbeat.mjs';
import { loadSiteSwapCheck } from './siteSwapGuard.mjs';
import { PublicKey, getAssociatedTokenAddressSync, isOnCurve } from './solanaLite.mjs';
import { LIVE_2026_12_16 } from './swapBuild.fixture.mjs';
import {
  BLIND_RUNS,
  CALL_GAP_MS,
  LABEL,
  MAX_CALLS,
  PROBE_USER,
  SOL_MINT,
  USDC_MINT,
  USDT_MINT,
  alarmKeys,
  answerProblem,
  judgeBuild,
  judgeQuote,
  nextMemory,
  probePairs,
  quotePath,
  readRegistry,
  readSwapFee,
  swapBody,
} from './swapBuild.mjs';

const fx = await import('../../../frontend/src/lib/solana/swap/__fixtures__/jupiterLive.ts');
const REGISTRY = JSON.parse(readFileSync(new URL('../../../frontend/scripts/addresses.json', import.meta.url), 'utf8'));
const reg = readRegistry(REGISTRY);
const [SOL_USDC, SOL_BAYLA, BAYLA_USDC] = probePairs(reg);
const site = await loadSiteSwapCheck();
const passAll = { refusal: () => null };
const T0 = Date.UTC(2026, 11, 16, 12, 0);

/** A captured swap with its venue fee rewritten (route_v2: the fee bps sit 26 bytes after the discriminator). */
function withFeeBps(b64, bps) {
  const b = Buffer.from(b64, 'base64');
  const at = b.indexOf(Buffer.from('bb64facc31c4af14', 'hex'));
  assert.ok(at > 0, 'a route_v2 swap');
  b.writeUInt16LE(bps, at + 8 + 18);
  return b.toString('base64');
}
const quoteOf = (f, feeBps) => ({ ...f.quote, swapMode: 'ExactIn', platformFee: { amount: '1000', feeBps } });
const ok200 = (body) => ({ status: 200, mitigated: false, type: 'application/json', body });

// --- the stand-in for @solana/web3.js and @solana/spl-token -----------------------------------

test('the vault fee accounts derive exactly as the registry records them', () => {
  const vault = new PublicKey(reg.vault);
  for (const [mint, { id, address }] of Object.entries(reg.feeAccounts)) {
    assert.equal(getAssociatedTokenAddressSync(new PublicKey(mint), vault, true).toBase58(), address, id);
  }
  assert.deepEqual(Object.keys(reg.feeAccounts).sort(), [SOL_MINT, USDC_MINT, USDT_MINT].sort());
});

test('the curve check tells a wallet from a program address', () => {
  assert.equal(isOnCurve(new PublicKey(PROBE_USER).toBytes()), true);
  assert.equal(isOnCurve(new PublicKey(reg.vault).toBytes()), false);
  for (const { address } of Object.values(reg.feeAccounts)) assert.equal(isOnCurve(new PublicKey(address).toBytes()), false);
  assert.throws(() => getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), new PublicKey(reg.vault)), /OffCurve/);
});

test("the site's own check passes every swap Jupiter really built, and refuses the 2026-10-25 shape", () => {
  assert.equal(PROBE_USER, fx.LIVE_USER, 'the probe builds for the wallet the fixtures were built for');
  for (const name of ['SWAP_SOL_USDC', 'SWAP_USDC_SOL', 'SWAP_SOL_BAYLA', 'SWAP_SHARED_USDC_SOL', 'SWAP_SHARED_SOL_BAYLA']) {
    const f = fx[name];
    const expect = { kind: 'swap', user: PROBE_USER, quote: f.quote, feeBps: 50, feeAccount: f.feeAccount, maxPriorityLamports: 5_000_000 };
    assert.equal(site.refusal(f.tx, expect), null, name);
    // The quote at the 5 bp major rate, the swap built at 50: what refused every major pair for 5½ weeks.
    assert.equal(site.refusal(f.tx, { ...expect, feeBps: 5 }), 'the swap charges a different fee than the venue set', name);
    assert.equal(site.refusal(f.tx, { ...expect, feeAccount: reg.feeAccounts[USDT_MINT].address }), "the swap pays the venue's fee to another account", name);
  }
});

// --- what is asked ------------------------------------------------------------------------------

test('each pair carries the fee the site would charge, into the account the site would name', () => {
  assert.deepEqual(
    probePairs(reg).map((p) => [p.id, p.feeBps, p.feeMint, p.feeAccount]),
    [
      ['sol-usdc', 5, USDC_MINT, '3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6'],
      ['sol-bayla', 50, SOL_MINT, '2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa'],
      ['bayla-usdc', 50, USDC_MINT, '3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6'],
    ],
  );
  const q = new URL(`https://x${quotePath(SOL_USDC, '10000000')}`).searchParams;
  assert.equal(q.get('platformFeeBps'), '5');
  assert.equal(q.get('swapMode'), 'ExactIn');
  assert.equal(swapBody({ q: 1 }, BAYLA_USDC).feeAccount, '3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6');
});

// --- what an answer means -----------------------------------------------------------------------

test('no answer, a rate limit, a 502, no route or the firewall is UNKNOWN, never broken', () => {
  const cases = [
    { status: null, error: 'network error' },
    { status: 429 },
    { status: 502, body: { error: 'Upstream service error' } },
    { status: 503 },
    { status: 504 },
    { status: 403, body: { error: 'Origin not allowed' } },
    { status: 404, body: { error: 'No route', code: 'NO_ROUTE' } },
    { status: 200, mitigated: true, body: {} },
    { status: 429, mitigated: true },
    { status: 200, type: 'application/json', body: undefined },
  ];
  for (const a of cases) assert.equal(answerProblem({ mitigated: false, type: '', ...a }, 'quote').status, 'unknown', JSON.stringify(a));
});

test('a refusal of the very request the swap page sends, or a web page instead of JSON, is BROKEN', () => {
  assert.equal(answerProblem({ status: 404, mitigated: false, body: { error: 'Not found' } }, 'build').status, 'broken');
  assert.equal(answerProblem({ status: 400, mitigated: false, body: { error: 'Malformed JSON body' } }, 'build').status, 'broken');
  assert.equal(answerProblem({ status: 200, mitigated: false, type: 'text/html; charset=utf-8', body: undefined }, 'quote').status, 'broken');
  assert.equal(answerProblem(ok200({}), 'quote'), null);
});

test('a quote must carry exactly the fee the site asked for', () => {
  const q = quoteOf(fx.SWAP_SOL_USDC, 5);
  assert.equal(judgeQuote(ok200(q), SOL_USDC).status, 'ok');
  assert.match(judgeQuote(ok200({ ...q, platformFee: null }), SOL_USDC).why, /no venue fee/);
  assert.match(judgeQuote(ok200({ ...q, platformFee: { amount: '0', feeBps: 0 } }), SOL_USDC).why, /no venue fee/);
  assert.match(judgeQuote(ok200(quoteOf(fx.SWAP_SOL_USDC, 50)), SOL_USDC).why, /50 bp venue fee, not the 5 bp/);
  assert.match(judgeQuote(ok200(q), BAYLA_USDC).why, /not for the pair asked/);
});

test('the fee a built swap charges is read from its Jupiter instruction, on both route layouts', () => {
  assert.deepEqual(readSwapFee(fx.SWAP_SOL_USDC.tx), { bps: 50, account: fx.SWAP_SOL_USDC.feeAccount });
  assert.deepEqual(readSwapFee(fx.SWAP_SOL_BAYLA.tx), { bps: 50, account: fx.SWAP_SOL_BAYLA.feeAccount });
  assert.deepEqual(readSwapFee(fx.SWAP_SHARED_USDC_SOL.tx), { bps: 50, account: fx.SWAP_SHARED_USDC_SOL.feeAccount });
  assert.deepEqual(readSwapFee(fx.SWAP_SHARED_SOL_BAYLA.tx), { bps: 50, account: fx.SWAP_SHARED_SOL_BAYLA.feeAccount });
  assert.deepEqual(readSwapFee(withFeeBps(fx.SWAP_SOL_USDC.tx, 5)), { bps: 5, account: fx.SWAP_SOL_USDC.feeAccount });
  assert.equal(readSwapFee(fx.TRIGGER_CREATE.tx), null);
  assert.equal(readSwapFee('not a transaction'), null);
});

test('a build is ok only when the site would sign it AND it pays the fee into the vault', () => {
  // SOL -> BAYLA as Jupiter built it: 50 bp into the vault's wrapped-SOL account.
  const bayla = judgeBuild(ok200({ swapTransaction: fx.SWAP_SOL_BAYLA.tx }), SOL_BAYLA, fx.SWAP_SOL_BAYLA.quote, site);
  assert.equal(bayla.status, 'ok', bayla.why);
  assert.match(bayla.facts, /50 bp into 2sa31zce… \(cpswap-fee-receiver-wsol-ata\)/);
  // SOL -> USDC built at the major rate.
  const major = judgeBuild(ok200({ swapTransaction: withFeeBps(fx.SWAP_SOL_USDC.tx, 5) }), SOL_USDC, fx.SWAP_SOL_USDC.quote, site);
  assert.equal(major.status, 'ok', major.why);
});

test('THE 2026-10-25 FAULT: a major pair built at 50 bp after a 5 bp quote is broken, and says why', () => {
  const r = judgeBuild(ok200({ swapTransaction: fx.SWAP_SOL_USDC.tx }), SOL_USDC, fx.SWAP_SOL_USDC.quote, site);
  assert.equal(r.status, 'broken');
  assert.match(r.why, /site's own check refuses .*different fee than the venue set/);
  assert.match(r.why, /Built with a 50 bp fee into 3gGzyz6c.*expects 5 bp into the vault's squads-vault-usdc-ata/);
});

test('a fee paid into any account but the vault is broken, even if the check let it through (MONEY LEAK)', () => {
  // The wrapped-SOL build judged where the USDC account is expected, by a check that passes anything.
  const wrong = { ...SOL_BAYLA, feeAccount: reg.feeAccounts[USDC_MINT].address, feeAccountId: reg.feeAccounts[USDC_MINT].id };
  const r = judgeBuild(ok200({ swapTransaction: fx.SWAP_SOL_BAYLA.tx }), wrong, fx.SWAP_SOL_BAYLA.quote, passAll);
  assert.equal(r.status, 'broken');
  assert.match(r.why, /^MONEY LEAK: .*2sa31zce.*not 50 bp into the vault's squads-vault-usdc-ata/);
  const noFee = judgeBuild(ok200({ swapTransaction: withFeeBps(fx.SWAP_SOL_USDC.tx, 0) }), BAYLA_USDC, fx.SWAP_SOL_USDC.quote, passAll);
  assert.match(noFee.why, /MONEY LEAK: .*no venue fee/);
  // And the site's own check refuses it too: both say so.
  const both = judgeBuild(ok200({ swapTransaction: fx.SWAP_SOL_BAYLA.tx }), wrong, fx.SWAP_SOL_BAYLA.quote, site);
  assert.match(both.why, /pays the venue's fee to another account/);
});

test('a build with no transaction is broken', () => {
  assert.match(judgeBuild(ok200({ error: 'x' }), SOL_USDC, fx.SWAP_SOL_USDC.quote, site).why, /built no transaction/);
});

// --- runs in a row ------------------------------------------------------------------------------

const res = (statuses) => statuses.map(([id, status]) => ({ id, label: id, status, why: status === 'ok' ? null : `why ${status}` }));
function runs(sequence, { previousKeys = [], start = null } = {}) {
  let memory = start;
  let keys = [];
  sequence.forEach((s, i) => {
    const r = res([['p', s]]);
    memory = nextMemory(memory, r, T0 + i * 30 * 60_000);
    keys = alarmKeys(memory, r, previousKeys);
  });
  return { memory, keys };
}

test('one broken run alarms nobody; two in a row do; an unknown between them neither clears nor confirms', () => {
  assert.deepEqual(runs(['broken']).keys, []);
  assert.deepEqual(runs(['broken', 'broken']).keys, ['broken:p']);
  assert.deepEqual(runs(['broken', 'unknown', 'broken']).keys, ['broken:p']);
  assert.deepEqual(runs(['broken', 'ok', 'broken']).keys, []);
  assert.deepEqual(runs(['broken', 'broken', 'unknown']).keys, ['broken:p']);
  assert.deepEqual(runs(['broken', 'broken', 'ok']).keys, []);
});

test('unknown is never broken: only a long run of them is its own, separate alarm', () => {
  assert.deepEqual(runs(Array(BLIND_RUNS - 1).fill('unknown')).keys, []);
  assert.deepEqual(runs(Array(BLIND_RUNS).fill('unknown')).keys, ['blind:p']);
  assert.deepEqual(runs([...Array(BLIND_RUNS).fill('unknown'), 'ok']).keys, []);
});

test('an old memory is not the run before, and a lost one cannot clear an alarm already sent', () => {
  const old = nextMemory(null, res([['p', 'broken']]), T0 - 4 * 3600_000);
  const now = nextMemory(old, res([['p', 'broken']]), T0);
  assert.equal(now.pairs.p.broken, 1);
  assert.deepEqual(runs(['unknown'], { previousKeys: ['broken:p'] }).keys, ['broken:p']);
  assert.deepEqual(runs(['broken'], { previousKeys: ['broken:p'] }).keys, ['broken:p']);
  assert.deepEqual(runs(['ok'], { previousKeys: ['broken:p'] }).keys, []);
  assert.deepEqual(runs(['broken'], { previousKeys: ['blind:p'] }).keys, []);
});

// --- the run ------------------------------------------------------------------------------------

const QUOTES = {
  'sol-usdc': quoteOf(fx.SWAP_SOL_USDC, 5),
  'sol-bayla': quoteOf(fx.SWAP_SOL_BAYLA, 50),
  'bayla-usdc': { ...quoteOf(fx.SWAP_SOL_USDC, 50), inputMint: reg.bayla },
};
const TXS = { 'sol-usdc': withFeeBps(fx.SWAP_SOL_USDC.tx, 5), 'sol-bayla': fx.SWAP_SOL_BAYLA.tx, 'bayla-usdc': fx.SWAP_SOL_USDC.tx };
const pairOf = (inputMint, outputMint) => probePairs(reg).find((p) => p.inputMint === inputMint && p.outputMint === outputMint).id;

/** The site, Telegram and GitHub's issue API, stood in for, with every call recorded. */
function world({ site: answer = () => null, issue = null } = {}) {
  const calls = [];
  const issues = issue ? [issue] : [];
  let inFlight = 0;
  let most = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ host: u.host, path: u.pathname, search: u.search, method, body, headers: init.headers });
    const json = (status, b, headers = {}) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (u.host === 'memetics.finance') {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      const id = method === 'GET' ? pairOf(u.searchParams.get('inputMint'), u.searchParams.get('outputMint')) : pairOf(body.quoteResponse.inputMint, body.quoteResponse.outputMint);
      const step = method === 'GET' ? 'quote' : 'build';
      const over = answer(id, step, u);
      if (over) return over === 'down' ? Promise.reject(new Error('down')) : json(over.status, over.body ?? {}, over.headers);
      return step === 'quote' ? json(200, QUOTES[id]) : json(200, { swapTransaction: TXS[id] });
    }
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
  return { calls, issues, fetchImpl, most: () => most };
}
const TOKEN_BOT = '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const env = (over = {}) => ({ GH_TOKEN: 'ghs_x', GITHUB_REPOSITORY: 'o/r', TELEGRAM_BOT_TOKEN: TOKEN_BOT, TELEGRAM_CHAT_ID: '-1001', RUN_URL: 'https://github.com/o/r/actions/runs/1', ...over });
const siteCalls = (w) => w.calls.filter((c) => c.host === 'memetics.finance');
const telegrams = (w) => w.calls.filter((c) => c.host === 'api.telegram.org');
const memoryFile = (content) => {
  const p = join(mkdtempSync(join(tmpdir(), 'swap-alarm-')), 'memory.json');
  if (content) writeFileSync(p, JSON.stringify(content));
  return p;
};

test('probe: six calls at most, one at a time, at least 1.5 s apart, and BAYLA is sold as much as 0.01 SOL bought', async () => {
  const w = world();
  const slept = [];
  const { results, calls } = await probe({ site: 'https://memetics.finance', pairs: probePairs(reg), check: passAll, fetchImpl: w.fetchImpl, sleep: async (ms) => slept.push(ms) });
  assert.deepEqual(results.map((r) => r.status), ['ok', 'ok', 'ok']);
  assert.equal(calls, MAX_CALLS);
  assert.equal(siteCalls(w).length, 6);
  assert.equal(w.most(), 1);
  assert.equal(slept.length, 5);
  assert.ok(slept.every((ms) => ms >= 1500) && CALL_GAP_MS >= 1500);
  assert.equal(new URL(`https://x${siteCalls(w)[4].path}${siteCalls(w)[4].search}`).searchParams.get('amount'), fx.SWAP_SOL_BAYLA.quote.outAmount);
  assert.ok(siteCalls(w).every((c) => c.headers.origin === 'https://memetics.finance'));
  assert.equal(siteCalls(w)[1].body.feeAccount, '3gGzyz6cushQWNTAYRj4qJoQJyGcqdctXh98vNwBRvZ6');
});

test("probe: Vercel's firewall header stops the run there, and the rest is unknown", async () => {
  const w = world({ site: (id, step) => (id === 'sol-usdc' && step === 'build' ? { status: 403, headers: { 'x-vercel-mitigated': 'challenge' } } : null) });
  const { results, calls } = await probe({ site: 'https://memetics.finance', pairs: probePairs(reg), check: passAll, fetchImpl: w.fetchImpl, sleep: async () => {} });
  assert.equal(calls, 2);
  assert.deepEqual(results.map((r) => r.status), ['unknown', 'unknown', 'unknown']);
  assert.match(results[1].why, /not asked/);
});

test('probe: a quote that fails is not built, so a bad run spends fewer calls', async () => {
  const w = world({ site: (id, step) => (step === 'quote' ? { status: 502 } : null) });
  const { results, calls } = await probe({ site: 'https://memetics.finance', pairs: probePairs(reg), check: passAll, fetchImpl: w.fetchImpl, sleep: async () => {} });
  assert.equal(calls, 3);
  assert.ok(results.every((r) => r.status === 'unknown'));
});

test("production's own answers of 2026-12-16, replayed: the very requests asked, and all three ok by the site's own check", async () => {
  const byPath = new Map(LIVE_2026_12_16.map((f) => [f.quotePath, f]));
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if ((init.method ?? 'GET') === 'GET') {
      const f = byPath.get(`${u.pathname}${u.search}`);
      return new Response(JSON.stringify(f?.quote ?? {}), { status: f ? 200 : 404 });
    }
    const sent = JSON.parse(init.body);
    const f = LIVE_2026_12_16.find((x) => x.quote.inputMint === sent.quoteResponse.inputMint && x.quote.outputMint === sent.quoteResponse.outputMint);
    return new Response(JSON.stringify({ swapTransaction: f.swapTransaction }), { status: 200 });
  };
  const { results } = await probe({ site: 'https://memetics.finance', pairs: probePairs(reg), check: site, fetchImpl, sleep: async () => {} });
  assert.deepEqual(results.map((r) => [r.id, r.status]), [['sol-usdc', 'ok'], ['sol-bayla', 'ok'], ['bayla-usdc', 'ok']], results.map((r) => r.why).join('\n'));
  assert.match(results[2].facts, /50 bp into 3gGzyz6c… \(squads-vault-usdc-ata\)/);
  // Held to the old 50 bp, today's real major-pair build is the refusal of 2026-10-25 to 12-02.
  const live = LIVE_2026_12_16[0];
  const old = judgeBuild(ok200({ swapTransaction: live.swapTransaction }), { ...SOL_USDC, feeBps: 50 }, live.quote, site);
  assert.match(old.why, /different fee than the venue set.*Built with a 5 bp fee/);
});

const brokenUsdc = (id, step) => (id === 'sol-usdc' && step === 'quote' ? { status: 200, body: quoteOf(fx.SWAP_SOL_USDC, 50) } : null);

test('run: healthy sends nothing, opens nothing, passes, and remembers', async () => {
  const w = world();
  const mem = memoryFile();
  const r = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: w.fetchImpl, now: () => T0, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(r.exitCode, 0);
  assert.equal(telegrams(w).length, 0);
  assert.equal(w.issues.length, 0);
  assert.deepEqual(JSON.parse(readFileSync(mem, 'utf8')).pairs['sol-usdc'], { broken: 0, blind: 0 });
});

test('run: broken once is a warning only; broken again is a Telegram, a swap-build-alert issue and a red run', async () => {
  const mem = memoryFile();
  const once = world({ site: brokenUsdc });
  const lines = [];
  const first = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: once.fetchImpl, now: () => T0, log: (l) => lines.push(l), sleep: async () => {}, check: passAll });
  assert.equal(first.exitCode, 0);
  assert.equal(telegrams(once).length, 0);
  assert.equal(once.issues.length, 0);
  assert.match(lines.join('\n'), /Swap build broken once::SOL → USDC/);

  const twice = world({ site: brokenUsdc });
  const second = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: twice.fetchImpl, now: () => T0 + 30 * 60_000, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(second.exitCode, 1);
  assert.deepEqual(second.keys, ['broken:sol-usdc']);
  assert.equal(telegrams(twice).length, 1);
  assert.match(telegrams(twice)[0].body.text, /cannot be built with the venue's fee:\n- SOL → USDC: Jupiter's quote carries a 50 bp venue fee, not the 5 bp/);
  assert.equal(twice.issues.length, 1);
  assert.deepEqual(twice.issues[0].labels, [LABEL]);
  assert.deepEqual(parseState(twice.issues[0].body, LABEL), { keys: ['broken:sol-usdc'], at: T0 + 30 * 60_000 });
  assert.equal(parseState(twice.issues[0].body), null, 'not mistaken for the price robot alarm');
});

test('run: the same alarm half an hour later says nothing more; recovery says so once and closes the issue', async () => {
  const issue = { number: 5, state: 'open', body: `old\n${stateMarker(['broken:sol-usdc'], T0 - 30 * 60_000, LABEL)}` };
  const mem = memoryFile({ v: 1, at: T0 - 30 * 60_000, pairs: { 'sol-usdc': { broken: 2, blind: 0 } } });
  const same = world({ site: brokenUsdc, issue: { ...issue } });
  const r = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: same.fetchImpl, now: () => T0, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(r.exitCode, 1);
  assert.equal(telegrams(same).length, 0);

  const healed = world({ issue: { ...issue } });
  const r2 = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: healed.fetchImpl, now: () => T0 + 30 * 60_000, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(r2.exitCode, 0);
  assert.equal(telegrams(healed).length, 1);
  assert.match(telegrams(healed)[0].body.text, /build with the venue's fee again/);
  assert.equal(healed.issues[0].state, 'closed');
});

test('run: six hours with no answer to judge is its own alarm, and says it is not a reading of the swap', async () => {
  const w = world({ site: (id, step) => (step === 'quote' ? { status: 502 } : null) });
  const mem = memoryFile({ v: 1, at: T0 - 30 * 60_000, pairs: { 'sol-usdc': { broken: 0, blind: BLIND_RUNS - 1 } } });
  const r = await run({ env: env({ SWAP_ALERT_MEMORY: mem }), fetchImpl: w.fetchImpl, now: () => T0, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.keys, ['blind:sol-usdc']);
  assert.match(telegrams(w)[0].body.text, /^The swap check of https:\/\/memetics\.finance has had no answer it could judge:\n- SOL → USDC: could not be checked for 12 runs in a row \(6 h\)\. Last answer: .*HTTP 502.*This is not a reading of the swap\./);
});

test('run: a run that could not read anything alarms nobody and stays green', async () => {
  const w = world({ site: () => 'down' });
  const r = await run({ env: env({ SWAP_ALERT_MEMORY: memoryFile({ v: 1, at: T0 - 30 * 60_000, pairs: { 'sol-usdc': { broken: 1, blind: 0 } } }) }), fetchImpl: w.fetchImpl, now: () => T0, log: () => {}, sleep: async () => {}, check: passAll });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.keys, []);
  assert.equal(telegrams(w).length, 0);
});
