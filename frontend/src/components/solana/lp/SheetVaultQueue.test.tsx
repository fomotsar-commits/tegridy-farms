// The sheet's Add forms (the room's own pool, and Every pool) draw no Risks drop-down, so the
// queued-vault warning the pool pages keep outside theirs was never drawn there (CodeRabbit,
// 2026-12-10). These mount the section's own sheet branches, as SheetBody does: when something
// loud is queued, its one short line sits above the forms, the full line and the list one press away.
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
  it('something loud queued: its one short line above the forms; when it can run, and the list, one press away', async () => {
    // The fourth independent read (2026-12-11): the whole line on screen pushed Add below the fold.
    serve(LOUD);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    const warning = await screen.findByTestId('vault-queue-warning');
    expect(screen.getByTestId('lp-section')).toContainElement(warning);
    expect(warning.compareDocumentPosition(screen.getByTestId('the-forms')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(warning.closest('details')).toBeNull(); // outside any drop-down
    const short = screen.getByTestId('vault-queue-short');
    expect(short).toHaveTextContent(/^Queued in the vault: a key or rule change\.$/);
    expect(short.closest('summary')).not.toBeNull(); // on screen, as the drop-down's own line
    const full = screen.getByTestId('vault-queue-full');
    expect(full).toHaveTextContent('It can run from Dec 7, 2026, 22:00 UTC.');
    expect(full.closest('details')).toBe(warning.querySelector('details'));
    const panel = screen.getByTestId('vault-queue');
    expect(panel.closest('details')).toBe(warning.querySelector('details')); // the list, one press away
    expect(panel).toHaveTextContent('Proposal #39');
  });

  it('a quiet queue adds nothing to the sheet', async () => {
    serve(QUIET);
    render(<MemoryRouter>{draw()}</MemoryRouter>);
    await screen.findByTestId('the-forms');
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((ok) => setTimeout(ok, 20));
    expect(screen.queryByTestId('vault-queue-warning')).toBeNull();
    expect(screen.queryByTestId('vault-queue')).toBeNull();
  });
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
    expect(screen.getByTestId('vault-queue-short')).toHaveTextContent('Queued in the vault: a key or rule change.');
    expect(screen.getByTestId('vault-queue-full')).toHaveTextContent('It can run from Dec 7, 2026, 22:00 UTC.');
    // The list is in the Risks drop-down at the end, not again under the line.
    expect(warning.querySelector('[data-testid="vault-queue"]')).toBeNull();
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
