// The phone bar reads Island · Swap · Add · Earn · Launch (owner, 2026-10-03 and 2026-10-18; build 2,
// 2026-11-01). Five tabs is the ceiling at 390px, so Dashboard is a drawer row. A word is lit on every
// page it owns, as the top bar's is: lit only on its own URL, a word went dark one press away from it.

import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const account = vi.hoisted(() => ({ isConnected: false }));
vi.mock('wagmi', () => ({ useAccount: () => account }));

import { BottomNav } from './BottomNav';
import { LAUNCH_SECTION, EARN_SECTION, POOLS_SECTION, SWAP_SECTION } from '../../lib/navConfig';
import { BAYLA_MINT } from '../../lib/bungalows';
import { setLastReading } from '../../lib/heat/heatStore';
import { setSolanaSurface } from '../../lib/solanaSurface';
import type { HeatReading } from '../../lib/heat/heatOracle';

function mount(path = '/', hash = '') {
  return render(
    <MemoryRouter initialEntries={[{ pathname: path, hash }]}>
      <BottomNav />
    </MemoryRouter>,
  );
}

function tabs(path = '/', hash = '') {
  mount(path, hash);
  return screen.getAllByRole('link');
}

function lit(path: string, hash = ''): string[] {
  const { unmount } = mount(path, hash);
  const names = screen
    .getAllByRole('link')
    .filter((a) => a.className.includes('text-purple-400'))
    .map((a) => a.getAttribute('aria-label') ?? '');
  unmount();
  return names;
}

afterEach(() => {
  account.isConnected = false;
  setLastReading(null);
  setSolanaSurface(BAR, null);
  window.localStorage.clear();
});

const WALLET = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const BAR = {};
/** The hand's Solana wallet, connected (as SolanaProviders reports it). */
const connect = (address = WALLET) => setSolanaSurface(BAR, { open: () => undefined, address, connecting: false });
/** The island's reading of a wallet: one row, $BAYLA held. */
const holdsBayla = (address = WALLET): HeatReading => ({
  address, degrees: 42, tier: 'Observer', isCold: false, heldSinceUnix: 1, asOfUnix: 2, tokenCount: 1, observedAt: 2, xHandle: null, daysToNextTier: null, daysToPlant: null,
  breakdown: [{ tokenAddress: BAYLA_MINT, chain: 'solana', name: 'Bayla', symbol: 'BAYLA', degrees: 42, firstSeenAtUnix: 1, lastTransferAtUnix: 1, retired: false, roomRank: null, roomHolders: null }],
});

// Island answer forty, §3 piece 2 and §6 A: Add opens the floor of the coin the connected wallet holds.
describe('BottomNav: Add opens the floor of the coin the wallet holds', () => {
  const add = () => screen.getByRole('link', { name: 'Add' });
  it('a connected wallet that holds $BAYLA, no room entered: her room with the Add sheet open', () => {
    connect();
    setLastReading(holdsBayla());
    tabs();
    expect(add().getAttribute('href')).toBe('/bayla?sheet=add');
  });

  it('follows the reading when it lands after the bar is drawn', () => {
    connect();
    tabs();
    expect(add().getAttribute('href')).toBe('/pools');
    act(() => setLastReading(holdsBayla()));
    expect(add().getAttribute('href')).toBe('/bayla?sheet=add');
  });

  it('a pasted wallet’s coins never move it: /pools, as for a stranger', () => {
    connect();
    setLastReading(holdsBayla('6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY'));
    tabs();
    expect(add().getAttribute('href')).toBe('/pools');
    cleanup();
    act(() => setSolanaSurface(BAR, null));
    setLastReading(holdsBayla());
    tabs();
    expect(add().getAttribute('href')).toBe('/pools');
  });
});

describe('BottomNav: the five words', () => {
  it('reads Island · Swap · Add · Earn · Launch, each with its icon', () => {
    const links = tabs();
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual(['Island', 'Swap', 'Add', 'Earn', 'Launch']);
    for (const a of links) expect(a.querySelector('svg'), a.getAttribute('aria-label')!).not.toBeNull();
  });

  it('stays five when a wallet connects: Dashboard is in the drawer', () => {
    account.isConnected = true;
    expect(tabs().map((a) => a.getAttribute('aria-label'))).toEqual(['Island', 'Swap', 'Add', 'Earn', 'Launch']);
  });

  it('with no room, opens Island on the home, Swap on the Buy sheet over it, Add on the Solana Add / Remove tab and Earn on the list of pools', () => {
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    tabs();
    expect(href('Island')).toBe('/');
    // Island answer twenty-seven: the Buy sheet over the home, on the bungalow row with nothing lit.
    expect(href('Swap')).toBe('/?sheet=buy');
    expect(href('Add')).toBe('/pools');
    expect(href('Earn')).toBe('/earn');
    // Launching on Solana is off in a test build (curveWriteFlag.ts), so Launch opens the launchpad.
    expect(href('Launch')).toBe('/launch');
  });
});

describe('BottomNav: a word is lit on every page it owns', () => {
  it('Island on the home, its hall asked for or not', () => {
    expect(lit('/')).toEqual(['Island']);
    expect(lit('/', '#hall')).toEqual(['Island']);
  });

  it.each(['/bayla', '/pepe', '/towelie', '/nb1', '/island', '/gallery'])('Island on %s, a door or an island page', (path) => {
    expect(lit(path)).toEqual(['Island']);
  });

  it('Earn under a pool, on the pool its door opens', () => {
    expect(lit('/earn/bayla')).toEqual(['Earn']);
  });

  it.each([
    ['Swap', SWAP_SECTION],
    // The Pools section's word on the bar: /pools, /liquidity, the range pools and the zap.
    ['Add', POOLS_SECTION],
    ['Earn', EARN_SECTION],
    ['Launch', LAUNCH_SECTION],
  ] as const)('%s on each of its own pages', (label, section) => {
    for (const item of section.items) expect(lit(item.to), item.to).toEqual([label]);
  });

  it.each(['/trust', '/changelog', '/dashboard'])('nothing on %s', (path) => {
    account.isConnected = true;
    expect(lit(path)).toEqual([]);
  });

  it('says which word is the page you are on', () => {
    tabs('/earn');
    expect(screen.getByRole('link', { name: 'Earn' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Island' })).not.toHaveAttribute('aria-current');
  });
});

// Owner, 2026-10-17, of the word Island replaced: inside a room it opens that room's own page and owns it.
describe('BottomNav: Island stays in the room', () => {
  it("inside BAYLA's room, Island opens /bayla and is the word lit there", () => {
    window.localStorage.setItem('tegridy-bungalow', 'bayla');
    tabs('/bayla');
    expect(screen.getByRole('link', { name: 'Island' }).getAttribute('href')).toBe('/bayla');
    cleanup();
    expect(lit('/bayla')).toEqual(['Island']);
  });
});
