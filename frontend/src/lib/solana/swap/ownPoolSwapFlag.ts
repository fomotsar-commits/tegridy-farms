// Whether the Solana swap may SEND a trade to one of our own pools. Web3-free, like
// lpWriteFlag.ts: the page reads it before any swap code is fetched. 'off', the line
// still compares our pools with Jupiter and says so, every trade goes through Jupiter,
// and the swap builder is never downloaded. One committed constant, in ownPoolSwapMode.js,
// which the aggregator proxy reads too; no env changes it.
import { OWN_POOL_SWAPS as COMMITTED } from './ownPoolSwapMode.js';

export type OwnPoolSwapMode = 'on' | 'off';

/** The committed mode (ownPoolSwapMode.js). */
export const OWN_POOL_SWAPS: OwnPoolSwapMode = COMMITTED;

/** The mode for this build. `committed` is a parameter only so the rule stays testable. */
export function ownPoolSwapsOn(committed: OwnPoolSwapMode = OWN_POOL_SWAPS): boolean {
  return committed === 'on';
}
