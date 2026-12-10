// Types for allocate.js (see there).
export type PoolKind = 'ladder' | 'cpswap' | 'range';
export interface SnapshotRow {
  hour: string;
  kind: PoolKind;
  pool: string;
  mints: string[];
  holders: Record<string, string>;
  fees?: [string, string];
  rates?: { protocol: string | number; fund: string | number };
  decimals?: [number, number];
}
export interface PoolShares {
  pool: string;
  kind: PoolKind;
  mints: string[];
  total: bigint;
  byOwner: Map<string, bigint>;
  hours: number;
}
export type Route = 'claim' | 'ladder' | 'wait';
export interface FundLine {
  mint: string;
  raw: bigint;
  route: Route;
  why: string | null;
  toPools: Map<string, bigint>;
  toWallets: Map<string, bigint>;
}
export declare function shareHours(rows: readonly SnapshotRow[], canClaim?: (owner: string) => boolean): Map<string, PoolShares>;
export declare function lpFeesUsd(rows: readonly SnapshotRow[], prices: Record<string, number>): Map<string, number>;
export declare function recognisedMints(pools: Map<string, PoolShares>): Set<string>;
export declare function splitByWeight<K>(raw: bigint, weights: Map<K, bigint>): Map<K, bigint>;
export declare function allocateFund(args: {
  fund: 'stakers' | 'lps';
  coins: readonly { mint: string; raw: bigint | string; tokenProgram: string }[];
  pools: Map<string, PoolShares>;
  feesUsd?: Map<string, number>;
}): FundLine[];
export declare function freeToPay(balance: bigint | string, carried: Record<string, string> | undefined): bigint;
export declare function settle(
  toWallets: Map<string, bigint>,
  carried: Record<string, string> | undefined,
  opts: { price: number | undefined; decimals: number; minUsd: number },
): { pay: { claimant: string; amount: bigint }[]; carry: Record<string, string> };
