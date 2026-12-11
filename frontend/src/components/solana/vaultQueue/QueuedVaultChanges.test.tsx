// The queued-changes panel and the live Solana card, drawn from the server's real answer (the
// mainnet bytes of 2026-12-07). The rules an LP relies on: what is queued is on screen in one
// line and listed one press away, every address whole, an instruction it cannot name shown as
// raw bytes, a row green only when the chain agrees with the record, an unread read never drawn
// as "nothing queued" or as green, and nothing on the panel that could carry a proposal out.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within, cleanup, waitFor } from '@testing-library/react';
import { QueuedVaultChanges, QueuedVaultWarning } from './QueuedVaultChanges';
import { SolanaVenueLive } from './SolanaVenueLive';
import { __resetVaultQueueStore } from '../../../lib/solana/vaultQueue';

vi.mock('../../../../api/_lib/ratelimit.js', () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true), takeGlobalToken: vi.fn(async () => true) }));
vi.mock('../../ArtImg', () => ({ ArtImg: () => null }));

const NOW = Date.parse('2026-12-07T21:00:00Z');
let ANSWER: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  const { readVaultQueue, __resetVaultQueue } = await import('../../../../api/_lib/vault-queue.js');
  const { chain } = await import('../../../../api/__tests__/__fixtures__/vault-queue/chain.js');
  __resetVaultQueue();
  ANSWER = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: chain().fetchImpl, env: { SOLANA_RPC_URL: 'https://rpc.test' }, nowMs: () => NOW })));
});

function serve(body: unknown, status = 200) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }));
  return calls;
}

