// The page's side of /api/vault-queue. The server's real answer (the mainnet bytes of
// 2026-12-07, through api/_lib/vault-queue.js) is what this parses, so the two cannot drift
// apart. Everything else here is the fail-closed rule: an answer that is not exactly the shape
// the server sends is "unread", and unread never draws a green row or an empty queue.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fetchVaultQueue, notReadRows, parseVaultQueue, queueSummary, readAge, standing, timeLeft, utc, waitWords, type QueuedProposal } from './vaultQueue';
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
    expect(q.state === 'ok' && q.programs[0].matchesRegistry).toBe(false);
  });

  it('a row with a problem listed is not green, whatever its flag says', () => {
    const b = clone();
    b.programs[3].problems = ['the program account is not executable'];
    const q = parseVaultQueue(b);
    expect(q.state === 'ok' && q.programs[3].matchesRegistry).toBe(false);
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
    const s = queueSummary({ state: 'unread', readAt: null, multisig: null, programs: notReadRows() }, NOW / 1000);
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
    expect(s.line).toMatch(/^3 changes queued in the vault: 3 approved and past their wait, 1 waiting on an account that does not exist now\. Read from chain .* ago\.$/);
    // Before #39's wait ends: #18 and #37 are past theirs, #39 is not.
    const dec4 = Date.parse('2026-12-04T00:00:00Z') / 1000;
    expect(queueSummary(q(), dec4).line).toMatch(/^3 changes queued in the vault: 3 approved, 2 past their wait, 1 waiting on an account that does not exist now\. Read from chain/);
    expect(s.loud).toBeNull(); // a buffer close, a rent collector and a SOL wrap: no code change, no switch, nothing raw
    const b = clone();
    b.queued[2].actions[0] = { ...b.queued[2].actions[0], kind: 'upgrade', name: 'upgrade', say: 'Replace the code of the swap pool program.' };
    const loud = queueSummary(parseVaultQueue(b), NOW / 1000);
    expect(loud).toMatchObject({ tone: 'amber', loud: 'Includes a program code change.' });
  });

  it('nothing queued is said only from a read that returned', () => {
    const b = clone();
    b.queued = [];
    expect(queueSummary(parseVaultQueue(b), NOW / 1000).line).toMatch(/^Nothing is queued in the vault\. Read from chain .* ago\.$/);
  });

  it('a read that did not reach the oldest proposals never says nothing is queued in the vault', () => {
    const b = clone();
    b.queued = [];
    b.scanned = { from: 2, to: 1001 };
    const s = queueSummary(parseVaultQueue(b), NOW / 1000);
    expect(s.line).toMatch(/^Nothing is queued among proposals #2 to #1001\. Proposals before #2 were not read\. Read from chain .* ago\.$/);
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

  it('a list whose batches all answered at one slot keeps the plain line', () => {
    const b = clone();
    b.queued = [];
    expect(b.proposals_slots.from).toBe(b.proposals_slots.to);
    expect(queueSummary(parseVaultQueue(b), NOW / 1000).line).toMatch(/^Nothing is queued in the vault\. Read from chain .* ago\.$/);
  });

  it('a wait of zero is no wait, and a short one is said in seconds', () => {
    expect(waitWords(0)).toBeNull();
    expect(waitWords(45)).toBe('45 seconds');
    expect(waitWords(172_800)).toBe('2 days');
  });

  it('never says will, never names the step that carries one out, no em dash', () => {
    const r = q();
    const text = [
      ...r.queued.flatMap((p) => [standing(p, 2, NOW / 1000), standing(p, 2, 0), ...p.actions.map((a) => a.say)]),
      queueSummary(r, NOW / 1000).line,
      queueSummary({ state: 'unread', readAt: null, multisig: null, programs: notReadRows() }, 0).line,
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
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'the read ran out of time', programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.programs.map((p) => [p.id, p.read, p.matchesRegistry])).toEqual(IDS.map((id) => [id, true, true]));
  });

  it("a 502 carrying the rows: the page's read keeps them", async () => {
    const body = { state: 'unread', read_at: NOW, detail: 'the read ran out of time', programs: clone().programs };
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
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', programs: b.programs });
    expect(q.programs.map((p) => [p.id, p.read])).toEqual(IDS.map((id) => [id, false]));
  });
});

describe("the vault's own rules are their own read: a queue that was not read never hides them", () => {
  /** The live multisig with its wait cut from 2 days to 1 hour, as the server says it. */
  const cut = () => ({ ...clone().multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['timeLock is 3600, the registry says 172800'] });
  const NOT_READ_MULTISIG = { address: 'EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK', vault: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', read: false, threshold: null, members: null, time_lock_secs: null, config_authority: null, transaction_index: null, stale_transaction_index: null, matches_registry: false, problems: [], read_slot: null, checked_at_end: false };

  it('the queue was not read but the multisig was: its rules are kept, a cut wait and all', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'the chain answered HTTP 503', multisig: cut(), programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ vault: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', threshold: 2, members: 2, timeLockSecs: 3_600, matchesRegistry: false, problems: ['timeLock is 3600, the registry says 172800'] });
  });

  it("a 502 carrying the vault's rules: the page's read keeps them", async () => {
    const body = { state: 'unread', read_at: NOW, detail: 'the chain answered HTTP 503', multisig: cut(), programs: clone().programs };
    const q = await fetchVaultQueue((async () => new Response(JSON.stringify(body), { status: 502 })) as typeof fetch);
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ timeLockSecs: 3_600, matchesRegistry: false });
  });

  it('the multisig was not read: no rules are said', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: NOT_READ_MULTISIG, programs: clone().programs });
    expect(q.multisig).toBeNull();
  });

  // Built when each case runs: the server's answer is read in beforeAll.
  it.each([
    ['a not-read multisig that claims a wait', () => ({ ...NOT_READ_MULTISIG, time_lock_secs: 172_800, threshold: 2, members: 2 })],
    ['a read multisig without its wait', () => { const m: Record<string, unknown> = { ...clone().multisig }; delete m.time_lock_secs; return m; }],
    ['a read multisig whose vault is cut short', () => ({ ...clone().multisig, vault: 'GRMtSxgs…' })],
    ['no multisig at all', () => undefined],
  ])('%s: no rules are said', (_name, multisig) => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: multisig(), programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.multisig).toBeNull();
  });

  it('the server could not be reached: no rules are said', async () => {
    const q = await fetchVaultQueue((async () => { throw new TypeError('offline'); }) as typeof fetch);
    expect(q.multisig).toBeNull();
  });

  it("the line says the queue was not read, not that the vault did not answer, when the vault's rules were read", () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: clone().multisig, programs: clone().programs });
    expect(queueSummary(q, NOW / 1000)).toEqual({ line: "Not read: the vault's queue could not be read just now. That does not mean nothing is queued.", loud: null, tone: 'amber' });
  });
});

