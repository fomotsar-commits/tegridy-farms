// Types for merkle.js (see there).
export interface ClaimEntry {
  claimant: string;
  /** Raw units, as a decimal string. */
  amount: string;
  /** Hex sibling hashes, leaf to root. */
  proof: string[];
}
export declare function addressBytes(address: string): Uint8Array;
export declare function toHex(bytes: Uint8Array): string;
export declare function fromHex(hex: string): Uint8Array;
export declare function leafHash(claimant: string, amount: bigint | string): Promise<Uint8Array>;
export declare function buildTree(entries: readonly { claimant: string; amount: bigint | string }[]): Promise<{ root: string; claims: ClaimEntry[] }>;
export declare function verifyClaim(root: string, claimant: string, amount: bigint | string, proof: readonly string[]): Promise<boolean>;
