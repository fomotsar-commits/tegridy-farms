// Types for addressShape.js, so the browser side imports it with full typing (as errorPolicy).

/** True if any string anywhere in `value`, keys included, looks like an EVM or Solana address. */
export declare function containsAddress(value: unknown, depth?: number): boolean;
