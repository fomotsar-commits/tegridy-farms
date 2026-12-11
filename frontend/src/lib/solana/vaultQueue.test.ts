// The page's side of /api/vault-queue. The server's real answer (the mainnet bytes of
// 2026-12-07, through api/_lib/vault-queue.js) is what this parses, so the two cannot drift
// apart. Everything else here is the fail-closed rule: an answer that is not exactly the shape
// the server sends is "unread", and unread never draws a green row or an empty queue.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { __resetVaultQueueStore, fetchVaultQueue, isStale, loudNotice, notReadRows, parseVaultQueue, mergeVaultQueue, programsAge, queueSummary, readAge, standing, startVaultQueueRead, timeLeft, useVaultQueue, utc, waitWords, type QueuedProposal, type VaultQueue } from './vaultQueue';
import { readsVaultEarly } from './vaultQueueEarly';
import { VENUE_PROGRAMS } from '../../../api/_lib/vault-queue.js';

vi.mock('../../../api/_lib/ratelimit.js', () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true), takeGlobalToken: vi.fn(async () => true) }));

const NOW = Date.parse('2026-12-07T21:00:00Z');
let ANSWER: Record<string, unknown>;

beforeAll(async () => {
  const { readVaultQueue, __resetVaultQueue } = await import('../../../api/_lib/vault-queue.js');
  const { chain } = await import('../../../api/__tests__/__fixtures__/vault-queue/chain.js');
  __resetVaultQueue();
  const answer = await readVaultQueue({ fetchImpl: chain().fetchImpl, env: { SOLANA_RPC_URL: 'https://rpc.test' }, nowMs: () => NOW });
  ANSWER = JSON.parse(JSON.stringify(answer));
});
const clone = () => JSON.parse(JSON.stringify(ANSWER)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** A raw action whose program sits in an address lookup table, as the server says one. */
const LOOKUP = {
  program: null,
  programId: 'lookup #0',
  name: null,
  kind: 'unknown',
  say: 'Not decoded: uses 2 accounts from an address lookup table, which this page does not read. Its program, accounts and bytes are shown as they are.',
  accounts: [{ address: 'lookup #1' }],
  dataHex: '00',
  decoded: false,
};

describe("the server's real answer", () => {
  it('parses whole: three approved proposals, four programs that match the record', () => {
    const q = parseVaultQueue(ANSWER);
    if (q.state !== 'ok') throw new Error('unread');
    expect(q.queued.map((p) => [p.index, p.status, p.canStillRun])).toEqual([
      [18, 'approved', true],
      [37, 'approved', true],
      [39, 'approved', true],
    ]);
    expect(q.programs.map((p) => [p.name, p.matchesRegistry])).toEqual([
      ['Swap pool program', true],
      ['Range pool program', true],
      ['Lock ladder program', true],
      ['Launch program', true],
    ]);
    expect(q.multisig).toMatchObject({ threshold: 2, members: 2, timeLockSecs: 172_800, matchesRegistry: true, checkedAtEnd: true, readSlot: ANSWER.slot });
    expect(q.proposalsSlots).toEqual(ANSWER.proposals_slots);
    expect(q.queued[0].actions[0].missing).toEqual(['7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD']);
  });
});

const IDS = ['cp-swap-program-restart', 'range-clmm-program', 'bayla-ladder-program', 'tegridy-launch-program-restart'];

describe('fails closed', () => {
  const cases: [string, (b: Record<string, any>) => void][] = [ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['not ok', (b) => { b.state = 'unread'; }],
    ['no programs', (b) => { b.programs = []; }],
    ['a truncated address', (b) => { b.programs[0].program = 'EKS4C6xv…'; }],
    ['an approved proposal with no time', (b) => { b.queued[0].runnable_at = null; }],
    ['an undecoded action drawn as a known kind', (b) => { b.queued[2].actions[0].decoded = false; }],
    ['a vault proposal with no actions', (b) => { b.queued[2].actions = []; }],
    ['an unknown kind', (b) => { b.queued[2].actions[0].kind = 'harmless'; }],
    ['a multisig without its wait', (b) => { delete b.multisig.time_lock_secs; }],
    ['a read the server did not finish', (b) => { b.programs[1].read = false; }],
    ['a lookup-table action whose words are not text', (b) => { b.queued[2].actions[0] = { ...LOOKUP, say: { text: 'x' } }; }],
    ['a lookup-table action with no decoded flag', (b) => { b.queued[2].actions[0] = { ...LOOKUP, decoded: 'no' }; }],
    ['a lookup-table action said to be decoded', (b) => { b.queued[2].actions[0] = { ...LOOKUP, decoded: true }; }],
    ['a program row without its key read state', (b) => { delete b.programs[0].upgrade_authority_read; }],
    ['a key said to be unread that carries a key', (b) => { b.programs[0].upgrade_authority_read = false; }],
    ['a proposal without what it waits on', (b) => { delete b.queued[0].blocked_by; }],
    ['a list without the slots its proposals were read at', (b) => { delete b.proposals_slots; }],
    ['a list whose proposal reads end before they start', (b) => { b.proposals_slots = { from: b.proposals_slots.to + 1, to: b.proposals_slots.to }; }],
    ['a list whose rules were not read again at the end', (b) => { b.multisig.checked_at_end = false; }],
    ['rules without the slot they were read at', (b) => { delete b.multisig.read_slot; }],
  ];
  it.each(cases)('%s is unread, and the four program rows are still there', (_name, spoil) => {
    const b = clone();
    spoil(b);
    const q = parseVaultQueue(b);
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => p.id)).toEqual(IDS);
  });

  it('a row the server called a match is not green when its key is not the registry key', () => {
    const b = clone();
    b.programs[0].upgrade_authority = 'CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg';
    const q = parseVaultQueue(b);
    expect(q.state).toBe('ok'); // the queue is kept: only the row loses its green
    expect(q.programs[0]).toMatchObject({ read: true, matchesRegistry: false });
  });

  it('a row with a problem listed is not green, whatever its flag says', () => {
    const b = clone();
    b.programs[3].problems = ['the program account is not executable'];
    const q = parseVaultQueue(b);
    expect(q.state).toBe('ok'); // the queue is kept: only the row loses its green
    expect(q.programs[3]).toMatchObject({ read: true, matchesRegistry: false });
  });

  it("the vault's rules with a problem listed are not green either, whatever the flag says", () => {
    const b = clone();
    b.multisig.problems = ['It has 3 keys. Our record says 2.'];
    const q = parseVaultQueue(b);
    expect(q.state).toBe('ok');
    expect(q.multisig).toMatchObject({ matchesRegistry: false, problems: ['It has 3 keys. Our record says 2.'] });
  });

  it('a well-formed lookup-table action still parses, as raw', () => {
    const b = clone();
    b.queued[2].actions[0] = { ...LOOKUP };
    const q = parseVaultQueue(b);
    expect(q.state === 'ok' && q.queued[2].actions[0]).toMatchObject({ programId: 'lookup #0', kind: 'unknown', decoded: false });
  });

  it('a key that was not read is not green, and is said as not read', () => {
    const b = clone();
    Object.assign(b.programs[1], { upgrade_authority: null, upgrade_authority_read: false, matches_registry: false, problems: ['the upgrade key could not be read'] });
    const q = parseVaultQueue(b);
    expect(q.state === 'ok' && q.programs[1]).toMatchObject({ upgradeAuthority: null, upgradeAuthorityRead: false, matchesRegistry: false });
  });

  it('an unread answer is never "nothing queued"', () => {
    const s = queueSummary({ state: 'unread', readAt: null, multisig: null, programs: notReadRows(), programsSlot: null, programsReadAt: null }, NOW / 1000);
    expect(s.line).toMatch(/not read/i);
    expect(s.line).toMatch(/does not mean nothing is queued/);
  });
});

