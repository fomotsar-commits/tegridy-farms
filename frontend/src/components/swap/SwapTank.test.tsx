import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SwapTank, { type SwapTankProps } from './SwapTank';

const trade = (over: Partial<SwapTankProps['trade']> = {}): SwapTankProps['trade'] => ({
  pool: 'live', route: 'own', stage: 'planned', move: 0.0042, slippageBps: 50, ownText: '1 SOL', seaText: null, getText: '130,000 BAYLA', undecided: false, ...over,
});
const base = (over: Partial<SwapTankProps> = {}): SwapTankProps => ({
  keep: {}, pay: { symbol: 'SOL', mint: 'sol' }, buy: { symbol: 'BAYLA', mint: 'bayla' }, trade: trade(), end: null,
  pour: { most: 10_000_000_000n, amount: null, onPour: vi.fn() }, ...over,
});
const tank = () => screen.getByTestId('swap-tank');
/** The words drawn on it: they are drawing, so they are read from data-t. */
const drawn = () => [...tank().querySelectorAll('[data-t]')].map((n) => n.getAttribute('data-t'));

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('the swap tank', () => {
  it('draws the price move and the cancel line from the trade, and reads out none of it', () => {
    render(<SwapTank {...base()} />);
    expect(drawn()).toContain('MOVES PRICE 0.42%');
    expect(drawn()).toContain('CANCELS AT 0.92%');
    expect(tank().textContent).toBe('S');
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
  it('says no figure while no route is decided, nor for a trade that is all Jupiter’s', () => {
    const { rerender } = render(<SwapTank {...base({ trade: trade({ undecided: true }) })} />);
    expect(drawn().join()).not.toMatch(/PRICE|CANCELS/);
    rerender(<SwapTank {...base({ trade: trade({ route: 'sea', move: null, ownText: null, seaText: '1 SOL' }) })} />);
    expect(drawn().join()).not.toMatch(/PRICE|CANCELS/);
    expect(drawn()).toEqual(expect.arrayContaining(['JUPITER', '1 SOL']));
  });
  it('says a pool was not read, instead of leaving it out', () => {
    render(<SwapTank {...base({ trade: trade({ pool: 'unread', route: 'sea', move: null }) })} />);
    expect(drawn()).toEqual(expect.arrayContaining(['OUR POOL', 'NOT READ']));
  });

  it('turns solid only for a landing, on the trade that landed, though the form is empty by then', () => {
    const keep = {};
    const empty = trade({ stage: 'empty', route: 'none', move: null, ownText: null, getText: null });
    const { rerender } = render(<SwapTank {...base({ keep, trade: trade({ stage: 'sent' }) })} />);
    expect(tank().dataset.stage).toBe('sent');
    rerender(<SwapTank {...base({ keep, trade: empty, end: { n: 1, kind: 'landed', at: Date.now() } })} />);
    expect(tank().dataset.stage).toBe('landed');
    expect(drawn()).toEqual(expect.arrayContaining(['MOVED PRICE 0.42%', '≈ 130,000 BAYLA']));
    expect(drawn().some((t) => t!.startsWith('LANDED '))).toBe(true);
    act(() => { vi.advanceTimersByTime(8_000); });
    expect(tank().dataset.stage).toBe('empty');
  });
  it.each(['refused', 'expired', 'not-sent', 'unknown'] as const)('never draws %s as landed', (kind) => {
    const keep = {};
    const { rerender } = render(<SwapTank {...base({ keep, trade: trade({ stage: 'sent' }) })} />);
    rerender(<SwapTank {...base({ keep, trade: trade({ stage: 'empty', route: 'none', move: null }), end: { n: 1, kind, at: Date.now() } })} />);
    expect(tank().dataset.stage).toBe('empty');
    expect(drawn().join()).not.toMatch(/LANDED/);
  });
  it('shows an ending once: a form that comes back after the review does not land again', () => {
    const keep = {};
    const end = { n: 1, kind: 'landed' as const, at: Date.now() };
    const empty = trade({ stage: 'empty', route: 'none', move: null });
    const first = render(<SwapTank {...base({ keep, trade: trade({ stage: 'sent' }) })} />);
    first.rerender(<SwapTank {...base({ keep, trade: empty, end })} />);
    first.unmount();
    render(<SwapTank {...base({ keep, trade: empty, end })} />);
    expect(tank().dataset.stage).toBe('empty');
  });

  it('pours a tenth for a press with no finger held, as a screen reader makes', () => {
    const onPour = vi.fn();
    render(<SwapTank {...base({ pour: { most: 10_000_000_000n, amount: null, onPour } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hold to pour SOL' }));
    expect(onPour).toHaveBeenCalledTimes(1);
    const got = onPour.mock.calls[0]![0] as bigint;
    expect(got).toBeGreaterThan(0n);
    expect(got).toBeLessThan(1_000_000_000n);
  });
  it('has no tap while a trade is on its way', () => {
    render(<SwapTank {...base({ pour: null, trade: trade({ stage: 'asking' }) })} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
