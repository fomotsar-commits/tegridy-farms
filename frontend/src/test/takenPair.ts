import { within } from '@testing-library/react';
import { expect } from 'vitest';
import { expectTold } from './tell';

/**
 * On the Open form, a pair whose pool is already there (owner ruling 2026-11-01: one pool per pair and fee
 * tier). Said in view, with the pool's whole address one press away, and nothing here can open a second:
 * no box to type in and no Review. `goes`: whether one press takes the person to that pool's own Add form;
 * with no such press the line in view does not say to add. `off`: the pool is priced off the market, said in
 * view. Returns that button.
 */
export function expectTaken(panel: HTMLElement, o: { symbol: string; says: string; goes?: boolean; off?: boolean }): HTMLElement | null {
  const goes = o.goes !== false;
  expectTold(within(panel).getByTestId('lp-create-taken'), `The ${o.symbol} pool is already open${o.off ? ', but its price is off the market' : goes ? ': add to it' : ''}`, o.says);
  expect(within(panel).queryAllByRole('textbox')).toEqual([]);
  expect(within(panel).queryByRole('button', { name: 'Review: open the pool' })).toBeNull();
  expect(within(panel).queryByTestId('lp-review-why')).toBeNull();
  expect(within(panel).queryByTestId('lp-create-advice')).toBeNull();
  expect(within(panel).queryByTestId('lp-create-first')).toBeNull();
  expect(within(panel).getByRole('button', { name: 'Close' })).toBeEnabled();
  const go = within(panel).queryByRole('button', { name: `Add to the ${o.symbol} pool` });
  if (goes) expect(go).toBeEnabled();
  else expect(go).toBeNull();
  return go;
}
