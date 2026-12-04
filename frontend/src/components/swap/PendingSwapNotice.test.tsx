// What a stranger reads above a held button (the read of #1429, 2026-12-03).
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';
import { PendingSwapNotice } from './PendingSwapNotice';

const note = (i: number, agoMs = 0) => ({ hash: `0x${String(i).repeat(64)}` as `0x${string}`, nonce: i, what: `${i} ETH for TOWELI`, sentAt: Date.now() - agoMs });
const hold = (over: Partial<SwapHold>): SwapHold => ({ held: true, shown: [note(1, 12 * 60_000)], look: null, holdsNow: () => true, sender: () => () => {}, answered: () => {}, release: vi.fn(), ...over });
const text = () => screen.getByTestId('swap-pending').textContent ?? '';

describe('the pending-swap notice', () => {
  it('names the earlier swap, when it was sent, and what the button does not do', () => {
    render(<PendingSwapNotice hold={hold({})} chainId={1} />);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier swap is not confirmed yet');
    expect(text()).toContain('Swap stays off until that swap confirms or fails.');
    expect(text()).toContain('1 ETH for TOWELI, sent 12m ago');
    expect(screen.getByRole('link', { name: 'View on Explorer' })).toBeInTheDocument();
    expect(text()).toContain('This button only turns Swap back on. It does not cancel that swap.');
  });

  it('on a buying surface, speaks of buying', () => {
    render(<PendingSwapNotice hold={hold({})} chainId={1} act="buy" />);
    expect(text()).toContain('Buying now could trade twice. Buying stays off until that swap confirms or fails.');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let me buy again' })).toBeInTheDocument();
    expect(text()).not.toContain('Swap stays off');
  });

  it('draws three notes at most and counts the rest', () => {
    render(<PendingSwapNotice hold={hold({ shown: [1, 2, 3, 4, 5].map((i) => note(i)) })} chainId={1} />);
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(text()).toContain('and 2 more, not listed here');
  });

  it('says plainly what it could not read', () => {
    const { rerender } = render(<PendingSwapNotice hold={hold({ look: 'mined' })} chainId={1} />);
    expect(text()).toContain('It is on chain, but we could not read yet whether it went through. Check it on the explorer before you swap again.');
    rerender(<PendingSwapNotice hold={hold({ look: 'mined' })} chainId={1} act="buy" />);
    expect(text()).toContain('Check it on the explorer before you buy again.');
    rerender(<PendingSwapNotice hold={hold({ look: 'unread' })} chainId={1} />);
    expect(text()).toContain('We could not reach the network just now. We will keep trying.');
  });
});
