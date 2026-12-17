// The dashboard runs both order pollers, so it must say what a waiting order waits for, and give the
// way out there: a toast alone left no way to reach it (the read of #1466, 2026-12-10).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ loans: [] as unknown[], limit: [] as unknown[], dca: [] as unknown[], hold: null as unknown }));

vi.mock('wagmi', () => ({
  useAccount: () => ({
    address: '0x1111111111111111111111111111111111111111',
    isConnected: true,
    isReconnecting: false,
    isConnecting: false,
  }),
  useBalance: () => ({ data: undefined }),
  useChainId: () => 1,
  useReadContract: () => ({ data: undefined, isLoading: false, error: null }),
  useReadContracts: () => ({ data: [], refetch: () => {} }),
  useWriteContract: () => ({ writeContract: () => {}, data: undefined, isPending: false, error: null }),
  useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false }),
}));

vi.mock('framer-motion', () => {
  const passthrough = new Proxy(
    {},
    { get: () => ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> },
  );
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

vi.mock('../hooks/useAutoRefreshBoost', () => ({
  useAutoRefreshBoost: () => ({ needsRefresh: false, effectiveBalance: 0n, rawBalance: 0n }),
}));
vi.mock('../hooks/useLpPosition', () => ({
  useLpPosition: () => ({
    hasPosition: false, lpBalance: 0n, lpBalanceFormatted: '0', walletLp: 0n, walletLpFormatted: '0', stakedLp: 0n,
    stakedLpFormatted: '0', sharePct: 0, toweliAmount: 0, wethAmount: 0, pendingRewards: 0, farmingDeployed: true,
    isLoading: false, lpUnread: false, reservesUnread: false,
  }),
}));
vi.mock('../contexts/PriceContext', () => ({
  useTOWELIPrice: () => ({
    priceInEth: 0, priceInUsd: 0, ethUsd: 0, isLoaded: false, oracleStale: false,
    priceChange: 0, priceUnavailable: true, displayPriceStale: false,
    apiPriceDiscrepant: false, priceDiscrepancy: false, twapPriceInEth: 0,
    twapOverrideActive: false, priceSafeForSwaps: false, ethUsdForLaunch: 0,
  }),
}));
vi.mock('../hooks/useUserPosition', () => ({
  useUserPosition: () => ({
    hasPosition: false, positionUnread: false, isPaused: false, isLoading: false, tokenId: 0n,
    stakedFormatted: '0', pendingFormatted: '0', pendingReward: 0n, pendingLive: 0, accrualPerSec: 0,
    unsettledRewards: 0n, unsettledFormatted: '0', allowance: 0n, boostMultiplier: 1, isLocked: false,
    lockEnd: 0, autoMaxLock: false, refetchAll: vi.fn(),
  }),
}));
vi.mock('../hooks/usePoolData', () => ({
  usePoolData: () => ({
    apr: '0', aprNum: 0, isDeployed: true, isDry: false, secondsRemaining: 0, aprDisclaimer: null,
    totalStaked: '0', rewardRateRaw: 0n, rewardRateUnread: false, rewardsRemaining: '0',
    rewardsRemainingRaw: 0n, rewardsRemainingUnread: false, paused: false, isLoading: false, refetch: vi.fn(),
  }),
}));
vi.mock('../hooks/useFarmActions', () => ({
  useFarmActions: () => ({ claim: vi.fn(), isPending: false, isConfirming: false, isSuccess: false, hash: undefined, pendingEth: 0n }),
}));
vi.mock('../hooks/useNFTBoost', () => ({
  useNFTBoost: () => ({ holdsJBAC: false, holdsGoldCard: false, boostLabel: '', boostMultiplier: 1 }),
}));
vi.mock('../hooks/useDCA', () => ({ useDCA: () => ({ dueSchedules: [], schedules: [], activeSchedules: state.dca, hold: state.hold, isLoading: false }) }));
vi.mock('../hooks/useLimitOrders', () => ({ useLimitOrders: () => ({ activeOrders: state.limit, hold: state.hold, isLoading: false }) }));
vi.mock('../hooks/useMyLoans', () => ({ useMyLoans: () => ({ loans: state.loans, isLoading: false, isError: false, unreadCount: 0 }) }));
vi.mock('../hooks/usePriceHistory', () => ({ usePriceHistory: () => ({ history: [], error: null, isLoading: false }) }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => undefined }));
vi.mock('../hooks/useNetworkCheck', () => ({ useNetworkCheck: () => ({ isWrongNetwork: false, switchToMainnet: vi.fn() }) }));
vi.mock('../hooks/useRevenueStats', () => ({
  useRevenueStats: () => ({
    totalDistributed: '0', referralEarned: '0', referralPending: '0', referralPendingBig: 0n,
    referredCount: 0, referrer: undefined, hasReferrer: false, setReferrer: vi.fn(),
    claimReferralRewards: vi.fn(), refetch: vi.fn(), isPending: false, isConfirming: false,
  }),
}));
vi.mock('../hooks/useTowelie', () => ({ useTowelie: () => ({ say: vi.fn() }) }));

vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/ui/CardArt', () => ({ CardArt: () => null }));
vi.mock('../components/PositionHealth', () => ({ PositionHealth: () => null }));
vi.mock('../components/ReferralWidget', () => ({ ReferralWidget: () => null }));
vi.mock('../components/PriceAlertWidget', () => ({ PriceAlertWidget: () => null }));
vi.mock('../components/chart/PriceChart', () => ({ PriceChart: () => null }));
vi.mock('../components/Sparkline', () => ({ Sparkline: () => null }));
vi.mock('../components/ui/ConnectPrompt', () => ({ ConnectPrompt: () => null }));
vi.mock('../components/ui/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

import DashboardPage from './DashboardPage';
import { BUNGALOW_STORAGE_KEY } from '../lib/bungalows';

const note = { hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() };
const button = () => screen.queryByRole('button', { name: 'I checked my wallet, let my orders send' });
const open = () => render(<MemoryRouter><DashboardPage /></MemoryRouter>);

beforeEach(() => {
  window.localStorage.setItem(BUNGALOW_STORAGE_KEY, 'toweli');
  window.history.replaceState({}, '', '/dashboard');
  state.limit = [];
  state.dca = [];
  state.hold = { held: true, waiting: true, shown: [note], asked: [], look: null, noun: 'swap', nounNow: () => 'swap', holdsNow: () => true, notSent: () => '', tellOnce: () => false, sender: () => () => {}, answered: () => {}, release: () => {} };
});
afterEach(() => {
  window.localStorage.removeItem(BUNGALOW_STORAGE_KEY);
  window.history.replaceState({}, '', '/');
});

describe('Dashboard while a trade holds the orders', () => {
  it('draws the notice and its way out when a limit order is waiting', () => {
    state.limit = [{ id: 'o1' }];
    open();
    expect(screen.getByTestId('swap-pending')).toHaveTextContent('Your orders wait until that swap confirms or fails.');
    expect(button()).toBeInTheDocument();
  });

  it('does the same for a DCA schedule alone', () => {
    state.dca = [{ id: 's1' }];
    open();
    expect(button()).toBeInTheDocument();
  });

  it('says nothing when there is no order to wait', () => {
    open();
    expect(screen.queryByTestId('swap-pending')).toBeNull();
  });
});
