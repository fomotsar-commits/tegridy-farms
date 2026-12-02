import { base58 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';

/**
 * A call's key (the island's answer forty §2: "each buy through a call carries the call's reference key,
 * so the chain lists them"). One fixed key per call, from its link alone: sha256 of the call's path. It is
 * a read-only account on the cut's transfer, never a signer and never an account anyone owns, so the
 * chain's own index of that address lists every buy through the call. Entry-chunk safe: no web3.js.
 */

/** The call's shared path: the buy's own signature. */
export const callPath = (signature: string): string => `/call/${signature}`;

/** A transaction signature: 64 bytes in base58, nothing around it. */
export function isCallSignature(s: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s)) return false;
  try {
    return base58.decode(s).length === 64;
  } catch {
    return false;
  }
}

/** The call's key, base58, or null for a string that is no signature. */
export function callKey(signature: string): string | null {
  if (!isCallSignature(signature)) return null;
  return base58.encode(sha256(new TextEncoder().encode(`memetics.finance${callPath(signature)}`)));
}
