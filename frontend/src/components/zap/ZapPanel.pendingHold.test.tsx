// While a trade this wallet sent is unanswered, the zap panel says why its button is off.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';

const { zap } = vi.hoisted(() => ({ zap: { hold: null as unknown as SwapHold } }));
vi.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: true, address: '0x1111111111111111111111111111111111111111' }),
  useChainId: () => 1,
}));
vi.mock('../../hooks/useZapPlan', () => ({ useZapPlan: () => ({ result: null, isQuoting: false, fee: null }) }));
vi.mock('../../hooks/useLpEmissionsPhase', () => ({ useLpFarmDeposit: () => ({ open: true }) }));
vi.mock('../../hooks/useZapRun', () => ({
  useZapRun: () => ({
    run: null, readout: null, resume: null, canBatch: false, persisted: true, persistWarning: null, blockedReason: null,
    orphanedRun: null, isRunning: false, hold: zap.hold, start: vi.fn(), resumeRun: vi.fn(), verifyStep: vi.fn(), markStepOutcome: vi.fn(), discard: vi.fn(),
  }),
}));

import { ZapPanel } from './ZapPanel';

const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], look: null, holdsNow: () => false, noun: 'transaction', nounNow: () => 'transaction', notSent: () => '', sender: () => () => {}, answered: () => {}, release: vi.fn(), ...over });

describe('the zap panel while a trade is unanswered', () => {
  it('says why, offers the way out, and keeps the button off', () => {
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
