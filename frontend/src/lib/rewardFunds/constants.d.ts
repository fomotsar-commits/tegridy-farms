// Types for constants.js (see there).
export declare const SQUADS_PROGRAM: string;
export declare const TEAM_MULTISIG: string;
export declare const TREASURY_VAULT: string;
export type FundId = 'stakers' | 'lps';
export interface Fund {
  readonly id: FundId;
  readonly vaultIndex: 1 | 2;
  readonly address: string;
}
export declare const FUNDS: { readonly stakers: Fund; readonly lps: Fund };
export declare const JITO_DISTRIBUTOR: string;
export declare const SYSTEM_PROGRAM: string;
export declare const TOKEN_PROGRAM: string;
export declare const TOKEN_2022_PROGRAM: string;
export declare const ATA_PROGRAM: string;
export declare const NATIVE_MINT: string;
export declare const USDC_MINT: string;
export declare const USDT_MINT: string;
export declare const LADDER_PROGRAM: string;
export interface LadderPoolRef {
  readonly symbol: string;
  readonly pool: string;
  readonly mint: string;
  readonly decimals: number;
  /** A Token-2022 coin paid through its own pool's rewards: the pool's reward vault and the treasury's account for the coin. */
  readonly notify?: { readonly rewardVault: string; readonly treasuryAccount: string };
}
export declare const LADDER_POOLS: readonly LadderPoolRef[];
export declare const DEFAULT_LADDER_POOL: string;
export declare const NOTIFY_POOLS: readonly (LadderPoolRef & { readonly notify: NonNullable<LadderPoolRef['notify']> })[];
export declare const BAYLA_REWARD_VAULT: string;
export declare const TREASURY_BAYLA_ACCOUNT: string;
export declare const CP_SWAP_PROGRAM: string;
export declare const RANGE_PROGRAM: string;
export declare const RULES: {
  readonly minPayoutUsd: number;
  readonly minListUsd: number;
  readonly clawbackDays: number;
  readonly solReserveLamports: bigint;
};
export declare function periodBounds(period: string): [number, number];
