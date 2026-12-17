#!/usr/bin/env node
// The pool-fee folder, rehearsed on a local chain: both pool programs byte for byte the builds on
// mainnet, each at its own address with the vault as upgrade authority; their four fee settings
// copied byte for byte from mainnet; the real Squads program; a copy of the venue's multisig with
// local member keys and a short time lock; and a stand-in for GitHub that serves mvp-launch's history,
// into which the notice line merges partway through. The folder's real page, in a headless browser,
// proposes (member A), waits for the notice, approves (member B) and, after the lock, executes. Each
// refusal the folder promises is also tried, and must refuse. Writes rehearsal-results.json, which
// staging the mainnet pool-fee folder requires.
//
//   node rehearse-pool-fee.mjs --range-binary <the deployed raydium_clmm.so> --pool-binary <the deployed cp_swap.so>
//   env: CLMM_WAIVE_NOTICE (the owner's words: rehearse a folder whose notice the owner waived; member B
//        approves at once and the lock alone holds the execute),
//        CLMM_WORK (a work folder of its own), CLMM_TIME_LOCK (default 20), CLMM_FEATURES_FROM (a work
//        folder whose deactivate-features.txt to copy: mainnet's feature set), TF_FRONTEND_MODULES
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOY = resolve(HERE, '..');
const REPO = resolve(DEPLOY, '..', '..');
const LOCALNET = resolve(DEPLOY, '..', 'clmm-localnet');
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const WORK = resolve(process.env.CLMM_WORK || 'C:/Users/jimbo/dev/clmm-localnet-work-pool-fee');
const R = join(WORK, 'rehearsal-pool-fee');
const PACK = join(R, 'pack');
// Ports and a ledger of its own: another session's local chain may be running on the defaults.
const PORT = 18797;
const RPC = `http://127.0.0.1:${PORT}`;
const LEDGER = '/root/clmm-pool-fee/ledger';
const PAGE_PORT = 5493;
const FAKE_PORT = 18991;
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
const LOCK = Number(process.env.CLMM_TIME_LOCK ?? 20);
const NOTICE_SECONDS = 45;
const WAIVE = process.env.CLMM_WAIVE_NOTICE?.trim() || null;
const MAINNET = 'https://api.mainnet-beta.solana.com';
const RANGE = '7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso';
const POOL = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
const FE_MODULES = [process.env.TF_FRONTEND_MODULES, join(REPO, 'frontend', 'node_modules'), 'C:/tf-deps/frontend/node_modules'].find((d) => d && existsSync(join(d, 'playwright')));
mkdirSync(join(WORK, 'mainnet'), { recursive: true });
mkdirSync(R, { recursive: true });

const results = [];
const step = (id, what, pass, detail = '') => { results.push({ id, what, pass: !!pass, detail: String(detail) }); console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${what}${detail ? ` (${detail})` : ''}`); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const wsl = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`);
const sleep = (ms) => new Promise((q) => setTimeout(q, ms));
const isoS = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
const rangeSo = join(R, 'raydium_clmm.deployed.so');
const poolSo = join(R, 'cp_swap.deployed.so');
async function mainnetRpc(method, params) {
  for (let i = 0; ; i++) {
    const j = await fetch(MAINNET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json()).catch((e) => ({ error: e.message }));
    if (j.result !== undefined) return j.result;
    if (i === 4) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
    await sleep(1500 * (i + 1));
  }
}
const req0 = createRequire('C:/Users/jimbo/solana-launch-release-2026-09-26/rehearsal/package.json');
const web3 = req0('@solana/web3.js');
const u16be = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const cfgAt = (prog, i) => web3.PublicKey.findProgramAddressSync([Buffer.from('amm_config'), u16be(i)], new web3.PublicKey(prog))[0].toBase58();
const SETTINGS = { range0: cfgAt(RANGE, 0), range1: cfgAt(RANGE, 1), pool0: cfgAt(POOL, 0), pool1: cfgAt(POOL, 1) };

// The stand-in GitHub: mvp-launch's history as the folder's notice check reads it.
const STATE = join(R, 'fake-github.json');
const gh = { head: null, commits: [], program: RANGE };
const ghCommit = (date, changelog) => {
  const c = { sha: sha(`${date}${changelog}${gh.commits.length}`).slice(0, 40), date, parent: gh.head, files: { 'CHANGELOG.md': changelog } };
  gh.commits.push(c); gh.head = c.sha; writeFileSync(STATE, JSON.stringify(gh));
  return c;
};

