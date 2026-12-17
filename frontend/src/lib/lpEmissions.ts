import { REWARDS_END_UNREAD_LINE, rewardsEndedLine, rewardsHaveEnded } from './rewardsEnded';

/**
 * Is the TegridyLPFarming reward period actually running?
 *
 * Read `periodFinish`, never `rewardRate`: the Synthetix StakingRewards shape leaves a
 * NON-ZERO residual `rewardRate` in storage after a period ends (it is only overwritten
 * by the next `notifyRewardAmount`), while `earned()` stops accruing at `periodFinish`.
 * A rate-only check therefore reports emissions that nobody is being paid.
 *
 * Verified on mainnet 2026-07-31 against 0x1171268AE5B69791c47Fd589b7825932c957e149:
 * `periodFinish()` = 1781493095 (2026-06-15 UTC, in the past) while `rewardRate()` was
 * still 3_306_878_306_878_306 — exactly the trap above. /launch was advertising
 * "boosted LP farming today" off the back of it.
 */
export type LpEmissionsPhase = 'unknown' | 'running' | 'ended';

/**
 * Whether the site offers a NEW stake into the LP farm. Withdraw, claim and exit
 * never ask this. `periodFinishSec` is null when the read did not land: then no
 * date is said and the stake waits, because a stake into an unread farm may be a
 * stake into an ended one. A landed 0 is a farm never funded: open, not ended.
 */
export type LpFarmDeposit =
  | { open: true }
  | { open: false; reason: 'ended'; endedAtSec: number; line: string }
  | { open: false; reason: 'unread' | 'checking'; line: string };

export const LP_FARM_CHECKING_LINE = 'Checking whether this farm still pays rewards.';

export function lpFarmDeposit(periodFinishSec: number | null, nowMs: number = Date.now()): LpFarmDeposit {
  if (periodFinishSec === null || !Number.isFinite(periodFinishSec)) {
    return { open: false, reason: 'unread', line: REWARDS_END_UNREAD_LINE };
  }
  if (rewardsHaveEnded(periodFinishSec, Math.floor(nowMs / 1000))) {
    return { open: false, reason: 'ended', endedAtSec: periodFinishSec, line: rewardsEndedLine(periodFinishSec) };
  }
  return { open: true };
}

/**
 * @param periodFinishSec  `periodFinish()` in unix seconds; 0/NaN when the read failed.
 * @param nowMs            Wall clock in ms (injectable for tests).
 */
export function lpEmissionsPhase(periodFinishSec: number, nowMs: number = Date.now()): LpEmissionsPhase {
  // An unread period must not be reported as either running or ended.
  if (!Number.isFinite(periodFinishSec) || periodFinishSec <= 0) return 'unknown';
  return periodFinishSec * 1000 > nowMs ? 'running' : 'ended';
}

/**
 * The day-2 clause on /launch. "LP farming today" was true when written and false by
 * 2026-06-15; the phrasing now follows the contract instead of the calendar.
 */
export function dayTwoEconomyPhrase(phase: LpEmissionsPhase): string {
  switch (phase) {
    case 'running':
      return 'boosted LP farming, funded and running right now, with a gauge-emissions program as governance deploys';
    case 'ended':
      return 'a boosted LP-farming rail (deployed and wired, though its last emissions period has ended and a new one has to be funded) with a gauge-emissions program as governance deploys';
    default:
      return 'a boosted LP-farming rail (we could not read whether an emissions period is currently funded) and a gauge-emissions program as governance deploys';
  }
}

/** The same claim compressed for the page header's one-line summary. */
export function dayTwoEconomyShortPhrase(phase: LpEmissionsPhase): string {
  switch (phase) {
    case 'running':
      return 'LP farming running now; a gauge program as governance deploys';
    case 'ended':
      return 'an LP-farming rail awaiting its next funded period; a gauge program as governance deploys';
    default:
      return 'an LP-farming rail whose funding status we could not read; a gauge program as governance deploys';
  }
}

/**
 * The Home "Farm" card's headline stat.
 *
 * The card's body was corrected on 2026-08-28 to admit the LP pool is dormant, but
 * the stat beside it was left as the literal '2 pools' — so one object literal
 * rendered "2 pools" in large type and "the LP pool rejoins when its next emissions
 * round is funded" in small type. Same drift `dayTwoEconomyPhrase` exists to prevent,
 * one card later.
 *
 * A failed read gets its OWN answer. It must not borrow 'ended' — "we could not tell"
 * and "it has stopped" are different facts, and collapsing them is the fabricated
 * zero this app refuses to ship.
 */
export function farmCardStat(phase: LpEmissionsPhase): string {
  switch (phase) {
    case 'running':
      return '1 paying';
    case 'ended':
      return 'Claim only';
    default:
      return '1 unread';
  }
}

/** The Home "Farm" card's body, on the same read as the stat above. */
export function farmCardDesc(phase: LpEmissionsPhase): string {
  switch (phase) {
    case 'running':
      return 'TOWELI staking is closing: claim what you earned. The LP pool has a funded emissions period running.';
    case 'ended':
      return 'TOWELI staking is closing: claim what you earned. The LP pool rejoins when its next emissions round is funded.';
    default:
      return 'TOWELI staking is closing: claim what you earned. We could not read whether the LP pool has a funded emissions period.';
  }
}