describe('the words', () => {
  const q = () => {
    const r = parseVaultQueue(ANSWER);
    if (r.state !== 'ok') throw new Error('unread');
    return r;
  };
  const p39 = (): QueuedProposal => q().queued.find((p) => p.index === 39)!;

  it('an approved proposal still waiting says until when, and how long is left', () => {
    const before = Date.parse('2026-12-04T03:53:06Z') / 1000;
    expect(standing(p39(), 2, before)).toBe(`Approved. Queued until ${utc(p39().runnableAt!)}: 1 day left.`);
  });

  it('one past its wait says the vault can carry it out, not that it is going to', () => {
    const line = standing(p39(), 2, NOW / 1000);
    expect(line).toMatch(/^Approved\. Its wait ended .*: the vault can carry it out at any time\.$/);
  });

  it('one whose account to close is gone says it would fail as the chain stands, not that it can run', () => {
    const p18 = q().queued.find((p) => p.index === 18)!;
    expect(p18.blockedBy).toEqual(['7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD']);
    const line = standing(p18, 2, NOW / 1000);
    expect(line).toMatch(/^Approved\. Its wait ended .*, but it needs an account that does not exist now, so as the chain stands it would fail\. If an account is created at that address, it could run at any time\.$/);
    expect(line).not.toMatch(/the vault can carry it out/);
  });

  it('the summary counts what is queued and says the loud kinds on screen', () => {
    const s = queueSummary(q(), NOW / 1000);
    // #18 is approved and waits on an account: counted once, among the approved (the independent read, 2026-12-10).
    expect(s.line).toMatch(/^3 changes queued in the vault: 3 approved and past their wait; 1 of them needs an account that does not exist now\. Read from chain .* ago\.$/);
    // Before #39's wait ends: #18 and #37 are past theirs, #39 is not.
    const dec4 = Date.parse('2026-12-04T00:00:00Z') / 1000;
    expect(queueSummary(q(), dec4).line).toMatch(/^3 changes queued in the vault: 3 approved, 2 past their wait; 1 of the 3 approved needs an account that does not exist now\. Read from chain/);
    expect(s.loud).toBeNull(); // a buffer close, a rent collector and a SOL wrap: no code change, no switch, nothing raw
    const b = clone();
    b.queued[2].actions[0] = { ...b.queued[2].actions[0], kind: 'upgrade', name: 'upgrade', say: 'Replace the code of the swap pool program.' };
    const loud = queueSummary(parseVaultQueue(b), NOW / 1000);
    expect(loud).toMatchObject({ tone: 'amber', loud: 'Includes a program code change.' });
  });

  it('nothing queued is said only from a read that returned, and as of that read, never as now', () => {
    // CodeRabbit (2026-12-10, architecture): from one slot too, a proposal can open after its account
    // was read without the vault's own bytes changing, so the check at the end does not see it.
    const b = clone();
    b.queued = [];
    expect(b.proposals_slots.from).toBe(b.proposals_slots.to);
    const line = queueSummary(parseVaultQueue(b), NOW / 1000).line;
    expect(line).toMatch(/^Nothing was queued at the last read\. Read from chain .* ago, so a change proposed since then may only show at the next read\.$/);
    expect(line).not.toMatch(/Nothing is queued/);
  });

  it('a read that did not reach the oldest proposals never says nothing is queued in the vault', () => {
    const b = clone();
    b.queued = [];
    b.scanned = { from: 2, to: 1001 };
    const s = queueSummary(parseVaultQueue(b), NOW / 1000);
    expect(s.line).toMatch(/^Nothing was queued among proposals #2 to #1001 at the last read\. Proposals before #2 were not read\. Read from chain .* ago, so a change proposed since then may only show at the next read\.$/);
    expect(s.tone).toBe('amber');
    const c = clone();
    c.scanned = { from: 2, to: 1001 };
    const some = queueSummary(parseVaultQueue(c), NOW / 1000);
    expect(some.line).toMatch(/\. Proposals before #2 were not read\. Read from chain .* ago\.$/);
    expect(some.tone).toBe('amber');
  });

  it('a list read in batches at different slots never says nothing IS queued: the line itself says it was read in batches', () => {
    const TAIL = 'Read from chain in batches .* ago, so a change proposed during that read may only show at the next one\\.$';
    const spread = (b: ReturnType<typeof clone>) => { b.proposals_slots = { from: b.proposals_slots.to - 2, to: b.proposals_slots.to }; return b; };
    const empty = spread(clone());
    empty.queued = [];
    const none = queueSummary(parseVaultQueue(empty), NOW / 1000);
    expect(none.line).toMatch(new RegExp(`^Nothing was queued at the last read\\. ${TAIL}`));
    expect(none.line).not.toMatch(/Nothing is queued/);
    expect(none.tone).toBe('calm');
    const part = spread(clone());
    part.queued = [];
    part.scanned = { from: 2, to: 1001 };
    expect(queueSummary(parseVaultQueue(part), NOW / 1000).line).toMatch(
      new RegExp(`^Nothing was queued among proposals #2 to #1001 at the last read\\. Proposals before #2 were not read\\. ${TAIL}`),
    );
    expect(queueSummary(parseVaultQueue(spread(clone())), NOW / 1000).line).toMatch(new RegExp(`^3 changes queued in the vault: .*\\. ${TAIL}`));
  });

  it('a list whose batches all answered at one slot is said as of that read, without the batches', () => {
    const b = clone();
    b.queued = [];
    expect(b.proposals_slots.from).toBe(b.proposals_slots.to);
    const line = queueSummary(parseVaultQueue(b), NOW / 1000).line;
    expect(line).toMatch(/^Nothing was queued at the last read\. Read from chain .* ago, so a change proposed since then may only show at the next read\.$/);
    expect(line).not.toMatch(/batches/);
  });

  it('a wait of zero is no wait, and a short one is said in seconds', () => {
    expect(waitWords(0)).toBeNull();
    expect(waitWords(45)).toBe('45 seconds');
    expect(waitWords(172_800)).toBe('48 hours');
  });

  it('never says will, never names the step that carries one out, no em dash', () => {
    const r = q();
    const text = [
      ...r.queued.flatMap((p) => [standing(p, 2, NOW / 1000), standing(p, 2, 0), ...p.actions.map((a) => a.say)]),
      queueSummary(r, NOW / 1000).line,
      queueSummary({ state: 'unread', readAt: null, multisig: null, programs: notReadRows(), programsSlot: null, programsReadAt: null }, 0).line,
      queueSummary(null, 0).line,
    ].join(' | ');
    expect(text).not.toMatch(/\bwill\b/i);
    expect(text).not.toMatch(/execut/i);
    expect(text).not.toContain('—');
  });

  it('time left reads in two parts at most', () => {
    expect(timeLeft(172_800)).toBe('2 days');
    expect(timeLeft(90_061)).toBe('1 day 1 hour');
    expect(timeLeft(3_660)).toBe('1 hour 1 minute');
    expect(timeLeft(59)).toBe('under a minute');
  });
});

describe('the four program rows are always on the card: what was read, and "not read" for the rest', () => {
  const NOT_READ = { read: false, is_program: false, upgrade_authority: null, upgrade_authority_read: false, last_deploy_slot: null, matches_registry: false, problems: [] };

  it('the server could not read the queue: the program rows it did read are kept', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'the read ran out of time', programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => [p.id, p.read, p.matchesRegistry])).toEqual(IDS.map((id) => [id, true, true]));
  });

  it("a 502 carrying the rows: the page's read keeps them", async () => {
    const body = { state: 'unread', read_at: NOW, detail: 'the read ran out of time', programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at };
    const q = await fetchVaultQueue((async () => new Response(JSON.stringify(body), { status: 502 })) as typeof fetch);
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => [p.id, p.read, p.matchesRegistry])).toEqual(IDS.map((id) => [id, true, true]));
  });

  it('the server could not be reached: the four rows, each not read, every address whole', async () => {
    const q = await fetchVaultQueue((async () => { throw new TypeError('offline'); }) as typeof fetch);
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => [p.id, p.read, p.matchesRegistry, p.upgradeAuthorityRead, p.upgradeAuthority])).toEqual(IDS.map((id) => [id, false, false, false, null]));
    expect(q.programs.map((p) => [p.program, p.programData])).toEqual(VENUE_PROGRAMS.map((p) => [p.program, p.programData]));
  });

  it('a row the server says it did not read is not read, and never green', () => {
    const b = clone();
    Object.assign(b.programs[2], NOT_READ);
    const q = parseVaultQueue(b);
    expect(q.state).toBe('ok');
    expect(q.programs[2]).toMatchObject({ id: 'bayla-ladder-program', read: false, matchesRegistry: false, upgradeAuthorityRead: false });
    expect(q.programs.filter((p) => p.read).length).toBe(3);
  });

  const claims: [string, Record<string, unknown>][] = [
    ['a match', { matches_registry: true }],
    ['a key', { upgrade_authority: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', upgrade_authority_read: true }],
    ['a deploy slot', { last_deploy_slot: 300_000_000 }],
  ];
  it.each(claims)('a not-read row that claims %s is refused: the four rows are said as not read', (_name, claim) => {
    const b = clone();
    Object.assign(b.programs[0], NOT_READ, claim);
    const q = parseVaultQueue(b);
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => [p.id, p.read])).toEqual(IDS.map((id) => [id, false]));
  });

  it.each([
    ['one row missing', (b: Record<string, any>) => { b.programs.pop(); }], // eslint-disable-line @typescript-eslint/no-explicit-any
    ['two rows swapped', (b: Record<string, any>) => { b.programs.reverse(); }], // eslint-disable-line @typescript-eslint/no-explicit-any
    ['a row naming another program', (b: Record<string, any>) => { b.programs[1].program = b.programs[0].program; }], // eslint-disable-line @typescript-eslint/no-explicit-any
  ])('%s: the four rows are said as not read', (_name, spoil) => {
    const b = clone();
    spoil(b);
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', programs: b.programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.programs.map((p) => [p.id, p.read])).toEqual(IDS.map((id) => [id, false]));
  });
});

