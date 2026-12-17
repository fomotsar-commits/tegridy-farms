/**
 * "Match the market price" on the add form (2026-10-20, owner: "setting the liquidity pool to
 * market price isn't available on Base and Robinhood"). A NEW pool opens at the price its two
 * amounts set; the form now reads the Uniswap V2 pool for the same pair on the same chain,
 * shows that price, fills the other box from it until a person types there, and says how far a
 * typed price is from it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { matchAtMarket, gapFromMarketBps, formatMarketPrice } from '../../hooks/useUniswapV2MarketPrice';

const ZERO = '0x0000000000000000000000000000000000000000';
const UNI_FACTORY: Record<number, string> = {
  8453: '0x8909dc15e40173ff4699343b6eb8132c65e18ec6',
  4663: '0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f',
};
const UNI_PAIR = '0x7b7e7a86bb5c39769f8385f403e1d3fc83678225';
const OUR_PAIR = '0x1111111111111111111111111111111111111111';
const WETH = '0x4200000000000000000000000000000000000006';

// What the chain answers, per test. `ourPair: undefined` = our factory's read still out.
const chain: {
  ourPair: string | undefined;
  ourReserves: readonly [bigint, bigint, number];
  uniPair: string | undefined;
  uniReserves: readonly [bigint, bigint, number];
  uniToken0: string;
  uniPairFails: boolean;
} = {} as never;

const refetch = vi.fn();
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0xdddddddddddddddddddddddddddddddddddddddd', isConnected: true }),
  useChainId: () => 8453,
  useWalletClient: () => ({ data: undefined }),
  useBalance: () => ({ data: undefined, isError: false }),
  useReadContract: ({ address, functionName, query }: { address: string; functionName: string; query?: { enabled?: boolean } }) => {
    if (query?.enabled === false || functionName !== 'getPair') return { data: undefined, isError: false, refetch };
    const isUniswap = Object.values(UNI_FACTORY).includes(address.toLowerCase());
    if (isUniswap && chain.uniPairFails) return { data: undefined, isError: true, refetch };
    return { data: isUniswap ? chain.uniPair : chain.ourPair, isError: false, refetch };
  },
  useReadContracts: ({ contracts, query }: { contracts: unknown[]; query?: { enabled?: boolean } }) => {
    if (query?.enabled === false) return { data: undefined, isError: false, isLoading: false, refetch };
    // The market read: getReserves + token0 on the Uniswap V2 pair.
    if (contracts.length === 2) {
      return { data: [{ status: 'success', result: chain.uniReserves }, { status: 'success', result: chain.uniToken0 }], isError: false, refetch };
    }
    // useAddLiquidity's ten reads: OUR pair's, then balances and allowances, then kLast.
    const pairKnown = !!chain.ourPair && chain.ourPair !== ZERO;
    return {
      data: contracts.map((_, i) => {
        if (i === 0) return pairKnown ? { status: 'success', result: chain.ourReserves } : { status: 'failure' };
        if (i === 1) return pairKnown ? { status: 'success', result: WETH } : { status: 'failure' };
        if (i < 5) return pairKnown ? { status: 'success', result: 0n } : { status: 'failure' };
        return { status: 'success', result: 0n };
      }),
      isLoading: false,
      refetch,
    };
  },
  useWriteContract: () => ({ writeContract: vi.fn(), data: undefined, isPending: false, reset: vi.fn(), error: null }),
  useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: () => <button type="button">Connect</button> }));
vi.mock('../ArtImg', () => ({ ArtImg: () => null }));
vi.mock('./TokenSelectModal', () => ({ TokenSelectModal: () => null }));

import { LiquidityTab } from './LiquidityTab';
import { expectTold } from '../../test/tell';

const show = (chainId: number) => render(<MemoryRouter><LiquidityTab chainId={chainId} /></MemoryRouter>);
const box = (coin: string) => screen.getByRole('textbox', { name: `${coin} to put in` });
const type = (coin: string, value: string) => fireEvent.change(box(coin), { target: { value } });
const market = () => screen.getByTestId('liquidity-market');
const match = () => screen.getByTestId('liquidity-match');
const gap = () => screen.getByTestId('liquidity-market-gap');

beforeEach(() => {
  // A brand-new pool on our venue; Uniswap V2 holds 100 WETH and 250,000 USDC: 1 ETH = 2,500 USDC.
  Object.assign(chain, {
    ourPair: ZERO,
    ourReserves: [0n, 0n, 0] as const,
    uniPair: UNI_PAIR,
    uniReserves: [100n * 10n ** 18n, 250_000n * 10n ** 6n, 0] as const,
    uniToken0: WETH,
    uniPairFails: false,
  });
});

describe('Match the market price, on a new pool', () => {
  it('on Base: shows the Uniswap V2 price, and the second box follows the first at it', () => {
    show(8453);
    const told = expectTold(market(), 'Market: 1 ETH = 2,500 USDC', /From the Uniswap V2 pool 0x7b7e\.\.\.8225 on Base/);
    expect(told).toHaveTextContent('which holds 100.0000 ETH and 250000.0000 USDC');
    expect(match()).toBeDisabled();
    type('ETH', '2');
    expect(box('USDC')).toHaveValue('5000');
    expect(gap()).toHaveTextContent('Your price matches the market');
  });

  it('an own price is left alone, and Match fills the box that was not typed last', () => {
    show(8453);
    type('USDC', '4000');
    type('ETH', '1');
    type('USDC', '4000');
    type('ETH', '2');
    // Both typed by a person: neither follows the other.
    expect(box('USDC')).toHaveValue('4000');
    fireEvent.click(match());
    expect(box('USDC')).toHaveValue('5000');
    expect(box('ETH')).toHaveValue('2');
    expect(gap()).toHaveTextContent('Your price matches the market');
  });

  it('fills the first box when the second was typed last', () => {
    show(8453);
    type('ETH', '3');
    type('USDC', '1250');
    expect(box('ETH')).toHaveValue('3');
    fireEvent.click(match());
    expect(box('ETH')).toHaveValue('0.5');
    expect(box('USDC')).toHaveValue('1250');
  });

  it('reads the pair the other way round when Uniswap lists the token first', () => {
    // Same pool, token0 = USDC: the reserves arrive swapped and must be swapped back.
    chain.uniToken0 = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
    chain.uniReserves = [250_000n * 10n ** 6n, 100n * 10n ** 18n, 0] as const;
    show(8453);
    expect(market()).toHaveTextContent('Market: 1 ETH = 2,500 USDC');
  });

  it('says how far a typed price is from the market, and what that costs past 3%', () => {
    show(8453);
    type('ETH', '1');
    type('USDC', '2550');
    expect(gap()).toHaveTextContent('Your price is 2.0% above the market');
    expect(gap()).not.toHaveTextContent('Traders');
    type('USDC', '2000');
    expectTold(market(), 'Your price is 20.0% below the market', 'Traders will trade your pool back to the market price, and you lose the difference.');
    expect(gap()).toHaveAttribute('data-tone', 'warn');
  });

  it('on Robinhood Chain: reads Robinhood\'s Uniswap V2 and names the chain', () => {
    chain.uniToken0 = WETH;
    show(4663);
    expectTold(market(), /^Market: 1 ETH = /, /From the Uniswap V2 pool .* on Robinhood Chain/);
    expect(match()).toBeInTheDocument();
  });

  it('with no Uniswap V2 pool: says there is no market price, and draws no Match', () => {
    chain.uniPair = ZERO;
    show(8453);
    expectTold(market(), 'No market price: you set the first price', 'There is no Uniswap V2 pool for ETH/USDC on Base to compare with.');
    expect(screen.queryByTestId('liquidity-match')).toBeNull();
    // Nothing to follow either: the second box waits for a person.
    type('ETH', '2');
    expect(box('USDC')).toHaveValue('');
  });

  it('a failed read is said as one, never as "no pool", and can be read again', () => {
    chain.uniPairFails = true;
    show(8453);
    expectTold(market(), 'Market price not read: yours is not checked', 'Uniswap V2 on Base did not answer.');
    expect(market()).not.toHaveTextContent(/no Uniswap V2 pool|No market price/i);
    expect(screen.queryByTestId('liquidity-match')).toBeNull();
    refetch.mockClear();
    fireEvent.click(screen.getByText('Read the market price again'));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('not offered where the pool already has a price, or nothing is known yet', () => {
  it('a pool with reserves: no market block (the amounts follow the pool)', () => {
    chain.ourPair = OUR_PAIR;
    chain.ourReserves = [10n ** 18n, 2_000n * 10n ** 6n, 0] as const;
    show(8453);
    expect(screen.queryByTestId('liquidity-market')).toBeNull();
    expect(screen.getByTestId('liquidity-pool-price')).toHaveTextContent('1 ETH = 2,000 USDC');
    type('ETH', '2');
    expect(box('USDC')).toHaveValue('4000');
  });

  it('while our factory has not answered: no market block', () => {
    chain.ourPair = undefined;
    show(8453);
    expect(screen.queryByTestId('liquidity-market')).toBeNull();
  });
});

describe('the maths', () => {
  it('matchAtMarket is amount × to ÷ from, in whole units', () => {
    expect(matchAtMarket(2n * 10n ** 18n, 100n * 10n ** 18n, 250_000n * 10n ** 6n)).toBe(5_000n * 10n ** 6n);
    expect(matchAtMarket(5n, 0n, 7n)).toBe(0n);
  });

  it('gapFromMarketBps is signed: above the market positive, below negative, none without both amounts', () => {
    const rA = 100n, rB = 250_000n;
    expect(gapFromMarketBps(1n, 2_500n, rA, rB)).toBe(0);
    expect(gapFromMarketBps(1n, 2_750n, rA, rB)).toBe(1_000);
    expect(gapFromMarketBps(1n, 2_250n, rA, rB)).toBe(-1_000);
    expect(gapFromMarketBps(0n, 2_250n, rA, rB)).toBeNull();
  });

  it('formatMarketPrice never prints scientific notation or a rounded-away price', () => {
    expect(formatMarketPrice(0.00000001234)).toBe('0.00000001234');
    expect(formatMarketPrice(2500)).toBe('2,500');
    expect(formatMarketPrice(0)).toBe('–');
  });
});