describe('every answer says when it was read: a row is a match as of then, never a check made now', () => {
  it('an unread answer keeps the time the server read it', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW - 60_000, detail: 'x', multisig: clone().multisig, programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.readAt?.getTime()).toBe(NOW - 60_000);
    expect(q.programs.every((p) => p.read)).toBe(true);
    expect(q.multisig).not.toBeNull();
  });

  it('an unread answer that does not say when it was read keeps nothing that could be drawn as a match', () => {
    const q = parseVaultQueue({ state: 'unread', detail: 'x', multisig: clone().multisig, programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.readAt).toBeNull();
    expect(q.multisig).toBeNull();
    expect(q.programs.map((p) => p.read)).toEqual([false, false, false, false]);
  });

  it('a good answer is aged from its read, not from when the page got it', () => {
    const q = parseVaultQueue({ ...clone(), read_at: NOW - 600_000 });
    expect(readAge(q, NOW / 1000)).toBe('10 minutes');
    expect(readAge(null, NOW / 1000)).toBeNull();
    expect(readAge({ state: 'unread', readAt: null, multisig: null, programs: notReadRows() }, NOW / 1000)).toBeNull();
  });
});

describe('rules read at the start of a check, and not read again at its end, are said as such', () => {
  it('a queue not read beside rules read once: the rules are kept, marked as not checked again', () => {
    const q = parseVaultQueue({ state: 'unread', read_at: NOW, detail: 'x', multisig: { ...clone().multisig, checked_at_end: false }, programs: clone().programs });
    expect(q.state).toBe('unread');
    expect(q.multisig).toMatchObject({ matchesRegistry: true, checkedAtEnd: false, readSlot: ANSWER.slot });
  });
});