describe("the vault's own rules are their own read: a queue that was not read never hides them", () => {
  /** The live multisig with its wait cut from 48 hours to 1 hour, as the server says it. */
  const cut = () => ({ ...clone().multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] });
  const NOT_READ_MULTISIG = { address: 'EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK', vault: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', read: false, threshold: null, members: null, time_lock_secs: null, config_authority: null, transaction_index: null, stale_transaction_index: null, matches_registry: false, problems: [], read_slot: null, checked_at_end: false };

  it('the queue was not read but the multisig was: its rules are kept, a cut wait and all', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'the chain answered HTTP 503', multisig: cut(), programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ vault: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', threshold: 2, members: 2, timeLockSecs: 3_600, matchesRegistry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] });
  });

  it("a 502 carrying the vault's rules: the page's read keeps them", async () => {
    const body = { state: 'unread', read_at: NOW, detail: 'the chain answered HTTP 503', multisig: cut(), programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at };
    const q = await fetchVaultQueue((async () => new Response(JSON.stringify(body), { status: 502 })) as typeof fetch);
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ timeLockSecs: 3_600, matchesRegistry: false });
  });

  it('the multisig was not read: no rules are said', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: NOT_READ_MULTISIG, programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.multisig).toBeNull();
  });

  // Built when each case runs: the server's answer is read in beforeAll.
  it.each([
    ['a not-read multisig that claims a wait', () => ({ ...NOT_READ_MULTISIG, time_lock_secs: 172_800, threshold: 2, members: 2 })],
    ['a read multisig without its wait', () => { const m: Record<string, unknown> = { ...clone().multisig }; delete m.time_lock_secs; return m; }],
    ['a read multisig whose vault is cut short', () => ({ ...clone().multisig, vault: 'GRMtSxgs…' })],
    ['no multisig at all', () => undefined],
  ])('%s: no rules are said', (_name, multisig) => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: multisig(), programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.multisig).toBeNull();
  });

  it('the server could not be reached: no rules are said', async () => {
    const q = await fetchVaultQueue((async () => { throw new TypeError('offline'); }) as typeof fetch);
    expect(q.multisig).toBeNull();
  });

  it("the line says the queue was not read, not the vault, when the vault's rules were read", () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: clone().multisig, programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(queueSummary(q, NOW / 1000)).toEqual({ line: "Not read: we could not read the vault's queue just now. That does not mean nothing is queued.", loud: null, tone: 'amber' });
  });
});

describe('every answer says when it was read: a row is a match as of then, never a check made now', () => {
  it('an unread answer keeps the time the server read it', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW - 60_000, detail: 'x', multisig: clone().multisig, programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.readAt?.getTime()).toBe(NOW - 60_000);
    expect(q.programs.every((p) => p.read)).toBe(true);
    expect(q.multisig).not.toBeNull();
  });

  it('an unread answer that does not say when it was read keeps nothing that could be drawn as a match', () => {
    const q = parseVaultQueue({ state: 'unread', detail: 'x', multisig: clone().multisig, programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.readAt).toBeNull();
    expect(q.multisig).toBeNull();
    expect(q.programs.map((p) => p.read)).toEqual([false, false, false, false]);
  });

  it('a good answer is aged from its read, not from when the page got it', () => {
    const q = parseVaultQueue({ ...clone(), read_at: NOW - 600_000 });
    expect(readAge(q, NOW / 1000)).toBe('10 minutes');
    expect(readAge(null, NOW / 1000)).toBeNull();
    expect(readAge({ state: 'unread', readAt: null, multisig: null, programs: notReadRows(), programsSlot: null, programsReadAt: null }, NOW / 1000)).toBeNull();
  });
});

describe('rules read at the start of a check, and not read again at its end, are said as such', () => {
  it('a queue not read beside rules read once: the rules are kept, marked as not checked again', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: { ...clone().multisig, checked_at_end: false }, programs: clone().programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at });
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ matchesRegistry: true, checkedAtEnd: false, readSlot: ANSWER.slot });
  });
});

// ── Round 12: the independent read at 390 and CodeRabbit's review of 04afaeaa4 ──────────────

