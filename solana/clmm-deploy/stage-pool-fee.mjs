#!/usr/bin/env node
// Makes the owner's folder for ONE vault proposal that sets the swap fee of our Solana pools: the
// range program's two fee tiers and the standard-pool program's public fee setting, each from 1% to
// 0.5% of each swap (the owner, 2026-12-15: "we need to be charging 0.5% swap fee for swaps that go
// through our pools on solana"). Nothing else about any fee setting changes.
//
// The folder holds the page (bundled), 5-record-notice.mjs, 8-verify-pool-fee.mjs, the library,
// both deployed program files (kept so the page can compare), START-HERE.md, config.json with every
// pinned value, and SHA256SUMS. Every address comes from frontend/scripts/addresses.json, every rate
// and owner from the chain, read now; nothing is typed from memory. It builds the folder beside its
// place and moves it in at the end, and never replaces a folder it did not make or one in use.
//
//   --kind mainnet   --range-binary <so> --pool-binary <so> --rehearsal <rehearsal-results.json> [--out <dir>]
//   --kind rehearsal --range-binary <so> --pool-binary <so> --out <dir> --rpc <local rpc> --notice-repo <url>
//                    --notice-days <d> --notice-since <ISO> --notice-not-before <ISO> [--port <n>]
//   either kind: [--waive-notice "<the owner's words>"]: the owner waived the seven days' notice for
//                this change; the folder records the words and the time, and the 48-hour lock alone
//                holds the execute. A mainnet folder with a waiver needs a rehearsal run with one.
//   env TF_FRONTEND_MODULES: the frontend's node_modules (rolldown), when the checkout has none.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const fail = (m) => { console.error(`STOPPED: ${m}`); process.exit(2); };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const disc = (s) => createHash('sha256').update(s).digest().subarray(0, 8).toString('hex');
const KIND = opt('--kind');
if (!['mainnet', 'rehearsal'].includes(KIND)) fail('--kind mainnet | rehearsal');
const STAGED_BY = 'solana/clmm-deploy/stage-pool-fee.mjs';
const RELEASE = 'C:/Users/jimbo/solana-launch-release-2026-09-26';
const packages = `${RELEASE}/rehearsal/package.json`;
const pkgReq = createRequire(packages);
const web3Version = pkgReq('@solana/web3.js/package.json').version;
const web3Sha256 = sha(readFileSync(pkgReq.resolve('@solana/web3.js')));
const web3 = pkgReq('@solana/web3.js');
const FE_MODULES = [process.env.TF_FRONTEND_MODULES, join(REPO, 'frontend', 'node_modules'), 'C:/tf-deps/frontend/node_modules'].find((d) => d && existsSync(join(d, 'rolldown')));
if (!FE_MODULES) fail('no frontend node_modules with rolldown: set TF_FRONTEND_MODULES');

