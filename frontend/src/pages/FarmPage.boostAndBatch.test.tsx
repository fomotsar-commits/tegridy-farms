// What the Farm page does with the two hooks that used to be mounted nowhere.
//
// Reachability is pinned by hooksAreMounted.test.ts; this pins BEHAVIOUR at the
// mount point, which is where a wiring mistake actually costs a user money:
//
//   1. A stale LP boost has to be visible and fixable HERE. The farm recomputes
//      the boost only inside stake/withdraw/exit, so a wallet that staked before
//      buying its JBAC earns at the unboosted rate until someone tells it.
//   2. The EIP-5792 path must never be taken on a wallet that has not advertised
//      support, and the CTA must describe the confirmation the user is about to
//      sign — "Approve TOWELI" in front of a prompt that also stakes is a lie
//      about what is being authorised.
//
// The child components are stubbed: this file is about the page's decisions, and
// StakingCard's own rendering is not on trial here.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const hooks = vi.hoisted(() => ({
  needsRefresh: false,
  canBatch: false,
  refreshBoost: vi.fn(),
  stakeOneClick: vi.fn(),
  /** The pending-trade hold the one-click hook hands the page. */
  held: false,
  shown: [] as unknown[],
  approve: vi.fn(),
  stake: vi.fn(),
  allowance: 0n,
  /** The LP farm's periodFinish as the hook reads it; undefined = the mock's old shape. */
  lpPeriodFinish: undefined as number | undefined,
  /** Captured from the last StakingCard render. */
  lastComputed: null as null | { stakeNeedsApproval: boolean },
  lastHandleStake: null as null | (() => void),
  lastHeldNoun: undefined as string | null | undefined,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('framer-motion', () => {
  const passthrough = new Proxy(
    {},
    { get: () => ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> },
  );
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0x1111111111111111111111111111111111111111', isConnected: true }),
  useChainId: () => 1,
}));

vi.mock('../hooks/useAutoRefreshBoost', () => ({
  useAutoRefreshBoost: () => ({ needsRefresh: hooks.needsRefresh, effectiveBalance: 0n, rawBalance: 0n }),
}));

vi.mock('../hooks/useOneClickStake', () => ({
  useOneClickStake: () => ({
    canBatch: hooks.canBatch,
    stakeOneClick: hooks.stakeOneClick,
    hold: { held: hooks.held, waiting: hooks.held, shown: hooks.shown, asked: [], look: null, noun: 'transaction', holdsNow: () => hooks.held, notSent: () => '', sender: () => () => {}, answered: () => {}, release: () => {} },
  }),
}));

vi.mock('../hooks/useLPFarming', () => ({
  useLPFarming: () => ({
    refreshBoost: hooks.refreshBoost, isPending: false, isConfirming: false,
    periodFinish: hooks.lpPeriodFinish, periodFinishUnread: false,
  }),
}));

vi.mock('../hooks/useFarmActions', () => ({
  useFarmActions: () => ({
    approve: hooks.approve,
    stake: hooks.stake,
    isSuccess: false,
    hash: undefined,
  }),
}));

vi.mock('../hooks/useUserPosition', () => ({
  useUserPosition: () => ({
    allowance: hooks.allowance,
    refetchAll: vi.fn(),
    pendingFormatted: '0',
    stakedFormatted: '0',
    hasPosition: false,
  }),
}));

vi.mock('../hooks/useFarmStats', () => ({ useFarmStats: () => ({ rewardPool: '0', dailyEmissions: '0' }) }));
vi.mock('../hooks/usePoolData', () => ({
  usePoolData: () => ({ apr: '0', aprNum: 0, isDeployed: false, rewardsRemaining: '0', secondsRemaining: 0 }),
}));
vi.mock('../hooks/useNFTBoost', () => ({
  useNFTBoost: () => ({ holdsJBAC: true, holdsGoldCard: false, boostLabel: 'JBAC +0.5x', boostMultiplier: 1.5 }),
}));
vi.mock('../contexts/PriceContext', () => ({ useTOWELIPrice: () => ({ priceInUsd: 0, ethUsd: 0, isLoaded: false }) }));
vi.mock('../hooks/usePriceHistory', () => ({ usePriceHistory: () => ({ history: [], error: null, isLoading: false }) }));
vi.mock('../hooks/useTransactionReceipt', () => ({ useTransactionReceipt: () => ({ showReceipt: vi.fn() }) }));
vi.mock('../hooks/useConfetti', () => ({ useConfetti: () => ({ fire: vi.fn() }) }));
vi.mock('../hooks/usePoolTVL', () => ({ usePoolTVL: () => ({ isLoaded: false, tvl: 0, lpSupply: 0n }) }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => undefined }));
vi.mock('../hooks/useAutoReset', () => ({ useAutoReset: () => undefined }));

