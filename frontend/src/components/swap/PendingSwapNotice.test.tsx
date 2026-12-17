// What a stranger reads above a held button (the read of #1429, 2026-12-03).
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';
import { PendingSwapNotice } from './PendingSwapNotice';

const note = (i: number, agoMs = 0) => ({ hash: `0x${String(i).repeat(64)}` as `0x${string}`, nonce: i, what: `${i} ETH for TOWELI`, sentAt: Date.now() - agoMs });
const sender = () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} });
const ask = (i: number, agoMs = 0) => ({ id: `ask${i}abcdef`, what: `${i} ETH for TOWELI`, at: Date.now() - agoMs });
const hold = (over: Partial<SwapHold>): SwapHold => ({ held: true, shown: [note(1, 12 * 60_000)], asked: [], waiting: true, look: null, holdsNow: () => true, sender, answered: () => {}, release: vi.fn(), ...over });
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

  it('a wallet asked and not heard from: says the page cannot tell whether it was sent', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [ask(2, 3 * 60_000)] })} chainId={1} />);
    expect(screen.getByRole('status')).toHaveTextContent('Your wallet may have an earlier swap waiting');
    expect(text()).toContain('We asked your wallet to confirm a swap and have not seen the answer, so we cannot tell whether it was sent.');
    expect(text()).toContain('Swapping again now could trade twice. Swap stays off until you have checked your wallet.');
    expect(text()).toContain('2 ETH for TOWELI, asked 3m ago');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: 'I checked my wallet, let me swap again' })).toBeInTheDocument();
    expect(text()).toContain('If your wallet is still asking about that swap, answer it there first. If you confirmed it, wait until your wallet shows it confirmed before you swap again.');
    expect(text()).not.toContain('It does not cancel that swap');
  });

  it('on a buying surface, speaks of buying', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [ask(2)] })} chainId={1} act="buy" />);
    expect(text()).toContain('Buying now could trade twice. Buying stays off until you have checked your wallet.');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let me buy again' })).toBeInTheDocument();
  });

  it('with a note and an ask: the note leads, the ask is named after it, one button answers both', () => {
    const release = vi.fn();
    render(<PendingSwapNotice hold={hold({ asked: [ask(2)], release })} chainId={1} />);
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier swap is not confirmed yet');
    expect(text()).toContain('We also asked your wallet to confirm a swap and have not seen the answer:');
    expect(text()).toContain('2 ETH for TOWELI, asked just now');
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('draws nothing when no note and no ask is shown', () => {
    const { container } = render(<PendingSwapNotice hold={hold({ shown: [], asked: [] })} chainId={1} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the notice after a wallet answered without saying whether it sent', () => {
  const answered = (i: number) => ({ ...ask(i), unclear: true as const });
  const sentence = 'Your wallet answered with an error that does not say whether the swap was sent, so it may still go through.';

  it('says an answer came, and that it was not a clear one', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [answered(2)] })} chainId={1} />);
    expect(text()).toContain(sentence);
    expect(text()).toContain('Swapping again now could trade twice. Swap stays off until you have checked your wallet.');
    expect(text()).not.toContain('have not seen the answer');
  });

  it('on a buying surface, speaks of buying', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [answered(2)] })} chainId={1} act="buy" />);
    expect(text()).toContain(sentence);
    expect(text()).toContain('Buying now could trade twice. Buying stays off until you have checked your wallet.');
  });

  it('beside one still unanswered, it claims no answer for both', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [answered(2), ask(3)] })} chainId={1} />);
    expect(text()).toContain('We asked your wallet to confirm a swap and have not seen the answer');
    expect(text()).not.toContain(sentence);
  });

  it('beside a sent swap, it is named after it in its own words', () => {
    render(<PendingSwapNotice hold={hold({ asked: [answered(2)] })} chainId={1} />);
    expect(text()).toContain('Your wallet also answered a swap with an error that does not say whether it was sent:');
    expect(text()).not.toContain('have not seen the answer');
  });
});
