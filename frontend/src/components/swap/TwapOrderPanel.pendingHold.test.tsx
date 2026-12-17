// While a trade this wallet sent is unanswered, the TWAP panel says why its button is off.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SwapHold } from '../../hooks/useSwapHold';

const { twap } = vi.hoisted(() => ({ twap: { hold: null as unknown as SwapHold } }));
vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: true, address: '0x1111111111111111111111111111111111111111' }) }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('../../hooks/useCowTwap', () => ({
  useCowTwap: () => ({ isSupported: true, isChecking: false, isSubmitting: false, reason: null, previewCalldata: vi.fn(), submitTwap: vi.fn(), hold: twap.hold }),
}));

import { TwapOrderPanel } from './TwapOrderPanel';

const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false, noun: 'transaction', nounNow: () => 'transaction', notSent: () => '', tellOnce: () => false, sender: () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} }), answered: () => {}, release: vi.fn(), ...over });

describe('the TWAP panel while a trade is unanswered', () => {
  it('says why, and keeps the button off', () => {
    twap.hold = hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'TWAP registration, 4 parts', sentAt: Date.now(), other: true }] });
    render(<MemoryRouter><TwapOrderPanel /></MemoryRouter>);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
  });

  it('is plain when nothing is held', () => {
    twap.hold = hold({});
    render(<MemoryRouter><TwapOrderPanel /></MemoryRouter>);
    expect(screen.queryByTestId('swap-pending')).toBeNull();
    expect(screen.getByRole('button', { name: /register twap/i })).toBeDisabled();
  });
});