// ---- the change, and its notice --------------------------------------------------------------
const FROM = 10_000;
const TO = 5_000;
const CHANGES = [
  { program: 'range', index: 0, param: 0, from: FROM, to: TO },
  { program: 'range', index: 1, param: 0, from: FROM, to: TO },
  { program: 'pool', index: 1, param: 0, from: FROM, to: TO },
];
// The notice merged as PR #1487. This line must match CHANGELOG.md on mvp-launch byte for byte.
const NOTICE_LINE = '- Notice: no sooner than 2026-12-23 16:00 UTC, a swap through one of our Solana pools, range pools included, pays 0.5% of the trade instead of 1%, once the team\'s vault executes the change. Of each fee, 84% stays with the liquidity providers (0.42% of the trade), 10.4% goes to memetics.finance (0.052%) and 5.6% to Jungle Bay Island (0.028%).';
const NOTICE_NOT_BEFORE = '2026-12-23T16:00:00Z';
// Before the notice's pull request was opened (2026-12-16T02:1x): the line counts only from a merge after this.
const NOTICE_SINCE = '2026-12-16T02:00:00Z';
if (!NOTICE_LINE.includes(`no sooner than ${NOTICE_NOT_BEFORE.slice(0, 10)} ${NOTICE_NOT_BEFORE.slice(11, 16)} UTC`)) fail('the notice line does not name NOTICE_NOT_BEFORE');
if (KIND === 'mainnet') {
  // The line as merged: on mvp-launch, or (before the merge) on the notice's branch.
  const refs = ['origin/mvp-launch', 'origin/feat/pool-fee-half-notice-2026-12-16'];
  const found = refs.filter((r) => { try { return execFileSync('git', ['-C', REPO, 'show', `${r}:CHANGELOG.md`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r/g, '').split('\n').includes(NOTICE_LINE); } catch { return false; } });
  if (!found.length) fail(`the notice line is in CHANGELOG.md on none of ${refs.join(', ')}: fetch first, or the line differs`);
}

// ---- addresses: the registry ------------------------------------------------------------------
const reg = JSON.parse(readFileSync(join(REPO, 'frontend/scripts/addresses.json'), 'utf-8')).solana;
const row = (id) => { const r = reg.find((x) => x.id === id); if (!r?.address) fail(`addresses.json has no row ${id}`); return r.address; };
const squads = /SQUADS_V4_PROGRAM_ID = '(\w+)'/.exec(readFileSync(join(REPO, 'frontend/src/lib/launcher/solana/squads.ts'), 'utf-8'))[1];
const RANGE = row('range-clmm-program');
const POOL = row('cp-swap-program-restart');
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const pda = (seeds, prog) => web3.PublicKey.findProgramAddressSync(seeds, new web3.PublicKey(prog))[0].toBase58();
const u16be = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const cfgAt = (prog, i) => pda([Buffer.from('amm_config'), u16be(i)], prog);
for (const [prog, i, id] of [[RANGE, 0, 'range-clmm-amm-config-0'], [RANGE, 1, 'range-clmm-amm-config-1'], [POOL, 0, 'cp-swap-amm-config-restart'], [POOL, 1, 'cp-swap-amm-config-public-restart']]) {
  if (cfgAt(prog, i) !== row(id)) fail(`${id} in addresses.json is not the fee setting ${i} of ${prog}`);
}

// ---- the chain --------------------------------------------------------------------------------
const RPCS = { mainnet: 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com', testnet: 'https://api.testnet.solana.com' };
const CHECK_RPC = 'https://solana-rpc.publicnode.com';
async function rpc(url, method, params = []) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((x) => x.json()).catch((e) => ({ error: e.message }));
    if (r.result !== undefined) return r.result;
    if (i === 4) fail(`${method} on ${url}: ${JSON.stringify(r.error)}`);
    await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
  }
}
const chainRpc = KIND === 'rehearsal' ? opt('--rpc') : RPCS.mainnet;
if (!chainRpc) fail('--rpc <local rpc> for a rehearsal');
const genesis = {};
for (const [k, u] of Object.entries(RPCS)) genesis[k] = await rpc(u, 'getGenesisHash');
const multisig = row('squads-multisig');
const vault = row('squads-vault');
const workshop = row('island-workshop-wallet');
const acct = async (k) => { const r = await rpc(chainRpc, 'getAccountInfo', [k, { encoding: 'base64', commitment: 'confirmed' }]); return r.value && { owner: r.value.owner, data: Buffer.from(r.value.data[0], 'base64') }; };
const msA = await acct(multisig);
if (!msA || msA.owner !== squads) fail('the multisig is not a Squads account on this chain');
const ms = msA.data;
const o = 94 + (ms[94] ? 33 : 1) + 1;
const members = [];
for (let i = 0, n = ms.readUInt32LE(o); i < n; i++) members.push(new web3.PublicKey(ms.subarray(o + 4 + 33 * i, o + 36 + 33 * i)).toBase58());
const timeLock = ms.readUInt32LE(74);
const msNextIndex = Number(ms.readBigUInt64LE(78)) + 1;
if (KIND === 'mainnet' && timeLock !== 172_800) fail(`mainnet's time lock reads ${timeLock}, not 172,800`);
if (members.length !== 2) fail(`the multisig has ${members.length} members, not 2`);

/** A deployed program, byte for byte the file given, its upgrade authority the vault. */
async function deployed(id, file, words) {
  if (!file || !existsSync(file)) fail(`--${words}-binary <the ${words} program's deployed .so>`);
  const b = readFileSync(file);
  const p = await acct(id);
  if (!p || p.owner !== LOADER || p.data.length !== 36) fail(`${id} is not deployed on this chain`);
  const d = (await acct(new web3.PublicKey(p.data.subarray(4, 36)).toBase58())).data;
  if (d[12] !== 1 || new web3.PublicKey(d.subarray(13, 45)).toBase58() !== vault) fail(`the ${words} program's upgrade authority is not the vault`);
  if (sha(d.subarray(45, 45 + b.length)) !== sha(b) || !d.subarray(45 + b.length).every((x) => x === 0)) fail(`the ${words} program on this chain is not byte for byte ${file}`);
  return { bytes: b.length, sha256: sha(b), slot: Number(d.readBigUInt64LE(4)), src: file };
}
const rangeBin = await deployed(RANGE, opt('--range-binary'), 'range');
const poolBin = await deployed(POOL, opt('--pool-binary'), 'pool');
rangeBin.file = `deployed-builds/raydium_clmm.${rangeBin.sha256.slice(0, 8)}.so`;
poolBin.file = `deployed-builds/cp_swap.${poolBin.sha256.slice(0, 8)}.so`;