beforeEach(() => {
  __resetVaultQueueStore();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('QueuedVaultChanges', () => {
  it('says what is queued in one line, and lists each proposal with its whole addresses one press away', async () => {
    const calls = serve(ANSWER);
    const { container } = render(<QueuedVaultChanges />);
    expect(await screen.findByText(/^3 changes queued in the vault: 3 approved and past their wait; 1 of them needs an account that does not exist now\. Read from chain/)).toBeInTheDocument();
    expect(calls).toEqual(['/api/vault-queue']);
    const rows = container.querySelectorAll('[data-testid="vault-proposal"]');
    expect([...rows].map((r) => r.getAttribute('data-index'))).toEqual(['18', '37', '39']);
    const r18 = within(rows[0] as HTMLElement);
    expect(r18.getByText(/Close 7ZSMwH3NXcJE2Am2Xui2TnziDUz56orwqBKcHeVevHuD and send its SOL to CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg/)).toBeInTheDocument();
    expect(r18.getByText(/At the read, this account did not exist/)).toBeInTheDocument();
    // #18's buffer is gone: it would fail as the chain stands, and it never says it can run now.
    expect(r18.getByText(/as the chain stands it would fail/)).toBeInTheDocument();
    expect(r18.queryByText(/the vault can carry it out at any time/)).toBeNull();
    expect(within(rows[2] as HTMLElement).getByText(/the vault can carry it out at any time/)).toBeInTheDocument();
    // The list sits in a closed drop-down: on screen is the heading and the line.
    expect(container.querySelector('details[data-testid="vault-queue-list"]')?.hasAttribute('open')).toBe(false);
  });

  it('offers nothing to press but the drop-down, and never names the step that carries one out', async () => {
    serve(ANSWER);
    const { container } = render(<QueuedVaultChanges />);
    await screen.findByText(/changes queued in the vault/);
    expect(container.querySelectorAll('a, button, form, input')).toHaveLength(0);
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/execut/i);
    expect(text).not.toMatch(/\bwill\b/i);
    expect(text).not.toContain('—');
  });

  it('an instruction it cannot name is shown raw, and said on screen before the list is opened', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.queued[2].actions.push({
      program: null,
      programId: 'Stake11111111111111111111111111111111111111',
      name: null,
      kind: 'unknown',
      say: 'Not decoded: an instruction to program Stake11111111111111111111111111111111111111 that this page cannot name. Its program, accounts and bytes are shown as they are.',
      accounts: [{ address: 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd', label: "the team's vault" }],
      dataHex: '0900000007',
      decoded: false,
    });
    serve(b);
    const { container } = render(<QueuedVaultChanges />);
    expect(await screen.findByTestId('vault-queue-loud')).toHaveTextContent('Includes an instruction this page cannot name.');
    const raw = container.querySelector('[data-testid="vault-action-raw"]') as HTMLElement;
    expect(raw).toHaveTextContent('Bytes: 0900000007');
    expect(raw).toHaveTextContent('Program: Stake11111111111111111111111111111111111111');
  });

  it('an unread queue says so, and is never drawn as empty', async () => {
    serve({ state: 'unread', detail: 'the chain answered HTTP 503' }, 502);
    const { container } = render(<QueuedVaultChanges />);
    expect(await screen.findByText(/^Not read: we could not read the vault just now\. That does not mean nothing is queued\.$/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Nothing is queued/);
    expect(container.querySelector('[data-testid="vault-queue-list"]')).toBeNull();
  });

  it('the age on screen moves while the panel is open, and a newer answer is aged from now, not from when the panel first drew', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    // Nothing queued, so nothing counts down; the server's cache answers with a read 2 minutes old.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...ANSWER, queued: [], read_at: Date.now() - 120_000 }))));
    render(<QueuedVaultChanges />);
    expect(await screen.findByText('Nothing was queued at the last read. Read from chain 2 minutes ago, so a change proposed since then may only show at the next read.')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByTestId('vault-queue-line')).toHaveTextContent('Nothing was queued at the last read. Read from chain 3 minutes ago, so a change proposed since then may only show at the next read.');
    // The page asks again at 3 minutes and gets a newer read, again 2 minutes old.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000 + 1_000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('vault-queue-line')).toHaveTextContent('Nothing was queued at the last read. Read from chain 2 minutes ago, so a change proposed since then may only show at the next read.');
  });

  it('the list says the slot its proposals stood at, and the slot the rules were read again at', async () => {
    const b = { ...ANSWER, proposals_slots: { from: 400_000_001, to: 400_000_001 }, multisig: { ...ANSWER.multisig, read_slot: 400_000_004 }, slot: 400_000_004 };
    serve(b);
    const { container } = render(<QueuedVaultChanges />);
    await screen.findByText(/changes queued in the vault/);
    const list = container.querySelector('[data-testid="vault-queue-list"]');
    expect(list).toHaveTextContent("Proposals as they stood at slot 400,000,001. The vault's rules were read again at slot 400,000,004, after the list, and had not changed.");
    expect(list).not.toHaveTextContent('Read up to slot');
  });

  it.each([
    ['a pool', 'pools'],
    ['the trust card', 'trust'],
  ] as const)('on %s, an empty list read in batches at different slots says so on the line itself, not in the drop-down', async (_, where) => {
    serve({ ...ANSWER, queued: [], proposals_slots: { from: 400_000_001, to: 400_000_003 } });
    const { container } = render(<QueuedVaultChanges where={where} />);
    const line = await screen.findByTestId('vault-queue-line');
    await waitFor(() => expect(line).toHaveTextContent(/^Nothing was queued at the last read\. Read from chain in batches .* ago, so a change proposed during that read may only show at the next one\.$/));
    expect(container.textContent).not.toMatch(/Nothing is queued/);
  });

  it('proposals read in batches at different slots are said as a range, never as one slot', async () => {
    serve({ ...ANSWER, proposals_slots: { from: 400_000_001, to: 400_000_003 }, multisig: { ...ANSWER.multisig, read_slot: 400_000_004 }, slot: 400_000_004 });
    const { container } = render(<QueuedVaultChanges />);
    await screen.findByText(/changes queued in the vault/);
    const list = container.querySelector('[data-testid="vault-queue-list"]');
    expect(list).toHaveTextContent('Proposals were read in batches from slot 400,000,001 to slot 400,000,003, so one opened in between may only show at the next read.');
    expect(list).not.toHaveTextContent('as they stood');
  });

  it('a wait read from chain that is not the one the site states is said on screen, with how long ago it was read', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig.time_lock_secs = 3_600;
    b.read_at = NOW - 180_000;
    serve(b);
    render(<QueuedVaultChanges />);
    const wait = await screen.findByTestId('vault-queue-wait');
    expect(wait).toHaveTextContent("The vault's wait was 1 hour after approval when read 3 minutes ago, not the 48 hours this site states.");
    expect(wait).toHaveAttribute('data-tone', 'amber');
    expect(wait).not.toHaveTextContent('read now');
  });

  it('a wait read as zero is said as no wait, never as under a minute', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig.time_lock_secs = 0;
    serve(b);
    const { container } = render(<QueuedVaultChanges />);
    const wait = await screen.findByTestId('vault-queue-wait');
    expect(wait).toHaveTextContent('When read under a minute ago, the vault had no wait: an approved change could run at once, not after the 48 hours this site states.');
    expect(wait).not.toHaveTextContent('no wait now');
    expect(container.textContent).toMatch(/Each one can run as soon as it is approved: there is no wait/);
    // "Read from chain under a minute ago" is a time since; the wait itself is never said that way.
    expect(container.textContent).not.toMatch(/(waits|is) under a minute/);
  });
});

