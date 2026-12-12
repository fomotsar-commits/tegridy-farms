/**
 * THE CALL's money (the island's answer forty §2; the owner's word 2026-11-28/29).
 *
 * A buy through a call pays its caller a cut of the venue's own fee on that buy, in SOL, inside the
 * buyer's one signature, only while the caller still holds the coin they called (one balance read as
 * the buyer signs). The rate is the caller's served heat tier, in whole points of the venue's 50.
 *
 * The cut comes out of what the buyer pays: the buyer picks 0.5 SOL, 0.5 SOL leaves their wallet. One
 * SystemProgram transfer pays the caller the cut; the rest is swapped through Jupiter, asked for 50
 * points less the cut. So the buyer pays the 0.5% in all, as on any buy. Pure: no wallet, no reads.
 */

/** The venue's fee the rates are points of (solanaFeeEnv.ts SOLANA_FEE_BPS_LIVE). Any other fee carries no cut. */
export const CALL_FEE_BPS = 50;

/** A caller under Observer, or whose heat answer could not be read as the buyer signs: 10% of the fee. */
export const FIRST_CALL_BPS = 5;

/** The tier word the island's heat answer serves, to the caller's points (16% is 8: Jupiter takes whole points). */
const TIER_BPS: Readonly<Record<string, number>> = { Observer: 8, Resident: 10, Builder: 15, Elder: 20 };

/** Every rate a cut may be. The transaction guard refuses any other. */
export const CALL_RATES: ReadonlySet<number> = new Set([FIRST_CALL_BPS, ...Object.values(TIER_BPS)]);

/** The caller's points from the served tier word; null (the answer was not read) and every other word pay the first-call rate. */
export function callRateBps(tier: string | null): number {
  return (tier !== null && Object.hasOwn(TIER_BPS, tier) ? TIER_BPS[tier] : undefined) ?? FIRST_CALL_BPS;
}

/**
 * What the buyer pays, in lamports, split: the cut to the caller (rounded down) and what is swapped.
 * Throws on a rate that is not one of the five, or an amount below zero.
 */
export function callSplit(total: bigint, bps: number): { cut: bigint; swapped: bigint } {
  if (!CALL_RATES.has(bps)) throw new Error(`not a call rate: ${bps}`);
  if (total < 0n) throw new Error('a negative amount');
  const cut = (total * BigInt(bps)) / 10_000n;
  return { cut, swapped: total - cut };
}

/** Why a buy through a call pays its caller what it does. */
export type CallCutWhy =
  /** The caller still holds: paid their rate. */
  | 'paid'
  /** The buyer is the caller. */
  | 'own-call'
  /** The caller's balance of the coin is nothing now. */
  | 'sold'
  /** The caller's balance could not be read: holding is never assumed. */
  | 'balance-unread'
  /** Not a SOL buy carrying the venue's 50 points in SOL (a pair of majors, a fee-free pair): no fee to cut. */
  | 'no-fee'
  /** With the cut the route did not fit one transaction, asked again with fewer accounts too. */
  | 'too-long'
  /** The cut's transfer could not be added to the route exactly (lib/solana/swap/callTransfer.ts). */
  | 'not-added';

export interface CallCutAsk {
  buyer: string;
  caller: string;
  /** The caller's balance of the called coin as the buyer signs: above nothing, nothing, or not read (null). */
  holds: boolean | null;
  /** The caller's served tier word, or null when the heat answer could not be read. */
  tier: string | null;
  /** The venue's fee on this pair (jupiter.ts platformFeeBpsFor), or 0 when none is attached. */
  venueBps: number;
  payMint: string;
  coinMint: string;
  /** The mint the venue's fee is taken in (jupiter.ts pickFeeMint), or null. */
  feeMint: string | null;
}

const SOL = 'So11111111111111111111111111111111111111112';

/** The cut a buy through a call carries, decided as the buyer signs. */
export function callCut(a: CallCutAsk): { bps: number; why: CallCutWhy } {
  if (a.caller === a.buyer) return { bps: 0, why: 'own-call' };
  if (a.venueBps !== CALL_FEE_BPS || a.payMint !== SOL || a.feeMint !== SOL || a.coinMint === SOL) return { bps: 0, why: 'no-fee' };
  if (a.holds === null) return { bps: 0, why: 'balance-unread' };
  if (!a.holds) return { bps: 0, why: 'sold' };
  return { bps: callRateBps(a.tier), why: 'paid' };
}