const D = Object.fromEntries([
  ...['create_amm_config', 'update_amm_config', 'vault_transaction_create', 'proposal_create', 'proposal_approve', 'vault_transaction_execute'].map((n) => [n, disc(`global:${n}`)]),
  ...['AmmConfig', 'Multisig', 'Proposal', 'VaultTransaction', 'ConfigTransaction', 'Batch'].map((n) => [n, disc(`account:${n}`)]),
]);
// Each fee setting pinned exactly as it reads now; each one the proposal changes must read the old fee.
async function rangeTier(i) {
  const a = await acct(cfgAt(RANGE, i));
  const b = a?.data;
  if (!a || a.owner !== RANGE || b.length !== 117 || b.subarray(0, 8).toString('hex') !== D.AmmConfig) fail(`range fee tier ${i} does not read as one`);
  const t = { index: b.readUInt16LE(9), tickSpacing: b.readUInt16LE(51), tradeFeeRate: b.readUInt32LE(47), protocolFeeRate: b.readUInt32LE(43), fundFeeRate: b.readUInt32LE(53) };
  const owner = new web3.PublicKey(b.subarray(11, 43)).toBase58(); const fundOwner = new web3.PublicKey(b.subarray(61, 93)).toBase58();
  if (t.index !== i || owner !== vault || fundOwner !== workshop || t.protocolFeeRate !== 104_000 || t.fundFeeRate !== 56_000) fail(`range fee tier ${i} is not the island split owned by the vault: ${JSON.stringify({ ...t, owner, fundOwner })}`);
  return t;
}
async function poolTier(i) {
  const a = await acct(cfgAt(POOL, i));
  const b = a?.data;
  if (!a || a.owner !== POOL || b.length !== 236 || b.subarray(0, 8).toString('hex') !== D.AmmConfig) fail(`standard-pool fee setting ${i} does not read as one`);
  const n = (x) => Number(b.readBigUInt64LE(x));
  const t = { index: b.readUInt16LE(10), disableCreatePool: b[9], tradeFeeRate: n(12), protocolFeeRate: n(20), fundFeeRate: n(28), createPoolFee: n(36), creatorFeeRate: n(108), swapGuard: n(116), keeper: new web3.PublicKey(b.subarray(124, 156)).toBase58() };
  const protocolOwner = new web3.PublicKey(b.subarray(44, 76)).toBase58(); const fundOwner = new web3.PublicKey(b.subarray(76, 108)).toBase58();
  if (t.index !== i || protocolOwner !== vault || fundOwner !== workshop || !b.subarray(156).every((x) => x === 0)) fail(`standard-pool fee setting ${i} is not owned by the vault and the Workshop: ${JSON.stringify({ ...t, protocolOwner, fundOwner })}`);
  if (Object.values(t).some((v) => typeof v === 'number' && !Number.isSafeInteger(v))) fail(`standard-pool fee setting ${i} holds a number this folder cannot pin`);
  return t;
}
const TIERS = [await rangeTier(0), await rangeTier(1)];
const POOL_TIERS = [await poolTier(0), await poolTier(1)];
for (const c of CHANGES) {
  const t = (c.program === 'pool' ? POOL_TIERS : TIERS).find((x) => x.index === c.index);
  if (t.tradeFeeRate !== c.from) fail(`${c.program} fee setting ${c.index} charges ${t.tradeFeeRate} per million, not ${c.from}: the change does not start from the chain`);
  if (c.program === 'pool' && (t.protocolFeeRate !== 104_000 || t.fundFeeRate !== 56_000 || t.creatorFeeRate !== 0)) fail('standard-pool fee setting 1 is not the island split with no creator fee');
}

