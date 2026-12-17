// The first price against the market, as a needle. What it must never do: draw a price that was not
// compared the same as one that is at the market, or point the wrong way.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PriceNeedle } from './PriceNeedle';

const BAND = 0.03;
const draw = (gap: number | null, more: Partial<Parameters<typeof PriceNeedle>[0]> = {}) => {
  const view = render(<PriceNeedle testId="needle" gap={gap} band={BAND} price="1 CORN = 0.01 SOL" {...more} />);
  const el = screen.getByTestId('needle');
  const scale = el.querySelector<HTMLElement>('.needle-scale')!;
  return { view, el, hand: el.querySelector('.needle-hand'), at: Number(scale.style.getPropertyValue('--at')), lo: Number(scale.style.getPropertyValue('--lo')), hi: Number(scale.style.getPropertyValue('--hi')) };
};

describe('the price needle', () => {
  it('a price that was not compared draws no needle, and says why; a price at the market draws one, in the middle', () => {
    const none = draw(null, { children: <p>No market price to check against</p> });
    expect(none.hand).toBeNull();
    expect(none.el).toHaveAttribute('data-blank');
    expect(none.el).not.toHaveAttribute('data-off');
    expect(screen.getByText('No market price to check against')).toBeVisible();
    none.view.unmount();
    const level = draw(0);
    expect(level.hand).not.toBeNull();
    expect(level.el).not.toHaveAttribute('data-blank');
    expect(level.at).toBe(0.5);
  });

  it('above the market points right and below points left, further for a wider gap, and the widest stays on the scale', () => {
    const at = (gap: number) => {
      const d = draw(gap);
      d.view.unmount();
      return d.at;
    };
    const places = [-9, -0.1, -0.02, 0, 0.02, 0.1, 9].map(at);
    expect([...places].sort((x, y) => x - y)).toEqual(places);
    expect(new Set(places).size).toBe(places.length);
    expect(at(-0.1)).toBeLessThan(0.5);
    expect(at(0.1)).toBeGreaterThan(0.5);
    expect(places[0]).toBeGreaterThan(0);
    expect(places[6]).toBeLessThan(1);
  });

  it('is marked off only past the band, on either side, and the band it draws is the one it judges by', () => {
    for (const [gap, off] of [[0.03, false], [-0.03, false], [0.0301, true], [-0.0301, true], [0.5, true]] as const) {
      const d = draw(gap);
      expect(d.el.hasAttribute('data-off'), String(gap)).toBe(off);
      expect(d.at > d.hi || d.at < d.lo, String(gap)).toBe(off);
      d.view.unmount();
    }
  });

  it('shows the price, and one press matches the market', () => {
    const onSnap = vi.fn();
    draw(0.2, { onSnap, snapTestId: 'snap' });
    expect(screen.getByText('1 CORN = 0.01 SOL')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Match the market price' }));
    expect(onSnap).toHaveBeenCalledTimes(1);
  });

  it('with no market to match there is no such button; while it cannot be used it is off', () => {
    const none = draw(null);
    expect(screen.queryByRole('button')).toBeNull();
    none.view.unmount();
    const onSnap = vi.fn();
    draw(0.2, { onSnap, snapOff: true });
    const snap = screen.getByRole('button', { name: 'Match the market price' });
    expect(snap).toBeDisabled();
    fireEvent.click(snap);
    expect(onSnap).not.toHaveBeenCalled();
  });
});