describe('SolanaVenueLive', () => {
  it('draws the vault and the four programs green when the chain agrees with the record, every address whole', async () => {
    serve(ANSWER);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const rows = [...container.querySelectorAll('[data-testid="venue-program"]')];
    expect(rows.map((r) => [r.getAttribute('data-id'), r.getAttribute('data-tone')])).toEqual([
      ['cp-swap-program-restart', 'ok'],
      ['range-clmm-program', 'ok'],
      ['bayla-ladder-program', 'ok'],
      ['tegridy-launch-program-restart', 'ok'],
    ]);
    expect(rows[0]).toHaveTextContent('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');
    expect(rows[0]).toHaveTextContent("Can change its code: the team's vault");
    // On the row: a green row is a match as of the slot read, not now (CodeRabbit, 2026-12-11).
    for (const r of rows) expect(r).toHaveTextContent(`Read at slot ${(ANSWER.programs_slot as number).toLocaleString('en-US')}.`);
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveAttribute('data-tone', 'ok');
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveTextContent('2 of its 2 keys must approve an action, then it waits 48 hours before it can run.');
    // The venue's voice: the program ids' internal names never reach the page.
    expect(container.textContent).not.toMatch(/tegridy/i);
  });

  it('a program whose key moved is amber and says both values; it is never green', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.programs[0].upgrade_authority = 'CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg';
    b.programs[0].matches_registry = false;
    b.programs[0].problems = ['Its upgrade key is CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg. Our record says GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd.'];
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const row = container.querySelector('[data-id="cp-swap-program-restart"]') as HTMLElement;
    expect(row).toHaveAttribute('data-tone', 'differs');
    expect(row).toHaveTextContent('Differed from our record under a minute ago');
    expect(row).not.toHaveTextContent(/Match(es|ed) our record/);
    expect(row).toHaveTextContent('Can change its code: CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg');
    expect(row).toHaveTextContent('Our record says GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd.');
  });

  it('a key that was not read says not read, never that no one can change the code', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    Object.assign(b.programs[1], { upgrade_authority: null, upgrade_authority_read: false, matches_registry: false, problems: ['the upgrade key could not be read'] });
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const row = container.querySelector('[data-id="range-clmm-program"]') as HTMLElement;
    // It did not differ: it was not read (the independent read, 2026-12-11).
    expect(row).toHaveAttribute('data-tone', 'unread');
    expect(row).toHaveTextContent('– Not read');
    expect(row).not.toHaveTextContent('Differed');
    expect(row).toHaveTextContent('Can change its code: not read');
    expect(row).not.toHaveTextContent(/no one can change its code/);
  });

  it('a vault with no wait says so, never under a minute', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig.time_lock_secs = 0;
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveTextContent('2 of its 2 keys must approve an action, then it can run at once: there is no wait.');
  });

  it('an unread read draws nothing green', async () => {
    serve({ state: 'unread' }, 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/^Not read: we could not read the vault just now/);
    expect(container.querySelectorAll('[data-tone="ok"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/Match(es|ed) our record/);
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveAttribute('data-tone', 'unread');
    // The four program rows are still there, each not read.
    const rows = [...container.querySelectorAll('[data-testid="venue-program"]')];
    expect(rows.map((r) => r.getAttribute('data-tone'))).toEqual(['unread', 'unread', 'unread', 'unread']);
  });

  it('the queue was not read: the four program rows still say what was read', async () => {
    serve({ state: 'unread', read_at: NOW - 120_000, detail: 'the read ran out of time', programs: ANSWER.programs, programs_slot: ANSWER.programs_slot, programs_read_at: NOW - 120_000 }, 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/^Not read: we could not read the vault just now/);
    const rows = [...container.querySelectorAll('[data-testid="venue-program"]')];
    expect(rows.map((r) => [r.getAttribute('data-id'), r.getAttribute('data-tone')])).toEqual([
      ['cp-swap-program-restart', 'ok'],
      ['range-clmm-program', 'ok'],
      ['bayla-ladder-program', 'ok'],
      ['tegridy-launch-program-restart', 'ok'],
    ]);
    expect(rows[0]).toHaveTextContent("Can change its code: the team's vault");
    // Dated from the 502's own read, not from when the page got it.
    for (const r of rows) expect(r).toHaveTextContent('Matched our record 2 minutes ago');
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveAttribute('data-tone', 'unread');
  });

  it('nothing reached the page: the four program rows are there, each not read, every address whole', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/^Not read: we could not read the vault just now/);
    const rows = [...container.querySelectorAll('[data-testid="venue-program"]')];
    expect(rows.map((r) => [r.getAttribute('data-id'), r.getAttribute('data-tone')])).toEqual([
      ['cp-swap-program-restart', 'unread'],
      ['range-clmm-program', 'unread'],
      ['bayla-ladder-program', 'unread'],
      ['tegridy-launch-program-restart', 'unread'],
    ]);
    for (const r of rows) {
      expect(r).toHaveTextContent('Not read');
      expect(r).toHaveTextContent('Can change its code: not read.');
      expect(r).not.toHaveTextContent(/Match(es|ed) our record|Differ(s|ed) from our record|no one can change/);
    }
    expect(rows[0]).toHaveTextContent('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');
    expect(rows[3]).toHaveTextContent('64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2');
  });

  it('a program row the server could not read says not read, beside the rows it did', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    Object.assign(b.programs[2], { read: false, is_program: false, upgrade_authority: null, upgrade_authority_read: false, last_deploy_slot: null, matches_registry: false, problems: [] });
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const rows = [...container.querySelectorAll('[data-testid="venue-program"]')];
    expect(rows.map((r) => r.getAttribute('data-tone'))).toEqual(['ok', 'ok', 'unread', 'ok']);
    expect(rows[2]).toHaveTextContent('Can change its code: not read.');
  });
});