describe("a queued change to the vault's keys or rules is called out, in amber, before the list is opened", () => {
  // The server's own words for each shape (api/_lib/vault-queue.js), so the two cannot drift apart.
  let SHAPES: Record<string, { type: 'vault' | 'config'; actions: Record<string, unknown>[] }>;
  beforeAll(async () => {
    const { describeConfigAction, describeInstruction, VENUE_PROGRAMS: P, VAULT } = await import('../../../api/_lib/vault-queue.js');
    const { createHash } = await import('node:crypto');
    const disc = (n: string) => [...createHash('sha256').update(`global:${n}`).digest().subarray(0, 8)];
    const strip = (a: Record<string, unknown>) => {
      const { targets: _t, ...rest } = a;
      return JSON.parse(JSON.stringify(rest));
    };
    const SOMEONE = 'CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg';
    const NO_NAME = '3mBhyZQnvSWtKx6kCqTZGXoBUjyUeySPiRsKdfLEnk4Q';
    const FEE_ACCOUNT = '2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa';
    const TIER = 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy';
    const [SYSTEM, TOKEN] = ['11111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'];
    const u64 = (n: number) => [...new Uint8Array(new BigUint64Array([BigInt(n)]).buffer)];
    const le32 = (n: number) => [...new Uint8Array(Uint32Array.of(n).buffer)];
    SHAPES = {
      'the wait cut to zero': { type: 'config', actions: [strip(describeConfigAction({ tag: 3, newTimeLock: 0 }))] },
      'one key of two, with a member added': { type: 'config', actions: [describeConfigAction({ tag: 2, newThreshold: 1 }), describeConfigAction({ tag: 0, newMember: SOMEONE, permissions: 7 })].map(strip) },
      'an upgrade key handed over': {
        type: 'vault',
        actions: [strip(describeInstruction({ programId: 'BPFLoaderUpgradeab1e11111111111111111111111', accounts: [P[0].programData, VAULT, SOMEONE], data: Uint8Array.of(4, 0, 0, 0) }))],
      },
      "a new collector of the venue's share": {
        type: 'vault',
        actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy', SOMEONE], data: Uint8Array.from([...disc('update_amm_config'), 3, 0, 0, 0, 0, 0, 0, 0, 0]) }))],
      },
      // The owner's call, 2026-12-10: fee changes, and money to an address with no name here, are loud too.
      'a trade fee changed': { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, TIER], data: Uint8Array.from([...disc('update_amm_config'), 0, ...u64(3_000)]) }))] },
      "the venue's share of the fee changed": { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, TIER], data: Uint8Array.from([...disc('update_amm_config'), 1, ...u64(500_000)]) }))] },
      "a range tier's trade fee changed": { type: 'vault', actions: [strip(describeInstruction({ programId: P[1].program, accounts: [VAULT, '9makve2QUjz3FpwqHzqioY2DLmiQ73VVtcuYYHnm9kvR'], data: Uint8Array.from([...disc('update_amm_config'), 0, ...le32(2_500)]) }))] },
      // The five fee shapes the independent read found unpinned (M42 to M46, 2026-12-10).
      "a range tier's venue share changed": { type: 'vault', actions: [strip(describeInstruction({ programId: P[1].program, accounts: [VAULT, '9makve2QUjz3FpwqHzqioY2DLmiQ73VVtcuYYHnm9kvR'], data: Uint8Array.from([...disc('update_amm_config'), 1, ...le32(120_000)]) }))] },
      "a swap tier's island share changed": { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, TIER], data: Uint8Array.from([...disc('update_amm_config'), 2, ...u64(40_000)]) }))] },
      'the fee to open a pool changed': { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, TIER], data: Uint8Array.from([...disc('update_amm_config'), 5, ...u64(1_000_000_000)]) }))] },
      'a new swap fee tier': { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, NO_NAME], data: Uint8Array.from([...disc('create_amm_config'), 2, 0, ...u64(2_500), ...u64(120_000), ...u64(40_000), ...u64(150_000_000), ...u64(0)]) }))] },
      "a launch setting that changes its trade fee": { type: 'vault', actions: [strip(describeInstruction({ programId: P[3].program, accounts: [VAULT], data: Uint8Array.from([...disc('update_global'), 1, ...u64(100), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }))] },
      'SOL sent to an address with no name here': { type: 'vault', actions: [strip(describeInstruction({ programId: SYSTEM, accounts: [VAULT, NO_NAME], data: Uint8Array.from([...le32(2), ...u64(5_000_000_000)]) }))] },
      'a token sent to an account with no name here': { type: 'vault', actions: [strip(describeInstruction({ programId: TOKEN, accounts: [FEE_ACCOUNT, 'So11111111111111111111111111111111111111112', NO_NAME, VAULT], data: Uint8Array.from([12, ...u64(5_000_000_000), 9]) }))] },
      "the venue's share collected into an account with no name here": { type: 'vault', actions: [strip(describeInstruction({ programId: P[0].program, accounts: [VAULT, SOMEONE, SOMEONE, TIER, SOMEONE, SOMEONE, SOMEONE, SOMEONE, FEE_ACCOUNT, NO_NAME], data: Uint8Array.from([...disc('collect_protocol_fee'), ...u64(1), ...u64(1)]) }))] },
      'the rent of finished proposals sent to an address with no name here': { type: 'config', actions: [strip(describeConfigAction({ tag: 6, newRentCollector: NO_NAME }))] },
      'SOL sent to the vault\'s own fee account': { type: 'vault', actions: [strip(describeInstruction({ programId: SYSTEM, accounts: [VAULT, FEE_ACCOUNT], data: Uint8Array.from([...le32(2), ...u64(5_000_000_000)]) }))] },
      'a spending limit': { type: 'config', actions: [strip(describeConfigAction({ tag: 4, createKey: NO_NAME, vaultIndex: 0, mint: SYSTEM, amount: 1_000_000_000n, period: 1, members: [SOMEONE], destinations: [] }))] },
    };
  });
  const KEYS_WORDS = "a change to the vault's keys or rules, or to who holds a key or collects a fee";
  /** The live answer with one approved proposal (#39's place) holding `shape`, its wait ending in an hour. */
  const queuedOne = (shape: { type: string; actions: unknown[] }, over: Record<string, unknown> = {}) => {
    const b = clone();
    b.queued = [{ ...b.queued[2], type: shape.type, actions: shape.actions, blocked_by: [], runnable_at: NOW / 1000 + 3_600, can_still_run: true, why_not: null, ...over }];
    return parseVaultQueue(b);
  };

  for (const name of ['the wait cut to zero', 'one key of two, with a member added', 'an upgrade key handed over', "a new collector of the venue's share"]) {
    it(`${name}: loud and amber on the line, and on a pool's warning with when it can run`, () => {
      const q = queuedOne(SHAPES[name]);
      expect(q.state).toBe('ok');
      if (q.state !== 'ok') return;
      expect(q.queued[0].actions.every((a) => a.kind === 'keys')).toBe(true);
      expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: `Includes ${KEYS_WORDS}.`, tone: 'amber' });
      expect(loudNotice(q, NOW / 1000)).toEqual({ line: `Queued in the team's vault: ${KEYS_WORDS}. It can run from ${utc(NOW / 1000 + 3_600)}.`, short: 'Queued in the vault: a key or rule change.', tone: 'amber' });
    });
  }

  it('the live queue today (#18, #37, #39) holds nothing loud: calm, and no warning on a pool', () => {
    const q = parseVaultQueue(ANSWER);
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: null, tone: 'calm' });
    expect(loudNotice(q, NOW / 1000)).toBeNull();
  });

  const FEES_WORDS = 'a change to a fee or to how it is shared';
  const UNNAMED_WORDS = 'money sent to an address this site has no name for';
  const FEES_SHORT = 'Queued in the vault: a fee change.';
  const UNNAMED_SHORT = 'Queued in the vault: money to an unnamed address.';
  const shapes: [string, string, string, string][] = [
    ['a trade fee changed', 'fees', FEES_WORDS, FEES_SHORT],
    ["the venue's share of the fee changed", 'fees', FEES_WORDS, FEES_SHORT],
    ["a range tier's trade fee changed", 'fees', FEES_WORDS, FEES_SHORT],
    ["a range tier's venue share changed", 'fees', FEES_WORDS, FEES_SHORT],
    ["a swap tier's island share changed", 'fees', FEES_WORDS, FEES_SHORT],
    ['the fee to open a pool changed', 'fees', FEES_WORDS, FEES_SHORT],
    ['a new swap fee tier', 'fees', FEES_WORDS, FEES_SHORT],
    ["a launch setting that changes its trade fee", 'fees', FEES_WORDS, FEES_SHORT],
    ['SOL sent to an address with no name here', 'money', UNNAMED_WORDS, UNNAMED_SHORT],
    ['a token sent to an account with no name here', 'money', UNNAMED_WORDS, UNNAMED_SHORT],
    ["the venue's share collected into an account with no name here", 'money', UNNAMED_WORDS, UNNAMED_SHORT],
    ['the rent of finished proposals sent to an address with no name here', 'other', UNNAMED_WORDS, UNNAMED_SHORT],
    ['a spending limit', 'keys', KEYS_WORDS, 'Queued in the vault: a key or rule change.'],
  ];
  for (const [name, kind, words, short] of shapes) {
    it(`${name}: loud and amber on the line, and on a pool's warning with when it can run`, () => {
      const q = queuedOne(SHAPES[name]);
      expect(q.state).toBe('ok');
      if (q.state !== 'ok') return;
      expect(q.queued[0].actions.map((a) => a.kind)).toEqual([kind]);
      expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: `Includes ${words}.`, tone: 'amber' });
      expect(loudNotice(q, NOW / 1000)).toEqual({ line: `Queued in the team's vault: ${words}. It can run from ${utc(NOW / 1000 + 3_600)}.`, short, tone: 'amber' });
    });
  }

  it("SOL sent to the vault's own fee account is a calm count, as #18 and #39 are", () => {
    const q = queuedOne(SHAPES["SOL sent to the vault's own fee account"]);
    expect(q.state).toBe('ok');
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: null, tone: 'calm' });
    expect(loudNotice(q, NOW / 1000)).toBeNull();
  });

  it('two reasons are set apart, each said once, in a fixed order', () => {
    const q = queuedOne({ type: 'vault', actions: [...SHAPES['SOL sent to an address with no name here'].actions, ...SHAPES['a trade fee changed'].actions, ...SHAPES['a token sent to an account with no name here'].actions] });
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: `Includes ${FEES_WORDS}; ${UNNAMED_WORDS}.`, tone: 'amber' });
    expect(loudNotice(q, NOW / 1000)?.line).toBe(`Queued in the team's vault: ${FEES_WORDS}; ${UNNAMED_WORDS}. It can run from ${utc(NOW / 1000 + 3_600)}.`);
  });

  it('a decoded action that does not say whom it pays is not read: a payout is never judged from silence', () => {
    const { paysTo: _p, ...silent } = SHAPES['SOL sent to an address with no name here'].actions[0];
    expect(queuedOne({ type: 'vault', actions: [silent] }).state).toBe('unread');
    expect(queuedOne({ type: 'vault', actions: [{ ...silent, paysTo: [{ address: 'not an address' }] }] }).state).toBe('unread');
  });

  it('a pool switch is loud and amber (C1)', () => {
    const q = queuedOne({ type: 'vault', actions: [{ ...LOOKUP, programId: VENUE_PROGRAMS[0].program, kind: 'switches', decoded: true, say: 'Switch withdrawals off on a pool.', program: 'Swap pool program', name: 'update_pool_status', accounts: [], paysTo: [] }] });
    expect(q.state).toBe('ok');
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: 'Includes a switch on a pool or fee tier.', tone: 'amber' });
  });

  it('a transaction that could not be read is red (C6), on the line and on the warning, with its time', () => {
    const q = queuedOne({ type: 'unreadable', actions: [] }, { why_unreadable: 'it holds no instruction' });
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: 'Includes an instruction this page cannot name.', tone: 'red' });
    expect(loudNotice(q, NOW / 1000)).toEqual({ tone: 'red', line: `Queued in the team's vault: an instruction this page cannot name. It can run from ${utc(NOW / 1000 + 3_600)}.`, short: 'Queued in the vault: an instruction this page cannot name.' });
  });

  it('a proposal whose own state could not be read: treat it as able to run at any time', () => {
    const q = queuedOne({ type: 'unreadable', actions: [] }, { status: 'unreadable', runnable_at: null, why_unreadable: 'the transaction account does not exist' });
    expect(q.state).toBe('ok');
    // One proposal is "It", never "A proposal among them" (the independent read, 2026-12-10).
    expect(loudNotice(q, NOW / 1000)).toMatchObject({ tone: 'red', line: expect.stringMatching(/\. It could not be read: treat it as able to run at any time\.$/) });
  });

  it('a proposal that can no longer run is not counted as queued, and is never loud (C7)', () => {
    const q = queuedOne(SHAPES['the wait cut to zero'], { can_still_run: false, why_not: 'A later change to the vault\'s own rules made it stale: a stale rule change can no longer run.' });
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ loud: null, tone: 'calm', line: expect.stringMatching(/^Nothing was queued at the last read\./) });
    expect(loudNotice(q, NOW / 1000)).toBeNull();
  });

  it('past its wait, the warning says it can be carried out at any time', () => {
    const q = queuedOne(SHAPES['an upgrade key handed over'], { runnable_at: NOW / 1000 - 60 });
    expect(loudNotice(q, NOW / 1000)?.line).toMatch(/Its wait has ended: the vault can carry it out at any time\.$/);
  });

  it('one waiting on an account that does not exist now is never the one that "can run" from a time (CodeRabbit, 2026-12-11)', () => {
    const q = queuedOne(SHAPES['an upgrade key handed over'], { runnable_at: NOW / 1000 - 60, blocked_by: ['CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg'] });
    expect(loudNotice(q, NOW / 1000)?.line).toMatch(/\. It needs an account that does not exist now: as the chain stands, it would fail\.$/);
  });

  it('not approved yet, the warning says the wait it would then have', () => {
    const q = queuedOne(SHAPES['an upgrade key handed over'], { status: 'active', runnable_at: null });
    expect(loudNotice(q, NOW / 1000)?.line).toMatch(/Not approved yet: once approved, it waits 48 hours before it can run\.$/);
  });

  it('nothing read: one quiet line outside the drop-down, never a warning; nothing while the first read is on its way', () => {
    // The independent reads (2026-12-10, -11): silence there looked like a calm day; the line is short.
    const q = parseVaultQueue({ state: 'unread', read_at: NOW });
    expect(loudNotice(q, NOW / 1000)).toEqual({ line: "The team's vault and the venue's programs could not be read just now: something may be queued.", short: 'Vault not read.', tone: 'quiet' });
    expect(queueSummary(q, NOW / 1000).line).toMatch(/That does not mean nothing is queued\.$/);
    expect(loudNotice(null, NOW / 1000)).toBeNull();
  });

  it('three kinds or more: the worst named, the others counted, the list in the drop-down (80 words in red before)', () => {
    const q = queuedOne({ type: 'vault', actions: [...SHAPES['an upgrade key handed over'].actions, ...SHAPES['a trade fee changed'].actions, ...SHAPES['SOL sent to an address with no name here'].actions, { ...LOOKUP, kind: 'unknown' }] });
    const n = loudNotice(q, NOW / 1000);
    expect(n).toEqual({ tone: 'red', line: `Queued in the team's vault: money to an unnamed address, and 3 other kinds of change. It can run from ${utc(NOW / 1000 + 3_600)}.`, short: 'Queued in the vault: money to an unnamed address, and 3 more.' });
    expect(queueSummary(q, NOW / 1000).loud).toBe(`Includes ${KEYS_WORDS}; ${FEES_WORDS}; ${UNNAMED_WORDS}; an instruction this page cannot name.`);
  });

  // The fifth independent read (2026-12-11): money to an address with no name here was said last, and
  // with any other loud kind it was folded into "and N more". A leak is said first.
  it('every loud kind at once stays short: money to an unnamed address first, then a code change when every action is named', () => {
    const shapes = (...names: string[]) => names.flatMap((k) => SHAPES[k].actions);
    const all = shapes('an upgrade key handed over', 'a trade fee changed', 'SOL sent to an address with no name here');
    const code = [{ ...LOOKUP, programId: VENUE_PROGRAMS[0].program, kind: 'upgrade', decoded: true, say: 'Replace the code.', program: 'Swap pool program', name: 'upgrade', accounts: [], paysTo: [] }, { ...LOOKUP, programId: VENUE_PROGRAMS[0].program, kind: 'switches', decoded: true, say: 'Switch withdrawals off on a pool.', program: 'Swap pool program', name: 'update_pool_status', accounts: [], paysTo: [] }];
    const q = queuedOne({ type: 'vault', actions: [...all, ...code] });
    const n = loudNotice(q, NOW / 1000);
    expect(n?.line).toBe(`Queued in the team's vault: money to an unnamed address, and 4 other kinds of change. It can run from ${utc(NOW / 1000 + 3_600)}.`);
    expect(n?.short).toBe('Queued in the vault: money to an unnamed address, and 4 more.');
    expect(n?.line.split(/\s+/).length).toBeLessThanOrEqual(25);
    const named = queuedOne({ type: 'vault', actions: [...shapes('an upgrade key handed over', 'a trade fee changed'), ...code] });
    expect(loudNotice(named, NOW / 1000)?.short).toBe('Queued in the vault: a program code change, and 3 more.');
  });

  // The fifth independent read (2026-12-11): "and N more" counted the rules and a program that
  // differ as more queued changes. They are in the line in full; the count is of queued kinds only.
  it('"and N more" counts only queued kinds: a cut wait and a program that differs are in the line, not the count', () => {
    const q = queuedOne({ type: 'vault', actions: [...SHAPES['SOL sent to an address with no name here'].actions, ...SHAPES['a trade fee changed'].actions] });
    const rules = q.multisig as NonNullable<VaultQueue['multisig']>;
    const loud: VaultQueue = { ...q, multisig: { ...rules, timeLockSecs: 3_600, matchesRegistry: false }, programs: q.programs.map((p, i) => (i === 0 ? { ...p, matchesRegistry: false } : p)) };
    const n = loudNotice(loud, NOW / 1000);
    expect(n?.short).toBe('Queued in the vault: money to an unnamed address, and 1 more.');
    expect(n?.line).toContain('waits 1 hour after approval, not the 48 hours this site states.');
    expect(n?.line).toContain('The swap pool program does not match our record.');
  });
});

