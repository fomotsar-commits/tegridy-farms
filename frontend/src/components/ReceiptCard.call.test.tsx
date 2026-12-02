// THE CALL's receipt (the island's page, answer forty-one's v3 in SOL): a buy through a call ends on the venue's own
// card, its shore, and the page's words: "0.5 SOL, through @caller's call", "Your light is on this call's shore.
// @caller was just paid.", Fee and To @caller rows read from the transaction, and "This buy is your call now."
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ReceiptCard } from './ReceiptCard';
import { clearReceipt, raiseReceipt, settleReceipt, type Receipt } from '../lib/receipt';
import { clearScreenMoves } from '../lib/screenMove';
import { clearLanded } from '../lib/landed';
import { startShoreMoment } from '../lib/shoreMoment';

vi.mock('../hooks/useConfetti', () => ({ useConfetti: () => ({ fire: () => {} }) }));
vi.mock('../lib/shoreMoment', () => ({ startShoreMoment: vi.fn(() => () => {}) }));

const SIG = '5Kq3' + 'x'.repeat(80) + '9xWz';
const BIG = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';

function called(over: Partial<Receipt> = {}): Receipt {
  return {
    signature: SIG,
    explorerUrl: `https://solscan.io/tx/${SIG}`,
    wallet: '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv',
    action: 'bought',
    coin: { symbol: 'BIG BRAIN', mint: BIG },
    island: false,
    title: null,
    under: null,
    fee: { kind: 'reading' },
    clock: null,
    holders: null,
    lps: null,
    call: { who: '@caller', why: 'paid', paid: null },
    ...over,
  };
}

const land = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  act(() => vi.mocked(startShoreMoment).mock.lastCall?.[0].onLanded?.());
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('none', { status: 404 })));
  clearReceipt();
  clearScreenMoves();
  clearLanded();
  render(<ReceiptCard />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a buy through a call that paid its caller', () => {
  it('says whose call, that the caller was paid, the fee and the caller’s part of it, and that the buy is a call now', async () => {
    act(() => raiseReceipt(called()));
    act(() => settleReceipt(SIG, {
      title: 'Bought 10,000 BIG BRAIN',
      under: '0.5 SOL, through @caller’s call',
      fee: { kind: 'site', venue: '0.001998 SOL' },
      call: { who: '@caller', why: 'paid', paid: { fee: '0.002498', cut: '0.0005' } },
    }));
    await land();
    expect(screen.getByTestId('receipt-card').textContent).toBe(
      [
        'Bought 10,000 BIG BRAIN',
        '0.5 SOL, through @caller’s call',
        'Your light is on this call’s shore. @caller was just paid.',
        'Fee0.002498 SOL',
        'To @caller0.0005 SOL of itonly while they hold',
        'Signature5Kq3 … 9xWz ↗',
        'This buy is your call now. It pays you while you hold.',
        'Share on X',
        'Back to the call',
      ].join(''),
    );
    expect(screen.getByText('this call’s shore.').tagName).toBe('STRONG');
  });

  // The review of #1418 (CodeRabbit): "was just paid" is said from the transaction, never before it is read.
  it('says the caller was paid only once the transaction shows it', async () => {
    act(() => raiseReceipt(called()));
    await land();
    expect(screen.getByTestId('receipt-shore-line').textContent).toBe('Your light is on this call’s shore.');
    act(() => settleReceipt(SIG, { fee: { kind: 'site', venue: '0.001998 SOL' }, call: { who: '@caller', why: 'paid', paid: null } }));
    expect(screen.getByTestId('receipt-shore-line').textContent).toBe('Your light is on this call’s shore.');
    act(() => settleReceipt(SIG, { call: { who: '@caller', why: 'paid', paid: { fee: '0.002498', cut: '0.0005' } } }));
    expect(screen.getByTestId('receipt-shore-line').textContent).toBe('Your light is on this call’s shore. @caller was just paid.');
  });

  it('shares as the buyer’s own call', () => {
    act(() => raiseReceipt(called()));
    const href = screen.getByTestId('receipt-share').getAttribute('href')!;
    expect(new URL(href).searchParams.get('text')).toBe(`Calling $BIG BRAIN. If I sell, you’ll see it. https://memetics.finance/call/${SIG}`);
  });
});

describe('a buy through a call that paid nobody', () => {
  for (const [why, line] of [
    ['sold', 'The caller sold, so nobody was paid.'],
    ['balance-unread', 'The caller’s balance could not be read, so nobody was paid.'],
    ['too-long', 'This route had no room for the caller’s cut, so nobody was paid.'],
  ] as const) {
    it(`${why}: the venue's own fee row, and the line says why`, async () => {
      act(() => raiseReceipt(called({ call: { who: '@caller', why, paid: null } })));
      act(() => settleReceipt(SIG, { title: 'Bought 10,000 BIG BRAIN', under: '0.5 SOL, on the venue', fee: { kind: 'site', venue: '0.0025 SOL' } }));
      await land();
      const text = screen.getByTestId('receipt-card').textContent!;
      expect(text).toContain(`Your light is on this call’s shore. ${line}`);
      expect(text).toContain('To the venue and the island0.0025 SOL');
      expect(text).not.toContain('To @caller');
      expect(text).toContain('This buy is your call now. It pays you while you hold.');
    });
  }
});

describe('a buy with no call keeps its card', () => {
  it('no call line, no call rows', async () => {
    act(() => raiseReceipt(called({ call: undefined, island: true, coin: { symbol: 'BAYLA', mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump' }, clock: 'day1' })));
    await land();
    const text = screen.getByTestId('receipt-card').textContent!;
    expect(text).toContain("You're on $BAYLA's shore. Every light here holds it.");
    expect(text).not.toContain('call’s shore');
    expect(text).toContain('Day 1 of your clock on BAYLA starts tonight.');
  });
});
