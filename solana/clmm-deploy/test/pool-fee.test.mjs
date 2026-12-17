// The pool-fee page's proposal and decision, without a chain: feeIxs() and the standard-pool decode
// from scripts/lib/tiers.mjs, decidePoolFee(), feeEffectProblem() and the 'days-and-date' notice
// rule. The rehearsal (rehearsal/rehearse-pool-fee.mjs) runs the folder end to end.
//   node --test "solana/clmm-deploy/test/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { makeCore, noticeEnds, noticeStart, noticeState, cuLimitFor, MAX_CU } from '../scripts/lib/tiers.mjs';
import { decidePoolFee, feeEffectProblem, changeStates, noticeWaiver } from '../scripts/lib/tierFee.mjs';

const web3 = createRequire('C:/Users/jimbo/solana-launch-release-2026-09-26/rehearsal/package.json')('@solana/web3.js');
const disc = (s) => createHash('sha256').update(s).digest().subarray(0, 8).toString('hex');
const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
const WORKSHOP = 'G2EHPseTXetHbBvvRDs27XQyXfQikXXyxP9uMbsKrbu';
const MULTISIG = 'EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK';
const A = '5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz';
const B = '6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY';
const RANGE = '7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso';
const POOL = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
const KEEPER = '9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz';
const LOCK = 172_800;
const T = (iso) => Date.parse(iso) / 1000;
const iso = (s) => new Date(s * 1000).toISOString().replace('.000', '');
const LINE = '- Notice: no sooner than 2026-12-23 16:00 UTC, a swap through one of our Solana pools, range pools included, pays 0.5% of the trade instead of 1%.';
const TIERS = [
  { index: 0, tickSpacing: 120, tradeFeeRate: 10_000, protocolFeeRate: 104_000, fundFeeRate: 56_000 },
  { index: 1, tickSpacing: 60, tradeFeeRate: 10_000, protocolFeeRate: 104_000, fundFeeRate: 56_000 },
];
const POOL_TIERS = [
  { index: 0, disableCreatePool: 0, tradeFeeRate: 2_500, protocolFeeRate: 130_000, fundFeeRate: 70_000, createPoolFee: 0, creatorFeeRate: 5_000, swapGuard: 1, keeper: KEEPER },
  { index: 1, disableCreatePool: 0, tradeFeeRate: 10_000, protocolFeeRate: 104_000, fundFeeRate: 56_000, createPoolFee: 150_000_000, creatorFeeRate: 0, swapGuard: 1, keeper: KEEPER },
];
const CHANGES = [
  { program: 'range', index: 0, param: 0, from: 10_000, to: 5_000 },
  { program: 'range', index: 1, param: 0, from: 10_000, to: 5_000 },
  { program: 'pool', index: 1, param: 0, from: 10_000, to: 5_000 },
];
const D = Object.fromEntries([
  ...['update_amm_config', 'vault_transaction_create', 'proposal_create', 'proposal_approve', 'vault_transaction_execute'].map((n) => [n, disc(`global:${n}`)]),
  ...['AmmConfig', 'Multisig', 'Proposal', 'VaultTransaction', 'ConfigTransaction', 'Batch'].map((n) => [n, disc(`account:${n}`)]),
]);
const cfg = {
  purpose: 'pool-fee', changes: CHANGES, timeLock: LOCK, stagedAt: '2026-12-17T00:00:00Z', programId: RANGE, binary: { bytes: 1, sha256: '1e'.repeat(32) },
  pool: { programId: POOL, binary: { bytes: 1, sha256: '9f'.repeat(32) }, tiers: POOL_TIERS },
  addr: { vault: VAULT, workshop: WORKSHOP, multisig: MULTISIG, squads: 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf', loader: 'BPFLoaderUpgradeab1e11111111111111111111111' },
  tiers: TIERS, disc: D,
  notice: { line: LINE, rule: 'days-and-date', days: 7, notBefore: '2026-12-23T16:00:00Z', since: '2026-12-16T02:00:00Z', files: ['CHANGELOG.md'] },
};

// ---- what the member's transaction asks for ------------------------------------------------------------------------
const budget = (vtx) => {
  const m = vtx.message;
  const cb = m.compiledInstructions.filter((ix) => m.staticAccountKeys[ix.programIdIndex].toBase58() === 'ComputeBudget111111111111111111111111111111');
  return cb.map((ix) => { const d = Buffer.from(ix.data); return d[0] === 2 ? ['limit', d.readUInt32LE(1)] : d[0] === 3 ? ['price', Number(d.readBigUInt64LE(1))] : ['other', d[0]]; });
};
const fakeConn = { getLatestBlockhash: async () => ({ blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k', lastValidBlockHeight: 1234 }) };

test('a signed transaction asks for the compute its simulation used, a fifth more and 10,000, at the folder\'s price', async () => {
  const core = makeCore({ web3, cfg: { ...cfg, cuPrice: 100_000 } });
  const ixs = core.proposeIxs(A, 40);
  const { vtx, lastValidBlockHeight } = await core.txFor(fakeConn, A, ixs, 48_000);
  assert.equal(lastValidBlockHeight, 1234);
  assert.deepEqual(budget(vtx), [['limit', 67_600], ['price', 100_000]]);
  assert.equal(vtx.message.compiledInstructions.length, 2 + ixs.length, 'the proposal\'s own instructions follow, unchanged');
  // A simulation (no units yet) asks for the most, so it never runs out.
  assert.deepEqual(budget((await core.txFor(fakeConn, A, ixs)).vtx), [['limit', MAX_CU], ['price', 100_000]]);
});

test('cuLimitFor: the margin, the cap, and the most when the RPC gave no units', () => {
  assert.equal(cuLimitFor(9_870), 21_844);
  assert.equal(cuLimitFor(50_702), 70_843);
  assert.equal(cuLimitFor(1_300_000), MAX_CU);
  for (const u of [null, undefined, 0, -5, NaN, Infinity]) assert.equal(cuLimitFor(u), MAX_CU, String(u));
});

// ---- the proposal's bytes ------------------------------------------------------------------------
test('three instructions: update_amm_config setting 0 to 5,000, the vault signing, each on its own fee setting', () => {
  const core = makeCore({ web3, cfg });
  const ixs = core.feeIxs();
  assert.equal(ixs.length, 3);
  const want = [
    [RANGE, '9makve2QUjz3FpwqHzqioY2DLmiQ73VVtcuYYHnm9kvR', `${D.update_amm_config}00${'88130000'}`],
    [RANGE, 'CYfA3WyMS9Ygx2Z988d5Uk4KsuBRsDZqkqXy9hhroW6Q', `${D.update_amm_config}00${'88130000'}`],
    [POOL, 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy', `${D.update_amm_config}00${'8813000000000000'}`],
  ];
  for (const [i, ix] of ixs.entries()) {
    assert.equal(ix.programId.toBase58(), want[i][0]);
    assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[VAULT, true, false], [want[i][1], false, true]]);
    assert.equal(Buffer.from(ix.data).toString('hex'), want[i][2]);
  }
  // The stored message: the vault signs, the three settings are written, both programs are named.
  const msg = core.EXPECTED.message;
  assert.equal(msg.accountKeys[0], VAULT);
  assert.equal(msg.numSigners, 1);
  assert.equal(msg.numWritableNonSigners, 3);
  assert.deepEqual(new Set(msg.accountKeys), new Set([VAULT, RANGE, POOL, ...want.map((w) => w[1])]));
  assert.deepEqual(core.changedSettings().map((k) => k.toBase58()), want.map((w) => w[1]));
});

test('anything but trade fees on pinned settings is refused when the page loads', () => {
  const bad = [
    [{ ...CHANGES[0], param: 1 }], [{ ...CHANGES[0], to: 0 }], [{ ...CHANGES[0], to: 100_001 }], [{ ...CHANGES[0], to: 10_000 }],
    [{ ...CHANGES[0], from: 2_500 }], [{ ...CHANGES[0], index: 2 }], [{ ...CHANGES[2], index: 2 }], [{ ...CHANGES[0], program: 'launch' }],
    [CHANGES[0], CHANGES[0]], [], [{ ...CHANGES[0], to: 5_000.5 }],
  ];
  for (const changes of bad) assert.throws(() => makeCore({ web3, cfg: { ...cfg, changes } }), /not a set of trade fees/, JSON.stringify(changes));
  assert.throws(() => makeCore({ web3, cfg: { ...cfg, pool: undefined } }), /not a set of trade fees/);
});

test('the standard-pool fee setting decodes from its 236 bytes', () => {
  const core = makeCore({ web3, cfg });
  const b = Buffer.alloc(236);
  Buffer.from(D.AmmConfig, 'hex').copy(b, 0);
  b[8] = 255; b.writeUInt16LE(1, 10); b.writeBigUInt64LE(10_000n, 12); b.writeBigUInt64LE(104_000n, 20); b.writeBigUInt64LE(56_000n, 28); b.writeBigUInt64LE(150_000_000n, 36);
  new web3.PublicKey(VAULT).toBuffer().copy(b, 44); new web3.PublicKey(WORKSHOP).toBuffer().copy(b, 76);
  b.writeBigUInt64LE(1n, 116); new web3.PublicKey(KEEPER).toBuffer().copy(b, 124);
  const t = core.decodePoolTier(b);
  assert.ok(core.poolTierExact(t, POOL_TIERS[1]), JSON.stringify(t));
  b[200] = 1;
  assert.equal(core.poolTierExact(core.decodePoolTier(b), POOL_TIERS[1]), false, 'a padding byte set is not exact');
  assert.equal(core.decodePoolTier(b.subarray(0, 235)), null);
});

// ---- the decision ------------------------------------------------------------------------------
const rangeRead = (want, over = {}) => ({ index: want.index, owner: VAULT, protocolFeeRate: want.protocolFeeRate, tradeFeeRate: want.tradeFeeRate, tickSpacing: want.tickSpacing, fundFeeRate: want.fundFeeRate, fundOwner: WORKSHOP, ...over });
const poolRead = (want, over = {}) => ({ ...want, protocolOwner: VAULT, fundOwner: WORKSHOP, paddingZero: true, ...over });
const before = () => ({ tiers: TIERS.map((w) => ({ want: w, state: 'exact', got: rangeRead(w) })), poolTiers: POOL_TIERS.map((w) => ({ want: w, state: 'exact', got: poolRead(w) })) });
const after = () => ({
  tiers: TIERS.map((w) => ({ want: w, state: 'wrong', got: rangeRead(w, { tradeFeeRate: 5_000 }) })),
  poolTiers: POOL_TIERS.map((w) => (w.index === 1 ? { want: w, state: 'wrong', got: poolRead(w, { tradeFeeRate: 5_000 }) } : { want: w, state: 'exact', got: poolRead(w) })),
});
const MERGED = '2026-12-16T03:10:00Z';
const record = (clock, over = {}) => ({ line: LINE, seenAt: '2026-12-17T01:00:00Z', continuousSince: MERGED, live: true, checkedAt: iso(clock - 60), ...over });
const prog = { exists: true, sameBuild: true, authority: VAULT };
const state = ({ settings = before(), proposals = [], member = A, clock = T('2026-12-17T02:00:00Z'), program = prog, poolProgram = prog, notice } = {}) => ({
  ms: { threshold: 2, members: [{ key: A, mask: 7 }, { key: B, mask: 7 }], timeLock: LOCK, configAuthority: '11111111111111111111111111111111', transactionIndex: 39 },
  program, poolProgram, ...settings, proposals, member, clock, notice: notice === undefined ? record(clock) : notice,
});
const ours = (status, extra = {}) => ({ index: 40, live: true, ours: true, touches: true, kind: 'vault', proposal: { status, timestamp: T('2026-12-21T17:00:00Z'), approved: [A], ...extra } });
const stops = (d) => d.lines.filter((l) => !l.ok).map((l) => l.w).join(' | ');

test('all three settings at 1% and no proposal: member A may propose #40, and every setting is named', () => {
  const d = decidePoolFee(cfg, state());
  assert.equal(d.action, 'propose', stops(d));
  assert.match(d.lines.at(-1).w, /#40 will be created/);
  for (const n of ['range fee tier 0', 'range fee tier 1', 'standard-pool fee setting 1']) assert.ok(d.lines.some((l) => l.ok && l.w.startsWith(`${n} charges 1% of each swap now; this proposal sets it to 0.5%`)), n);
  assert.ok(d.lines.some((l) => l.ok && /standard-pool fee setting 0 is as pinned \(0\.25% of each swap\); this proposal does not touch it/.test(l.w)));
});

test('either program not the pinned build, or not the vault\'s: nothing to sign', () => {
  for (const s of [state({ program: { ...prog, sameBuild: false, why: 'x' } }), state({ poolProgram: { ...prog, sameBuild: false, why: 'x' } }),
    state({ poolProgram: { ...prog, authority: A } }), state({ program: { exists: false } })]) {
    const d = decidePoolFee(cfg, s);
    assert.equal(d.action, null);
    assert.ok(stops(d).length > 0);
  }
});

test('an untouched setting not as pinned stops it (the launch tier, the keeper)', () => {
  const s = before();
  s.poolTiers[0] = { ...s.poolTiers[0], state: 'wrong', got: poolRead(POOL_TIERS[0], { keeper: A }) };
  const d = decidePoolFee(cfg, state({ settings: s }));
  assert.equal(d.action, null);
  assert.match(stops(d), /standard-pool fee setting 0 is not as pinned/);
});

test('every setting already at 0.5%: done; only some of them: stop', () => {
  assert.equal(decidePoolFee(cfg, state({ settings: after() })).action, 'done');
  const mixed = after();
  mixed.tiers[1] = before().tiers[1];
  const d = decidePoolFee(cfg, state({ settings: mixed }));
  assert.equal(d.action, null);
  assert.match(stops(d), /charges 0\.5% already, while another setting of this proposal does not/);
  const other = before();
  other.poolTiers[1] = { ...other.poolTiers[1], state: 'wrong', got: poolRead(POOL_TIERS[1], { tradeFeeRate: 5_000, protocolFeeRate: 200_000 }) };
  assert.match(stops(decidePoolFee(cfg, state({ settings: other }))), /standard-pool fee setting 1 reads other values/);
  assert.equal(changeStates(cfg, other)[2].state, 'other');
  // At 0.5% but with the venue's share pointed elsewhere, or a padding byte set: never "done".
  for (const over of [{ protocolOwner: A }, { fundOwner: A }, { paddingZero: false }]) {
    const moved = after();
    moved.poolTiers[1] = { ...moved.poolTiers[1], got: poolRead(POOL_TIERS[1], { tradeFeeRate: 5_000, ...over }) };
    assert.equal(changeStates(cfg, moved)[2].state, 'other', JSON.stringify(over));
    assert.equal(decidePoolFee(cfg, state({ settings: moved })).action, null);
  }
});

test('a live proposal made outside the page that could change a fee setting stops it; two of ours stop it', () => {
  const foreign = { index: 41, live: true, ours: false, touches: true, writesFee: true, kind: 'vault', proposal: { status: 'Approved', timestamp: 1, approved: [A, B] } };
  assert.match(stops(decidePoolFee(cfg, state({ proposals: [foreign] }))), /#41 \(Approved\) could change a fee setting.*Both members cancel it/);
  assert.match(stops(decidePoolFee(cfg, state({ proposals: [{ ...foreign, proposal: { ...foreign.proposal, status: 'Active' } }] }))), /A member rejects it/);
  assert.match(stops(decidePoolFee(cfg, state({ proposals: [{ ...foreign, kind: 'batch' }] }))), /cannot read inside/);
  assert.match(stops(decidePoolFee(cfg, state({ proposals: [ours('Active'), { ...ours('Active'), index: 42 }] }))), /two open fee proposals/);
  // #18 names only the loader: a proposal that does not touch either program is no reason to stop.
  assert.equal(decidePoolFee(cfg, state({ proposals: [{ ...foreign, index: 18, touches: false, writesFee: false }] })).action, 'propose');
  // Without the flag (an older reader), naming a program is enough to stop.
  assert.equal(decidePoolFee(cfg, state({ proposals: [{ ...foreign, writesFee: undefined }] })).action, null);
});

test('a live proposal that only names a pool program or reads a fee setting (an upgrade, a reward set-up) is noted, never a stop', () => {
  const upgrade = { index: 40, live: true, ours: false, touches: true, writesFee: false, kind: 'vault', proposal: { status: 'Approved', timestamp: 1, approved: [A, B] } };
  const d = decidePoolFee(cfg, state({ proposals: [upgrade] }));
  assert.equal(d.action, 'propose', stops(d));
  assert.ok(d.lines.some((l) => l.ok && /^proposal #40 \(Approved\) names a pool program or reads a fee setting but cannot change one: it is another pack's/.test(l.w)));
  assert.ok(!d.lines.some((l) => /rejects it|cancel it/.test(l.w)));
});

test('writesFee: a fee setting marked writable, or a lookup table, could change a fee; naming a program or reading a setting cannot', () => {
  const core = makeCore({ web3, cfg });
  const P = (k) => new web3.PublicKey(k);
  const ix = (programId, keys) => new web3.TransactionInstruction({ programId: P(programId), keys: keys.map(([k, w]) => ({ pubkey: P(k), isSigner: false, isWritable: w })), data: Buffer.alloc(1) });
  const vt = (ixs, lookups = 0) => ({ message: { ...core.compile(ixs).message, lookups } });
  const BUFFER = '11111111111111111111111111111112';
  // A loader upgrade of the range program: program and data writable, no fee setting.
  const upgrade = ix(cfg.addr.loader, [[core.PROGRAM_DATA.toBase58(), true], [RANGE, true], [BUFFER, true], [VAULT, true]]);
  assert.equal(core.writesFee(vt([upgrade])), false);
  // A reward set-up on range tier 0: the fee setting read-only.
  assert.equal(core.writesFee(vt([ix(RANGE, [[core.ammConfig(0).toBase58(), false], [BUFFER, true]])])), false);
  // Any fee setting of either program writable, including ones this folder does not change (pool 0, pool 2, range 2).
  for (const k of [core.ammConfig(0), core.ammConfig(1), core.ammConfig(2), core.poolConfig(0), core.poolConfig(1), core.poolConfig(2)]) {
    assert.equal(core.writesFee(vt([ix(POOL, [[k.toBase58(), true]])])), true, k.toBase58());
  }
  // A setting read-only in one instruction and writable in another is writable.
  assert.equal(core.writesFee(vt([ix(RANGE, [[core.ammConfig(0).toBase58(), false]]), ix(RANGE, [[core.ammConfig(0).toBase58(), true]])])), true);
  // The folder's own proposal writes fee settings; a lookup table could hide one.
  assert.equal(core.writesFee({ message: { ...core.EXPECTED.message, lookups: 0 } }), true);
  assert.equal(core.writesFee(vt([upgrade], 1)), true);
});

test('member B\'s approval waits until its 48-hour lock would end no sooner than the notice\'s end', () => {
  // The notice merged 2026-12-16 03:10: seven days end 12-23 03:10, the named date 12-23 16:00 is later.
  let d = decidePoolFee(cfg, state({ proposals: [ours('Active')], member: B, clock: T('2026-12-21T15:59:00Z') }));
  assert.equal(d.action, null, stops(d));
  assert.match(d.lines.at(-1).w, /#40 waits for your approval from 2026-12-21T16:00:00Z/);
  d = decidePoolFee(cfg, state({ proposals: [ours('Active')], member: B, clock: T('2026-12-21T16:00:00Z') }));
  assert.equal(d.action, 'approve', stops(d));
  assert.equal(d.index, 40);
  // Member A, who proposed, has nothing more to sign.
  assert.match(decidePoolFee(cfg, state({ proposals: [ours('Active')], member: A })).lines.at(-1).w, /has your approval/);
});

test('when the notice merged late, its seven days, not the named date, set the end', () => {
  const late = (clock) => record(clock, { continuousSince: '2026-12-18T12:00:00Z' });
  let clock = T('2026-12-23T11:59:00Z');
  let d = decidePoolFee(cfg, state({ proposals: [ours('Active')], member: B, clock, notice: late(clock) }));
  assert.match(d.lines.at(-1).w, /waits for your approval from 2026-12-23T12:00:00Z/);
  // Approved early through another tool: its lock ends 12-24 00:00, the notice holds it longer.
  clock = T('2026-12-25T11:59:00Z');
  d = decidePoolFee(cfg, state({ proposals: [ours('Approved', { approved: [A, B], timestamp: T('2026-12-22T00:00:00Z') })], clock, notice: late(clock) }));
  assert.equal(d.action, null);
  assert.match(d.lines.at(-1).w, /may execute from 2026-12-25T12:00:00Z/);
  clock = T('2026-12-25T12:00:00Z');
  assert.equal(decidePoolFee(cfg, state({ proposals: [ours('Approved', { approved: [A, B], timestamp: T('2026-12-22T00:00:00Z') })], clock, notice: late(clock) })).action, 'execute');
});

test('the execute waits for the lock, then for the notice\'s end, and only then is offered', () => {
  const approved = ours('Approved', { approved: [A, B], timestamp: T('2026-12-21T17:00:00Z') });
  let d = decidePoolFee(cfg, state({ proposals: [approved], clock: T('2026-12-23T16:59:00Z') }));
  assert.match(d.lines.at(-1).w, /time lock holds it until 2026-12-23T17:00:00Z/);
  d = decidePoolFee(cfg, state({ proposals: [approved], clock: T('2026-12-23T17:00:00Z') }));
  assert.equal(d.action, 'execute', stops(d));
  // An approval that came early (through another tool): the lock ends first, the notice holds it.
  const early = ours('Approved', { approved: [A, B], timestamp: T('2026-12-17T00:00:00Z') });
  d = decidePoolFee(cfg, state({ proposals: [early], clock: T('2026-12-23T15:59:00Z') }));
  assert.equal(d.action, null);
  assert.match(d.lines.at(-1).w, /may execute from 2026-12-23T16:00:00Z/);
});

// ---- the owner's waiver of the notice (2026-12-16) -------------------------------------------------------
const WORDS = 'no we need this implemented right away so the real wait is the 48 hr lock if anything include this decision in the next island block';
const waived = { ...cfg, notice: { ...cfg.notice, waived: { by: 'owner', at: '2026-12-16T06:40:00Z', words: WORDS } } };

test('notice waived: member B is offered the approval at once, with no notice record, and the page names the owner\'s words', () => {
  const clock = T('2026-12-16T07:00:00Z');
  const d = decidePoolFee(waived, state({ proposals: [ours('Active')], member: B, clock, notice: null }));
  assert.equal(d.action, 'approve', stops(d));
  assert.equal(d.index, 40);
  assert.ok(d.lines.some((l) => l.ok && l.w.includes(`waived the seven days' notice for this change on 2026-12-16 ("${WORDS}"): only the 48-hour lock holds the execute`)));
  // Without the waiver the same moment holds B (no notice record).
  assert.equal(decidePoolFee(cfg, state({ proposals: [ours('Active')], member: B, clock, notice: null })).action, null);
  // Member A, who proposed, still has nothing more to sign.
  assert.match(decidePoolFee(waived, state({ proposals: [ours('Active')], member: A, clock, notice: null })).lines.at(-1).w, /has your approval/);
});

test('notice waived: the execute waits for the 48-hour lock alone, then is offered with no notice record', () => {
  const approved = ours('Approved', { approved: [A, B], timestamp: T('2026-12-16T07:00:00Z') });
  let d = decidePoolFee(waived, state({ proposals: [approved], clock: T('2026-12-18T06:59:59Z'), notice: null }));
  assert.equal(d.action, null);
  assert.match(d.lines.at(-1).w, /time lock holds it until 2026-12-18T07:00:00Z/);
  d = decidePoolFee(waived, state({ proposals: [approved], clock: T('2026-12-18T07:00:00Z'), notice: null }));
  assert.equal(d.action, 'execute', stops(d));
  assert.ok(d.lines.some((l) => l.ok && /waived the seven days' notice .*: the lock was the only wait/.test(l.w)));
  // Without the waiver the notice still holds it, to 2026-12-23 16:00.
  d = decidePoolFee(cfg, state({ proposals: [approved], clock: T('2026-12-18T07:00:00Z') }));
  assert.equal(d.action, null);
  assert.match(d.lines.at(-1).w, /may execute from 2026-12-23T16:00:00Z/);
});

test('a waiver without the owner\'s words and its time stops the page, at the approval and at the execute', () => {
  const bad = [{ by: 'owner', at: '2026-12-16T06:40:00Z', words: '' }, { by: 'owner', at: '2026-12-16T06:40:00Z', words: '   ok    ' }, { by: 'someone', at: '2026-12-16T06:40:00Z', words: WORDS },
    { by: 'owner', at: '2026-12-16 06:40', words: WORDS }, { by: 'owner', words: WORDS }, { by: 'owner', at: '2026-12-16T06:40:00Z' }, true, 'yes', {}];
  for (const w of bad) {
    const c = { ...cfg, notice: { ...cfg.notice, waived: w } };
    assert.equal(noticeWaiver(c).ok, false, JSON.stringify(w));
    const a = decidePoolFee(c, state({ proposals: [ours('Active')], member: B, clock: T('2026-12-22T00:00:00Z') }));
    assert.equal(a.action, null, JSON.stringify(w));
    assert.match(a.lines.at(-1).w, /not with the owner's words and the time: stop and ask/);
    const e = decidePoolFee(c, state({ proposals: [ours('Approved', { approved: [A, B], timestamp: T('2026-12-16T07:00:00Z') })], clock: T('2026-12-24T00:00:00Z') }));
    assert.equal(e.action, null, JSON.stringify(w));
    assert.match(e.lines.at(-1).w, /not with the owner's words and the time/);
  }
  assert.equal(noticeWaiver(cfg), null, 'no waiver: the notice holds');
  assert.deepEqual(noticeWaiver(waived), { ok: true, at: '2026-12-16T06:40:00Z', words: WORDS });
});

test('a missing, stale, wrong or pre-pin notice record offers nothing', () => {
  const approved = ours('Approved', { approved: [A, B], timestamp: T('2026-12-21T17:00:00Z') });
  const clock = T('2026-12-24T00:00:00Z');
  const cases = [
    [null, /has not been recorded/],
    [record(clock, { checkedAt: iso(clock - 3_700) }), /more than an hour ago/],
    [record(clock, { line: `${LINE} ` }), /not this pack's line/],
    [record(clock, { live: false }), /NOT on mvp-launch/],
    [record(clock, { continuousSince: '2026-12-16T01:59:59Z' }), /before 2026-12-16T02:00:00Z, the time this folder pins/],
    [record(clock, { seenAt: '2026-12-16T23:59:00Z' }), /out of order/],
  ];
  for (const [notice, why] of cases) {
    const d = decidePoolFee(cfg, state({ proposals: [approved], clock, notice }));
    assert.equal(d.action, null, String(why));
    assert.match(d.lines.at(-1).w, why);
  }
});

test('the notice rule: seven days AND the named date; the other folders keep theirs', () => {
  const s = T(MERGED);
  assert.equal(noticeEnds(cfg, { start: s }).at, T('2026-12-23T16:00:00Z'));
  assert.equal(noticeEnds(cfg, { start: T('2026-12-20T00:00:00Z') }).at, T('2026-12-27T00:00:00Z'));
  assert.equal(noticeEnds({ notice: { ...cfg.notice, notBefore: undefined } }, { start: s }).ok, false);
  // A folder with a named date and no rule ends at that date (the 2026-10-22 ruling), unchanged.
  const named = { notice: { days: 7, notBefore: '2026-10-23T14:00:00Z' } };
  assert.equal(noticeEnds(named, { start: T('2026-10-22T04:00:00Z') }).at, T('2026-10-23T14:00:00Z'));
  // The start: the merge for this folder; the later of seen and merged for the others.
  assert.equal(noticeStart(cfg, { seenAt: '2026-12-17T01:00:00Z', continuousSince: MERGED }), s);
  assert.equal(noticeStart({ notice: {} }, { seenAt: '2026-12-17T01:00:00Z', continuousSince: MERGED }), T('2026-12-17T01:00:00Z'));
  assert.equal(noticeStart(cfg, { continuousSince: '2026-12-15T00:00:00Z' }), null);
  assert.equal(noticeState(cfg, record(T('2026-12-20T00:00:00Z')), T('2026-12-20T00:00:00Z')).start, s);
});

// ---- the execute's effect, as the network works it out --------------------------------------------
test('the execute may change each setting\'s trade fee bytes only, to 5,000', () => {
  const r = () => { const b = Buffer.alloc(117, 7); b.writeUInt32LE(10_000, 47); return b; };
  const p = () => { const b = Buffer.alloc(236, 9); b.writeBigUInt64LE(10_000n, 12); return b; };
  const now = [r(), r(), p()];
  const good = [r(), r(), p()];
  good[0].writeUInt32LE(5_000, 47); good[1].writeUInt32LE(5_000, 47); good[2].writeBigUInt64LE(5_000n, 12);
  assert.equal(feeEffectProblem(cfg, now, good), null);
  const extra = good.map((b) => Buffer.from(b)); extra[2][120] = 0;
  assert.match(feeEffectProblem(cfg, now, extra), /standard-pool fee setting 1 outside its trade fee \(bytes 120\)/);
  const wrong = good.map((b) => Buffer.from(b)); wrong[1].writeUInt32LE(2_500, 47);
  assert.match(feeEffectProblem(cfg, now, wrong), /range fee tier 1's trade fee to 2500, not 5000/);
  assert.match(feeEffectProblem(cfg, now, [good[0], null, good[2]]), /did not return range fee tier 1/);
  assert.match(feeEffectProblem(cfg, now, [good[0], good[1], Buffer.concat([good[2], Buffer.alloc(1)])]), /would change size/);
  assert.match(feeEffectProblem(cfg, now, now), /trade fee to 10000, not 5000/);
});
