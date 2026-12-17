import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { cityRooms } from '../../hooks/useCityReads';
import { buildPlan } from '../../lib/city/plan';
import { readSheet } from '../../lib/sheet';
import { DiveIn } from './DiveIn';

const plan = buildPlan(cityRooms());
const mount = (id: string, onBack = vi.fn()) => {
  render(<MemoryRouter><DiveIn plot={plan.byId.get(id)!} read={undefined} onBack={onBack} /></MemoryRouter>);
  return onBack;
};
const hrefs = () => Object.fromEntries(screen.queryAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')!]));

describe('inside a building', () => {
  it('opens Buy and Add over the island for a Solana coin, on that coin', () => {
    mount('bayla');
    const doors = hrefs();
    for (const [name, kind] of [['Buy BAYLA', 'buy'], ['Add to the pool', 'add']] as const) {
      expect(doors[name]).toMatch(/^\/city\?/);
      const ask = readSheet(doors[name]!.slice('/city'.length))!;
      expect([ask.kind, ask.coin?.id]).toEqual([kind, 'bayla']);
    }
    expect(doors.Stake).toBe('/earn/bayla');
  });
  it('gives every building only doors that go somewhere, and the treasury none', () => {
    for (const p of plan.plots) {
      const { unmount } = render(<MemoryRouter><DiveIn plot={p} read={undefined} onBack={() => {}} /></MemoryRouter>);
      for (const href of Object.values(hrefs())) expect(href, p.id).toMatch(/^\/[a-z]/);
      if (p.id === 'treasury') expect(hrefs()).toEqual({});
      unmount();
    }
  });
  it('comes back on its button and on Escape', () => {
    const onBack = mount('soy');
    fireEvent.click(screen.getByRole('button', { name: /Back to the island/ }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(2);
  });
  it('says no dollars for a pool that was not read', () => {
    mount('bayla');
    expect(screen.getByTestId('city-inside').textContent).not.toMatch(/\$/);
  });
});
