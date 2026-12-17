// What the venue counts of a Solana trade that landed (landedCounts.ts): the tickers, the
// route kind and a size band, and nothing else. The privacy promise (PrivacyPage section 3:
// no event carries a wallet address) is pinned at track() itself, before its own guard:
// whatever a coin calls itself, nothing address-shaped is ever handed to it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import { containsAddress } from '../../../api/_lib/addressShape.js';
import { track } from '../analytics';
import { LP_ADD_COUNT_STARTS_AT_MS } from '../analyticsPolicy';
import type { PreparedTx } from '../launcher/solana/write/types';
import {
  SOLANA_LP_ADD_EVENT,
  SOLANA_SWAP_EVENT,
  coinLabel,
  countLandedLpAdd,
  countLandedPrepared,
  countLandedSwap,
  countOfPrepared,
  sizeBand,
  type SwapCount,
} from './landedCounts';

vi.mock('../analytics', () => ({ track: vi.fn() }));
const tracked = vi.mocked(track);

const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const OUTSIDE = 'Dez1gNhtg3ry6CXAy5n7SnUdTj4bLTjbrxanZzBApump';
const WALLET = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
const EVM_WALLET = `0x${'ab'.repeat(20)}`;

const swap = (over: Partial<SwapCount> = {}): SwapCount => ({
  route: 'jupiter',
  pay: { mint: SOL, symbol: 'SOL' },
  buy: { mint: BAYLA, symbol: 'BAYLA' },
  paid: 50_000_000n,
  got: 10_000_000_000n,
  ...over,
});

// Calls are cleared before each test (vitest.config.ts clearMocks).
afterEach(() => vi.useRealTimers());

describe('a landed Solana swap is one event: tickers, route kind, size band', () => {
  it('names the coins and the route, and gives a band, never the amount', () => {
    countLandedSwap(swap());
    expect(tracked).toHaveBeenCalledTimes(1);
    expect(tracked).toHaveBeenCalledWith(SOLANA_SWAP_EVENT, { pay: 'SOL', buy: 'BAYLA', route: 'jupiter', size: 'sol:<0.1' });
  });

  it('a count that cannot be sent never throws into the page that sent the swap', () => {
    tracked.mockImplementationOnce(() => {
      throw new Error('storage blocked');
    });
    expect(() => countLandedSwap(swap())).not.toThrow();
    expect(tracked).toHaveBeenCalledTimes(1);
  });
});

describe('the size band is read from the SOL or dollar side, paid side first', () => {
  it.each([
    [99_999_999n, 'sol:<0.1'],
    [100_000_000n, 'sol:0.1-1'],
    [999_999_999n, 'sol:0.1-1'],
    [1_000_000_000n, 'sol:1-10'],
    [10_000_000_000n, 'sol:10+'],
  ])('%s lamports paid: %s', (paid, band) => {
    expect(sizeBand(swap({ paid }))).toBe(band);
  });

  it.each([
    [USDC, 9_999_999n, 'usd:<10'],
    [USDT, 10_000_000n, 'usd:10-100'],
    [USDC, 100_000_000n, 'usd:100-1k'],
    [USDT, 1_000_000_000n, 'usd:1k+'],
  ])('%s paid %s: %s', (mint, paid, band) => {
    expect(sizeBand(swap({ pay: { mint }, paid }))).toBe(band);
  });

  it('a sale for SOL is banded by what it was quoted to bring', () => {
    expect(sizeBand(swap({ pay: { mint: BAYLA }, buy: { mint: SOL }, paid: 10n ** 12n, got: '2500000000' }))).toBe('sol:1-10');
  });

  it('two coins with neither SOL nor a dollar coin, or an amount that does not read: unknown', () => {
    expect(sizeBand(swap({ pay: { mint: BAYLA }, buy: { mint: OUTSIDE } }))).toBe('unknown');
    expect(sizeBand(swap({ paid: '1.5' }))).toBe('unknown');
    expect(sizeBand(swap({ paid: null }))).toBe('unknown');
  });
});

describe('a coin is named the way the site names it', () => {
  it('one of ours by its address, whatever it calls itself', () => {
    expect(coinLabel({ mint: BAYLA, symbol: 'SCAM' })).toBe('BAYLA');
  });

  it('a copy of a well-known ticker is "fake", and a coin with none is "unnamed"', () => {
    expect(coinLabel({ mint: OUTSIDE, symbol: 'USDC' })).toBe('fake USDC');
    expect(coinLabel({ mint: OUTSIDE, symbol: null })).toBe('unnamed');
  });
});

