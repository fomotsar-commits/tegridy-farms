// The page's side of /api/vault-queue. The server's real answer (the mainnet bytes of
// 2026-12-07, through api/_lib/vault-queue.js) is what this parses, so the two cannot drift
// apart. Everything else here is the fail-closed rule: an answer that is not exactly the shape
// the server sends is "unread", and unread never draws a green row or an empty queue.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseVaultQueue, queueSummary, standing, timeLeft, utc, type QueuedProposal } from './vaultQueue';

vi.mock('../../../api/_lib/ratelimit.js', () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true) }));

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
    expect(q.multisig).toMatchObject({ threshold: 2, members: 2, timeLockSecs: 172_800, matchesRegistry: true });
    expect(q.queued[0].actions[0].missing).toEqual(['7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD']);
  });
});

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
  ];
  it.each(cases)('%s is unread', (_name, spoil) => {
    const b = clone();
    spoil(b);
    expect(parseVaultQueue(b)).toEqual({ state: 'unread' });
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

  it('an unread answer is never "nothing queued"', () => {
    const s = queueSummary({ state: 'unread' }, NOW / 1000);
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

  it('the summary counts what is queued and says the loud kinds on screen', () => {
    const s = queueSummary(q(), NOW / 1000);
    expect(s.line).toMatch(/^3 changes queued in the vault: 3 approved and past their wait\. Read from chain .* ago\.$/);
    // Before #39's wait ends: #18 and #37 are past theirs, #39 is not.
    const dec4 = Date.parse('2026-12-04T00:00:00Z') / 1000;
    expect(queueSummary(q(), dec4).line).toMatch(/^3 changes queued in the vault: 3 approved, 2 past their wait\. Read from chain/);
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

  it('never says will, never names the step that carries one out, no em dash', () => {
    const r = q();
    const text = [
      ...r.queued.flatMap((p) => [standing(p, 2, NOW / 1000), standing(p, 2, 0), ...p.actions.map((a) => a.say)]),
      queueSummary(r, NOW / 1000).line,
      queueSummary({ state: 'unread' }, 0).line,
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
