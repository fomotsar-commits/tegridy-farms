// A pool as its row, its position and the form name it. A coin's ticker is its own word, so one
// that copies a listed coin says so and one written in look-alike letters is its address; and a
// figure that was not read is null, never the 0 that would say the pool is empty.
import { describe, it, expect } from 'vitest';
import type { VenuePair, VenuePairToken } from '../../hooks/useVenuePairs';
import { liquidityVenueOn } from '../chains/liquidityVenue';
import { byWorthUsd, dollars, pairPriceText, pairViewOf, pairWorthUsd, plainNumber } from './pairView';

const WETH = liquidityVenueOn(8453)!.weth;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const COIN = '0x0e86eFe5Ba52336c2173AD69EE726e054619e0d8';
const E18 = 10n ** 18n;

const coin = (address: string, symbol: string | null, decimals: number | null = 18) => ({ address, symbol, decimals }) as VenuePairToken;
const eth = coin(WETH, 'WETH');
const pair = (over: Partial<VenuePair>): VenuePair => ({
  index: 0, factory: '0x01', address: '0x02', token0: coin(COIN, 'BRB'), token1: eth,
  reserve0: 100_000n * E18, reserve1: E18 / 20n, kLast: 1n, ...over,
});
const view = (over: Partial<VenuePair> = {}) => pairViewOf(8453, WETH, pair(over));

describe('what a pool is called', () => {
  it('puts ETH second in the name and first in the form, whichever side the pair holds it on', () => {
    for (const v of [view(), view({ token0: eth, token1: coin(COIN, 'BRB'), reserve0: E18 / 20n, reserve1: 100_000n * E18 })]) {
      expect(v.label).toBe('BRB / ETH');
      expect(v.base.amount).toBe(100_000);
      expect(v.quote.amount).toBe(0.05);
      expect([v.form?.a.symbol, v.form?.a.isNative, v.form?.b.address]).toEqual(['ETH', true, COIN]);
    }
  });

  it("a ticker that copies a listed coin's, in any case, reads fake; the listed coin itself does not", () => {
    expect(view({ token0: coin(COIN, 'usdc') }).label).toBe('fake usdc / ETH');
    expect(view({ token0: coin(COIN, 'ETH') }).label).toBe('fake ETH / ETH');
    const real = view({ token0: coin(USDC, 'USDC', 6) });
    expect(real.label).toBe('USDC / ETH');
    expect([real.base.listed, view().base.listed]).toEqual([true, false]);
  });

  it('a ticker in look-alike letters, or none read, is the address', () => {
    // The second letter is Cyrillic.
    expect(view({ token0: coin(COIN, 'U\u0405DC') }).label).toBe('0x0e86...e0d8 / ETH');
    expect(view({ token0: coin(COIN, null) }).label).toBe('0x0e86...e0d8 / ETH');
  });

  it('a pool that did not answer is its place in the list, with nothing to open', () => {
    const lost = view({ index: 4, address: null, token0: null, token1: null, reserve0: null, reserve1: null, kLast: null });
    expect([lost.label, lost.form, lost.cut]).toEqual(['Pool 5', null, 'unread']);
  });

  it('the form cannot open on a coin with more than 18 decimals, or with none read', () => {
    const many = view({ token0: coin(COIN, 'BRB', 24) });
    expect([many.form, many.base.unsupported]).toEqual([null, true]);
    const unread = view({ token0: coin(COIN, 'BRB', null) });
    expect([unread.form, unread.base.unsupported, unread.base.amount]).toEqual([null, false, null]);
  });

  it("the venue's cut is on, off or not read, never off for not read", () => {
    expect([view({ kLast: 9n }).cut, view({ kLast: 0n }).cut, view({ kLast: null }).cut]).toEqual(['on', 'off', 'unread']);
  });
});

describe('what it holds in dollars', () => {
  it("is twice its ETH at the ETH price, and null without that price or that reserve", () => {
    expect(pairWorthUsd(view(), 4_000)).toBe(400);
    expect(pairWorthUsd(view(), 0)).toBeNull();
    expect(pairWorthUsd(view({ reserve1: null }), 4_000)).toBeNull();
  });

  it('with no ETH side, is twice a LISTED dollar coin; a copy of one is worth nothing it can prove', () => {
    const pairOf = (dollar: VenuePairToken) => view({ token0: coin(COIN, 'BRB'), token1: dollar, reserve1: 250n * 10n ** 6n });
    expect(pairWorthUsd(pairOf(coin(USDC, 'USDC', 6)), 4_000)).toBe(500);
    expect(pairWorthUsd(pairOf(coin('0x1111111111111111111111111111111111111111', 'USDC', 6)), 4_000)).toBeNull();
    expect(pairWorthUsd(view({ token1: coin(USDC, 'USDC', 6), reserve1: null }), 4_000)).toBeNull();
  });

  it('writes dollars whole from $1,000, in cents below, and never $0.00 for something', () => {
    expect([dollars(12_345.6), dollars(12.5), dollars(0.004)]).toEqual(['$12,346', '$12.50', '<$0.01']);
  });

  it('puts the most money first, and every pool not read after every one that was, as they came', () => {
    const rows = [{ n: 'a', worth: null }, { n: 'b', worth: 0 }, { n: 'c', worth: 900 }, { n: 'd', worth: null }, { n: 'e', worth: 12 }];
    expect(byWorthUsd(rows).map((r) => r.n)).toEqual(['c', 'e', 'b', 'a', 'd']);
  });
});

describe('its price in words', () => {
  it("is the pool's own, from its reserves, and none with a side empty or not read", () => {
    expect(pairPriceText(view())).toBe('1 ETH = 2,000,000 BRB');
    expect(pairPriceText(view({ reserve0: 0n }))).toBeNull();
    expect(pairPriceText(view({ reserve1: null }))).toBeNull();
  });

  it('keeps four figures that matter, never scientific and never rounded away to 0', () => {
    expect([2_045_000.4, 12.3456, 0.00004217, 1.5e-9, 0].map(plainNumber)).toEqual(['2,045,000', '12.35', '0.00004217', '0.0000000015', '0']);
    expect([Infinity, NaN, -1].map(plainNumber)).toEqual(['–', '–', '–']);
  });
});