// ---- the owner's waiver of the notice, if any ----------------------------------------------------
const WAIVE = opt('--waive-notice');
if (argv.includes('--waive-notice') && (typeof WAIVE !== 'string' || WAIVE.trim().length < 10 || WAIVE.startsWith('--'))) fail('--waive-notice "<the owner\'s words, as said>"');
const WAIVED = WAIVE ? { by: 'owner', at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), words: WAIVE.trim() } : null;

// ---- the rehearsal this folder rests on ---------------------------------------------------------
const reh = opt('--rehearsal') ? JSON.parse(readFileSync(opt('--rehearsal'), 'utf-8')) : null;
if (KIND === 'mainnet') {
  if (!reh || reh.purpose !== 'pool-fee' || !reh.results?.length || reh.results.some((x) => !x.pass)) fail('--rehearsal <rehearsal-results.json> of a pool-fee rehearsal where every step passed');
  if (reh.range?.sha256 !== rangeBin.sha256 || reh.pool?.sha256 !== poolBin.sha256 || JSON.stringify(reh.changes) !== JSON.stringify(CHANGES)) fail('the rehearsal ran other builds or another change than this folder\'s');
  if (!!reh.noticeWaived !== !!WAIVED) fail(WAIVED ? 'a folder with the notice waived needs a rehearsal run with it waived (CLMM_WAIVE_NOTICE)' : 'the rehearsal ran with the notice waived; this folder keeps it');
}

// ---- where -------------------------------------------------------------------------------------
const OUT = resolve(opt('--out') ?? join(RELEASE, 'pools-fee-half-2026-12'));
if (KIND === 'rehearsal' && !opt('--out')) fail('--out <dir> for a rehearsal');
if (existsSync(OUT)) {
  const prev = existsSync(join(OUT, 'config.json')) ? JSON.parse(readFileSync(join(OUT, 'config.json'), 'utf-8')) : null;
  if (prev?.stagedBy !== STAGED_BY) fail(`${OUT} exists and was not made by this script: it is never replaced. Choose another --out`);
  if (existsSync(join(OUT, 'owner-run')) && readdirSync(join(OUT, 'owner-run')).length > 0) fail(`${OUT} is in use (its owner-run folder holds files): a folder in use is never restaged over. Choose another --out`);
}
const TMP = join(dirname(OUT), `.${basename(OUT)}.staging-${process.pid}`);
rmSync(TMP, { recursive: true, force: true });
mkdirSync(join(TMP, 'owner-run'), { recursive: true });

