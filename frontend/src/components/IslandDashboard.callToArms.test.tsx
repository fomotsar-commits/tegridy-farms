// The home's pool list with Call to Arms beside it (owner, 2026-12-18: "yes change those its call to
// arms", then "we need a distinct distinction between bungalows and call to arms"). btrumpet's pool is
// a pool of the venue (VENUE_LADDERS), not an island room, so it is drawn in a frame of its own named
// Call to Arms, never numbered or counted as one of the island's rooms.
// The pool exists only with the mainnet ladder program, so each test loads the module with it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { WalletBoard } from '../hooks/useWalletBoard';

const board = vi.hoisted(() => ({ value: null as unknown as WalletBoard }));
vi.mock('../hooks/useWalletBoard', () => ({ useWalletBoard: () => board.value }));
vi.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: ({ children }: { children: (p: { openConnectModal: () => void; mounted: boolean }) => ReactNode }) => children({ openConnectModal: () => {}, mounted: true }) },
}));
vi.mock('./farm/HarvestCard', () => ({ HarvestCard: () => null }));

const MAINNET = 'EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ';

async function home(program: string) {
  vi.resetModules();
  vi.stubEnv('VITE_BAYLA_LADDER_PROGRAM', program);
  const { IslandDashboard } = await import('./IslandDashboard');
  const { venuePoolRows } = await import('../lib/venuePools');
  render(
    <MemoryRouter initialEntries={['/']}>
      <IslandDashboard />
    </MemoryRouter>,
  );
  return venuePoolRows();
}

beforeEach(() => {
  board.value = { solanaAddress: null, evmAddress: null, holdings: [], positions: [], refresh: vi.fn() };
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('IslandDashboard: Call to Arms in the pool list', () => {
  it('draws Call to Arms in a frame of its own, apart from the island, unnumbered and not counted as on it', async () => {
    const rows = await home(MAINNET);
    const island = rows.filter((r) => !r.venue);
    expect(rows.some((r) => r.id === 'call-to-arms'), 'precondition: the mainnet program lists the venue pool').toBe(true);

    // The island's list holds the island's rooms only.
    const onIsland = screen.getByRole('list', { name: 'Pools on the island' });
    expect(within(onIsland).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(island.map((r) => `/earn/${r.id}`));
    expect(within(onIsland).queryByRole('link', { name: /call to arms|btrumpet|big brain/i })).toBeNull();

    // Call to Arms is one frame of its own, saying it is no bungalow, holding both of the venue's pools
    // (owner, 2026-12-18: "a call to arms for bigbrain as well"): a row a coin, no number of the island's.
    expect(screen.getAllByRole('region', { name: 'Call to Arms' })).toHaveLength(1);
    const frame = screen.getByRole('region', { name: 'Call to Arms' });
    expect(onIsland.contains(frame)).toBe(false);
    expect(frame).toHaveTextContent(/Not a bungalow/i);
    const own = within(frame).getByRole('list', { name: 'Call to Arms' });
    const opens = within(own).getAllByRole('link');
    expect(opens.map((l) => [l.getAttribute('aria-label'), l.getAttribute('href')])).toEqual([
      ['Open btrumpet', '/earn/call-to-arms'],
      ['Open BIG BRAIN', '/earn/big-brain'],
    ]);
    expect(opens[0]).toHaveTextContent(/^btrumpet/);
    expect(opens[1]).toHaveTextContent(/^BIG BRAIN/);
    for (const open of opens) expect(open).not.toHaveTextContent(new RegExp(String(island.length + 1).padStart(2, '0')));
    expect(screen.queryByRole('link', { name: 'Open Call to Arms' })).toBeNull();

    // The summary counts the island's rooms as on the island, and names Call to Arms apart, once.
    const summary = onIsland.closest('details')!.querySelector('summary')!;
    expect(summary).toHaveTextContent(new RegExp(`^All ${island.length} pools on the island \\+ Call to Arms · \\d chains`));
  }, 30_000);

  it('lists nothing apart without the mainnet program: the island list and its count are as before', async () => {
    const rows = await home('');
    expect(rows.some((r) => r.venue)).toBe(false);
    expect(screen.queryByRole('region', { name: 'Call to Arms' })).toBeNull();
    expect(screen.queryByText(/Not a bungalow/i)).toBeNull();
    const summary = screen.getByRole('list', { name: 'Pools on the island' }).closest('details')!.querySelector('summary')!;
    expect(summary).toHaveTextContent(new RegExp(`^All ${rows.length} pools on the island · \\d chains`));
  }, 30_000);
});
