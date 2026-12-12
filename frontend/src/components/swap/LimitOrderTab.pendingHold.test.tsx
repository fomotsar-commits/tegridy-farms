// While a trade this wallet sent is unanswered, the CoW button is off and the notice says why.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';

const { limit } = vi.hoisted(() => ({ limit: { hold: null as unknown as SwapHold } }));

vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: true }) }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: () => null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock('../../hooks/useLimitOrders', () => ({
  useLimitOrders: () => ({ orders: [], activeOrders: [], pastOrders: [], createOrder: vi.fn(), cancelOrder: vi.fn(), hold: limit.hold }),
}));
vi.mock('../../hooks/useCowLimitOrder', () => ({ useCowLimitOrder: () => ({ records: [], isPlacing: false, placeOrder: vi.fn() }) }));

import { LimitOrderTab } from './LimitOrderTab';

const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false, noun: 'transaction', nounNow: () => 'transaction', notSent: () => '', tellOnce: () => false, sender: () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} }), answered: () => {}, release: vi.fn(), ...over });

describe('the limit order tab while a trade is unanswered', () => {
  it('says why, and turns the place button off', () => {
    limit.hold = hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }] });
    render(<LimitOrderTab />);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let my orders send' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
  });

  it('is plain when nothing is held', () => {
    limit.hold = hold({});
    render(<LimitOrderTab />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: /place limit order/i })).toBeInTheDocument();
  });
});
