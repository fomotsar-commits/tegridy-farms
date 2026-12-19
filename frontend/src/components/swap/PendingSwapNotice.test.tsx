// What a stranger reads above a held button (the read of #1429, 2026-12-03).
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SwapHold } from '../../hooks/useSwapHold';
import { PendingSwapNotice } from './PendingSwapNotice';

const note = (i: number, agoMs = 0) => ({ hash: `0x${String(i).repeat(64)}`, nonce: i, what: `${i} ETH for TOWELI`, sentAt: Date.now() - agoMs });
const sender = () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} });
const ask = (i: number, agoMs = 0) => ({ id: `ask${i}abcdef`, what: `${i} ETH for TOWELI`, at: Date.now() - agoMs });
const hold = (over: Partial<SwapHold>): SwapHold => ({ held: true, shown: [note(1, 12 * 60_000)], asked: [], waiting: true, look: null, holdsNow: () => true, noun: 'swap', nounNow: () => 'swap', notSent: () => '', tellOnce: () => false, sender, answered: () => {}, release: vi.fn(), ...over });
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

  it('on a surface that is not a swap, says transaction and names what the button will do', () => {
    const other = hold({ noun: 'transaction', shown: [{ ...note(1), what: 'Stake 1000 TOWELI', other: true }] });
    for (const [act, verb, off] of [['stake', 'stake', 'Staking'], ['zap', 'zap', 'Zapping'], ['trade', 'trade', 'Trading']] as const) {
      const { unmount } = render(<PendingSwapNotice hold={other} chainId={1} act={act} />);
      expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
      expect(text()).toContain(`${off} stays off until that transaction confirms or fails.`);
      expect(screen.getByRole('button', { name: `I checked my wallet, let me ${verb} again` })).toBeInTheDocument();
      expect(text()).toContain('It does not cancel that transaction.');
      expect(text()).not.toContain('swap');
      unmount();
    }
  });

  it('gives a batch no explorer link, since the wallet alone knows it', () => {
    const batch = { hash: 'batch-id-1', nonce: null, what: 'Zap 1 ETH', sentAt: Date.now(), batch: true as const, other: true as const };
    render(<PendingSwapNotice hold={hold({ noun: 'transaction', shown: [batch] })} chainId={1} act="zap" />);
    expect(text()).toContain('Zap 1 ETH, sent');
    expect(screen.queryByRole('link')).toBeNull();
    expect(text()).toContain('Check your wallet for it');
  });

  it('a wallet asked and not heard from: says the page cannot tell whether it was sent', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [ask(2, 3 * 60_000)] })} chainId={1} />);
    expect(screen.getByRole('status')).toHaveTextContent('Your wallet may have an earlier swap waiting');
    expect(text()).toContain('We asked your wallet to confirm a swap and have not seen the answer, so we cannot tell whether it was sent.');
    expect(text()).toContain('Swapping now could trade twice. Swap stays off until you have checked your wallet.');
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

// The read of #1466 (2026-12-10).
describe('the notice once every trade button shares the hold', () => {
  const batch = { hash: 'batch-id-1', nonce: null, what: 'Zap 1 ETH', sentAt: Date.now(), batch: true as const, other: true as const };
  const queued = { ...note(1), nonce: null, what: 'TWAP registration, 2 parts', other: true as const, queue: true as const };

  it('never says "again" about the risk: the earlier thing may have been something else', () => {
    for (const act of ['swap', 'buy', 'stake', 'zap', 'trade', 'order'] as const) {
      const { unmount } = render(<PendingSwapNotice hold={hold({})} chainId={1} act={act} />);
      expect(text(), act).not.toMatch(/again now/i);
      unmount();
    }
  });

  it('tells an order surface its orders wait, and the button lets them send', () => {
    render(<PendingSwapNotice hold={hold({ noun: 'transaction' })} chainId={1} act="order" />);
    expect(text()).toContain('Your orders wait until that transaction confirms or fails.');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let my orders send' })).toBeInTheDocument();
  });

  it('offers no explorer link for a queue hash the chain has never shown, and says where to look', () => {
    const { rerender } = render(<PendingSwapNotice hold={hold({ noun: 'transaction', shown: [queued] })} chainId={1} act="trade" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(text()).toContain("Check your Safe's queue for it");
    expect(text()).toContain("If it is still waiting in your Safe's queue, sign it or reject it there first.");
    expect(text()).not.toContain('speed it up');
    // Nothing here can see that queue, so the hold does not end by itself and does not say it will.
    expect(text()).toContain("Trading stays off until you press the button below: this page cannot see a Safe's queue.");
    expect(text()).not.toContain('confirms or fails');
    // A wallet whose hash the chain does know gets the link and the usual words.
    rerender(<PendingSwapNotice hold={hold({ noun: 'transaction', shown: [{ ...queued, nonce: 4 }] })} chainId={1} act="trade" />);
    expect(screen.getByRole('link', { name: 'View on Explorer' })).toBeInTheDocument();
    expect(text()).toContain('speed it up or cancel it there first');
    expect(text()).toContain('Trading stays off until that transaction confirms or fails.');
  });

  it('does not blame the network when the wallet gave no answer for a batch', () => {
    render(<PendingSwapNotice hold={hold({ noun: 'transaction', look: 'unread', shown: [batch] })} chainId={1} act="zap" />);
    expect(text()).toContain('Your wallet did not answer for it. Check your wallet.');
    expect(text()).not.toContain('reach the network');
  });
});

describe('the notice after a wallet answered without saying whether it sent', () => {
  const answered = (i: number) => ({ ...ask(i), unclear: true as const });
  const sentence = 'Your wallet answered with an error that does not say whether the swap was sent, so it may still go through.';

  it('says an answer came, and that it was not a clear one', () => {
    render(<PendingSwapNotice hold={hold({ shown: [], asked: [answered(2)] })} chainId={1} />);
    expect(text()).toContain(sentence);
    expect(text()).toContain('Swapping now could trade twice. Swap stays off until you have checked your wallet.');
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
