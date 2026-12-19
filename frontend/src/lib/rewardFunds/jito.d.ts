// Types for jito.js (see there).
import type { PublicKey, TransactionInstruction } from '@solana/web3.js';
type Key = PublicKey | string;
export declare const TAG: {
  readonly newDistributor: string;
  readonly newClaim: string;
  readonly clawback: string;
  readonly setAdmin: string;
  readonly distributorAccount: string;
  readonly claimStatusAccount: string;
};
export declare function distributorPda(mint: Key, version: bigint | number | string): PublicKey;
export declare function claimStatusPda(claimant: Key, distributor: Key): PublicKey;
export declare function classicAta(owner: Key, mint: Key): PublicKey;
export declare function newDistributorIx(args: {
  version: bigint | number | string;
  root: string;
  maxTotalClaim: bigint | string;
  maxNumNodes: bigint | number;
  startTs: bigint | number;
  endTs: bigint | number;
  clawbackStartTs: bigint | number;
  mint: Key;
  clawbackReceiver: Key;
  admin: Key;
}): TransactionInstruction;
export declare function setAdminIx(args: { distributor: Key; admin: Key; newAdmin: Key }): TransactionInstruction;
export declare function newClaimIx(args: { distributor: Key; mint: Key; claimant: Key; amount: bigint | string; proof: readonly string[] }): TransactionInstruction;
export declare function clawbackIx(args: { distributor: Key; mint: Key; receiver: Key; signer: Key }): TransactionInstruction;
export interface DistributorState {
  bump: number;
  version: bigint;
  root: string;
  mint: string;
  tokenVault: string;
  maxTotalClaim: bigint;
  maxNumNodes: bigint;
  totalAmountClaimed: bigint;
  numNodesClaimed: bigint;
  startTs: bigint;
  endTs: bigint;
  clawbackStartTs: bigint;
  clawbackReceiver: string;
  admin: string;
  clawedBack: boolean;
}
export declare function decodeDistributor(data: Uint8Array): DistributorState;
export declare function isAddress(address: string): boolean;