describe('a draft is not being voted on', () => {
  it('counted apart: not yet open for votes', () => {
    const b = clone();
    b.queued = [{ ...b.queued[2], status: 'draft', runnable_at: null }];
    const q = parseVaultQueue(b);
    const s = queueSummary(q, NOW / 1000);
    expect(s.line).toMatch(/^1 change queued in the vault: 1 draft not yet open for votes\./);
    expect(s.line).not.toMatch(/voted/);
  });
});

describe('a read older than 20 minutes is never calm', () => {
  it('20 minutes is still calm; past it, amber and said as old', () => {
    const at20 = parseVaultQueue({ ...clone(), read_at: NOW - 20 * 60_000 });
    expect(queueSummary(at20, NOW / 1000).tone).toBe('calm');
    const at21 = parseVaultQueue({ ...clone(), read_at: NOW - 21 * 60_000 });
    const s = queueSummary(at21, NOW / 1000);
    expect(s.tone).toBe('amber');
    expect(s.line).toMatch(/Read from chain 21 minutes ago\. That is longer ago than it should be: it is read every few minutes\.$/);
    expect(isStale(new Date(NOW - 20 * 60_000), NOW / 1000)).toBe(false);
    expect(isStale(new Date(NOW - 20 * 60_000 - 1_000), NOW / 1000)).toBe(true);
    expect(isStale(null, NOW / 1000)).toBe(false);
  });

  it('an empty queue read long ago is amber too', () => {
    const q = parseVaultQueue({ ...clone(), queued: [], read_at: NOW - 30 * 60_000 });
    expect(queueSummary(q, NOW / 1000)).toMatchObject({ tone: 'amber', line: expect.stringMatching(/^Nothing was queued at the last read\. Read from chain 30 minutes ago, so a change proposed since then may only show at the next read\. That is longer ago/) });
  });
});

