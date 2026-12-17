// Owner, 2026-10-20: "someone created a base LP pool (BRB/ETH) but it's not showing"; 2026-12-15:
// "other chains need work their lps dont even show". Every network lists the pools in its own
// factories, the same rows on each, and a row's Add, a position's Take out and a press on a tank
// open the form on that pool.
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BASE, BRB, BRB_PAIR, answer, fake, oneBrbPool, resetFake } from '../test/fakeFactory';
import { liquidityVenueOn, openingVenueOn } from '../lib/chains/liquidityVenue';
import { resetField } from '../lib/solana/lp/fieldStore';
import type { LiquidityPick } from '../components/swap/LiquidityTab';

const ME = '0xdddddddddddddddddddddddddddddddddddddddd';
const wallet = vi.hoisted(() => ({ on: false }));
const price = vi.hoisted(() => ({ eth: 0 }));
vi.mock('wagmi', async () => {
  const f = await import('../test/fakeFactory');
  return {
    useAccount: () => (wallet.on ? { isConnected: true, address: ME } : { isConnected: false }),
    useChainId: () => 8453,
    useChains: () => [],
    useSwitchChain: () => ({ switchChain: () => {}, isPending: false }),
    useReadContract: f.useReadContract,
    useReadContracts: f.useReadContracts,
  };
});
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('../contexts/PriceContext', () => ({ useTOWELIPriceOptional: () => ({ ethUsdForDisplay: price.eth }) }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => {} }));
vi.mock('../components/swap/LiquidityTab', () => ({
  LiquidityTab: ({ chainId, pick }: { chainId?: number; pick?: LiquidityPick }) => (
    <div data-testid="form">{[chainId, pick?.chainId, pick?.a.symbol, pick?.b.symbol, pick?.b.address, pick?.mode].join('|')}</div>
  ),
}));
vi.mock('../components/farm/ILCalculator', () => ({ ILCalculator: () => null }));
vi.mock('../components/liquidity/LiquidityPrimer', () => ({ LiquidityPrimer: () => null }));

import LiquidityPage from './LiquidityPage';

const at = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <LiquidityPage />
    </MemoryRouter>,
  );
const brbRow = () => document.querySelector<HTMLElement>(`[data-pool="${BRB_PAIR}"]`)!;

beforeEach(() => {
  resetFake();
  resetField();
  wallet.on = false;
  price.eth = 0;
});

describe("/liquidity lists each network's own pools", () => {
  it('shows a Base pool the factory holds, and its Add opens the form on it', () => {
    oneBrbPool();
    at('/liquidity?c=8453');
    const row = brbRow();
    expect(row).toHaveTextContent('BRB / ETH');
    expect(row).toHaveTextContent('Holds 100,000 BRB and 0.05 ETH');
    expect(row).toHaveTextContent('1 ETH = 2,000,000 BRB');

    fireEvent.click(within(row).getByRole('button', { name: 'Add to BRB / ETH' }));
    expect(screen.getByTestId('form')).toHaveTextContent(`8453|8453|ETH|BRB|${BRB}|add`);
  });

  it('a press on the pool in the drawing opens the form on it too', () => {
    oneBrbPool();
    at('/liquidity?c=8453');
    const tank = document.querySelector('.p01-tank')!;
    fireEvent.click(tank);
    expect(screen.getByTestId('form')).toHaveTextContent(`8453|8453|ETH|BRB|${BRB}|add`);
  });

  it("with a share of it in the wallet, Take out opens the form on it, taking out", () => {
    oneBrbPool();
    wallet.on = true;
    answer(BRB_PAIR, 'balanceOf', 25n, [ME]);
    answer(BRB_PAIR, 'totalSupply', 200n);
    at('/liquidity?c=8453');
    const mine = screen.getByTestId('lp-position');
    expect(mine).toHaveTextContent('12.5%');
    fireEvent.click(within(mine).getByRole('button', { name: 'Take out of BRB / ETH' }));
    expect(screen.getByTestId('form')).toHaveTextContent(`8453|8453|ETH|BRB|${BRB}|remove`);
  });

  it("reads Base's own factories, on Base", () => {
    oneBrbPool();
    at('/liquidity?c=8453');
    const lengths = fake.calls.filter((c) => c.functionName === 'allPairsLength').map((c) => c.address);
    expect(new Set(lengths)).toEqual(new Set([BASE.factory, openingVenueOn(8453)!.factory]));
    expect(fake.calls.every((c) => c.chainId === 8453)).toBe(true);
  });

  it("on Ethereum reads Ethereum's own factories and no other network's", () => {
    oneBrbPool();
    at('/liquidity?c=1');
    const lengths = fake.calls.filter((c) => c.functionName === 'allPairsLength').map((c) => c.address);
    expect(new Set(lengths)).toEqual(new Set([liquidityVenueOn(1)!.factory, openingVenueOn(1)!.factory]));
    expect(fake.calls.every((c) => c.chainId === 1)).toBe(true);
    expect(brbRow()).toBeNull();
  });

  it("puts a pool's dollars on its row at Chainlink's ETH price, and none while that price is not read", () => {
    oneBrbPool();
    const { unmount } = at('/liquidity?c=8453');
    expect(within(brbRow()).queryByTestId('lp-all-pools-worth')).toBeNull();
    expect(list()).not.toHaveTextContent('$0');
    unmount();
    price.eth = 4_000;
    at('/liquidity?c=8453');
    // 0.05 ETH on one side, the same worth on the other: 0.1 ETH in all.
    expect(within(brbRow()).getByTestId('lp-all-pools-worth')).toHaveTextContent('$400.00');
  });
});

const list = () => screen.getByTestId('lp-all-pools');
