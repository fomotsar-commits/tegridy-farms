// The sheet's Add forms (the room's own pool, and Every pool) draw no Risks drop-down, so the
// queued-vault warning the pool pages keep outside theirs was never drawn there (CodeRabbit,
// 2026-12-10). These mount the section's own sheet branches, as SheetBody does: when something
// loud is queued, its warning and the list sit above the forms, beside a deposit and its review.
// A quiet queue adds nothing to the screens the island drew. On the Pools page and the home
// page's pool card the same line sits above the Add form too: it was the page's last section,
// 2,896 px down at 390 (the independent read, 2026-12-10).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { forwardRef, useImperativeHandle } from 'react';
import { LpInner } from './SolanaLpSection';
import type { LpReaders } from './readers';
import { SheetContext, type SheetPlace } from '../../sheet/sheetContext';
import type { Bungalow } from '../../../lib/bungalows';
import { __resetVaultQueueStore } from '../../../lib/solana/vaultQueue';

vi.mock('../../../../api/_lib/ratelimit.js', () => ({ checkRateLimit: vi.fn(async () => true), checkGlobalLimit: vi.fn(async () => true), takeGlobalToken: vi.fn(async () => true) }));
vi.mock('../../ArtImg', () => ({ ArtImg: () => null }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => ({ publicKey: null }), useConnection: () => ({ connection: null }) }));
// The forms themselves are their own tests: here, only where the warning sits beside them.
vi.mock('./PoolFinder', () => ({
  PoolFinder: forwardRef(function Finder(_p, ref) {
    useImperativeHandle(ref, () => ({ openAdd: () => undefined, openView: () => undefined }));
    return <div data-testid="the-forms" />;
  }),
}));
vi.mock('./YourPositions', () => ({ YourPositions: () => <div data-testid="your-positions" /> }));

const NOW = Date.parse('2026-12-07T21:00:00Z');
const M = 'BAYLAmint1111111111111111111111111111111111';
const POOL = 'BAYLApoo11111111111111111111111111111111111';
let QUIET: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let LOUD: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  const { readVaultQueue, __resetVaultQueue, describeConfigAction } = await import('../../../../api/_lib/vault-queue.js');
  const { chain } = await import('../../../../api/__tests__/__fixtures__/vault-queue/chain.js');
  __resetVaultQueue();
  QUIET = JSON.parse(JSON.stringify(await readVaultQueue({ fetchImpl: chain().fetchImpl, env: { SOLANA_RPC_URL: 'https://rpc.test' }, nowMs: () => NOW })));
  // #39's place holds a cut of the wait to nothing, approved, its own wait ending in an hour.
  const { targets: _t, ...cut } = describeConfigAction({ tag: 3, newTimeLock: 0 });
  LOUD = JSON.parse(JSON.stringify(QUIET));
  LOUD.queued = [{ ...LOUD.queued[2], type: 'config', actions: [cut], blocked_by: [], runnable_at: NOW / 1000 + 3_600 }];
});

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

