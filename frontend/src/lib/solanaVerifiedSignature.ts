// Polyfill MUST load before any @solana/* import — same rule as SolanaProviders.
import './solanaPolyfill';
import { isVersionedTransaction } from '@solana/wallet-adapter-base';
import type { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';

/**
 * For a wallet whose service signs a COPY of our transaction (the Google or Apple row's
 * Phantom, the X row's Privy): the copy's signature is used only if it verifies over OUR
 * message bytes, in RFC 8032 strict mode, and is then put on OUR transaction (as
 * solanaWalletConnect.ts rule 6). What is sent is exactly what the review showed, whatever
 * the service returned.
 */

/** The message bytes a signature on `transaction` must cover. */
export function messageBytes(transaction: Transaction | VersionedTransaction): Uint8Array {
  return isVersionedTransaction(transaction) ? transaction.message.serialize() : transaction.serializeMessage();
}

/** The signature bytes for `signer` in a returned copy, or null. */
function signatureFor(returned: Transaction | VersionedTransaction, signer: PublicKey): Uint8Array | null {
  if (isVersionedTransaction(returned)) {
    const keys = returned.message.staticAccountKeys.slice(0, returned.message.header.numRequiredSignatures);
    const index = keys.findIndex((key) => key.equals(signer));
    return index >= 0 ? (returned.signatures[index] ?? null) : null;
  }
  const entry = returned.signatures.find((s) => s.publicKey.equals(signer));
  return entry?.signature ? new Uint8Array(entry.signature) : null;
}

/**
 * Puts `signer`'s signature from `returned` on `transaction`, or throws (nothing signed).
 * `message` is taken from `transaction` BEFORE it left for the service.
 */
export function putVerifiedSignature<T extends Transaction | VersionedTransaction>(
  transaction: T,
  message: Uint8Array,
  returned: Transaction | VersionedTransaction,
  signer: PublicKey,
  service: string,
): T {
  const signature = signatureFor(returned, signer);
  if (!signature || signature.length !== 64 || !ed25519.verify(signature, message, signer.toBytes(), { zip215: false })) {
    throw new Error(`${service}'s signature doesn't match this transaction. Nothing was sent`);
  }
  (transaction as { addSignature(k: PublicKey, s: Uint8Array): void }).addSignature(
    signer,
    isVersionedTransaction(transaction) ? signature : Buffer.from(signature),
  );
  return transaction;
}