const keepAlive = spawn('wsl', ['-e', 'bash', '-lc', 'exec sleep 86400'], { stdio: 'ignore' });
let page; let browser; let fake;
// The local-chain scripts load the Solana libraries from the frontend's install; a worktree without
// one reaches the shared install through NODE_PATH, with no link made into the worktree.
const env = { ...process.env, CLMM_WORK: WORK, CLMM_TIME_LOCK: String(LOCK), CLMM_PORT: String(PORT), CLMM_LEDGER: LEDGER, CLMM_SO: wsl(rangeSo),
  ...(FE_MODULES && !existsSync(join(REPO, 'frontend', 'node_modules')) ? { NODE_PATH: FE_MODULES } : {}) };
const node = (script, args = []) => spawnSync(process.execPath, [script, ...args], { cwd: LOCALNET, env, encoding: 'utf-8', maxBuffer: 64 << 20 });
const packStep = (script) => {
  const r = spawnSync(process.execPath, [join(PACK, 'scripts', script), '--rpc', RPC], { encoding: 'utf-8', maxBuffer: 64 << 20 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  // An UNREAD line says what could not be read: keep it with the result.
  return { code: r.status, out, result: [/UNREAD: .*/.exec(out)?.[0], /RESULT: (.*)/.exec(out)?.[1] ?? out.trim().split('\n').pop()].filter(Boolean).join(' | ') };
};
try {
  // ---- the builds: byte for byte the programs on mainnet ------------------------------------------
  for (const [id, file, to, words] of [[RANGE, opt('--range-binary'), rangeSo, 'range'], [POOL, opt('--pool-binary'), poolSo, 'standard-pool']]) {
    if (!file || !existsSync(file)) throw new Error(`--${words === 'range' ? 'range' : 'pool'}-binary <the deployed ${words} program>`);
    const bin = readFileSync(file);
    copyFileSync(file, to);
    const stub = Buffer.from((await mainnetRpc('getAccountInfo', [id, { encoding: 'base64' }])).value.data[0], 'base64');
    const pd = Buffer.from((await mainnetRpc('getAccountInfo', [new web3.PublicKey(stub.subarray(4, 36)).toBase58(), { encoding: 'base64' }])).value.data[0], 'base64');
    step(words === 'range' ? 'B0' : 'B1', `the rehearsal's ${words} program file is byte for byte the program on mainnet`, sha(pd.subarray(45, 45 + bin.length)) === sha(bin) && pd.subarray(45 + bin.length).every((x) => x === 0), `sha256 ${sha(bin)}, ${bin.length} bytes`);
  }

  // ---- the chain: mainnet copies, a multisig with local members, both programs ------------------------
  const onMainnet = {};
  const got = await mainnetRpc('getMultipleAccounts', [Object.values(SETTINGS), { encoding: 'base64', commitment: 'finalized' }]);
  const extra = ['--upgradeable-program', POOL, wsl(poolSo), VAULT];
  for (const [i, [name, addr]] of Object.entries(SETTINGS).entries()) {
    const v = got.value[i];
    onMainnet[name] = Buffer.from(v.data[0], 'base64');
    const f = join(WORK, 'mainnet', `pool-fee-${name}.json`);
    writeFileSync(f, `{"pubkey":"${addr}","account":{"lamports":${v.lamports},"data":["${v.data[0]}","base64"],"owner":"${v.owner}","executable":false,"rentEpoch":18446744073709551615,"space":${onMainnet[name].length}}}\n`);
    extra.push('--account', addr, wsl(f));
  }
  env.CLMM_EXTRA_ARGS = JSON.stringify(extra);
  node('validator.mjs', ['--stop']);
  spawnSync('wsl', ['-e', 'mkdir', '-p', LEDGER.slice(0, LEDGER.lastIndexOf('/'))]);
  const su = node('setup.mjs');
  if (su.status !== 0) throw new Error(`setup failed: ${su.stdout}${su.stderr}`);
  const feat = join(resolve(process.env.CLMM_FEATURES_FROM || 'C:/Users/jimbo/dev/clmm-localnet-work'), 'deactivate-features.txt');
  if (existsSync(feat)) copyFileSync(feat, join(WORK, 'deactivate-features.txt'));
  const v = node('validator.mjs');
  if (v.status !== 0) throw new Error(`validator did not start: ${v.stdout}${v.stderr}`);
  for (let i = 0; ; i++) {
    const ok = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' }).then((r) => r.json()).then((j) => j.result === 'ok').catch(() => false);
    if (ok) break;
    if (i > 240) throw new Error('validator did not come up');
    await sleep(1000);
  }
  const conn = new web3.Connection(RPC, 'confirmed');
  const keys = Object.values(SETTINGS).map((k) => new web3.PublicKey(k));
  const before = (await conn.getMultipleAccountsInfo(keys)).map((x) => Buffer.from(x.data));
  step('P1', 'the four fee settings on the local chain are byte for byte mainnet\'s (range tiers 0 and 1, standard-pool settings 0 and 1)', before.every((b, i) => b.equals(Object.values(onMainnet)[i])), Object.values(SETTINGS).join(', '));

  // ---- GitHub's stand-in, before the notice -------------------------------------------------------------
  // The checkout's CHANGELOG, less any notice line: once the real notice merged (#1487, 2026-12-16)
  // the checkout has it, and the rehearsal must start before its merge and merge it partway through.
  const base = readFileSync(join(REPO, 'CHANGELOG.md'), 'utf-8').replace(/\r/g, '').split('\n').filter((l) => !l.startsWith('- Notice: ')).join('\n');
  ghCommit(isoS(Date.now() - 120_000), base);
  fake = spawn(process.execPath, [join(HERE, 'fake-github.mjs'), STATE, String(FAKE_PORT)], { stdio: 'ignore' });
  await sleep(800);
  const T0 = Date.now();
  const SINCE = isoS(T0 - 1000);
  const NOT_BEFORE = isoS(T0 + 30_000);

  // ---- the folder, staged against this chain ----------------------------------------------------------
  rmSync(PACK, { recursive: true, force: true });
  const st = spawnSync(process.execPath, [join(DEPLOY, 'stage-pool-fee.mjs'), '--kind', 'rehearsal', '--range-binary', rangeSo, '--pool-binary', poolSo, '--out', PACK, '--rpc', RPC,
    '--notice-repo', FAKE, '--notice-days', String(NOTICE_SECONDS / 86400), '--notice-since', SINCE, '--notice-not-before', NOT_BEFORE, '--port', String(PAGE_PORT), ...(WAIVE ? ['--waive-notice', WAIVE] : [])], { encoding: 'utf-8' });
  step('R0', 'stage-pool-fee.mjs makes a rehearsal folder against the running programs', st.status === 0, (st.stdout + st.stderr).trim().split('\n').slice(-4).join(' | '));
  const CFG = JSON.parse(readFileSync(join(PACK, 'config.json'), 'utf-8'));
  if (base.split('\n').includes(CFG.notice.line)) throw new Error('the stand-in GitHub starts with the notice line already merged');
  const want = [{ program: 'range', index: 0, param: 0, from: 10000, to: 5000 }, { program: 'range', index: 1, param: 0, from: 10000, to: 5000 }, { program: 'pool', index: 1, param: 0, from: 10000, to: 5000 }];
  step('R1', 'its config sets range tiers 0 and 1 and standard-pool setting 1 from 10,000 to 5,000 per million, and nothing else', CFG.purpose === 'pool-fee' && JSON.stringify(CFG.changes) === JSON.stringify(want)
    && CFG.programId === RANGE && CFG.pool.programId === POOL && CFG.binary.sha256 === sha(readFileSync(rangeSo)) && CFG.pool.binary.sha256 === sha(readFileSync(poolSo)) && CFG.notice.rule === 'days-and-date', JSON.stringify(CFG.changes));
  const bad = spawnSync(process.execPath, [join(DEPLOY, 'stage-pool-fee.mjs'), '--kind', 'devnet'], { encoding: 'utf-8' });
  step('R2', 'stage-pool-fee.mjs refuses a devnet folder', bad.status === 2 && /--kind mainnet \| rehearsal/.test(bad.stderr), bad.stderr.trim());
  const paper = readFileSync(join(PACK, 'START-HERE.md'), 'utf-8');
  step('R3', 'the paper is filled: no blank left, the three settings and the split after (0.42%, 0.052%, 0.028%) named', !/\{\{\w+\}\}/.test(paper) && !/<!--\/?(NOTICE|WAIVED)-->/.test(paper) && (WAIVE ? paper.includes(WAIVE) && !paper.includes('Record the notice.**') : paper.includes('Record the notice.**') && !paper.includes('You waived that notice')) && [SETTINGS.range0, SETTINGS.range1, SETTINGS.pool1, '0.42%', '0.052%', '0.028%'].every((x) => paper.includes(x)));

  const url = (f) => new URL(`file:///${f.replace(/\\/g, '/')}`);
  const { makeCore } = await import(url(join(PACK, 'scripts', 'lib', 'tiers.mjs')));
  const { decidePoolFee } = await import(url(join(PACK, 'scripts', 'lib', 'tierFee.mjs')));
  const core = makeCore({ web3, cfg: CFG });
  const sha256hex = async (b) => sha(Buffer.from(b));
  const noticeRec = () => { const f = join(PACK, 'owner-run', 'notice.json'); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : null; };
  const state = async (member, c = core) => c.readState(conn, { sha256hex, member: member ? member.publicKey?.toBase58?.() ?? member : null, notice: noticeRec() });
  const kp = (f) => web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, 'utf-8'))));
  const locals = ['memberA', 'memberB'].map((n) => kp(join(WORK, 'keys', `${n}.json`)));
  const A = locals.find((x) => x.publicKey.toBase58() === CFG.addr.memberA);
  const B = locals.find((x) => x.publicKey.toBase58() === CFG.addr.memberB);
  if (!A || !B) throw new Error('the staged members are not the local member keys');
  const bal = async (k) => BigInt(await conn.getBalance(new web3.PublicKey(k), 'confirmed'));
  const confirm = async (s) => { for (;;) { const x = (await conn.getSignatureStatuses([s])).value[0]; if (x?.err) throw new Error(JSON.stringify(x.err)); if (x?.confirmationStatus === 'confirmed' || x?.confirmationStatus === 'finalized') return; await sleep(300); } };
  const airdrop = async (k, l) => confirm(await conn.requestAirdrop(new web3.PublicKey(k), Number(l)));
  for (const m of [A, B]) await airdrop(m.publicKey.toBase58(), 2e9);
  await airdrop(CFG.addr.vault, 1e9);
  async function act(member, ixs, c = core) {
    const { vtx } = await c.txFor(conn, member.publicKey.toBase58(), ixs);
    vtx.sign([member]);
    const s = await conn.sendRawTransaction(vtx.serialize());
    try { await confirm(s); return { ok: true, sig: s }; } catch (e) { return { ok: false, why: e.message }; }
  }
  const nextIndex = async () => (await core.readMultisig(conn)).transactionIndex + 1;

  // ---- the decision, before the page --------------------------------------------------------------------
  let d = decidePoolFee(CFG, await state(null));
  step('F0', 'the page asks for a member wallet first', d.action === null && /connect a member wallet/.test(d.lines.at(-1).w));
  d = decidePoolFee(CFG, await state(web3.Keypair.generate()));
  step('F1', 'the page offers nothing to a wallet outside the multisig', d.action === null && /not a member/.test(d.lines.at(-1).w));
  d = decidePoolFee(CFG, await state(A));
  step('F2', 'with every fee setting as on mainnet, member A may propose', d.action === 'propose' && !d.lines.some((l) => !l.ok), d.lines.at(-1).w);
  for (const [id, other] of [['F2b', { ...CFG, pool: { ...CFG.pool, binary: { ...CFG.pool.binary, sha256: 'ab'.repeat(32) } } }], ['F2c', { ...CFG, binary: { ...CFG.binary, sha256: 'ab'.repeat(32) } }]]) {
    d = decidePoolFee(other, await state(A, makeCore({ web3, cfg: other })));
    step(id, `a folder made against another ${id === 'F2b' ? 'standard-pool' : 'range'} build refuses on the same chain (the program was upgraded since)`, d.action === null && d.lines.some((l) => !l.ok && /NOT the build this folder was made against/.test(l.w)));
  }

  // A proposal made outside the page: standard-pool setting 1 to another fee. The page refuses while it is live.
  const iForeign = await nextIndex();
  const foreign = makeCore({ web3, cfg: { ...CFG, changes: [{ program: 'pool', index: 1, param: 0, from: 10000, to: 2500 }] } });
  let a = await act(A, foreign.proposeIxs(A.publicKey.toBase58(), iForeign), foreign);
  d = decidePoolFee(CFG, await state(B));
  step('F3', 'a live proposal made outside the page that touches the standard-pool program stops the page', a.ok && d.action === null && d.lines.some((l) => !l.ok && l.w.includes(`#${iForeign} `)), d.lines.filter((l) => !l.ok).map((l) => l.w).join(' | ').slice(0, 200));
  const rejectIx = (member, i) => new web3.TransactionInstruction({ programId: new web3.PublicKey(CFG.addr.squads), keys: [
    { pubkey: new web3.PublicKey(CFG.addr.multisig), isSigner: false, isWritable: false }, { pubkey: member.publicKey, isSigner: true, isWritable: true }, { pubkey: core.proposalPda(i), isSigner: false, isWritable: true }],
  data: Buffer.concat([createHash('sha256').update('global:proposal_reject').digest().subarray(0, 8), Buffer.from([0])]) });
  a = await act(B, [rejectIx(B, iForeign)]);
  d = decidePoolFee(CFG, await state(A));
  step('F4', 'once member B rejects it, member A may propose again', a.ok && d.action === 'propose', a.why ?? d.lines.at(-1).w);
  // Another pack's proposal: it calls the range program and reads range tier 0, as the range repair's
  // LP reward set-up does, and writes no fee setting. The page notes it and goes on; it stays live
  // (Active) to the end, as the repair pack's proposals may.
  const iOther = await nextIndex();
  const otherMsg = core.compile([new web3.TransactionInstruction({ programId: new web3.PublicKey(RANGE), data: Buffer.alloc(8),
    keys: [{ pubkey: core.ammConfig(0), isSigner: false, isWritable: false }, { pubkey: web3.Keypair.generate().publicKey, isSigner: false, isWritable: true }] })]);
  a = await act(A, core.proposeIxs(A.publicKey.toBase58(), iOther, otherMsg));
  d = decidePoolFee(CFG, await state(A));
  step('F4b', 'a live proposal of another pack that only calls a pool program and reads a fee setting is noted, and the page still offers the proposal',
    a.ok && d.action === 'propose' && d.lines.some((l) => l.ok && l.w.startsWith(`proposal #${iOther} (Active) names a pool program or reads a fee setting but cannot change one`)), a.why ?? d.lines.filter((l) => l.w.includes(`#${iOther}`)).map((l) => l.w).join(' | ').slice(0, 200));

  // ---- the page, in a headless browser, with a stand-in wallet per member ------------------------------
  page = spawn(process.execPath, [join(PACK, 'proposer', 'serve.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let pageOut = ''; page.stdout.on('data', (b) => { pageOut += b; });
  for (let i = 0; i < 40 && !pageOut.includes('http://127.0.0.1'); i++) await sleep(250);
  const head = await fetch(`http://127.0.0.1:${PAGE_PORT}/`);
  step('W0', 'the page\'s server answers, and forbids being framed by another page', head.status === 200 && head.headers.get('x-frame-options') === 'DENY');
  const evil = await fetch(`http://127.0.0.1:${PAGE_PORT}/rpc`, { method: 'POST', headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getSlot"}' });
  step('W0b', 'the relay refuses a call from another web page', evil.status === 403);
  const { chromium } = createRequire(join(FE_MODULES, '..', 'package.json'))('playwright');
  browser = await chromium.launch();
  const errors = [];
  async function open(member) {
    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    tab.on('pageerror', (e) => errors.push(e.message)); tab.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await tab.addInitScript(({ pub, secret }) => {
      const sk = Uint8Array.from(secret);
      window.solana = {
        publicKey: { toBase58: () => pub },
        connect: async () => ({ publicKey: { toBase58: () => pub } }),
        disconnect: async () => {},
        signTransaction: async (vtx) => { vtx.sign([{ publicKey: vtx.message.staticAccountKeys[0], secretKey: sk }]); return vtx; },
      };
    }, { pub: member.publicKey.toBase58(), secret: [...member.secretKey] });
    await tab.goto(`http://127.0.0.1:${PAGE_PORT}/`);
    await tab.waitForSelector('#lines li');
    return { ctx, tab };
  }
  const press = async (tab, words, done) => {
    await tab.click('#connect');
    await tab.waitForFunction((w) => document.getElementById('go')?.textContent.includes(w), words, { timeout: 30_000 });
    await tab.click('#go');
    await tab.waitForFunction((w) => document.getElementById('log').textContent.match(new RegExp(w)) || /STOP|FAILED|stopped/.test(document.getElementById('log').textContent), done, { timeout: 90_000 });
    return tab.textContent('#log');
  };

  // Member A proposes, on the page.
  let p = await open(A);
  step('W1', 'the page loads on the local chain and says so', (await p.tab.textContent('#net')).includes('LOCAL'));
  const what = await p.tab.textContent('#what');
  step('W1b', 'it says what the proposal does: three settings from 1% to 0.5%, then LPs 0.42%, venue 0.052%, island 0.028%',
    (await p.tab.textContent('#title')).includes('from 1% to 0.5%') && ['0.42%', '0.052%', '0.028%', SETTINGS.range0, SETTINGS.range1, SETTINGS.pool1].every((x) => what.includes(x)) && !what.includes(SETTINGS.pool0), what.slice(0, 160));
  const second = await p.ctx.newPage();
  await second.goto(`http://127.0.0.1:${PAGE_PORT}/`);
  await second.waitForFunction(() => /another tab/.test(document.getElementById('act').textContent), null, { timeout: 15_000 }).catch(() => {});
  step('W2', 'a second tab of the page stops itself: one tab at a time', /another tab/.test(await second.textContent('#act')));
  await second.close();
  const idx = await nextIndex();
  const aBefore = await bal(A.publicKey.toBase58());
  let log = await press(p.tab, 'Sign: create the fee proposal and approve it', `proposal #${idx} is created and you approved it`);
  const aSpent = aBefore - (await bal(A.publicKey.toBase58()));
  const vtInfo = await conn.getAccountInfo(core.txPda(idx)); const prInfo = await conn.getAccountInfo(core.proposalPda(idx));
  step('F5', 'member A creates and approves the fee proposal on the page', new RegExp(`proposal #${idx} is created`).test(log), `#${idx}, member A spent ${aSpent} lamports; ${log.slice(0, 120)}`);
  step('F5b', 'the stored proposal is byte for byte the folder\'s, and the folder sized its accounts right', core.isOurs(core.decodeVaultTransaction(vtInfo.data)) && vtInfo.data.length === CFG.squads.vaultTransactionBytes && prInfo.data.length === CFG.squads.proposalBytes,
    `${vtInfo.data.length} / ${CFG.squads.vaultTransactionBytes}, ${prInfo.data.length} / ${CFG.squads.proposalBytes}`);
  // The page's own transaction, read back: it asked for only the compute it used (plus the margin),
  // not the default 600,000, at the folder's price (mainnet 2026-12-16: five sends at the default dropped).
  const sentSig = /sent ([1-9A-HJ-NP-Za-km-z]{64,90})/.exec(log)?.[1]; // base58: the log's next line starts with a 0
  const sentTx = sentSig && (await conn.getTransaction(sentSig, { maxSupportedTransactionVersion: 1, commitment: 'confirmed' }));
  const asked = {};
  if (sentTx) {
    const m = sentTx.transaction.message; const keys = m.staticAccountKeys;
    for (const ix of m.compiledInstructions) {
      if (keys[ix.programIdIndex].toBase58() !== 'ComputeBudget111111111111111111111111111111') continue;
      const dd = Buffer.from(ix.data);
      if (dd[0] === 2) asked.limit = dd.readUInt32LE(1); else if (dd[0] === 3) asked.price = Number(dd.readBigUInt64LE(1));
    }
    asked.used = sentTx.meta.computeUnitsConsumed;
  }
  step('F5c', 'the page\'s proposal transaction asked for only the compute it needed, at the folder\'s price', !!sentTx && asked.price === CFG.cuPrice
    && asked.used > 0 && asked.limit >= asked.used && asked.limit < 200_000,
    `asked ${asked.limit} units, used ${asked.used}, at ${asked.price} micro-lamports a unit`);
  await p.ctx.close();
  d = decidePoolFee(CFG, await state(A));
  step('F6', 'member A, having approved, has nothing more to sign', d.action === null && /has your approval/.test(d.lines.at(-1).w));

  // ---- the notice -------------------------------------------------------------------------------------
  let rec = null;
  let ends = 0;
  if (WAIVE) {
    d = decidePoolFee(CFG, await state(B));
    step('NW', 'the owner waived the notice: member B is offered the approval at once, with no notice recorded, and the page names the owner\'s words',
      d.action === 'approve' && d.index === idx && !noticeRec() && d.lines.some((l) => l.ok && l.w.includes(`("${WAIVE}"): only the`)) && CFG.notice.waived?.words === WAIVE, d.lines.at(-2)?.w);
  } else {
    d = decidePoolFee(CFG, await state(B));
    step('N0', 'before the notice is recorded, member B is offered no approval', d.action === null && /has not been recorded/.test(d.lines.at(-1).w), d.lines.at(-1).w);
    rec = packStep('5-record-notice.mjs');
    step('N1', 'before the notice line merges, 5-record-notice.mjs says it is not public and records nothing', rec.code === 1 && /not public/.test(rec.out) && !noticeRec(), rec.result);
    const merged = ghCommit(isoS(Date.now()), base.replace('## [Unreleased]\n', `## [Unreleased]\n\n### rehearsal\n\n${CFG.notice.line}\n`));
    rec = packStep('5-record-notice.mjs');
    const mergedAt = Date.parse(merged.date) / 1000;
    step('N2', '5-record-notice.mjs then records the notice as public from its merge', rec.code === 0 && noticeRec()?.continuousSince === merged.date && noticeRec()?.firstCommit === merged.sha, rec.result);
    ends = Math.max(mergedAt + NOTICE_SECONDS, Date.parse(NOT_BEFORE) / 1000);
    d = decidePoolFee(CFG, await state(B));
    const clockNow = await core.clock(conn);
    step('N3', 'member B\'s approval waits until its lock would end no sooner than the notice\'s end', (clockNow >= ends - LOCK) || (d.action === null && /waits for your approval from/.test(d.lines.at(-1).w)), `${d.lines.at(-1).w}; the notice ends ${new Date(ends * 1000).toISOString()}`);
    while ((await core.clock(conn)) < ends - LOCK) await sleep(1000);
  }

  // Member B approves, on the page: the lock starts.
  p = await open(B);
  log = await press(p.tab, `Approve proposal #${idx}`, `you approved proposal #${idx}`);
  step('F7', 'member B approves on the page, once the notice lets it', new RegExp(`you approved proposal #${idx}`).test(log), log.slice(0, 120));
  await p.tab.waitForFunction(() => /time lock holds it until/.test(document.getElementById('lines').textContent), null, { timeout: 30_000 }).catch(() => {});
  step('F8', 'the page then says the time lock holds it, and offers no execute', /time lock holds it until/.test(await p.tab.textContent('#lines')) && !(await p.tab.$('#go')));
  await p.ctx.close();
  const early = await core.simulate(conn, A.publicKey.toBase58(), [core.executeIx(A.publicKey.toBase58(), idx)]);
  step('F9', 'an execute sent around the page before the lock ends is refused by Squads itself', !early.ok && early.logs.some((l) => /TimeLockNotReleased/.test(l)));
  const pr = core.decodeProposal((await conn.getAccountInfo(core.proposalPda(idx))).data);
  if (!WAIVE) step('F9b', 'the chain\'s lock ends no sooner than the notice', pr.timestamp + LOCK >= ends, `lock ends ${new Date((pr.timestamp + LOCK) * 1000).toISOString()}, notice ${new Date(ends * 1000).toISOString()}`);
  while ((await core.clock(conn)) < pr.timestamp + LOCK + 1) await sleep(1000);
  rec = WAIVE ? null : packStep('5-record-notice.mjs');
  d = decidePoolFee(CFG, await state(A));
  step('F10', WAIVE ? 'after the lock alone (the notice waived), the page offers the execute' : 'after the lock and the notice, the page offers the execute', (WAIVE || rec.code === 0) && d.action === 'execute' && d.index === idx, d.lines.at(-1).w);

  // The execute, on the page.
  const vaultBefore = await bal(CFG.addr.vault);
  p = await open(A);
  log = await press(p.tab, `EXECUTE proposal #${idx}`, `proposal #${idx} is EXECUTED`);
  step('F11', 'the page checks the execute\'s effect with the network, then executes the proposal', new RegExp(`proposal #${idx} is EXECUTED`).test(log) && /and nothing else/.test(log), log.slice(0, 200));
  await p.tab.click('#again').catch(() => {});
  await p.tab.waitForFunction(() => /ALREADY DONE/.test(document.getElementById('act').textContent), null, { timeout: 30_000 }).catch(() => {});
  step('F12', 'the page then says ALREADY DONE and offers nothing', /ALREADY DONE: every fee setting of this proposal charges the new fee/.test(await p.tab.textContent('#act')));
  await p.ctx.close();
  step('W3', 'no error in the page\'s console', errors.length === 0, errors.join(' | ').slice(0, 200));
  step('F13', 'the vault paid nothing', (await bal(CFG.addr.vault)) === vaultBefore, `${vaultBefore - (await bal(CFG.addr.vault))} lamports`);

  // ---- after ----------------------------------------------------------------------------------------------
  const r = packStep('8-verify-pool-fee.mjs');
  step('V1', '8-verify-pool-fee: the three settings at 0.5% with their split and owners, the launch tier unchanged', r.code === 0, r.result);
  const after = (await conn.getMultipleAccountsInfo(keys)).map((x) => Buffer.from(x.data));
  const moved = (i) => [...after[i].keys()].filter((k) => after[i][k] !== before[i][k]);
  const only = (i, from, to) => moved(i).length > 0 && moved(i).every((k) => k >= from && k < to);
  step('V2', 'each changed setting differs only in its fee bytes, now 5,000; the launch tier is byte for byte as before',
    only(0, 47, 51) && only(1, 47, 51) && only(3, 12, 20) && after[0].readUInt32LE(47) === 5000 && after[1].readUInt32LE(47) === 5000 && after[3].readBigUInt64LE(12) === 5000n && after[2].equals(before[2]),
    `moved: range0 ${moved(0)}, range1 ${moved(1)}, pool0 ${moved(2)}, pool1 ${moved(3)}`);
  d = decidePoolFee(CFG, await state(B));
  step('V3', 'the decision now says done, for either member', d.action === 'done');

  const about = `Rehearsed ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC on a local chain: both pool programs byte for byte as they run on mainnet (range sha256 ${sha(readFileSync(rangeSo))}, standard pools ${sha(readFileSync(poolSo))}), each at its own address with the vault as its upgrade authority; their four fee settings copied byte for byte from mainnet; the real Squads program; and a copy of the vault's multisig with its two members swapped for local keys and a time lock of ${LOCK} seconds standing in for 48 hours. ${WAIVE ? `The owner's waiver of the seven days' notice was staged into the folder ("${WAIVE}"), and no notice was recorded.` : `A stand-in for GitHub served mvp-launch's history, and the notice line merged into it partway through; ${NOTICE_SECONDS} seconds stood in for seven days.`} This folder's page, in a headless browser with a stand-in wallet holding each member's local key, proposed (member A), ${WAIVE ? 'offered member B\'s approval at once,' : 'held member B\'s approval until the lock would end no sooner than the notice,'} approved (member B) and, after the lock, checked the execute's effect with the network and executed it. Member A's proposal cost it ${(Number(aSpent) / 1e9).toFixed(6)} SOL at that chain's rent.

| | What was tried | |
|---|---|---|
${results.map((x) => `| ${x.id} | ${x.what} | ${x.pass ? 'passed' : 'FAILED'} |`).join('\n')}

What it could not cover: mainnet itself (its fees, its load, its rate limits), GitHub itself, your wallet app on the page (the rehearsal signed with key files), and the 48 hours and the seven days themselves.`;
  const out = { at: new Date().toISOString(), purpose: 'pool-fee', changes: CFG.changes, range: { sha256: CFG.binary.sha256, bytes: CFG.binary.bytes }, pool: { sha256: CFG.pool.binary.sha256, bytes: CFG.pool.binary.bytes }, timeLock: LOCK, noticeSeconds: NOTICE_SECONDS, noticeWaived: !!WAIVE, about, results };
  writeFileSync(join(R, 'rehearsal-results.json'), JSON.stringify(out, null, 1));
  const failed = results.filter((x) => !x.pass);
  console.log(`\nrehearsal: ${results.length} steps, ${failed.length} failed${failed.length ? ': ' + failed.map((x) => x.id).join(', ') : ''}`);
  console.log(`results: ${join(R, 'rehearsal-results.json')}`);
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.log(`STOPPED: ${e.stack ?? e}`);
  process.exitCode = 2;
} finally {
  await browser?.close().catch(() => {});
  page?.kill();
  fake?.kill();
  node('validator.mjs', ['--stop']);
  keepAlive.kill();
}