describe("the vault's rules stay on screen when only the queue was not read", () => {
  /** A 502 whose multisig was read with its wait cut from 48 hours to 1 hour. */
  const cut502 = () => ({
    state: 'unread',
    read_at: NOW,
    detail: 'the chain answered HTTP 503',
    // As the server sends it when the scan failed: read at the start, not read again at the end.
    multisig: { ...ANSWER.multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'], checked_at_end: false },
    programs: ANSWER.programs,
    programs_slot: ANSWER.programs_slot,
    programs_read_at: NOW,
  });

  it('the trust card says the vault as read: amber, its cut wait and what differs', async () => {
    serve(cut502(), 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText("Not read: we could not read the vault's queue just now. That does not mean nothing is queued.");
    const vault = container.querySelector('[data-testid="venue-vault"]');
    expect(vault).toHaveAttribute('data-tone', 'differs');
    expect(vault).toHaveTextContent('2 of its 2 keys must approve an action, then it waits 1 hour before it can run.');
    expect(vault).toHaveTextContent('The wait is 1 hour. Our record says 48 hours.');
    expect(vault).toHaveTextContent('GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd');
    expect(vault).toHaveTextContent(`Read at slot ${ANSWER.multisig.read_slot.toLocaleString('en-US')}, but it could not be read again at the end of this check.`);
    expect(container.querySelector('[data-testid="vault-queue-list"]')).toBeNull();
  });

  it('rules that matched when first read, and could not be read again, are never drawn green', async () => {
    serve({ ...cut502(), multisig: { ...ANSWER.multisig, checked_at_end: false } }, 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText("Not read: we could not read the vault's queue just now. That does not mean nothing is queued.");
    const vault = container.querySelector('[data-testid="venue-vault"]');
    expect(vault).toHaveAttribute('data-tone', 'earlier');
    expect(vault).toHaveTextContent('Not checked again');
    expect(vault).not.toHaveTextContent(/Match(es|ed) our record/);
    expect(vault).toHaveTextContent('2 of its 2 keys must approve an action, then it waits 48 hours before it can run.');
    expect(vault).toHaveTextContent('could not be read again at the end of this check');
  });

  it('the pool disclosure still says the cut wait on screen, as read at its slot and not checked again', async () => {
    serve(cut502(), 502);
    const { container } = render(<QueuedVaultChanges />);
    const at = ANSWER.multisig.read_slot.toLocaleString('en-US');
    const wait = await screen.findByTestId('vault-queue-wait');
    expect(wait).toHaveTextContent(`The vault's wait was 1 hour after approval when read at slot ${at}, not the 48 hours this site states. It could not be read again at the end of this check.`);
    expect(wait).not.toHaveTextContent('read now');
    expect(container.textContent).not.toMatch(/Nothing is queued/);
    expect(container.querySelector('[data-testid="vault-queue-list"]')).toBeNull();
  });

  it('a wait removed altogether is said too', async () => {
    const b = cut502();
    b.multisig = { ...b.multisig, time_lock_secs: 0, problems: ['There is no wait after approval. Our record says 48 hours.'] };
    serve(b, 502);
    render(<QueuedVaultChanges />);
    const at = ANSWER.multisig.read_slot.toLocaleString('en-US');
    const wait = await screen.findByTestId('vault-queue-wait');
    expect(wait).toHaveTextContent(`When read at slot ${at}, the vault had no wait: an approved change could run at once, not after the 48 hours this site states. It could not be read again at the end of this check.`);
    expect(wait).not.toHaveTextContent('no wait now');
  });

  it('the wait is said inside the panel’s one polite status region: a wait removed between two unread reads is announced', async () => {
    // CodeRabbit (2026-12-10): the line said the same "Not read" both times, and the wait, outside any
    // live region, changed without a word to a screen reader.
    serve(cut502(), 502);
    render(<QueuedVaultChanges />);
    const wait = await screen.findByTestId('vault-queue-wait');
    const status = screen.getByTestId('vault-queue-status');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toContainElement(wait);
    expect(status).toContainElement(screen.getByTestId('vault-queue-line'));
    expect(screen.getByTestId('vault-queue-line')).not.toHaveAttribute('role'); // one region, not two
  });

  it('the multisig was not read either: the vault row is not read, and no wait is said', async () => {
    serve({ ...cut502(), multisig: { ...ANSWER.multisig, read: false, threshold: null, members: null, time_lock_secs: null, config_authority: null, transaction_index: null, stale_transaction_index: null, matches_registry: false, problems: [] } }, 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/^Not read: we could not read the vault just now/);
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveAttribute('data-tone', 'unread');
    expect(container.querySelector('[data-testid="vault-queue-wait"]')).toBeNull();
    // With no read of the vault there is no first read to be no earlier than (CodeRabbit, 2026-12-10).
    const how = [...container.querySelectorAll('details')].at(-1)?.textContent ?? '';
    expect(how).toContain(`The programs were read at slot ${ANSWER.programs_slot.toLocaleString('en-US')}. An answer from a node more than three minutes behind is never used.`);
    expect(how).not.toMatch(/first read of the vault/);
  });
});

describe('a match is said as of its read, never as a check made now', () => {
  it('on the trust card, every green row says how long ago it matched, and the age moves while the card is open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    serve({ ...ANSWER, read_at: NOW - 180_000, programs_read_at: NOW - 180_000 });
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const rows = () => [...container.querySelectorAll('[data-testid="venue-vault"], [data-testid="venue-program"]')];
    expect(rows()).toHaveLength(5);
    for (const r of rows()) {
      expect(r).toHaveAttribute('data-tone', 'ok');
      expect(r).toHaveTextContent('Matched our record 3 minutes ago');
    }
    expect(container.textContent).not.toMatch(/Matches our record|read live/);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('The Solana venue, read from chain');
    expect([...container.querySelectorAll('details')].at(-1)?.textContent).toMatch(/a green row is a match as of that read, not a check made as you look/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    for (const r of rows()) expect(r).toHaveTextContent('Matched our record 4 minutes ago');
  });

  it('a 502 that does not say when it was read draws nothing green, and says no wait', async () => {
    serve({ state: 'unread', detail: 'x', multisig: ANSWER.multisig, programs: ANSWER.programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at }, 502);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/^Not read: we could not read the vault just now/);
    expect(container.querySelectorAll('[data-tone="ok"]')).toHaveLength(0);
    expect([...container.querySelectorAll('[data-testid="venue-program"]')].map((r) => r.getAttribute('data-tone'))).toEqual(['unread', 'unread', 'unread', 'unread']);
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveAttribute('data-tone', 'unread');
  });

  it('on a pool, a wait that matches the site is said too, with how long ago it was read', async () => {
    serve({ ...ANSWER, read_at: NOW - 180_000 });
    render(<QueuedVaultChanges />);
    const wait = await screen.findByTestId('vault-queue-wait');
    expect(wait).toHaveTextContent("The vault's wait was 48 hours, as this site states, when read 3 minutes ago.");
    expect(wait).toHaveAttribute('data-tone', 'calm');
  });

  it('a matching wait not read again at the end is said at its slot, never by age', async () => {
    serve({ state: 'unread', read_at: NOW - 180_000, detail: 'x', multisig: { ...ANSWER.multisig, checked_at_end: false }, programs: ANSWER.programs, programs_slot: ANSWER.programs_slot, programs_read_at: ANSWER.programs_read_at }, 502);
    render(<QueuedVaultChanges />);
    const wait = await screen.findByTestId('vault-queue-wait');
    const at = ANSWER.multisig.read_slot.toLocaleString('en-US');
    expect(wait).toHaveTextContent(`The vault's wait was 48 hours, as this site states, when read at slot ${at}. It could not be read again at the end of this check.`);
    expect(wait).not.toHaveTextContent(/ago/);
  });

  it('on the trust card the vault row says the wait, so the panel under it does not say a matching one again', async () => {
    serve(ANSWER);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    expect(container.querySelector('[data-testid="vault-queue-wait"]')).toBeNull();
  });
});

// ── Round 12: the independent read at 390 and CodeRabbit's review of 04afaeaa4 ──────────────

describe('round 12: what the panel and the card say', () => {
  it("the small print says a queued rules change can shorten the wait, with a space before 'Proposals'", async () => {
    serve(ANSWER);
    const { container } = render(<QueuedVaultChanges />);
    await screen.findByText(/changes queued in the vault/);
    const small = container.querySelector('[data-testid="vault-queue-list"]')?.textContent ?? '';
    expect(small).toMatch(/A queued change to the vault's own rules can shorten that wait/);
    expect(small).toMatch(/raw bytes\. Proposals as they stood at slot/);
    expect(small).toMatch(/Each one waits 48 hours after its approval/);
  });

  it('on the trust card, a cut wait is said in the panel too, not only in the vault row (Q1)', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig = { ...b.multisig, time_lock_secs: 3_600, matches_registry: false, problems: ['The wait is 1 hour. Our record says 48 hours.'] };
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const wait = container.querySelector('[data-testid="vault-queue"] [data-testid="vault-queue-wait"]');
    expect(wait).toHaveAttribute('data-tone', 'amber');
    expect(wait).toHaveTextContent("The vault's wait was 1 hour after approval when read under a minute ago, not the 48 hours this site states.");
  });

  it("the program rows are dated by their own read, the vault row by the vault's", async () => {
    serve({ ...ANSWER, read_at: NOW, programs_read_at: NOW - 300_000 });
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    for (const r of container.querySelectorAll('[data-testid="venue-program"]')) expect(r).toHaveTextContent('Matched our record 5 minutes ago');
    expect(container.querySelector('[data-testid="venue-vault"]')).toHaveTextContent('Matched our record under a minute ago');
    expect([...container.querySelectorAll('details')].at(-1)?.textContent).toContain(`The programs were read at slot ${ANSWER.programs_slot.toLocaleString('en-US')}, no earlier than this check's first read of the vault. An answer from a node more than three minutes behind is never used.`);
  });

  it('a read older than 20 minutes is never green: amber, with its age', async () => {
    serve({ ...ANSWER, read_at: NOW - 21 * 60_000, programs_read_at: NOW - 21 * 60_000 });
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const rows = [...container.querySelectorAll('[data-testid="venue-vault"], [data-testid="venue-program"]')];
    expect(rows.map((r) => r.getAttribute('data-tone'))).toEqual(['old', 'old', 'old', 'old', 'old']);
    for (const r of rows) {
      expect(r).toHaveTextContent('Matched our record 21 minutes ago');
      expect(r.querySelector('[data-tone="old"]')).toHaveClass('text-amber-300');
    }
    expect(screen.getByTestId('vault-queue-line')).toHaveClass('text-amber-300');
  });

  it('on a pool, a matching wait read more than 20 minutes ago is amber', async () => {
    serve({ ...ANSWER, read_at: NOW - 21 * 60_000, programs_read_at: NOW - 21 * 60_000 });
    render(<QueuedVaultChanges />);
    await screen.findByText(/changes queued in the vault/);
    expect(screen.getByTestId('vault-queue-wait')).toHaveAttribute('data-tone', 'amber');
  });

  it("a long address in the vault row's differences wraps inside its box", async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig = { ...b.multisig, config_authority: 'Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh', matches_registry: false, problems: ["One key can change the vault's rules alone: Cs8KY3PiWrCMAytMsBRQo8EdGbticVtdvufLnb2UhXh. Our record says no key can."] };
    serve(b);
    const { container } = render(<SolanaVenueLive artPageId="security" artIdx={23} />);
    await screen.findByText(/changes queued in the vault/);
    const li = container.querySelector('[data-testid="venue-vault"] ul li');
    expect(li).toHaveTextContent('Our record says no key can.');
    expect(li).toHaveClass('[overflow-wrap:anywhere]');
  });
});

describe('money to an address with no name here (the owner, 2026-12-10)', () => {
  const NO_NAME = '3mBhyZQnvSWtKx6kCqTZGXoBUjyUeySPiRsKdfLEnk4Q';

  it('the list says it under the action, in amber, with the whole address; payouts to named addresses say nothing more', async () => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    // #39's 0.1 SOL goes to an address this site has no name for instead of the vault's fee account.
    const send = b.queued[2].actions.find((a: { name: string }) => a.name === 'transfer');
    send.say = send.say.replace(/2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa \([^)]*\)/, NO_NAME);
    send.paysTo = [{ address: NO_NAME }];
    serve(b);
    const { container } = render(<QueuedVaultChanges />);
    expect(await screen.findByTestId('vault-queue-loud')).toHaveTextContent('Includes money sent to an address this site has no name for.');
    const lines = container.querySelectorAll('[data-testid="vault-action-unnamed"]');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveTextContent(`This site has no name for the address it pays: ${NO_NAME}`);
    expect(lines[0]).toHaveClass('text-amber-300');
  });

  it('the live queue (#18, #39 paying named addresses) has no such line', async () => {
    serve(ANSWER);
    const { container } = render(<QueuedVaultChanges />);
    await screen.findByTestId('vault-queue-line');
    expect(container.querySelectorAll('[data-testid="vault-action"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-testid="vault-action-unnamed"]')).toHaveLength(0);
  });

  it('a fee change is marked in amber in the list, as the other loud kinds are', async () => {
    const { describeInstruction, VENUE_PROGRAMS, VAULT } = await import('../../../../api/_lib/vault-queue.js');
    const { createHash } = await import('node:crypto');
    const disc = [...createHash('sha256').update('global:update_amm_config').digest().subarray(0, 8)];
    const { targets: _t, ...fee } = describeInstruction({ programId: VENUE_PROGRAMS[0].program, accounts: [VAULT, 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy'], data: Uint8Array.from([...disc, 0, 184, 11, 0, 0, 0, 0, 0, 0]) });
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.queued[2].actions = [JSON.parse(JSON.stringify(fee))];
    serve(b);
    const { container } = render(<QueuedVaultChanges />);
    expect(await screen.findByTestId('vault-queue-loud')).toHaveTextContent('Includes a change to a fee or to how it is shared.');
    const badge = container.querySelector('[data-testid="vault-action"][data-kind="fees"] span') as HTMLElement;
    expect(badge).toHaveTextContent('Fees');
    expect(badge).toHaveClass('text-amber-300');
  });
});

describe('the vault could not be read: one quiet line where the sheet draws no Risks (the independent read, N5)', () => {
  it('quiet in tone, no warning colour, and no list to open', async () => {
    serve({ state: 'unread', read_at: NOW, detail: 'the chain could not be read just now' }, 502);
    render(<QueuedVaultWarning list />);
    const line = await screen.findByTestId('vault-queue-warning');
    expect(line).toHaveAttribute('data-tone', 'quiet');
    // A few words on screen; the line in full one press away, and no list: nothing was read.
    expect(screen.getByTestId('vault-queue-short').textContent).toBe('Vault not read.');
    expect(screen.getByTestId('vault-queue-full').textContent).toBe("The team's vault and the venue's programs could not be read just now: something may be queued.");
    expect(screen.queryByTestId('vault-queue')).toBeNull();
  });
});

describe('a proposal being voted on, in the list: the wait as read (the independent read, N2)', () => {
  it.each([
    [172_800, 'Once approved, it waits 48 hours before it can run.'],
    [0, 'Once approved, it can run at once: the vault has no wait.'],
  ])('a wait of %i seconds', async (wait, words) => {
    const b = JSON.parse(JSON.stringify(ANSWER));
    b.multisig.time_lock_secs = wait;
    b.queued = [{ ...b.queued[2], status: 'active', approvals: 1, runnable_at: null, blocked_by: [] }];
    serve(b);
    render(<QueuedVaultChanges />);
    expect(await screen.findByText(words, { exact: false })).toBeInTheDocument();
  });
});
