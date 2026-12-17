// The pour's arithmetic on Cardano: the amounts it puts in the boxes are the pool's own pair, never over what the wallet has.
import { beforeAll, describe, expect, it } from 'vitest';
import { amountsAtHeight, pourLevels } from '../../pour/pourMath';
import type { Csl } from '../csl';
import { parseAmount } from '../format';
import { ADA, type PoolState } from '../minswapV2';
import { testCsl } from '../testkit.fixture';
import { balancedB, MIN_POOL_ADA } from './lpMath';
import { ORDER_DEPOSIT } from './lpTx';
import { MAX_OPEN_NETWORK_FEE } from './openPoolTx';
import { adaForCoin, adaKeptBack, boxText, depositPour, openPour, walletTotals } from './pour';
import { trader, walletUtxo, WORLD } from './testWorld.fixture';

let csl: Csl;
beforeAll(async () => {
  csl = await testCsl();
});

const pool = (reserveA: bigint, reserveB: bigint): PoolState => ({
  ref: { txHash: 'a3'.repeat(32), index: 0 }, assetA: ADA, assetB: WORLD.token, lp: { policyId: 'aa', assetName: 'bb' },
  reserveA, reserveB, totalLiquidity: 1_000_000n, feeANumerator: 30n, feeBNumerator: 30n, feeSharingNumerator: null, allowDynamicFee: false,
});
/** 1 ADA = 50 coins of 6 decimals. */
const FIFTY = pool(100_000_000_000n, 5_000_000_000_000n);

describe('walletTotals', () => {
  it('sums the ADA and each coin over every coin of the wallet, and never names one it does not hold', () => {
    const t = trader('1');
    const tok: [string, string, bigint] = [WORLD.token.policyId, WORLD.token.assetName, 300n];
    const { ada, tokens } = walletTotals(csl, [walletUtxo(csl, 1, t, 5_000_000n, [tok]), walletUtxo(csl, 2, t, 7_000_000n, [tok]), walletUtxo(csl, 3, t, 1_500_000n)]);
    expect(ada).toBe(13_500_000n);
    expect([...tokens]).toEqual([[WORLD.token.policyId + WORLD.token.assetName, 600n]]);
  });
});

describe('adaForCoin', () => {
  it('gives exactly the coins asked for where the pool can: 3 whole coins stay 3, not 2', () => {
    const whole = pool(5_000_000_007n, 1_000n); // a coin with no decimals, worth a little over 5 ADA
    for (const b of [1n, 3n, 17n, 999n]) expect(balancedB(whole, adaForCoin(whole, b))).toBe(b);
    expect(adaForCoin(FIFTY, 5_000_000_000n)).toBe(100_000_000n);
  });
  it('never asks for more of the coin than was typed, even where one lovelace is worth many of its units', () => {
    const coarse = pool(1_000n, 100_000n);
    expect(balancedB(coarse, adaForCoin(coarse, 250n))).toBe(200n);
    for (const [a, b] of [[7n, 3n], [3n, 7n], [1_000_003n, 999_999_999_989n], [10n ** 15n, 12_347n]] as const) {
      for (const want of [1n, 99n, 12_345_678n]) expect(balancedB(pool(a, b), adaForCoin(pool(a, b), want))).toBeLessThanOrEqual(want);
    }
  });
  it('is nothing for nothing', () => {
    expect(adaForCoin(FIFTY, 0n)).toBe(0n);
  });
});

describe('depositPour', () => {
  const at = (over: Partial<Parameters<typeof depositPour>[0]> = {}) =>
    depositPour({ pool: FIFTY, ada: null, coin: null, coinDecimals: 6, availableAda: 900_000_000n, availableCoin: 5_000_000_000n, ...over });

  it('a full pour is the most both balances allow: the side that runs out first, and its pair', () => {
    expect(amountsAtHeight(at(), 'a', 1)).toEqual({ a: 100_000_000n, b: 5_000_000_000n });
    expect(amountsAtHeight(at({ availableAda: 40_000_000n }), 'b', 1)).toEqual({ a: 40_000_000n, b: 2_000_000_000n });
    // A balance the ratio does not divide: the pair stays inside both, from either side's box.
    const odd = amountsAtHeight(at({ availableCoin: 4_999_999_999n }), 'a', 1)!;
    expect(odd.b!).toBeLessThanOrEqual(4_999_999_999n);
    expect(adaForCoin(FIFTY, odd.b!)).toBeLessThanOrEqual(odd.a!);
  });
  it('part way, the other side is the pool’s own pair, and both chambers stand level', () => {
    const state = at();
    const half = amountsAtHeight(state, 'a', 0.5)!;
    expect(half).toEqual({ a: 50_000_000n, b: balancedB(FIFTY, 50_000_000n) });
    const levels = pourLevels({ ...state, a: half.a!, b: half.b! });
    expect(levels.a).toBeCloseTo(0.5, 2);
    expect(levels.b).toBeCloseTo(levels.a, 2);
    expect(amountsAtHeight(state, 'b', 0.5)).toEqual({ a: 50_000_000n, b: 2_500_000_000n });
  });
  it('with no pool the ADA pours alone, and the coin’s side is never made up', () => {
    const state = at({ pool: null });
    expect(state.price).toBeNull();
    expect(amountsAtHeight(state, 'a', 1)).toEqual({ a: 900_000_000n });
  });
  it('a balance that was not read pours nothing', () => {
    expect(amountsAtHeight(at({ availableAda: null }), 'a', 0.5)).toBeNull();
  });
});

describe('openPour', () => {
  it('each coin pours by itself: the other box is left as it is', () => {
    const s = openPour({ ada: null, coin: null, coinDecimals: 6, availableAda: 900_000_000n, availableCoin: 5_000_000_000n });
    expect(amountsAtHeight(s, 'a', 1)).toEqual({ a: 900_000_000n });
    expect(amountsAtHeight(s, 'b', 1)).toEqual({ b: 5_000_000_000n });
  });
});

describe('the small parts', () => {
  it('an amount in a box reads back as itself: no commas, every digit', () => {
    for (const v of [1n, 4_999_500_000n, 1_234_567_890_123n]) expect(parseAmount(boxText(v, 6), 6)).toBe(v);
    expect(boxText(4_999_500_000n, 6)).toBe('4999.5');
    expect(boxText(0n, 6)).toBe('');
  });
  it('Max leaves every fee and deposit the order or the opening takes, and more for the change', () => {
    const dep = { batcherFee: 2_000_000n, openingFee: 73_000_000n };
    expect(adaKeptBack(dep, 'add')).toBeGreaterThan(dep.batcherFee + ORDER_DEPOSIT);
    expect(adaKeptBack(dep, 'open')).toBeGreaterThan(dep.openingFee + MIN_POOL_ADA + MAX_OPEN_NETWORK_FEE);
  });
});