describe("the programs are dated by their own read", () => {
  it('their slot and time are kept, and their age is counted from that time', () => {
    const q = parseVaultQueue({ ...clone(), read_at: NOW, programs_read_at: NOW - 300_000 });
    expect(q).toMatchObject({ state: 'ok', programsSlot: ANSWER.programs_slot, programsReadAt: new Date(NOW - 300_000) });
    expect(programsAge(q, NOW / 1000)).toBe('5 minutes');
    expect(readAge(q, NOW / 1000)).toBe('under a minute');
  });

  it('rows that say no read of their own are not read; the queue is still said', () => {
    const b = clone();
    delete b.programs_read_at;
    const q = parseVaultQueue(b);
    expect(q.state).toBe('ok');
    expect(q.programs.every((p) => !p.read && !p.matchesRegistry)).toBe(true);
    expect(q).toMatchObject({ programsSlot: null, programsReadAt: null });
    const no502 = parseVaultQueue({ state: 'unread', read_at: NOW, programs: clone().programs });
    expect(no502.programs.every((p) => !p.read)).toBe(true);
  });
});

// ── The independent read of 36b0264a6 + 992a0dcdc (2026-12-10) ─────────────────────────────

describe('a proposal being voted on is told the wait as read (N2)', () => {
  const voting = () => ({ ...(parseVaultQueue(ANSWER) as { queued: QueuedProposal[] }).queued[2], status: 'active', approvals: 1, runnableAt: null, blockedBy: [] }) as QueuedProposal;
  it.each([
    [172_800, 'Once approved, it waits 48 hours before it can run.'],
    [3_600, 'Once approved, it waits 1 hour before it can run.'],
    [0, 'Once approved, it can run at once: the vault has no wait.'],
  ])('a wait of %i seconds', (wait, words) => {
    expect(standing(voting(), 2, NOW / 1000, wait)).toBe(`Being voted on: 1 of 2 approvals. ${words}`);
  });
});

