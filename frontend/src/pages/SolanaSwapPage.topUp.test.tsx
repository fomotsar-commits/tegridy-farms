import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure } from '@testing-library/react';
import { PublicKey } from '@solana/web3.js';
import type { ReactNode } from 'react';

/**
 * SHORT OF SOL, OFFERED A CARD: roadmap item 7 (2026-12-07). When the SOL a visitor wants to
 * pay is more than the wallet holds, the swap mounts the card top-up for THIS Solana wallet
 * under "Insufficient SOL balance." Only for SOL: a card buys SOL, not the SPL token they
 * were paying with. Harness as SolanaSwapPage.balanceUnread.test.tsx.
 */

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

const USER = new PublicKey('5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const h = vi.hoisted(() => ({
  getBalance: vi.fn(),
  getTokenAccounts: vi.fn(),
  getQuote: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/analytics', () => ({ trackPageView: vi.fn() }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: vi.fn() }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/ClockLine', () => ({ ClockLine: () => null }));
vi.mock('../components/swap/ChainSwitch', () => ({ ChainSwitch: () => null }));
vi.mock('../components/swap/SolanaRouteLine', () => ({ SolanaRouteLine: () => null }));
vi.mock('../components/solana/PairChart', () => ({ PairChart: () => null }));
vi.mock('../components/solana/TokenDetail', () => ({ TokenDetail: () => null }));
vi.mock('../components/solana/SolanaConnectButton', () => ({ SolanaConnectButton: () => null }));
vi.mock('../components/solana/SolanaProviders', () => ({ SolanaProviders: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../lib/solanaTokenList', async (orig) => ({
  ...(await orig<typeof import('../lib/solanaTokenList')>()),
  fetchTrending: vi.fn(async () => []),
}));
vi.mock('../lib/jupiter', async (orig) => ({
  ...(await orig<typeof import('../lib/jupiter')>()),
  getQuote: h.getQuote,
  getUsdPrices: vi.fn(async () => ({})),
  getShield: vi.fn(async () => ({})),
  getTriggerOrders: vi.fn(async () => []),
  getRecurringOrders: vi.fn(async () => []),
}));
const connection = {
  getBalance: () => h.getBalance() as Promise<number>,
  getParsedTokenAccountsByOwner: () => h.getTokenAccounts() as Promise<unknown>,
  getSignatureStatuses: async () => ({ value: [null] }),
};
const wallet = { publicKey: USER, sendTransaction: vi.fn() };
vi.mock('@solana/wallet-adapter-react', () => ({
  useConnection: () => ({ connection }),
  useWallet: () => wallet,
}));

import SolanaSwapPage from './SolanaSwapPage';

function tokenAccount(amount: string) {
  return { account: { data: { parsed: { info: { tokenAmount: { amount } } } } } };
}

function open(pay: 'SOL' | 'USDC') {
  window.history.replaceState(null, '', pay === 'SOL' ? '/solana' : `/solana?in=${USDC_MINT}&out=${SOL_MINT}`);
  render(<SolanaSwapPage />);
}

const topUp = () => screen.queryByTestId('solana-top-up');

beforeEach(() => {
  localStorage.clear();
  vi.stubEnv('VITE_ONRAMP_TRANSAK_KEY', 'transak-key');
  vi.stubEnv('VITE_ONRAMP_TRANSAK_ENV', 'PRODUCTION');
  h.getBalance.mockReset();
  h.getTokenAccounts.mockReset();
  h.getQuote.mockReset();
  h.getQuote.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('SolanaSwapPage: short of SOL', () => {
  it('offers a card top-up that buys SOL into the connected wallet', async () => {
    h.getBalance.mockResolvedValue(1_000_000_000);
    open('SOL');
    await waitFor(() => expect(screen.getByText(/^Balance:/).textContent).toContain('1'));
    expect(topUp()).toBeNull();
    fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '2' } });
    expect(await screen.findByText('Insufficient SOL balance.')).toBeInTheDocument();
    expect(topUp()).not.toBeNull();
    const link = screen.getByRole('link', { name: 'Buy SOL with Transak' }) as HTMLAnchorElement;
    expect(new URL(link.href).searchParams.get('walletAddress')).toBe(USER.toBase58());
    expect(new URL(link.href).searchParams.get('network')).toBe('solana');
  });

  it('has no top-up while the SOL covers the amount', async () => {
    h.getBalance.mockResolvedValue(3_000_000_000);
    open('SOL');
    await waitFor(() => expect(screen.getByText(/^Balance:/).textContent).toContain('3'));
    fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '2' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Insufficient SOL balance.')).toBeNull();
    expect(topUp()).toBeNull();
  });

  it('short of another token (USDC), offers no card purchase of SOL', async () => {
    h.getTokenAccounts.mockResolvedValue({ value: [tokenAccount('1000000')] });
    open('USDC');
    await waitFor(() => expect(screen.getByText(/^Balance:/).textContent).toBe('Balance: 1'));
    fireEvent.change(screen.getByLabelText('Amount of USDC to pay'), { target: { value: '2' } });
    expect(await screen.findByText('Insufficient USDC balance.')).toBeInTheDocument();
    expect(topUp()).toBeNull();
  });
});
