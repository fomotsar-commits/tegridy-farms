// While a trade this wallet sent is unanswered, the DCA tab says why its slices wait, and gives the way out.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';

const { dca } = vi.hoisted(() => ({ dca: { hold: null as unknown as SwapHold } }));

vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: true }) }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: () => null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock('../yield/DcaYieldPanel', () => ({ DcaYieldPanel: () => null }));
vi.mock('../ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('../../hooks/useDCA', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useDCA')>()),
  useDCA: () => ({ schedules: [], activeSchedules: [], dueSchedules: [], createSchedule: vi.fn(), cancelSchedule: vi.fn(), pauseSchedule: vi.fn(), resumeSchedule: vi.fn(), hold: dca.hold }),
}));

import { DCATab } from './DCATab';

const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false, noun: 'transaction', nounNow: () => 'transaction', notSent: () => '', tellOnce: () => false, sender: () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} }), answered: () => {}, release: vi.fn(), ...over });

describe('the DCA tab while a trade is unanswered', () => {
  it('says why, and the way out', () => {
    dca.hold = hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'Limit order: 0.01 ETH for TOWELI', sentAt: Date.now(), other: true }] });
    render(<DCATab />);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let my orders send' })).toBeInTheDocument();
  });

  it('is plain when nothing is held', () => {
    dca.hold = hold({});
    render(<DCATab />);
    expect(screen.queryByTestId('swap-pending')).toBeNull();
  });
});