vi.mock('../components/farm/FarmStatsRow', () => ({ FarmStatsRow: () => null }));
vi.mock('../components/farm/IncentivesStrip', () => ({ IncentivesStrip: () => null }));
vi.mock('../components/RealYieldProof', () => ({ RealYieldProof: () => null }));
vi.mock('../components/farm/LPFarmingSection', () => ({ LPFarmingSection: () => <div>lp farming</div> }));
vi.mock('../components/farm/LegacyStakingExit', () => ({ LegacyStakingExit: () => null }));
vi.mock('../components/farm/BoostScheduleTable', () => ({ BoostScheduleTable: () => null }));
vi.mock('../components/farm/LivePoolCard', () => ({ LivePoolCard: () => null }));
vi.mock('../components/farm/UpcomingPoolCard', () => ({ UpcomingPoolCard: () => null }));
vi.mock('../components/farm/poolConfig', () => ({ UPCOMING_POOLS: [] }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/ui/WrongChainGuard', () => ({ WrongChainBanner: () => null }));
vi.mock('../components/ui/ConnectPrompt', () => ({ ConnectPrompt: () => null }));
vi.mock('../components/ui/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

// The probe: capture the props the page hands the staking card.
vi.mock('../components/farm/StakingCard', () => ({
  StakingCard: (props: {
    computed: { stakeNeedsApproval: boolean };
    handleStake: () => void;
    input: { amount: string; setAmount: (v: string) => void };
    heldNoun?: string | null;
  }) => {
    hooks.lastHeldNoun = props.heldNoun;
    hooks.lastComputed = props.computed;
    hooks.lastHandleStake = props.handleStake;
    return (
      <>
        <input
          aria-label="stake amount"
          value={props.input.amount}
          onChange={(e) => props.input.setAmount(e.target.value)}
        />
        <button onClick={props.handleStake}>
          {props.computed.stakeNeedsApproval ? 'Approve TOWELI' : 'Stake & Lock'}
        </button>
      </>
    );
  },
}));

import FarmPage from './FarmPage';
import { toast } from 'sonner';
import { HoldRefusal } from '../hooks/useSwapHold';
import { BUNGALOW_STORAGE_KEY } from '../lib/bungalows';

// TOWELI's pool has its own address, /earn/toweli (App.tsx EarnPoolRoute);
// /earn alone is the list of every pool, whatever room is stored.
function renderFarm() {
  return render(
    <MemoryRouter initialEntries={['/earn/toweli']}>
      <Routes>
        <Route path="/earn/:poolId" element={<FarmPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Type an amount, which is what makes the approve/stake branch live at all. */
function enterAmount(value = '100') {
  fireEvent.change(screen.getByLabelText('stake amount'), { target: { value } });
}

beforeEach(() => {
  hooks.needsRefresh = false;
  hooks.lpPeriodFinish = undefined;
  hooks.canBatch = false;
  hooks.held = false;
  hooks.shown = [];
  hooks.lastHeldNoun = undefined;
  hooks.allowance = 0n;
  hooks.refreshBoost.mockReset();
  hooks.stakeOneClick.mockReset().mockResolvedValue('0xbatch');
  hooks.approve.mockReset();
  hooks.stake.mockReset();
  hooks.lastComputed = null;
  hooks.lastHandleStake = null;
});


/**
 * ⚠️ THIS FILE STANDS INSIDE THE TOWELI BUNGALOW, EXPLICITLY, AS OF 2026-09-05.
 *
 * It renders the CLASSIC TOWELI surface, and until now it got there by
 * accident: the page's wrapper branched on `getActiveBungalow()` /
 * `getBungalowIdentity()`, both of which are null when NOTHING is chosen, so
 * "no bungalow" and "the TOWELI bungalow" fell into the same branch. A test that
 * set nothing therefore rendered the TOWELI page — and so did a stranger
 * arriving at the venue, which was the bug (one resident's ticker, ~30 times,
 * on a page the venue was supposed to be speaking on).
 *
 * The wrapper now uses `isToweliVoice()` (arrival.ts), which separates the two.
 * So this file says where it is standing instead of relying on a collapsed
 * state. Real storage, not a mocked gate — that keeps the assertions pointed at
 * the SAME predicate the app runs, so if the gate changes shape again these
 * fail rather than quietly testing a stub.
 *
 * 2026-09-30: the ADDRESS picks the pool now — /earn/toweli, rendered by
 * renderFarm() — and /earn alone is the list whatever room is stored. The room
 * is still stored here, as the pool's door (EarnPoolRoute) stores it in the app.
 */

// The venue speaks for the whole island; the classic TOWELI stack lives in its
// own room. Stand in that room before rendering.
beforeEach(() => {
  window.localStorage.setItem(BUNGALOW_STORAGE_KEY, 'toweli');
});
afterEach(() => {
  window.localStorage.removeItem(BUNGALOW_STORAGE_KEY);
});

describe('stale LP boost (AUDIT F-7)', () => {
  it('says nothing when the boost is applied', () => {
    renderFarm();
    expect(screen.queryByRole('button', { name: /refresh boost/i })).toBeNull();
  });

  it('names the cause and offers the fix when the boost is stale', () => {
    hooks.needsRefresh = true;
    renderFarm();
    // The banner has to explain WHY, or it reads as a random error.
    expect(screen.getByText(/stake, withdraw or exit/i)).toBeTruthy();
    expect(screen.getByText(/unboosted rate/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /refresh boost/i }));
    expect(hooks.refreshBoost).toHaveBeenCalledTimes(1);
  });

  it('does not ask for gas to "earn the boosted rate" once the farm rewards have ended', () => {
    hooks.needsRefresh = true;
    hooks.lpPeriodFinish = 1_781_493_095; // 2026-06-15T03:11:35Z, landed
    renderFarm();
    expect(screen.queryByRole('button', { name: /refresh boost/i })).toBeNull();
  });
});

describe('EIP-5792 approve+stake', () => {
  it('keeps the sequential flow on a wallet that has not advertised batching', () => {
    hooks.canBatch = false;
    renderFarm();
    enterAmount();
    expect(hooks.lastComputed?.stakeNeedsApproval).toBe(true);
    expect(screen.getByRole('button', { name: 'Approve TOWELI' })).toBeTruthy();
  });

  it('labels the CTA for the confirmation it actually produces when batching', () => {
    hooks.canBatch = true;
    renderFarm();
    enterAmount();
    // One prompt does approve AND stake, so "Approve TOWELI" would understate it.
    expect(hooks.lastComputed?.stakeNeedsApproval).toBe(false);
    expect(screen.getByRole('button', { name: 'Stake & Lock' })).toBeTruthy();
  });

  it('does not batch when no approval is needed — there is nothing to collapse', () => {
    hooks.canBatch = true;
    hooks.allowance = 10n ** 30n;
    renderFarm();
    enterAmount();
    hooks.lastHandleStake?.();
    expect(hooks.stakeOneClick).not.toHaveBeenCalled();
    expect(hooks.stake).toHaveBeenCalledTimes(1);
  });

  it('falls back to the sequential flow for the rest of the session after a real batch failure', async () => {
    hooks.canBatch = true;
    hooks.stakeOneClick.mockRejectedValue(new Error('wallet_sendCalls not supported'));
    renderFarm();
    enterAmount();

    hooks.lastHandleStake?.();
    await waitFor(() => expect(hooks.stakeOneClick).toHaveBeenCalledTimes(1));
    // Retiring the path is the point: the next click must reach the proven flow.
    await waitFor(() => expect(hooks.lastComputed?.stakeNeedsApproval).toBe(true));
    hooks.lastHandleStake?.();
    expect(hooks.stakeOneClick).toHaveBeenCalledTimes(1);
    expect(hooks.approve).toHaveBeenCalledTimes(1);
  });

  it('keeps the one-click path when the hold refused: an unanswered trade is not a broken wallet', async () => {
    hooks.canBatch = true;
    hooks.stakeOneClick.mockRejectedValue(new HoldRefusal('Your earlier swap is not confirmed yet, so this one was not sent.'));
    renderFarm();
    enterAmount();

    hooks.lastHandleStake?.();
    await waitFor(() => expect(hooks.stakeOneClick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Your earlier swap is not confirmed yet, so this one was not sent.'));
    expect(hooks.lastComputed?.stakeNeedsApproval).toBe(false);
    expect(hooks.approve).not.toHaveBeenCalled();
  });

  it('hands the card the hold only on the one-click path, so the sequential stake is never held by it', () => {
    hooks.held = true;
    hooks.canBatch = false;
    renderFarm();
    enterAmount();
    expect(hooks.lastHeldNoun).toBeNull();
    cleanup();
    hooks.canBatch = true;
    renderFarm();
    enterAmount();
    expect(hooks.lastHeldNoun).toBe('transaction');
  });

  it('draws the held notice across both columns, so the card stays where it was', () => {
    hooks.canBatch = true;
    hooks.held = true;
    hooks.shown = [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }];
    renderFarm();
    enterAmount();
    expect(screen.getByTestId('swap-pending').className).toContain('lg:col-span-2');
  });

  it('keeps the one-click affordance when the user simply declined', async () => {
    hooks.canBatch = true;
    hooks.stakeOneClick.mockRejectedValue(Object.assign(new Error('User rejected'), { code: 4001 }));
    renderFarm();
    enterAmount();

    hooks.lastHandleStake?.();
    await waitFor(() => expect(hooks.stakeOneClick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hooks.lastComputed?.stakeNeedsApproval).toBe(false));
    expect(hooks.approve).not.toHaveBeenCalled();
  });
});
