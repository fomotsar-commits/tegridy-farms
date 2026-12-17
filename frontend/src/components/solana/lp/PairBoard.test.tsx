// The pair board on the Open a pool card: one tile a coin. A pair whose pool is open must say so and lead
// to that pool, never to a second one; a free pair opens the form on that coin. And a ticker is only a
// coin's own claim, so every coin and every pool is named by its whole address under the tiles.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PairBoard } from './PairBoard';
import type { PairFacts } from './offers';
import { assessPool, type PoolHealth } from '../../../lib/solana/lp/poolHealth';
import type { OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { BAYLA_QUOTE, SOL_QUOTE, USDC_QUOTE, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { buildPool, key, viewOf } from '../../../lib/solana/lp/testkit.fixture';

const mint = key();
const ok: TokenSafety = { kind: 'read', mint: mint.toBase58(), verdict: 'ok', blocks: [], warnings: [], facts: null, name: null, symbol: null, metadataSource: 'none' };
/** 10 SOL and 1,000 tokens: 0.01 SOL a token. `plain`: jsdom cannot derive a program's addresses. */
const pool = (): PoolView => viewOf(buildPool({ plain: true, mint, quoteReserve: 10n * 10n ** 9n, tokenReserve: 1_000n * 10n ** 6n, openTime: 100n }), { sol: 10n * 10n ** 9n, tok: 1_000n * 10n ** 6n });
const at = (p: number): OutsidePrice => ({ kind: 'ok', solPerToken: p, source: 'Jupiter' });
const noRoute: OutsidePrice = { kind: 'no-route', detail: 'Jupiter has no route for this token' };
const health = (view: PoolView, outside: OutsidePrice): PoolHealth => assessPool({ view, outside, tokenDecimals: 6, chainNow: 1_000n, safety: ok });

const free = (coin: QuoteCoin, o: Partial<PairFacts> = {}): PairFacts => ({ coin, advice: { kind: 'none' }, warned: false, hasPool: false, taken: null, standard: 'empty', ...o });
const taken = (coin: QuoteCoin, view: PoolView): PairFacts => free(coin, { advice: { kind: 'exists', pool: view }, hasPool: true, taken: { pool: view, warned: false }, standard: 'taken' });

function board(pairs: PairFacts[], o: Partial<Parameters<typeof PairBoard>[0]> = {}) {
  const on = { onGo: vi.fn(), onOpen: vi.fn(), onAnother: vi.fn() };
  const { container } = render(<PairBoard pairs={pairs} healths={new Map()} goes={new Set()} cut={false} busy={false} {...on} {...o} />);
  const tile = (symbol: string) => container.querySelector<HTMLElement>(`.pair-tile[data-coin="${symbol}"]`)!;
  return { ...on, tile };
}

describe('the pair board', () => {
  it('a free pair says it is free and opens the form on that coin', () => {
    const { tile, onOpen, onGo } = board([free(SOL_QUOTE), free(USDC_QUOTE)]);
    expect(within(tile('USDC')).getByText('Free')).toBeVisible();
    expect(tile('USDC')).not.toHaveAttribute('data-taken');
    expect(tile('USDC')).toHaveAccessibleName(/USDC.*Free.*Open ?a USDC pool$/);
    fireEvent.click(tile('USDC'));
    expect(onOpen.mock.calls).toEqual([[USDC_QUOTE.mint, tile('USDC')]]);
    expect(onGo).not.toHaveBeenCalled();
  });

  it('a pair whose pool is open says what that pool holds and goes to it: never Open, never Free', () => {
    const view = pool();
    const { tile, onOpen, onGo } = board([taken(SOL_QUOTE, view), free(USDC_QUOTE)], { healths: new Map([[view.address, health(view, at(0.01))]]), goes: new Set([view.address]) });
    expect(tile('SOL')).toHaveAttribute('data-taken');
    expect(tile('SOL')).not.toHaveAttribute('data-warned');
    expect(within(tile('SOL')).getByText('10 SOL')).toBeVisible();
    expect(tile('SOL')).not.toHaveTextContent(/Open|Free/);
    expect(tile('SOL')).toHaveAccessibleName(/Add ?to the SOL pool$/);
    fireEvent.click(tile('SOL'));
    expect(onGo.mock.calls).toEqual([[view, tile('SOL')]]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('an open pool this card does not send anyone to is named, with nothing to press', () => {
    const view = pool();
    const { tile } = board([taken(SOL_QUOTE, view)], { healths: new Map([[view.address, health(view, at(0.01))]]), onAnother: undefined });
    expect(tile('SOL').tagName).toBe('DIV');
    expect(within(tile('SOL')).getByText('10 SOL')).toBeVisible();
    expect(tile('SOL')).not.toHaveTextContent(/Open|Free|Add/);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it.each([
    ['off the market', at(0.005), 'Price 100.0% above market'],
    ['checked against nothing', noRoute, 'No market price to check against'],
  ])('a price %s is said on the tile itself, before its Add', (_n, outside, says) => {
    const view = pool();
    const { tile } = board([taken(SOL_QUOTE, view)], { healths: new Map([[view.address, health(view, outside)]]), goes: new Set([view.address]) });
    expect(within(tile('SOL')).getByText(says)).toBeVisible();
    expect(tile('SOL')).toHaveAttribute('data-warned');
  });

  it('never calls a pair free when a pool may be there: one that does not pass, or a list that was cut', () => {
    const { tile } = board([free(SOL_QUOTE, { hasPool: true }), free(USDC_QUOTE)], { cut: true });
    expect(within(tile('SOL')).getByText('None passes')).toBeVisible();
    expect(within(tile('USDC')).getByText('None found')).toBeVisible();
    expect(screen.queryByText('Free')).toBeNull();
  });

  it('every tile shows its ticker, and every coin and pool its whole address one press under them', () => {
    const view = pool();
    // A coin off the list, chosen by its address: its ticker is its own claim, and the same as a listed coin's here.
    const copy: QuoteCoin = { ...USDC_QUOTE, symbol: 'SOY', mint: key().toBase58(), outside: true };
    const coins = [SOL_QUOTE, USDC_QUOTE, BAYLA_QUOTE, copy];
    const { tile } = board([taken(SOL_QUOTE, view), ...coins.slice(1).map((c) => free(c))]);
    for (const coin of coins) expect(within(tile(coin.symbol)).getByText(coin.symbol, { selector: '.pair-tile-name' })).toBeVisible();
    const addresses = screen.getByTestId('lp-create-addresses');
    expect(addresses).not.toHaveAttribute('open');
    fireEvent.click(within(addresses).getByText('Addresses'));
    const address = (label: string) => within(addresses).getByText(label).nextElementSibling;
    for (const coin of coins) {
      expect(address(coin.symbol)).toBeVisible();
      expect(address(coin.symbol)?.textContent).toBe(coin.mint);
    }
    expect(address('SOL pool')?.textContent).toBe(view.address);
    expect(within(addresses).queryByText('USDC pool')).toBeNull();
  });

  it('while another form is sending, no tile can be pressed', () => {
    const view = pool();
    const { onGo, onOpen, onAnother } = board([taken(SOL_QUOTE, view), free(USDC_QUOTE)], { goes: new Set([view.address]), busy: true });
    const tiles = screen.getAllByRole('button');
    expect(tiles).toHaveLength(3);
    for (const t of tiles) {
      expect(t).toBeDisabled();
      fireEvent.click(t);
    }
    for (const f of [onGo, onOpen, onAnother]) expect(f).not.toHaveBeenCalled();
  });

  it('a coin by its address has its own tile, only where one can be chosen', () => {
    const { tile, onAnother } = board([free(SOL_QUOTE)]);
    fireEvent.click(tile('Any coin'));
    expect(onAnother).toHaveBeenCalledTimes(1);
    expect(tile('Any coin')).toHaveTextContent('By its address');
    document.body.innerHTML = '';
    expect(board([free(SOL_QUOTE)], { onAnother: undefined }).tile('Any coin')).toBeNull();
  });
});