describe("outside the drop-down, silence means a calm day only (N5)", () => {
  const SOMEONE = 'CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg';
  const withRules = (m: Record<string, unknown>, b = clone()) => ((b.multisig = { ...b.multisig, matches_registry: false, ...m }), b);
  const notice = (b: Record<string, unknown>) => loudNotice(parseVaultQueue(b), NOW / 1000);
  it.each([
    ['the wait cut to nothing on chain', { time_lock_secs: 0, problems: ['There is no wait after approval. Our record says 48 hours.'] }, "The team's vault has no wait after approval, not the 48 hours this site states.", 'The vault has no wait, not 48 hours.'],
    ['the wait cut to an hour on chain', { time_lock_secs: 3_600, problems: ['The wait is 1 hour. Our record says 48 hours.'] }, "The team's vault waits 1 hour after approval, not the 48 hours this site states.", 'The vault waits 1 hour, not 48 hours.'],
    // Rules not read again at the end make the queue unread (the page's parse): the cut is still said,
    // with the slot it was read at (CodeRabbit, 2026-12-11).
    ['the wait cut, from a first read not confirmed at the end', { time_lock_secs: 3_600, checked_at_end: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] }, "The team's vault waits 1 hour after approval, not the 48 hours this site states. That was read at slot SLOT and could not be checked again. The vault's queue could not be read just now.", 'The vault waits 1 hour, not 48 hours.'],
    ['one key of two', { threshold: 1, problems: ['It takes 1 of its 2 keys to approve. Our record says 2 of 2.'] }, "The team's vault's keys or rules do not match our record.", "The vault's keys or rules differ from our record."],
  ])('%s: amber', (_name, m, line, short) => {
    const slot = (clone().multisig.read_slot as number).toLocaleString('en-US');
    expect(notice(withRules(m))).toEqual({ line: line.replace('SLOT', slot), short, tone: 'amber' });
  });

  it("a program's upgrade key already moved: amber, the program named", () => {
    const b = clone();
    b.programs[0] = { ...b.programs[0], upgrade_authority: SOMEONE, matches_registry: false, problems: [`Its upgrade key is ${SOMEONE}. Our record says ${b.programs[0].registry_upgrade_authority}.`] };
    expect(notice(b)).toEqual({ line: 'The swap pool program does not match our record.', short: 'The swap pool program differs from our record.', tone: 'amber' });
  });

  it('a program read short is not a difference, and not silence: a quiet line names it', () => {
    const b = clone();
    b.programs[0] = { ...b.programs[0], matches_registry: false, complete: false, problems: ['The code account could not be read whole.'] };
    expect(notice(b)).toEqual({ line: 'The swap pool program could not be read just now.', short: 'Swap pool program not read.', tone: 'quiet' });
  });

  // The independent read (2026-12-11): the pools were silent in these three, where Security says "Not read".
  it.each([
    ['the programs not read, the queue read', (b: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      b.programs = b.programs.map((p: Record<string, unknown>) => ({ ...p, read: false, complete: false, upgrade_authority: null, upgrade_authority_read: false, last_deploy_slot: null, matches_registry: false, problems: [] }));
      b.programs_read_at = null;
      b.programs_slot = null;
    }, "The venue's programs could not be read just now.", 'Programs not read.'],
    ["one program's upgrade key not read", (b: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      b.programs[1] = { ...b.programs[1], upgrade_authority: null, upgrade_authority_read: false, matches_registry: false, complete: false, problems: ['The upgrade key could not be read.'] };
    }, 'The range pool program could not be read just now.', 'Range pool program not read.'],
    ['the programs read, but not dated (behind the vault)', (b: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      b.programs_read_at = null;
      b.programs_slot = null;
    }, "The venue's programs could not be read just now.", 'Programs not read.'],
  ])('%s: one quiet line, never silence', (_name, change, line, short) => {
    const b = clone();
    change(b);
    expect(notice(b)).toEqual({ line, short, tone: 'quiet' });
  });

  it('the programs not read beside something amber: said after it, in the same line', () => {
    const b = withRules({ time_lock_secs: 3_600, problems: ['The wait is 1 hour. Our record says 48 hours.'] });
    b.programs_read_at = null;
    b.programs_slot = null;
    expect(notice(b)).toEqual({ line: "The team's vault waits 1 hour after approval, not the 48 hours this site states. The venue's programs could not be read just now.", short: 'The vault waits 1 hour, not 48 hours.', tone: 'amber' });
  });

  it('a read older than it should be: one quiet line', () => {
    const b = clone();
    b.read_at = NOW - 21 * 60_000;
    b.programs_read_at = NOW - 21 * 60_000;
    expect(notice(b)).toEqual({ line: "The team's vault was last read 21 minutes ago: a change queued since may not show.", short: 'Vault not read recently.', tone: 'quiet' });
    // The drop-down says more.
    expect(queueSummary(parseVaultQueue(b), NOW / 1000).line).toMatch(/That is longer ago than it should be/);
  });

  it("the queue not read, the vault's rules read and as recorded: one quiet line about the queue", () => {
    const b = clone();
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: b.multisig, programs: b.programs, programs_slot: b.programs_slot, programs_read_at: b.programs_read_at });
    expect(loudNotice(q, NOW / 1000)).toEqual({ line: "The queue in the team's vault could not be read just now: something may be queued.", short: 'Vault queue not read.', tone: 'quiet' });
  });

  it('the queue not read, the rules read and cut: amber, and the queue said as not read', () => {
    const b = withRules({ time_lock_secs: 3_600, problems: ['The wait is 1 hour. Our record says 48 hours.'] });
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: b.multisig, programs: b.programs, programs_slot: b.programs_slot, programs_read_at: b.programs_read_at });
    expect(loudNotice(q, NOW / 1000)).toEqual({ line: "The team's vault waits 1 hour after approval, not the 48 hours this site states. The vault's queue could not be read just now.", short: 'The vault waits 1 hour, not 48 hours.', tone: 'amber' });
  });

  it('something loud queued and a program already moved: the queue first, then the program', async () => {
    const { describeConfigAction } = await import('../../../api/_lib/vault-queue.js');
    const { targets: _t, ...cut } = describeConfigAction({ tag: 3, newTimeLock: 0 });
    const b = clone();
    b.queued = [{ ...b.queued[2], type: 'config', actions: [JSON.parse(JSON.stringify(cut))], blocked_by: [], runnable_at: NOW / 1000 + 3_600, can_still_run: true, why_not: null }];
    b.programs[3] = { ...b.programs[3], upgrade_authority: SOMEONE, matches_registry: false, problems: ['Its upgrade key moved.'] };
    const n = notice(b);
    expect(n?.tone).toBe('amber');
    expect(n?.line).toMatch(/^Queued in the team's vault: .* It can run from .*\. The launch program does not match our record\.$/);
  });
});

describe('the read starts as a room, the pools or the sheet loads, before the line asks (the independent read, 2026-12-11)', () => {
  it.each([
    ['/bayla', '', true],
    ['/towelie', '', true],
    ['/pools', '', true],
    ['/swap', '?sheet=add', true],
    ['/', '', false],
    ['/swap', '?sheet=nonsense', false],
    ['/swap', '?sheet=', false],
    ['/swap', '', false],
    ['/security', '', false],
    ['/poolside', '', false],
  ])('%s%s: %s', (path, search, early) => {
    expect(readsVaultEarly(path, search)).toBe(early);
  });

  it('one read, however often it is started; a line that asks next reads nothing more', async () => {
    __resetVaultQueueStore();
    const f = vi.fn(async () => new Response(JSON.stringify(ANSWER), { status: 200 }));
    vi.stubGlobal('fetch', f);
    try {
      startVaultQueueRead();
      startVaultQueueRead();
      expect(f).toHaveBeenCalledTimes(1);
      const { result, unmount } = renderHook(() => useVaultQueue());
      await vi.waitFor(() => expect(result.current?.state).toBe('ok'));
      startVaultQueueRead();
      expect(f).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      vi.unstubAllGlobals();
      __resetVaultQueueStore();
    }
  });

  it('an answer older than a panel would keep is read again when the next page starts the read (CodeRabbit, 2026-12-11)', async () => {
    __resetVaultQueueStore();
    const f = vi.fn(async () => new Response(JSON.stringify(ANSWER), { status: 200 }));
    vi.stubGlobal('fetch', f);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      startVaultQueueRead();
      const { result, unmount } = renderHook(() => useVaultQueue());
      await vi.waitFor(() => expect(result.current?.state).toBe('ok'));
      unmount();
      vi.setSystemTime(Date.now() + 10 * 60_000);
      startVaultQueueRead();
      expect(f).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      __resetVaultQueueStore();
    }
  });
});

