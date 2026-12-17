// The add / remove page names the chain its form is on: the network drop-down's pick (`?c=`),
// else the wallet's chain. The pick wins over a connected wallet, and a wallet left on another
// network is told to switch (every write names the page's chain, so it cannot sign there). Every
// network draws the one sheet (owner, 2026-12-15), so the chain shows in what is read: the list is
// that chain's own factories, and the networks row marks it.
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { fake, resetFake } from '../test/fakeFactory';
import { resetField } from '../lib/solana/lp/fieldStore';

const wallet = vi.hoisted(() => ({ isConnected: false, chainId: 1 }));
const formMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock('wagmi', async () => {
  const f = await import('../test/fakeFactory');
  return {
    useAccount: () => ({ isConnected: wallet.isConnected }),
    useChainId: () => wallet.chainId,
    useChains: () => [{ id: 1, name: 'Ethereum' }, { id: 8453, name: 'Base' }, { id: 4663, name: 'Robinhood Chain' }],
    useSwitchChain: () => ({ switchChain: () => {}, isPending: false }),
    useReadContract: f.useReadContract,
    useReadContracts: f.useReadContracts,
  };
});
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => {} }));
vi.mock('../components/swap/LiquidityTab', async () => {
  const { useEffect } = await import('react');
  return {
    LiquidityTab: ({ chainId }: { chainId?: number }) => {
      useEffect(() => { formMounts.count += 1; }, []);
      return <div data-testid="form">{chainId}</div>;
    },
  };
});
vi.mock('../components/farm/ILCalculator', () => ({ ILCalculator: () => null }));
vi.mock('../components/liquidity/LiquidityPrimer', () => ({ LiquidityPrimer: () => null }));

import LiquidityPage from './LiquidityPage';

const page = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <LiquidityPage />
  </MemoryRouter>
);
const at = (url: string) => render(page(url));

/** The network marked in the row under the heading. */
const network = () => within(screen.getByTestId('pool-networks')).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent);
/** Whose pools the list says it is reading. */
const list = () => screen.getByTestId('lp-all-pools');
/** Every chain a read was made on. */
const chainsRead = () => [...new Set(fake.calls.map((c) => c.chainId))];

beforeEach(() => {
  wallet.isConnected = false;
  wallet.chainId = 1;
  formMounts.count = 0;
  resetFake();
  resetField();
});

describe('/liquidity on the picked chain', () => {
  it("is Ethereum by default: its own factories' pools, and the line that says who earns what", () => {
    at('/liquidity');
    expect(network()).toEqual(['Ethereum']);
    expect(list()).toHaveTextContent('Reading Ethereum pools');
    expect(chainsRead()).toEqual([1]);
    expect(screen.getByTestId('form')).toHaveTextContent(/^1$/);
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('You earn at least 0.25% of every trade. Venue: up to 0.05%, plus its own fee on swaps made here.');
  });

  // Opening a pool pays the factory's POOL_OPENING_FEE (0.006 ETH) to the treasury Safe. The form
  // says the price in view once the pair has no pool (LiquidityTab.openingFee.test.tsx); the page
  // says it under Who earns what, before any wallet is asked, with where it goes and that adding
  // costs nothing extra.
  it.each(['/liquidity', '/liquidity?c=8453', '/liquidity?c=4663'])('%s: says what opening a pool costs, who gets it, and that adding costs nothing extra', (path) => {
    at(path);
    expect(screen.getByText('Who earns what').closest('details')).toHaveTextContent(
      "Opening a new pool pays 0.006 ETH to the venue's treasury, on top of the deposit and not part of it. Adding to an open pool costs nothing extra.",
    );
  });

  it('follows ?c= with no wallet: Base names Base, reads only Base and says where the venue cut goes', () => {
    at('/liquidity?c=8453');
    expect(network()).toEqual(['Base']);
    expect(list()).toHaveTextContent('Reading Base pools');
    expect(chainsRead()).toEqual([8453]);
    expect(screen.getByTestId('form')).toHaveTextContent(/^8453$/);
    // A new pair starts with kLast = 0, so a Base pool's cut is off until the venue switches it
    // on; the page may not claim it is on (it did until 2026-10-17). Both factories pay it to the
    // chain's treasury Safe (owner ruling 2026-11-15).
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('Venue: up to 0.05%');
    const words = screen.getByText('Who earns what').closest('details')!;
    expect(words).toHaveTextContent(
      "Once the venue switches a pool on, one sixth of that (0.05%) goes to the venue's treasury as new pool shares, and providers keep 0.25%. Until then they keep all of it.",
    );
    expect(document.body).not.toHaveTextContent(/fee Safe|TOWELI|since 16 October 2026/);
  });

  it('refuses a ?c= with no venue on it', () => {
    at('/liquidity?c=42161');
    expect(network()).toEqual(['Ethereum']);
    expect(chainsRead()).toEqual([1]);
    expect(screen.getByTestId('form')).toHaveTextContent(/^1$/);
  });

  it("keeps Ethereum's pools for a wallet on a chain we run no venue on", () => {
    wallet.isConnected = true;
    wallet.chainId = 42161;
    at('/liquidity');
    expect(network()).toEqual(['Ethereum']);
    expect(list()).toHaveTextContent('Reading Ethereum pools');
    expect(chainsRead()).toEqual([1]);
    // The form gets the wallet's chain and refuses it there, as before.
    expect(screen.getByTestId('form')).toHaveTextContent('42161');
  });

  // Walked live 2026-10-18: the form kept the pair (and the pasted tokens) of the chain it
  // was first mounted on, so a wallet moving to Base still held Ethereum's TOWELI.
  it('starts the form afresh when the wallet moves to another network', () => {
    wallet.isConnected = true;
    wallet.chainId = 1;
    const view = at('/liquidity');
    expect(formMounts.count).toBe(1);
    wallet.chainId = 8453;
    view.rerender(page('/liquidity'));
    expect(screen.getByTestId('form')).toHaveTextContent('8453');
    expect(formMounts.count).toBe(2);
  });

  // Owner, 2026-10-31: "the liquidity pools on other chains besides sol arent showing". With a
  // wallet that did not switch, a pick of Base left the menu and the list on Ethereum.
  it('follows ?c= over a connected wallet, and tells a wallet on another network to switch', () => {
    wallet.isConnected = true;
    wallet.chainId = 4663;
    at('/liquidity?c=8453');
    expect(network()).toEqual(['Base']);
    expect(list()).toHaveTextContent('Reading Base pools');
    expect(screen.getByTestId('form')).toHaveTextContent('8453');
    expect(screen.getByRole('alert')).toHaveTextContent('Your wallet is on another network.');
    expect(screen.getByRole('button', { name: 'Switch to Base' })).toBeInTheDocument();
  });

  it('shows no switch banner when the wallet is on the picked network, or with no wallet', () => {
    wallet.isConnected = true;
    wallet.chainId = 8453;
    const view = at('/liquidity?c=8453');
    expect(network()).toEqual(['Base']);
    expect(screen.queryByRole('alert')).toBeNull();
    view.unmount();
    wallet.isConnected = false;
    wallet.chainId = 1;
    at('/liquidity?c=8453');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
