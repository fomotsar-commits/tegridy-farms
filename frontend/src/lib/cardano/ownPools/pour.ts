// What the pools form's tank pours on Cardano (lib/pour/pourMath.ts): the two amounts of a deposit
// at the pool's own ratio, and what the wallet can put in. It only ever fills the form's boxes:
// what an order carries is quoted from the pool (lpMath.ts), and every check of it is lpFlow.ts's,
// on a fresh read.

import type { PourSide, PourState } from '../../pour/pourMath';
import type { Csl } from '../csl';
import { formatAmount, LOVELACE_DECIMALS } from '../format';
import { isAda, type CardanoAsset, type PoolState } from '../minswapV2';
import { tokenEntries, type WalletUtxo } from '../orderTx';
import type { OwnPools } from './deployment';
import { balancedB, MIN_POOL_ADA } from './lpMath';
import { ORDER_DEPOSIT } from './lpTx';
import { MAX_OPEN_NETWORK_FEE } from './openPoolTx';

type Ratio = Pick<PoolState, 'reserveA' | 'reserveB'>;

/** What a wallet holds, summed over its coins. */
export interface WalletTotals {
  ada: bigint;
  /** By policy id + asset name. A coin that is not in it is not held. */
  tokens: ReadonlyMap<string, bigint>;
}

export function walletTotals(csl: Csl, utxos: WalletUtxo[]): WalletTotals {
  let ada = 0n;
  const tokens = new Map<string, bigint>();
  for (const u of utxos) {
    const amount = csl.TransactionUnspentOutput.from_hex(u.hex).output().amount();
    ada += BigInt(amount.coin().to_str());
    for (const t of tokenEntries(amount)) {
      const id = t.policyId + t.assetName;
      tokens.set(id, (tokens.get(id) ?? 0n) + t.quantity);
    }
  }
  return { ada, tokens };
}

/** Room for the network fee and the ADA every output of a wallet's change must hold. */
const ORDER_ROOM = 3_000_000n;
/** The same for an opening, which also keeps an entry in the pool list and pledges a coin of 5 ADA. */
const OPEN_ROOM = 10_000_000n;

/** The ADA that Max and a full pour leave in the wallet. A typed amount is not held to it: the build says what is short. */
export function adaKeptBack(dep: Pick<OwnPools, 'batcherFee' | 'openingFee'>, task: 'add' | 'open'): bigint {
  return task === 'add' ? dep.batcherFee + ORDER_DEPOSIT + ORDER_ROOM : dep.openingFee + MIN_POOL_ADA + MAX_OPEN_NETWORK_FEE + OPEN_ROOM;
}

/**
 * The ADA whose pair at the pool's ratio (balancedB) is `amountB`: the least that gives exactly it, or, where a
 * lovelace is worth more than one unit of the coin, the most that stays under it. Never a pair over `amountB`.
 */
export function adaForCoin(pool: Ratio, amountB: bigint): bigint {
  if (amountB <= 0n || pool.reserveB <= 0n) return 0n;
  const up = (amountB * pool.reserveA + pool.reserveB - 1n) / pool.reserveB;
  return balancedB(pool, up) > amountB ? up - 1n : up;
}

/** A deposit's two amounts as the tank pours them: `a` is ADA, `b` the coin, level at the pool's own price. */
export function depositPour({ pool, ada, coin, coinDecimals, availableAda, availableCoin }: {
  /** Null: no pool, or not read. Then the ADA pours alone. */
  pool: PoolState | null;
  ada: bigint | null;
  coin: bigint | null;
  coinDecimals: number;
  availableAda: bigint | null;
  availableCoin: bigint | null;
}): PourState {
  const match = (side: PourSide, amount: bigint): bigint | null => (pool === null ? null : side === 'a' ? balancedB(pool, amount) : adaForCoin(pool, amount));
  let mostBoth: PourState['mostBoth'] = null;
  if (pool && availableAda !== null && availableCoin !== null && availableAda > 0n && availableCoin > 0n) {
    const most = balancedB(pool, availableAda);
    if (most <= availableCoin) mostBoth = { a: availableAda, b: most };
    else {
      const a = adaForCoin(pool, availableCoin);
      mostBoth = { a, b: balancedB(pool, a) };
    }
  }
  const price = pool && pool.reserveB > 0n ? Number(pool.reserveA) / 10 ** LOVELACE_DECIMALS / (Number(pool.reserveB) / 10 ** coinDecimals) : null;
  return { a: ada, b: coin, aDecimals: LOVELACE_DECIMALS, bDecimals: coinDecimals, availableA: availableAda, availableB: availableCoin, price, linked: true, mostBoth, match };
}

/** An opening's two amounts: each pours by itself, because together they are the pool's first price. */
export function openPour({ ada, coin, coinDecimals, availableAda, availableCoin }: {
  ada: bigint | null;
  coin: bigint | null;
  coinDecimals: number;
  availableAda: bigint | null;
  availableCoin: bigint | null;
}): PourState {
  return { a: ada, b: coin, aDecimals: LOVELACE_DECIMALS, bDecimals: coinDecimals, availableA: availableAda, availableB: availableCoin, price: null, linked: false, mostBoth: null, match: () => null };
}

/** An amount as a box holds it: every digit, no commas (parseAmount reads the first comma as a point). Nothing is an empty box. */
export function boxText(units: bigint, decimals: number): string {
  return units > 0n ? formatAmount(units, decimals).replace(/,/g, '') : '';
}

/** A pool that is ADA on one side: the only kind this page adds to. */
export function isAdaPool(pool: { assetA: CardanoAsset }): boolean {
  return isAda(pool.assetA);
}