const local = KIND === 'rehearsal' ? chainRpc : null;
const repoNotice = opt('--notice-repo');
if (KIND === 'rehearsal' && (!repoNotice || !opt('--notice-days') || !opt('--notice-since') || !opt('--notice-not-before'))) fail('a rehearsal needs --notice-repo, --notice-days, --notice-since and --notice-not-before');
const cfg = {
  stagedBy: STAGED_BY, kind: KIND, purpose: 'pool-fee', changes: CHANGES, stagedAt: new Date().toISOString(),
  repoCommit: execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim(),
  programId: RANGE, binary: { file: rangeBin.file, bytes: rangeBin.bytes, sha256: rangeBin.sha256 },
  pool: { programId: POOL, binary: { file: poolBin.file, bytes: poolBin.bytes, sha256: poolBin.sha256 }, tiers: POOL_TIERS },
  addr: { vault, multisig, squads, loader: LOADER, memberA: members[0], memberB: members[1], workshop },
  packages, web3Version, web3Sha256,
  rpc: { mainnet: RPCS.mainnet, devnet: RPCS.devnet, local, check: KIND === 'rehearsal' ? local : CHECK_RPC },
  genesis,
  tiers: TIERS, timeLock,
  notice: {
    line: NOTICE_LINE, rule: 'days-and-date', files: ['CHANGELOG.md', 'docs/CHANGELOG_EARLIER.md'],
    days: KIND === 'rehearsal' ? Number(opt('--notice-days')) : 7,
    notBefore: KIND === 'rehearsal' ? opt('--notice-not-before') : NOTICE_NOT_BEFORE,
    since: KIND === 'rehearsal' ? opt('--notice-since') : NOTICE_SINCE,
    ...(WAIVED ? { waived: WAIVED } : {}),
    repo: KIND === 'rehearsal'
      ? { api: `${repoNotice}/api`, raw: `${repoNotice}/raw`, branch: 'mvp-launch' }
      : { api: 'https://api.github.com/repos/fomotsar-commits/tegridy-farms', raw: 'https://raw.githubusercontent.com/fomotsar-commits/tegridy-farms', branch: 'mvp-launch' },
  },
  page: { port: Number(opt('--port') ?? 5492) },
  // Micro-lamports a unit of compute. Every proposal of this vault that landed paid ~50,000-70,000;
  // at ~70,000 units this is ~0.000007 SOL a transaction.
  cuPrice: 100_000,
  disc: D,
  squads: { multisigDisc: D.Multisig, proposalBytes: 8 + 32 + 8 + 9 + 1 + 3 * (4 + 32 * members.length) },
};
// The proposal's message size, from the very module the page uses; and the page's own decision,
// read against this chain now, must offer nothing but a fresh proposal or one of its own.
const { makeCore } = await import(new URL('./scripts/lib/tiers.mjs', import.meta.url));
const core = makeCore({ web3, cfg });
const m = core.EXPECTED.message;
cfg.squads.vaultTransactionBytes = 8 + 32 + 32 + 8 + 1 + 1 + 1 + 4 + (3 + 4 + 32 * m.accountKeys.length + 4 + m.instructions.reduce((s, ix) => s + 1 + 4 + ix.accountIndexes.length + 4 + ix.data.length / 2, 0) + 4);
const isKey = (k) => { try { return new web3.PublicKey(k).toBase58() === k; } catch { return false; } };
if (!Object.values(cfg.genesis).every(isKey) || !members.every(isKey) || !Number.isSafeInteger(cfg.timeLock) || cfg.timeLock < 0) {
  rmSync(TMP, { recursive: true, force: true }); fail('a chain answered in a shape this folder does not take: nothing was written');
}
writeFileSync(join(TMP, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');

// ---- the files ----------------------------------------------------------------------------------
mkdirSync(join(TMP, 'scripts'), { recursive: true });
cpSync(join(HERE, 'scripts', 'lib'), join(TMP, 'scripts', 'lib'), { recursive: true });
for (const f of ['5-record-notice.mjs', '8-verify-pool-fee.mjs']) copyFileSync(join(HERE, 'scripts', f), join(TMP, 'scripts', f));
mkdirSync(join(TMP, 'proposer'), { recursive: true });
for (const f of ['serve.mjs', 'index.html', 'style.css']) copyFileSync(join(HERE, 'proposer', f), join(TMP, 'proposer', f));
const { rolldown } = await import(new URL(`file:///${join(FE_MODULES, 'rolldown', 'dist', 'index.mjs').replace(/\\/g, '/')}`));
const bundle = await rolldown({
  input: join(HERE, 'proposer', 'app.js'), platform: 'browser', cwd: HERE, logLevel: 'warn',
  resolve: { modules: [join(dirname(packages), 'node_modules'), FE_MODULES], mainFields: ['browser', 'module', 'main'], conditionNames: ['browser', 'import', 'module', 'default'] },
  transform: { define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' } },
});
await bundle.write({ file: join(TMP, 'proposer', 'app.bundle.js'), format: 'esm', minify: false, sourcemap: false });
await bundle.close();
mkdirSync(join(TMP, 'deployed-builds'), { recursive: true });
copyFileSync(rangeBin.src, join(TMP, rangeBin.file));
copyFileSync(poolBin.src, join(TMP, poolBin.file));

// ---- the paper ------------------------------------------------------------------------------------
const win = (p) => p.replace(/\//g, '\\');
const pct = (r) => `${(r / 10000).toLocaleString('en-US', { maximumFractionDigits: 4 })}%`;
const mrent = async (n) => BigInt(await rpc(RPCS.mainnet, 'getMinimumBalanceForRentExemption', [n]));
const [vtRent, prRent] = await Promise.all([cfg.squads.vaultTransactionBytes, cfg.squads.proposalBytes].map(mrent));
const want = (c) => (c.program === 'pool' ? POOL_TIERS : TIERS).find((x) => x.index === c.index);
const words = (c) => (c.program === 'pool' ? `Standard pools, fee setting ${c.index} (every standard pool opened from the site)` : `Range pools, fee tier ${c.index}${c.index === 0 ? ' (every range pool the site shows)' : ' (none the site shows)'}`);
const share = (fee, rate) => pct((fee * rate) / 1e6);
const table = CHANGES.map((c) => { const w = want(c); return `| ${words(c)} | \`${core.settingOf(c).toBase58()}\` | ${pct(c.from)} | ${pct(c.to)} | ${share(c.to, 1e6 - w.protocolFeeRate - w.fundFeeRate)} | ${share(c.to, w.protocolFeeRate)} | ${share(c.to, w.fundFeeRate)} |`; }).join('\n');
const fill = {
  STAGED: cfg.stagedAt.replace(/\.\d+Z$/, 'Z'), COMMIT: cfg.repoCommit.slice(0, 12), PACK: win(OUT),
  FOR: { mainnet: 'MAINNET', rehearsal: 'a LOCAL REHEARSAL chain only' }[KIND],
  VAULT: vault, WORKSHOP: workshop, MEMBER_A: members[0], MEMBER_B: members[1], MULTISIG: multisig,
  RANGE_PROGRAM: RANGE, POOL_PROGRAM: POOL, RANGE_SHA: rangeBin.sha256, POOL_SHA: poolBin.sha256, RANGE_BYTES: rangeBin.bytes.toLocaleString('en-US'), POOL_BYTES: poolBin.bytes.toLocaleString('en-US'),
  RANGE_FILE_WIN: win(rangeBin.file), POOL_FILE_WIN: win(poolBin.file), RANGE_SLOT: rangeBin.slot.toLocaleString('en-US'), POOL_SLOT: poolBin.slot.toLocaleString('en-US'),
  LAUNCH_TIER: core.poolConfig(0).toBase58(), TABLE: table, NEXT_INDEX: String(msNextIndex), PORT: String(cfg.page.port),
  MEMBER_A_SOL: (Number(vtRent + prRent + 10_000n) / 1e9).toFixed(4), NOTICE_LINE, NOTICE_WHEN: `${cfg.notice.notBefore.replace('T', ' ').replace(':00Z', ' UTC')}`,
  APPROVE_FROM: new Date(Date.parse(cfg.notice.notBefore) - timeLock * 1000).toISOString().replace('.000Z', 'Z').replace('T', ' ').replace(/:00Z$/, ' UTC'),
  REHEARSAL: reh ? reh.about : 'Not yet run for this folder.',
  WAIVED_AT: WAIVED ? WAIVED.at.replace('T', ' ').replace('Z', ' UTC') : '', WAIVED_WORDS: WAIVED ? WAIVED.words : '',
};
// The paper's <!--NOTICE--> parts are for a folder that keeps the notice, its <!--WAIVED--> parts for
// one whose notice the owner waived: the other kind is dropped.
const keep = WAIVED ? 'WAIVED' : 'NOTICE';
const drop = WAIVED ? 'NOTICE' : 'WAIVED';
const paper = readFileSync(join(HERE, 'START-HERE-POOL-FEE.md'), 'utf-8')
  .replace(new RegExp(`<!--${drop}-->[\\s\\S]*?<!--/${drop}-->\\n?`, 'g'), '')
  .replace(new RegExp(`<!--/?${keep}-->\\n?`, 'g'), '')
  .replace(/\{\{(\w+)\}\}/g, (mm, k) => (k in fill ? fill[k] : mm));
if (/<!--\/?(NOTICE|WAIVED)-->/.test(paper)) fail('the paper has a NOTICE or WAIVED part left open');
const left = [...new Set(paper.match(/\{\{\w+\}\}/g) ?? [])];
if (left.length) { rmSync(TMP, { recursive: true, force: true }); fail(`the paper has blanks this staging cannot fill: ${left.join(' ')}`); }
writeFileSync(join(TMP, 'START-HERE.md'), paper);

const all = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== 'owner-run') walk(p); } else all.push(p); } };
walk(TMP);
writeFileSync(join(TMP, 'SHA256SUMS'), all.filter((p) => !p.endsWith('SHA256SUMS')).sort().map((p) => `${sha(readFileSync(p))}  ${relative(TMP, p).replace(/\\/g, '/')}`).join('\n') + '\n');
if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
renameSync(TMP, OUT);
console.log(`staged a ${KIND} pool-fee folder at ${OUT}`);
console.log(`  range ${RANGE} (${rangeBin.sha256.slice(0, 8)}), standard pools ${POOL} (${poolBin.sha256.slice(0, 8)})`);
console.log(`  ${CHANGES.map((c) => `${c.program} ${c.index}: ${c.from} -> ${c.to}`).join(', ')}`);
console.log(`  members ${members.join(', ')}, time lock ${timeLock} s, next proposal #${msNextIndex}, page port ${cfg.page.port}`);