function serve(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

const readers = { programId: 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT', feeTiers: () => new Promise(() => {}) } as unknown as LpReaders;
const room = { id: 'bayla', name: 'Bayla', symbol: 'BAYLA', chain: 'solana', address: M, venueSolPool: POOL, live: true } as unknown as Bungalow;

const SHEETS = {
  "the room's own pool (Add)": () => (
    <SheetContext.Provider value={{ kind: 'add', room, bayla: null } as SheetPlace}>
      <LpInner readers={readers} writes={{ mode: 'off' }} home={{ mint: M, pool: POOL }} />
    </SheetContext.Provider>
  ),
  'Every pool': () => (
    <SheetContext.Provider value={{ kind: 'add', room, bayla: null, all: true } as SheetPlace}>
      <LpInner readers={readers} writes={{ mode: 'off' }} module />
    </SheetContext.Provider>
  ),
};

describe.each(Object.entries(SHEETS))('the sheet: %s', (_name, draw) => {
  it('something loud queued: its warning, with when it can run, and the list, above the forms', async () => {
    serve(LOUD);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    const alert = await screen.findByTestId('vault-queue-alert');
    expect(screen.getByTestId('lp-section')).toContainElement(alert);
    expect(alert.compareDocumentPosition(screen.getByTestId('the-forms')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const warning = screen.getByTestId('vault-queue-warning');
    expect(warning).toHaveTextContent(/^Queued in the team's vault: a change to the vault's keys or rules/);
    expect(warning).toHaveTextContent('It can run from Dec 7, 2026, 22:00 UTC.');
    expect(warning.closest('details')).toBeNull(); // outside any drop-down
    const panel = screen.getByTestId('vault-queue');
    expect(panel.closest('details')).not.toBeNull(); // the list, one press away
    expect(panel).toHaveTextContent('Proposal #39');
  });

  it('a quiet queue adds nothing to the sheet', async () => {
    serve(QUIET);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    await screen.findByTestId('the-forms');
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((ok) => setTimeout(ok, 20));
    expect(screen.queryByTestId('vault-queue-alert')).toBeNull();
    expect(screen.queryByTestId('vault-queue')).toBeNull();
  });

  // The independent read (2026-12-11): the sheet stands on the screen's bottom and fits what it holds, so a line
  // drawn after it lifted its top (51 px quiet, 99 amber, 177 red at 390, against door-lands' 60). The sheet is
  // held at its height without the line, in the same commit as the line, whatever the line says and whenever it
  // comes, and measured again when anything else in it is drawn. jsdom draws no layout: heights are given here as
  // a browser measures them, and the real sheet's top is walked in e2e/door-lands.spec.ts and at 390, late.
  describe('the sheet keeps its top', () => {
    let FORM = 400; // the sheet's height without the line
    const LINE = 100; // the line's own height, and the gap under it
    let heights: PropertyDescriptor | undefined;
    beforeEach(() => {
      FORM = 400;
      heights = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          const slot = document.querySelector<HTMLElement>('[data-testid="vault-queue-slot"]');
          const lineShown = !!slot && slot.childElementCount > 0 && slot.style.display !== 'none';
          if (this === slot) return lineShown ? LINE : 0;
          if (this.dataset.testid === 'action-sheet') return FORM + (lineShown ? LINE + 12 : 0);
          return 0;
        },
      });
    });
    afterEach(() => {
      if (heights) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', heights);
    });
    const inSheet = () => render(<MemoryRouter><div data-testid="action-sheet">{draw()}</div></MemoryRouter>);

    it.each([
      ['something loud', () => LOUD, 'amber'],
      ['the vault not read', () => ({ state: 'unread', read_at: NOW }), 'quiet'],
    ])('%s, answered after the sheet is drawn: the line comes, and the sheet is held at its height without it', async (_what, body, tone) => {
      let answer: (r: Response) => void = () => {};
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((ok) => { answer = ok; })));
      const { unmount } = inSheet();
      const sheet = screen.getByTestId('action-sheet');
      const slot = await screen.findByTestId('vault-queue-slot');
      expect(slot).toHaveClass('empty:hidden');
      expect(slot).toBeEmptyDOMElement();
      expect(slot.compareDocumentPosition(screen.getByTestId('the-forms')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(sheet.style.height).toBe('');
      answer(new Response(JSON.stringify(body()), { status: 200 }));
      await vi.waitFor(() => expect(slot).toHaveAttribute('data-said', tone));
      // Held in the commit that drew the line: never a frame at its height with the line.
      expect(screen.getByTestId('vault-queue-warning')).toBeInTheDocument();
      expect(sheet.style.height).toBe(`${FORM}px`);
      // Something else drawn in the sheet later (the form, its waiting line): measured again before its frame.
      FORM = 460;
      sheet.appendChild(document.createElement('p'));
      await Promise.resolve();
      expect(sheet.style.height).toBe('460px');
      unmount();
      expect(sheet.style.height).toBe('');
    });

    it('a calm day: no line, the sheet left to its own height', async () => {
      serve(QUIET);
      inSheet();
      const slot = await screen.findByTestId('vault-queue-slot');
      await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
      await new Promise((ok) => setTimeout(ok, 20));
      expect(slot).toHaveAttribute('data-said', 'none');
      expect(slot).toBeEmptyDOMElement();
      expect(screen.getByTestId('action-sheet').style.height).toBe('');
    });
  });
});

it('outside a sheet the line holds nothing: no sheet to hold, no error', async () => {
  serve(LOUD);
  render(<MemoryRouter>{SHEETS["the room's own pool (Add)"]()}</MemoryRouter>);
  await screen.findByTestId('vault-queue-warning');
  expect(document.querySelector('[style*="height"]')).toBeNull();
});

const PAGES = {
  'the Pools page': () => <LpInner readers={readers} writes={{ mode: 'off' }} />,
  "the home page's pool card": () => <LpInner readers={readers} writes={{ mode: 'off' }} home={{ mint: M, pool: POOL }} />,
};

describe.each(Object.entries(PAGES))('%s', (_name, draw) => {
  it('something loud queued: one line, above the Add form, outside any drop-down', async () => {
    serve(LOUD);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    const warning = await screen.findByTestId('vault-queue-warning');
    expect(screen.getAllByTestId('vault-queue-warning')).toHaveLength(1);
    expect(warning.closest('details')).toBeNull();
    expect(warning.compareDocumentPosition(screen.getByTestId('the-forms')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(warning).toHaveTextContent('It can run from Dec 7, 2026, 22:00 UTC.');
  });

  it('a quiet queue: no line', async () => {
    serve(QUIET);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    await screen.findByTestId('the-forms');
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((ok) => setTimeout(ok, 20));
    expect(screen.queryByTestId('vault-queue-warning')).toBeNull();
  });
});
