// While a trade this wallet sent is unanswered, the zap panel says why its button is off.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';

const { zap } = vi.hoisted(() => ({ zap: { hold: null as unknown as SwapHold, result: null as unknown, run: null as unknown, readout: null as unknown, resume: null as unknown } }));
vi.mock('../../lib/stakingBetaOver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/stakingBetaOver')>()),
  STAKING_V1_TAKES_NEW_STAKES: true,
}));
vi.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: true, address: '0x1111111111111111111111111111111111111111' }),
  useChainId: () => 1,
}));
vi.mock('../../hooks/useZapPlan', () => ({ useZapPlan: () => ({ result: zap.result, isQuoting: false, fee: { label: 'Venue fee', value: '0.50%', unavailable: false, note: '' } }) }));
vi.mock('../../hooks/useLpEmissionsPhase', () => ({ useLpFarmDeposit: () => ({ open: true }) }));
vi.mock('../../hooks/useZapRun', () => ({
  useZapRun: () => ({
    run: zap.run, readout: zap.readout, resume: zap.resume, canBatch: false, persisted: true, persistWarning: null, blockedReason: null,
    orphanedRun: null, isRunning: false, hold: zap.hold, start: vi.fn(), resumeRun: vi.fn(), verifyStep: vi.fn(), markStepOutcome: vi.fn(), discard: vi.fn(),
  }),
}));

import { ZapPanel } from './ZapPanel';
import { planZap } from '../../lib/zap/planner';
import { TOWELI_ADDRESS } from '../../lib/constants';

const planned = () => planZap({
  venueId: 'staking-lock', account: '0x1111111111111111111111111111111111111111', chainId: 1, inputToken: TOWELI_ADDRESS,
  inputSymbol: 'TOWELI', inputIsNative: false, amountIn: (100n * 10n ** 18n).toString(), slippageBps: 50, lockDurationSeconds: '7776000',
}, { toTowelie: null }, 1);

const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false, noun: 'transaction', nounNow: () => 'transaction', notSent: () => '', tellOnce: () => false, sender: () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} }), answered: () => {}, release: vi.fn(), ...over });

describe('the zap panel while a trade is unanswered', () => {
  it('says why, offers the way out, and keeps the button off', () => {
    zap.result = planned();
    zap.hold = hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'Limit order: 0.01 ETH for TOWELI', sentAt: Date.now(), other: true }] });
    render(<ZapPanel />);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let me zap again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
  });

  it('is plain when nothing is held', () => {
    zap.hold = hold({});
    render(<ZapPanel />);
    expect(screen.queryByTestId('swap-pending')).toBeNull();
    expect(screen.getByRole('button', { name: /^zap$/i })).toBeInTheDocument();
  });
});

// The read of #1466 (2026-12-10): "Waiting" over a button that is dead anyway tells a stranger to wait for nothing.
describe('the zap panel with no zap to run', () => {
  const held = () => hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }] });

  it('says nothing about waiting when there is no plan the wait would release', () => {
    zap.result = null;
    zap.hold = held();
    render(<ZapPanel />);
    expect(screen.queryByTestId('swap-pending')).toBeNull();
    expect(screen.getByRole('button', { name: /^zap$/i })).toBeDisabled();
  });

  it('keeps Resume off while held', () => {
    zap.result = planned();
    zap.run = { steps: [] };
    zap.readout = { tone: 'neutral', headline: 'Stopped part way', detail: 'One step is done.', holding: 'TOWELI', isComplete: false };
    zap.resume = { kind: 'resume', fromStep: 1 };
    zap.hold = held();
    render(<ZapPanel />);
    expect(screen.getByTestId('swap-pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resume from step 2/i })).toBeDisabled();
    zap.run = zap.readout = zap.resume = null;
  });
});