// The fourth independent read and CodeRabbit (2026-12-11): a warning on screen is never hidden by an
// older answer, from another server holding an older read, or by a failure that read nothing.
describe('a warning stays until that same part is read again as of its slot (the fifth independent read and CodeRabbit, 2026-12-11)', () => {
  type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const S = NOW / 1000;
  /** Every part of an answer read `d` slots later. */
  const at = (b: Raw, d: number) => {
    b.slot += d;
    b.multisig.read_slot += d;
    b.programs_slot += d;
    b.proposals_slots = { from: b.proposals_slots.from + d, to: b.proposals_slots.to + d };
    return b;
  };
  const cut = (b: Raw = clone()) => {
    b.multisig = { ...b.multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] };
    return b;
  };
  /** Something loud queued: a transaction this page cannot read, approved, its wait ending in an hour. */
  const loud = (b: Raw = clone()) => {
    b.queued = [{ ...b.queued[2], type: 'unreadable', actions: [], why_unreadable: 'it holds no instruction', blocked_by: [], runnable_at: NOW / 1000 + 3_600, can_still_run: true, why_not: null }];
    return b;
  };
  /** The first program's upgrade key handed to someone else: it differs. */
  const moved = (b: Raw = clone()) => {
    Object.assign(b.programs[0], { matches_registry: false, problems: ['Its upgrade key is held by someone else.'] });
    return b;
  };
  /** A newer read that failed after reading the vault's rules and the programs: the queue not read. */
  const failedAfter = (from: Raw) => ({ state: 'unread', read_at: NOW + 60_000, detail: 'x', multisig: from.multisig, programs: from.programs, programs_slot: from.programs_slot, programs_read_at: from.programs_read_at });
  const show = (...answers: unknown[]) => answers.reduce<VaultQueue | null>((shown, b) => mergeVaultQueue(parseVaultQueue(b), shown), null) as VaultQueue;
  const spread = () => { const b = clone(); return b.proposals_slots.to - b.proposals_slots.from; };

  it('the rules: a cut wait stays over an older calm answer, a failure that read nothing, and a newer read of the queue and programs alone; the rules read as of its slot clear it', () => {
    const shown = at(cut(), 10);
    expect(show(shown, clone()).multisig?.timeLockSecs).toBe(3_600);
    expect(show(shown, { state: 'unread', read_at: NOW }).multisig?.timeLockSecs).toBe(3_600);
    const others = at(clone(), 40);
    others.multisig.read_slot -= 40;
    expect(show(shown, others).multisig?.timeLockSecs).toBe(3_600);
    expect(loudNotice(show(shown, others), S)?.short).toBe('The vault waits 1 hour, not 48 hours.');
    expect(show(shown, at(clone(), 10)).multisig?.timeLockSecs).toBe(172_800);
  });

  it('the queue: loud, then a newer read that failed (rules and programs read), then an older calm answer: the warning stays on screen', () => {
    const first = at(loud(), 10);
    const shown = show(first, failedAfter(at(clone(), 20)), clone());
    expect(shown.state).toBe('ok');
    expect(loudNotice(shown, S)).toMatchObject({ tone: 'red', short: 'Queued in the vault: an instruction this page cannot name.' });
    // Its own age: the queue on screen is the one read then.
    expect(shown.readAt?.getTime()).toBe(first.read_at);
  });

  it('the queue: only proposals read as of the slots shown clear it, never a read that answered from earlier', () => {
    const shown = at(loud(), 10 + spread());
    expect(loudNotice(show(shown, at(clone(), 10 + spread() - 1)), S)?.tone).toBe('red');
    expect(loudNotice(show(shown, at(clone(), 10 + 2 * spread())), S)).toBeNull();
  });

  // CodeRabbit at vaultQueue.ts:404 (2026-12-11): another server reads its proposals before the slot
  // a loud one was seen at, then ends with a later multisig read. Its newest slot is the later one,
  // but its list says nothing of the slot shown: the warning stays.
  it('the queue: a newer answer whose proposals were read before the slot shown does not clear it, however late its closing read', () => {
    const shown = at(loud(), 10);
    const late = at(clone(), 20);
    late.proposals_slots = { from: shown.proposals_slots.to - 1, to: shown.proposals_slots.to - 1 };
    const kept = show(shown, late);
    if (kept.state !== 'ok') throw new Error('unread');
    expect(kept.slot).toBe(shown.slot);
    expect(loudNotice(kept, S)?.tone).toBe('red');
    late.proposals_slots = { from: shown.proposals_slots.to, to: shown.proposals_slots.to };
    expect(loudNotice(show(shown, late), S)).toBeNull();
  });

  it('a program: one that differs stays until it is read whole again as of its slot; a newer read that could not read its upgrade key does not clear it (CodeRabbit architecture point 2)', () => {
    const shown = at(moved(), 10);
    const keyUnread = at(clone(), 20);
    Object.assign(keyUnread.programs[0], { upgrade_authority: null, upgrade_authority_read: false, matches_registry: false, problems: ['the upgrade key could not be read'] });
    const kept = show(shown, keyUnread);
    expect(kept.programs[0]?.problems).toEqual(['Its upgrade key is held by someone else.']);
    // Dated by the older read, so never said newer than it is.
    expect(kept.programsSlot).toBe(shown.programs_slot);
    expect(show(shown, clone()).programs[0]?.matchesRegistry).toBe(false);
    expect(show(shown, at(clone(), 20)).programs[0]?.matchesRegistry).toBe(true);
  });

  it('a warning the new answer brings is shown, whatever stays: a second program that differs beside the one kept', () => {
    const second = at(clone(), 20);
    Object.assign(second.programs[1], { matches_registry: false, problems: ['Its upgrade key is held by someone else.'] });
    Object.assign(second.programs[0], { upgrade_authority: null, upgrade_authority_read: false, matches_registry: false, problems: ['the upgrade key could not be read'] });
    const q = show(at(moved(), 10), second);
    expect(q.programs.slice(0, 2).map((p) => p.matchesRegistry)).toEqual([false, false]);
    expect(loudNotice(q, S)?.line).toMatch(/^The .+ and the .+ do not match our record\./);
  });

  it('over a calm screen every answer is taken: a failure is said as not read, an older calm answer shown with its own age', () => {
    expect(show(clone(), { state: 'unread', read_at: NOW }).state).toBe('unread');
    expect(show(at(clone(), 10), clone()).readAt?.getTime()).toBe(NOW);
    expect(show(clone()).state).toBe('ok');
  });

  it('in the store: loud, a newer read that failed, then an older calm answer: the page keeps the warning', async () => {
    __resetVaultQueueStore();
    const answers = [at(loud(), 10), failedAfter(at(clone(), 20)), clone()];
    const f = vi.fn(async () => {
      const b = answers.shift();
      return new Response(JSON.stringify(b), { status: b?.state === 'unread' ? 502 : 200 });
    });
    vi.stubGlobal('fetch', f);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      startVaultQueueRead();
      const { result, unmount } = renderHook(() => useVaultQueue());
      await vi.waitFor(() => expect(loudNotice(result.current, S)?.tone).toBe('red'));
      for (const n of [2, 3]) {
        vi.setSystemTime(Date.now() + 10 * 60_000);
        startVaultQueueRead();
        await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(n));
        await new Promise((ok) => setTimeout(ok, 0));
        expect(loudNotice(result.current, S)?.tone).toBe('red');
      }
      unmount();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      __resetVaultQueueStore();
    }
  });
});

describe('the smaller points (CodeRabbit, 2026-12-11)', () => {
  const S = NOW / 1000;
  it('a read time past what a date can hold is no read time: the answer is not read', () => {
    const b = clone();
    b.read_at = 9_000_000_000_000_000;
    expect(parseVaultQueue(b).state).toBe('unread');
    const p = clone();
    p.programs_read_at = 9_000_000_000_000_000;
    expect(parseVaultQueue(p).programsReadAt).toBeNull();
  });

  it('programs read longer ago than they should be, the queue read now: a quiet line says so', () => {
    const b = clone();
    b.programs_read_at = NOW - 25 * 60_000;
    expect(loudNotice(parseVaultQueue(b), S)).toEqual({ line: "The venue's programs were last read 25 minutes ago.", short: 'Programs not read recently.', tone: 'quiet' });
  });

  it('a warning from a read older than it should be says its age beside it', () => {
    const b = clone();
    b.multisig = { ...b.multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] };
    b.read_at = NOW - 21 * 60_000;
    b.programs_read_at = NOW - 21 * 60_000;
    expect(loudNotice(parseVaultQueue(b), S)).toEqual({
      line: "The team's vault waits 1 hour after approval, not the 48 hours this site states. The team's vault was last read 21 minutes ago: a change queued since may not show.",
      short: 'The vault waits 1 hour, not 48 hours.',
      tone: 'amber',
    });
  });
});
