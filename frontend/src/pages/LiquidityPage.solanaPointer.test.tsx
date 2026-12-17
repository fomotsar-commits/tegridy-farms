// "Pools" on a phone opens this page: the Ethereum form, under a tab named Add / Remove.
// A visitor with a Solana token stopped here, because nothing on the screen said where
// Solana liquidity is (owner on a phone and five phone walks of production, 2026-10-03).
// The pointer was a line in the page's header; since 2026-12-15 it is the row of networks
// under the heading (components/pools/PoolNetworks.tsx), still above the form and the list,
// and it names the network only, so it promises nothing LP's own switch does not allow there.

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { LpWriteMode } from '../lib/launcher/solana/lpWriteFlag';

const lp = vi.hoisted(() => ({ mode: 'on' as 'on' | 'withdraw-only' | 'off' }));
vi.mock('../lib/launcher/solana/lpWriteFlag', async (orig) => ({
  ...(await orig<typeof import('../lib/launcher/solana/lpWriteFlag')>()),
  lpWriteMode: () => lp.mode,
}));
vi.mock('wagmi', async () => {
  const f = await import('../test/fakeFactory');
  return {
    useAccount: () => ({ isConnected: false }),
    useChainId: () => 1,
    useSwitchChain: () => ({ switchChain: vi.fn() }),
    useChains: () => [],
    useReadContract: f.useReadContract,
    useReadContracts: f.useReadContracts,
  };
});
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => {} }));
vi.mock('../components/swap/LiquidityTab', () => ({ LiquidityTab: () => <div data-testid="form" /> }));
vi.mock('../components/farm/ILCalculator', () => ({ ILCalculator: () => null }));
vi.mock('../components/liquidity/LiquidityPrimer', () => ({ LiquidityPrimer: () => null }));

import LiquidityPage from './LiquidityPage';

function mount() {
  render(
    <MemoryRouter initialEntries={['/liquidity']}>
      <LiquidityPage />
    </MemoryRouter>,
  );
  return screen.getByTestId('pool-networks');
}

afterEach(() => {
  cleanup();
  lp.mode = 'on';
});

describe('/liquidity points a Solana visitor at the Solana pools (/pools)', () => {
  it('with a link right under its heading, before the form and the pool list', () => {
    const link = within(mount()).getByRole('link', { name: 'Solana' });
    expect(link).toBeVisible();
    expect(link).toHaveAttribute('href', '/pools');
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByRole('heading', { level: 1, name: 'Liquidity pools.' }), link)).toBe(true);
    expect(before(link, screen.getByTestId('form'))).toBe(true);
    expect(before(link, screen.getByTestId('lp-all-pools'))).toBe(true);
  });

  // How the venue earns stays on screen (owner, 2026-10-09), in as few words as it takes (owner,
  // 2026-12-15): both its part of the pool fee and its own swap fee are in the line, and one press away in full.
  it('says on screen what the venue takes of a pool fee and that swaps made here pay it a fee of its own', () => {
    mount();
    expect(screen.getByTestId('lp-earn-line')).toBeVisible();
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('You earn at least 0.25% of every trade. Venue: up to 0.05%, plus its own fee on swaps made here.');
    expect(screen.getByText('Who earns what')).toBeVisible();
    expect(screen.getByText('Who earns what').closest('details')).toHaveTextContent('The venue also earns its own fee on swaps made through this site.');
  });

  it.each<LpWriteMode>(['on', 'withdraw-only', 'off'])('LP %s: the link names the network and promises nothing that page may not do', (mode) => {
    lp.mode = mode;
    const row = mount();
    expect(within(row).getByRole('link', { name: 'Solana' })).toHaveAttribute('href', '/pools');
    expect(row.textContent ?? '').not.toMatch(/create|add|remove|take|find|open/i);
  });
});
