/**
 * The add / remove form on each network it runs on (2026-10-18). Walked live on Base, the form
 * opened on Ethereum's TOWELI ("Your TOWELI balance could not be read": that address holds no
 * token on Base) and its token picker was empty ("No tokens found"), so a visitor had nothing
 * to pick without pasting an address. Each network now opens on its own headline token, the
 * one its swap opens on, and the picker lists that network's own tokens.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TOWELI_ADDRESS } from '../../lib/constants';

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0xdddddddddddddddddddddddddddddddddddddddd', isConnected: true }),
  useChainId: () => 1,
  useWalletClient: () => ({ data: undefined }),
  useBalance: () => ({ data: undefined, isError: false }),
  useReadContract: () => ({ data: undefined, refetch: vi.fn() }),
  useReadContracts: () => ({ data: undefined, refetch: vi.fn(), isLoading: false }),
  useWriteContract: () => ({ writeContract: vi.fn(), data: undefined, isPending: false, reset: vi.fn(), error: null }),
  useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: () => <button type="button">Connect</button> }));
vi.mock('../ArtImg', () => ({ ArtImg: () => null }));
// The picker, reduced to the list it was handed.
vi.mock('./TokenSelectModal', () => ({
  TokenSelectModal: ({ tokens }: { tokens: ReadonlyArray<{ symbol: string; address: string }> }) => (
    <ul data-testid="picker">{tokens.map((t) => <li key={t.address} data-address={t.address}>{t.symbol}</li>)}</ul>
  ),
}));

import { LiquidityTab, type LiquidityPick } from './LiquidityTab';
import { DEFAULT_TOKENS } from '../../lib/tokenList';

const tokenB = () => screen.getByTestId('liquidity-coin-b');
const task = (name: string) => screen.getByRole('button', { name });
const pickerSymbols = () => [...screen.getByTestId('picker').querySelectorAll('li')].map((li) => li.textContent);
const pickerAddresses = () => [...screen.getByTestId('picker').querySelectorAll('li')].map((li) => li.getAttribute('data-address')!.toLowerCase());

describe('the add / remove form on each network', () => {
  it('Ethereum opens on ETH + TOWELI and lists Ethereum\'s curated tokens, as before', () => {
    render(<LiquidityTab chainId={1} />);
    expect(tokenB()).toHaveTextContent('TOWELI');
    fireEvent.click(tokenB());
    expect(pickerSymbols()).toEqual(expect.arrayContaining(['ETH', 'WETH', 'TOWELI', 'USDC']));
  });

  it('Base opens on ETH + USDC and lists Base\'s own tokens, never Ethereum\'s TOWELI', () => {
    render(<LiquidityTab chainId={8453} />);
    expect(tokenB()).toHaveTextContent('USDC');
    expect(screen.queryByText(/TOWELI/)).toBeNull();
    fireEvent.click(tokenB());
    expect(pickerSymbols()).toEqual(['ETH', 'WETH', 'USDC']);
    expect(pickerAddresses()).toContain('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    expect(pickerAddresses()).not.toContain(TOWELI_ADDRESS.toLowerCase());
  });

  it('Robinhood Chain opens on ETH + USDG and lists Robinhood\'s own tokens', () => {
    render(<LiquidityTab chainId={4663} />);
    expect(tokenB()).toHaveTextContent('USDG');
    expect(screen.queryByText(/TOWELI/)).toBeNull();
    fireEvent.click(tokenB());
    expect(pickerSymbols()).toEqual(['ETH', 'WETH', 'USDG']);
    expect(pickerAddresses()).toContain('0x5fc5360d0400a0fd4f2af552add042d716f1d168');
  });

  it('a chain with no venue opens with the second coin unpicked, and says which networks the form runs on', () => {
    render(<LiquidityTab chainId={42161} />);
    expect(tokenB()).toHaveTextContent('Pick a coin');
    // Each box is named by the coin that goes in it: e2e/liquidity.spec.ts finds them by that name.
    expect(screen.getByRole('textbox', { name: 'ETH to put in' })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Coin to put in' })).toBeDisabled();
    expect(screen.getAllByPlaceholderText('0.0')).toHaveLength(2);
    // The last button asks for what is missing, and opens the picker for it.
    expect(screen.getByTestId('liquidity-submit')).toHaveTextContent('Pick the other coin');
    fireEvent.click(screen.getByTestId('liquidity-submit'));
    expect(screen.getByTestId('picker')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Switch to Ethereum, Robinhood Chain or Base to see pools and add or remove.');
  });

  // The page's pool list (components/pools/EvmPools.tsx) opens the form on the pool picked, on its chain only.
  const brbPick = (mode: LiquidityPick['mode']): LiquidityPick => ({
    chainId: 8453,
    a: DEFAULT_TOKENS[0]!,
    b: { address: '0x0e86eFe5Ba52336c2173AD69EE726e054619e0d8', symbol: 'BRB', name: 'BRB', decimals: 18, logoURI: '' },
    mode,
  });

  it('opens on a pool picked from the list, in the mode picked', () => {
    const { unmount } = render(<LiquidityTab chainId={8453} pick={brbPick('add')} />);
    expect(tokenB()).toHaveTextContent('BRB');
    expect(task('Add liquidity')).toHaveAttribute('aria-pressed', 'true');
    // A coin off the list: its ticker is its own claim, so its whole address is said with it.
    expect(screen.getByText('0x0e86eFe5Ba52336c2173AD69EE726e054619e0d8')).toBeVisible();
    unmount();
    render(<LiquidityTab chainId={8453} pick={brbPick('remove')} />);
    expect(task('Remove liquidity')).toHaveAttribute('aria-pressed', 'true');
    expect(tokenB()).toHaveTextContent('BRB');
    expect(screen.getByRole('group', { name: 'How much to take out' })).toBeInTheDocument();
  });

  it("ignores a pick made on another chain: its address is another contract here", () => {
    render(<LiquidityTab chainId={4663} pick={brbPick('remove')} />);
    expect(tokenB()).toHaveTextContent('USDG');
    expect(task('Add liquidity')).toHaveAttribute('aria-pressed', 'true');
  });
});
