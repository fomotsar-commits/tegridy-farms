/**
 * The launcher's opening fee, seen from a test: the chain's clock, a curve's creation
 * time, and `curve::opening_fee_bps` restated so a suite can say what a buy at a given
 * second should have paid. Not a test file; the launch suites import it.
 */
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

export const OPENING_FEE_START_BPS = 5_000;
export const OPENING_FEE_WINDOW_SECS = 60;
/** Where `BondingCurve::created_at` sits: appended after the 179 bytes it had before. */
export const CREATED_AT_OFFSET = 179;

/** `curve::opening_fee_bps`, in bigint so no figure rounds through a float. */
export function openingFeeBps(baseBps: bigint, createdAt: bigint, now: bigint): bigint {
  const elapsed = now - createdAt;
  const window = BigInt(OPENING_FEE_WINDOW_SECS);
  if (elapsed >= window) return baseBps;
  const left = window - (elapsed < 0n ? 0n : elapsed);
  const premium = (BigInt(OPENING_FEE_START_BPS) - baseBps) * left;
  return baseBps + (premium + window - 1n) / window;
}

/** `curve::fee_up`: a fee in lamports, rounded up. */
export function feeUp(amount: bigint, bps: bigint): bigint {
  return (amount * bps + 9_999n) / 10_000n;
}

/** A curve's creation time from its raw bytes, or null when the account predates the
 *  field (a 179-byte curve, written by a build without the opening fee). */
export async function curveCreatedAt(connection: Connection, curve: PublicKey): Promise<bigint | null> {
  const info = await connection.getAccountInfo(curve, "processed");
  if (!info || info.data.length < CREATED_AT_OFFSET + 8) return null;
  return info.data.readBigInt64LE(CREATED_AT_OFFSET);
}

/** The Clock sysvar's unix time: what a program reads from `Clock::get()`. */
export async function chainNow(connection: Connection): Promise<bigint> {
  const info = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "processed");
  if (!info) throw new Error("no clock sysvar");
  return info.data.readBigInt64LE(32);
}

/** The chain's unix time in the slot a transaction landed in. */
export async function txTime(connection: Connection, signature: string): Promise<bigint> {
  for (let i = 0; i < 30; i++) {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (tx?.blockTime != null) return BigInt(tx.blockTime);
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no block time for ${signature}`);
}

/** Wait until the chain's clock reads at least `at`. */
export async function waitForChainTime(connection: Connection, at: bigint): Promise<bigint> {
  for (;;) {
    const now = await chainNow(connection);
    if (now >= at) return now;
    await new Promise((r) => setTimeout(r, 1_000));
  }
}