// The test the privacy promise rests on: the raw arguments track() receives, before its own guard.
describe('no address-shaped value ever reaches track()', () => {
  const HOSTILE = [WALLET, EVM_WALLET, ` ${WALLET} `, `${EVM_WALLET} pump`, `$${WALLET}`, 'x'.repeat(200), '', undefined, null];

  it('whatever a coin calls itself, in a swap or an add', () => {
    vi.useFakeTimers();
    vi.setSystemTime(LP_ADD_COUNT_STARTS_AT_MS);
    for (const symbol of HOSTILE) {
      for (const mint of [OUTSIDE, BAYLA, SOL]) {
        countLandedSwap(swap({ pay: { mint, symbol }, buy: { mint: OUTSIDE, symbol } }));
        countLandedLpAdd({ token: { mint: OUTSIDE, symbol }, pairing: { mint, symbol }, oneCoin: false });
      }
    }
    expect(tracked.mock.calls.length).toBe(HOSTILE.length * 3 * 2);
    for (const [name, props] of tracked.mock.calls) {
      expect(containsAddress(name), name).toBe(false);
      expect(containsAddress(props), JSON.stringify(props)).toBe(false);
      expect(JSON.stringify(props)).not.toContain(WALLET.slice(0, 20));
      expect(JSON.stringify(props)).not.toContain(EVM_WALLET.slice(0, 20));
    }
  });
});

const key = (s: string) => new PublicKey(s);
const quoteCoin = (mint: string, symbol: string) => ({ mint, symbol, decimals: 9, native: mint === SOL, program: '', risk: null });
const prepared = (summary: unknown) => ({ summary }) as unknown as Pick<PreparedTx, 'summary'>;

describe('a swap the write layer sent is counted from what it built', () => {
  const venue = (paysCoin: boolean) =>
    prepared({ kind: 'venue-swap', paysCoin, coin: quoteCoin(SOL, 'SOL'), tokenMint: key(BAYLA), amountIn: 2_000_000_000n, quoted: { outAmount: 7n } });

  it('our pool, either way round', () => {
    expect(countOfPrepared(venue(true))).toEqual({ route: 'own-pool', pay: { mint: SOL, symbol: 'SOL' }, buy: { mint: BAYLA, symbol: null }, paid: 2_000_000_000n, got: 7n });
    expect(countOfPrepared(venue(false))).toMatchObject({ pay: { mint: BAYLA }, buy: { mint: SOL } });
  });

  it('a split counts both legs together, a range pool and a launch’s pool their own way', () => {
    const own = { paysCoin: true, coin: quoteCoin(SOL, 'SOL'), tokenMint: key(BAYLA), amountIn: 1n, quoted: { outAmount: 10n } };
    expect(countOfPrepared(prepared({ kind: 'split-swap', own, aggregator: { amountIn: 2n, quotedOut: 20n } }))).toMatchObject({ route: 'split', paid: 3n, got: 30n });
    const poolLine = { quote: quoteCoin(SOL, 'SOL'), tokenMint: key(BAYLA) };
    expect(countOfPrepared(prepared({ kind: 'range-swap', poolLine, paysCoin: false, amountIn: 5n, quotedOut: 6n }))).toMatchObject({ route: 'range-pool', pay: { mint: BAYLA }, buy: { mint: SOL } });
    expect(countOfPrepared(prepared({ kind: 'pool-sell', mint: key(OUTSIDE), amountIn: 9n, quote: { outAmount: 8n } }))).toMatchObject({ route: 'own-pool', pay: { mint: OUTSIDE }, buy: { mint: SOL }, got: 8n });
  });

  it('the screen’s hint names the route and the tickers it showed', () => {
    expect(countOfPrepared(venue(true), { route: 'island-basket', names: { [BAYLA]: 'BAYLA' } })).toMatchObject({ route: 'island-basket', buy: { symbol: 'BAYLA' } });
  });

  it('anything that is not a swap is not counted, and a summary that does not read counts nothing and throws nothing', () => {
    expect(countOfPrepared(prepared({ kind: 'lp-deposit' }))).toBeNull();
    expect(() => countLandedPrepared(prepared({ kind: 'venue-swap' }))).not.toThrow();
    countLandedPrepared(prepared({ kind: 'buy' }));
    expect(tracked).not.toHaveBeenCalled();
    countLandedPrepared(venue(true));
    expect(tracked).toHaveBeenCalledWith(SOLANA_SWAP_EVENT, { pay: 'SOL', buy: 'BAYLA', route: 'own-pool', size: 'sol:1-10' });
  });
});

describe('a landed liquidity add is counted only from the date the Privacy page gives', () => {
  const add = { token: { mint: BAYLA, symbol: 'BAYLA' }, pairing: { mint: SOL, symbol: 'SOL' } };

  it('before it, nothing is sent', () => {
    countLandedLpAdd({ ...add, oneCoin: false }, LP_ADD_COUNT_STARTS_AT_MS - 1);
    expect(tracked).not.toHaveBeenCalled();
  });

  it('from it on, the two tickers and whether one coin or both went in', () => {
    countLandedLpAdd({ ...add, oneCoin: false }, LP_ADD_COUNT_STARTS_AT_MS);
    countLandedLpAdd({ ...add, oneCoin: true }, LP_ADD_COUNT_STARTS_AT_MS + 1);
    expect(tracked.mock.calls).toEqual([
      [SOLANA_LP_ADD_EVENT, { token: 'BAYLA', pairing: 'SOL', mode: 'two-coins' }],
      [SOLANA_LP_ADD_EVENT, { token: 'BAYLA', pairing: 'SOL', mode: 'one-coin' }],
    ]);
  });
});
