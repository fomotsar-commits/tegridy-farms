//! bayla-ladder math — pure, dependency-free, and proven on the host.
//!
//! ```text
//! rustc --edition 2021 --test src/math.rs -o /tmp/ladder_math && /tmp/ladder_math
//! ```
//!
//! This file knows nothing about Anchor or Solana, on purpose: SBF builds cannot run
//! on the Windows dev box (Application Control blocks `anchor` and `cargo build-sbf`
//! — see tegridy-launch's header), so the money math is kept where it CAN be proven,
//! and the Anchor layer in `lib.rs` is a thin caller that CI compiles. Do not add a
//! dependency here; it would take the tests with it.
//!
//! # What this is a port of
//!
//! `contracts/src/LighthouseLadder.sol` — the venue's reviewed EVM lighthouse, itself
//! a two-expression fork of the canonical Synthetix `StakingRewards`. The reward
//! engine is Synthetix's; the ladder is the same linear 0.40x→4.00x over 7d→4y that
//! TOWELI runs. Where this file DIFFERS from the Solidity, it says so and why.
//!
//! # The two lessons this file exists to encode
//!
//! 1. **A cumulative per-position counter that narrows to a fixed width WILL brick
//!    positions at scale.** Streamflow's classic reward program keeps
//!    `accountedAmount` as a lifetime u128 and narrows it to u64 on the claim path;
//!    past u64::MAX the claim reverts forever. 5,859 of 13,809 live entries (42.4%)
//!    were past it on 2026-09-06, including two on the venue's own pool. Here every
//!    cumulative quantity is u128, every operation saturates, and narrowing happens
//!    exactly ONCE — in [`payable`], at the transfer, bounded by what the vault holds.
//!
//! 2. **Rewards must never be paid out of principal.** The venue's last custom
//!    staking contract failed an audit on exactly this: an accumulator whose
//!    liability outran its backing (`docs/RESTAKING_BONUS_INSOLVENCY_2026_08_27.md`).
//!    The Solidity's answer is a surplus cap; with two vaults the same theorem is
//!    [`fundable`] + [`payable`] plus the caller's solvency check, and the tests here
//!    assert it as arithmetic rather than as intent.
//!
//!    CORRECTED 2026-09-06 (audit L-3). This used to name [`emission_within_funding`]
//!    as the third leg. It is NOT the enforced bound — it has zero call sites. What
//!    the program actually enforces is stronger and lives in `notify_reward`:
//!    `rewards_emitted - rewards_paid <= reward_vault.amount`, i.e. every token of
//!    outstanding liability must be PHYSICALLY PRESENT, checked at the only
//!    instruction that can create emission capacity. `emission_within_funding` is
//!    retained as a monitoring predicate for off-chain use, and is labelled as such.
//!
//! # Precision
//!
//! `PRECISION = 1e12`, derived rather than inherited from the Solidity's 1e18.
//! Bounds, for a 6-decimal mint with a 9.92e14-raw supply (BAYLA):
//!
//! ```text
//! total_weighted        <= supply x 4.0      = 3.97e15
//! dt x rate x PRECISION <= 1e8 x 1.3e8 x 1e12 = 1.3e28   (u128 max 3.4e38)
//! weight x (rpw - paid) <= total_weighted x (rpw - paid) = emitted x PRECISION
//!                       <= 9.92e14 x 1e12    = 9.92e26
//! ```
//!
//! The last line holds ONLY because the caller checks `weight <= total_weighted`
//! before the multiply (invariant I-9 in `lib.rs`). At 1e18 the same product sits at
//! ~1e33 and overflows in the desynchronised case; that is why 1e18 was rejected.

/// Basis-points denominator.
pub const BPS: u64 = 10_000;

/// TOWELI PARITY — the same ladder `LighthouseLadder.sol` and `TegridyStaking` run:
/// seven days at the floor, four years at the top, 0.40x→4.00x, linear. A holder who
/// knows the TOWELI farm meets exactly this ladder here.
pub const MIN_LOCK_SECS: i64 = 7 * 86_400;
pub const MAX_LOCK_SECS: i64 = 4 * 365 * 86_400;
pub const MIN_BOOST_BPS: u64 = 4_000;
pub const MAX_BOOST_BPS: u64 = 40_000;

/// THE EARLY-EXIT PENALTY IS veYFI's, COPIED (owner decision 2026-09-17, replacing the
/// flat 75% set earlier that day): the share of principal forfeited is the time left on
/// the lock over FOUR YEARS, capped at 75% — `min(time_left / 4y, 75%)`. A lock with
/// three or more years left pays the full 75%; one year left pays 25%; a day left pays
/// 1/1460. It is compile-time, with NO setter: a penalty an admin can retune is a surface
/// an attacker who steals the key would want. See [`penalty_for`] for the source lines.
///
/// This DIFFERS from `LighthouseLadder.sol`'s flat `EARLY_EXIT_PENALTY_BPS = 2_500`, which
/// stays 25% (BAYLA Solana ladder only). Both early doors charge it — `early_exit` and,
/// while locked, `emergency_withdraw` — and they MUST stay equal, or every leaver takes
/// the cheaper door (see the comment above `emergency_withdraw`).
///
/// THE TRADE, stated rather than glossed. Weight is frozen at stake time (or at the last
/// [`extended_lock`], which prices the new lock from that moment exactly as a fresh stake
/// would), so claiming a longer lock than you will serve earns extra reward that the
/// penalty must outweigh.
/// Under this schedule that stops paying only while the max-boost reward rate stays
/// below roughly 28% a year; above it, "lock 4 years and leave early" beats an honest
/// shorter lock. veYFI itself has the same bound (~25%), and holds it by paying a low
/// yield. The pool's reward sizing, not this constant, is what keeps it there.
///
/// Because no account stores the schedule, changing it by UPGRADE applies retroactively
/// to every position already open. After launch, treat it as frozen.
pub const MAX_EARLY_EXIT_PENALTY_BPS: u64 = 7_500;

/// veYFI's `SCALE`: the penalty ratio is fixed-point at 1e18, exactly as the source.
pub const PENALTY_SCALE: u128 = 1_000_000_000_000_000_000;

/// veYFI's `MAX_PENALTY_RATIO` (`SCALE * 3 / 4`), derived from the bps cap so the two
/// cannot disagree.
pub const MAX_PENALTY_RATIO: u128 =
    PENALTY_SCALE * (MAX_EARLY_EXIT_PENALTY_BPS as u128) / (BPS as u128);

// A penalty above 100% would not revert: `amount.saturating_sub(penalty)` would clamp it
// to zero and quietly confiscate the whole principal. Refuse to compile instead.
const _: () = assert!(MAX_EARLY_EXIT_PENALTY_BPS <= BPS);
const _: () = assert!(MAX_PENALTY_RATIO == PENALTY_SCALE * 3 / 4);

/// THE EMISSION WINDOW IS THE MAXIMUM LOCK — four years, and deliberately the SAME
/// number as [`MAX_LOCK_SECS`] (owner decision 2026-09-20, replacing the 90 days set on
/// 2026-09-06). Rewards are DISTRIBUTED per second, as before; what changed is the
/// length each `notify_reward` spreads its budget over.
///
/// Why the two agree, since that agreement is the point: a staker who takes the top rung
/// serves exactly ONE window. The 4.00x they were quoted is the boost they actually earn
/// across the whole schedule, instead of a figure that has to survive sixteen reloads to
/// mean anything. `the_emission_window_is_exactly_the_maximum_lock` pins it; re-tune one
/// of these constants and you must re-tune the other or that test goes red.
///
/// A reload mid-window folds the unspent remainder in as Synthetix does — but, UNLIKE
/// Synthetix and `LighthouseLadder.sol`, a reload while the window is live may not LOWER
/// the rate ([`rate_change_allowed`], owner decision 2026-09-17).
///
/// WHAT LENGTHENING THIS COSTS, stated here rather than discovered by an operator:
///
/// * The truncate-to-zero floor scales with it. The smallest reload that emits anything
///   is `REWARDS_DURATION_SECS` raw units — 126.144 BAYLA at six decimals, up from
///   7.776. See AUDIT L-1 in `notify_reward`.
/// * [`rate_change_allowed`]'s escape hatch gets slower by the same factor. A rate set
///   too high can only be brought down by letting the window lapse, and that wait is
///   now up to four years rather than up to ninety days. The guard still cannot brick
///   reloads — a reload that HOLDS or RAISES the rate is always accepted — but a
///   mis-sized window is a much longer-lived mistake. Size the budget before notifying;
///   `frontend/scripts/bayla-ladder-ops.mjs notify --preview` prints what will land.
///
/// Changing this by UPGRADE does NOT disturb a live window: `period_finish` is STORED on
/// the pool and only `notify_reward` rewrites it, so the window running at upgrade time
/// keeps its own end date and its own rate, and the new length first applies to the next
/// reload. That is the opposite of [`MAX_EARLY_EXIT_PENALTY_BPS`], which is retroactive.
pub const REWARDS_DURATION_SECS: i64 = 4 * 365 * 86_400;

// The window and the top rung of the ladder are one number. Refuse to compile if a
// future edit separates them without meaning to.
const _: () = assert!(REWARDS_DURATION_SECS == MAX_LOCK_SECS);

/// Fixed-point scale for the rewards-per-weight accumulator. See the module docs for
/// why 1e12 and not 1e18.
pub const PRECISION: u128 = 1_000_000_000_000;

/// Hard floor under the pool's configured `min_stake`, in raw base units.
///
/// THE DUST DIVISOR. `weight = amount x 4_000 / 10_000`, so THREE base units is the
/// smallest stake with non-zero weight. `total_weighted` is the accumulator's DIVISOR,
/// so with a lone 3-unit position the whole emission accrues to it. The defence
/// (invariant I-11) is to burn any interval in which `total_weighted` sits below the
/// floor derived from `min_stake` — so `min_stake` must be large enough that the floor
/// is a meaningful divisor. 10,000 raw is 0.01 BAYLA at six decimals; the operator
/// sets the real value (100 BAYLA = 100_000_000) at init, and it can only be higher.
pub const HARD_MIN_STAKE_RAW: u64 = 10_000;

/// Positions per wallet per pool. Bounds the client's enumeration.
pub const MAX_POSITIONS: u8 = 20;

/// A deposit-cap raise takes effect this long after it is proposed. The cap can only
/// ever go UP, so the timelock exists purely to make a raise visible before it lands.
pub const CAP_TIMELOCK_SECS: i64 = 48 * 3_600;

/* ───────────────────────────── the ladder ───────────────────────────── */

/// Boost in bps for a lock of `lock_secs`. Line for line the interpolation
/// `LighthouseLadder.boostFor` and `TegridyStaking.calculateBoost` use.
pub fn boost_bps(lock_secs: i64) -> u64 {
    if lock_secs <= MIN_LOCK_SECS {
        return MIN_BOOST_BPS;
    }
    if lock_secs >= MAX_LOCK_SECS {
        return MAX_BOOST_BPS;
    }
    let range = (MAX_LOCK_SECS - MIN_LOCK_SECS) as u128;
    let boost_range = (MAX_BOOST_BPS - MIN_BOOST_BPS) as u128;
    let elapsed = (lock_secs - MIN_LOCK_SECS) as u128;
    (MIN_BOOST_BPS as u128 + elapsed * boost_range / range) as u64
}

/// Weight of a position: `amount x boost / BPS`. Always computed from what ARRIVED
/// (invariant I-10), never from what was asked for.
pub fn weight_for(amount: u64, lock_secs: i64) -> u128 {
    (amount as u128) * (boost_bps(lock_secs) as u128) / (BPS as u128)
}

/// The divisor floor (I-11): the weight of the smallest admissible stake at the
/// smallest boost. Derived, never stored twice.
pub fn min_weight_floor(min_stake: u64) -> u128 {
    (min_stake as u128) * (MIN_BOOST_BPS as u128) / (BPS as u128)
}

/* ─────────────────────────── extending a lock ─────────────────────────── */

/// Why [`extended_lock`] refuses. `lib.rs` maps each one onto the `LadderError` of the
/// same name; kept here, dependency-free, so every rule is proven on the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtendRefusal {
    LockTooShort,
    LockTooLong,
    LockExpired,
    LockNotExtended,
    BoostWouldDrop,
    Overflow,
}

/// A still-locked position re-locked for `lock_secs` COUNTED FROM NOW (added 2026-10-29:
/// holders on the one-year rung asked to move to four years, and the only route was
/// `early_exit` — up to 75% of principal — then `stake`). Returns the new
/// `(lock_end, weight)`.
///
/// COPIED, rule for rule, from the venue's audited `TegridyStaking.extendLock`
/// (`contracts/src/TegridyStaking.sol`), itself veCRV's `increase_unlock_time`:
///
/// * the new lock is priced from now: `lock_end = now + lock_secs` and
///   `weight = weight_for(amount, lock_secs)` — exactly what a fresh stake of the same
///   principal on the same rung gets. Nothing here is cheaper than withdraw-then-stake;
///   it only spares a locked holder the penalty for leaving a lock they are LENGTHENING.
/// * it must end LATER than the current lock (its F-02-K-03: compared against the
///   resulting end, not the original length) and stay on the ladder, 7 days to 4 years.
/// * an ENDED lock is refused (its DEEP-DS-06). A matured position climbs by
///   `withdraw_matured` then `stake`, which costs it nothing.
///
/// ONE RULE ADDED that the Solidity lacks: the weight may not FALL. Weight here is frozen
/// at stake time and kept after maturity, so a position opened on a long rung and moved
/// late onto a shorter one would lengthen its lock AND lose boost — a request no holder
/// means to make. `boost_bps` is monotone, so this is "pick a lock at least as long as the
/// one the position was opened with". Equal is allowed: at the four-year top a re-lock
/// cannot raise the weight.
///
/// The penalty is time-left based ([`penalty_for`]), so lengthening a lock only ever
/// RAISES what leaving costs: "extend to four years, then leave" pays the 75% cap, as a
/// fresh four-year stake left at once does.
pub fn extended_lock(
    now: i64,
    lock_end: i64,
    amount: u64,
    weight: u128,
    lock_secs: i64,
) -> Result<(i64, u128), ExtendRefusal> {
    if lock_secs < MIN_LOCK_SECS {
        return Err(ExtendRefusal::LockTooShort);
    }
    if lock_secs > MAX_LOCK_SECS {
        return Err(ExtendRefusal::LockTooLong);
    }
    if now >= lock_end {
        return Err(ExtendRefusal::LockExpired);
    }
    let new_end = now.checked_add(lock_secs).ok_or(ExtendRefusal::Overflow)?;
    if new_end <= lock_end {
        return Err(ExtendRefusal::LockNotExtended);
    }
    let new_weight = weight_for(amount, lock_secs);
    if new_weight < weight {
        return Err(ExtendRefusal::BoostWouldDrop);
    }
    Ok((new_end, new_weight))
}

/* ─────────────────────────── adding to a lock ─────────────────────────── */

/// Why [`added_to_lock`] and [`merged_locks`] refuse. `lib.rs` maps each onto the
/// `LadderError` of the same name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddRefusal {
    LockExpired,
    NotEnoughLockLeft,
    Overflow,
}

/// `received` more tokens added to a still-locked position (owner 2026-11-29: "we should be
/// able to add to existing locks"). Returns the new `(amount, weight)`; the end does not move.
///
/// THE ADDED TOKENS ARE PRICED ON THE TIME LEFT, and nothing else is re-priced: the new
/// weight is `weight + weight_for(received, lock_end - now)`. That is the one rule that
/// keeps a top-up from being a discount. Weight here is frozen at stake time and kept after
/// maturity (owner ruling 2026-11-12), so a top-up at the position's ORIGINAL rung would sell
/// 4.00x on new tokens for whatever is left of an old four-year lock, a week included. Priced
/// on time left, the added tokens get exactly what a fresh stake ending on the same day gets,
/// and the old tokens keep exactly what they had. A holder who wants the
/// top rung for the new tokens extends to four years first (`extend_lock`, same
/// transaction), which re-prices the whole position from now.
///
/// Unlike `TegridyStaking.increaseAmount`, which can only clamp one cached boost over the
/// combined principal (its natspec, reason 1), weight here is an amount, so two tranches
/// add exactly. The old tranche is never re-rated down and the new one never up.
///
/// * an ENDED lock is refused at the matured door's boundary (`now >= lock_end`), as
///   [`extended_lock`] does: a matured position leaves free through `withdraw_matured`.
/// * fewer than `MIN_LOCK_SECS` left is refused: nothing on the ladder is shorter than a
///   week, and a top-up must not be the way to buy a shorter lock than `stake` sells.
/// * rounding only ever floors the added weight, so `weight_for(a) + weight_for(b)` never
///   exceeds `weight_for(a + b)` at the same rung: a later `extend_lock` to the same or a
///   longer rung is never refused for a unit of rounding.
///
/// The early-exit penalty is computed from the position's `amount` and `lock_end`, so the
/// added tokens pay exactly what the rest of the position pays to leave early.
pub fn added_to_lock(
    now: i64,
    lock_end: i64,
    amount: u64,
    weight: u128,
    received: u64,
) -> Result<(u64, u128), AddRefusal> {
    if now >= lock_end {
        return Err(AddRefusal::LockExpired);
    }
    let left = lock_end.saturating_sub(now);
    if left < MIN_LOCK_SECS {
        return Err(AddRefusal::NotEnoughLockLeft);
    }
    let new_amount = amount.checked_add(received).ok_or(AddRefusal::Overflow)?;
    let new_weight = weight
        .checked_add(weight_for(received, left))
        .ok_or(AddRefusal::Overflow)?;
    Ok((new_amount, new_weight))
}

/// Two still-locked positions of one owner, combined into one (owner 2026-11-29: "same time
/// locks should be consolidated into one"). Returns the kept position's new
/// `(lock_end, amount, weight, weight_set_at)`.
///
/// NOTHING IS RE-PRICED, so nothing can be gained:
/// * the weight is the SUM of the two weights, which is already what `total_weighted`
///   holds for them. The pool's divisor does not move, and no one's share changes.
/// * the lock ends at the LATER of the two ends. The earlier position's tokens are locked
///   longer than they were (the holder's choice), never shorter, so the time-left penalty
///   on those tokens can only rise. Leaving early never gets cheaper by combining.
/// * `weight_set_at` is the LATER of the two stamps. A degraded pool waives the penalty only
///   for weight set at or before its notice (`penalty_waived`); the earlier stamp would let
///   weight set DURING a notice leave free by riding on an older position, while `now` would
///   take a waiver from a holder whose every unit of weight predates the notice.
/// * an ended lock is refused, either one: a matured position leaves free through
///   `withdraw_matured` and its tokens can then be added or staked.
pub fn merged_locks(
    now: i64,
    kept: (i64, u64, u128, i64),
    gone: (i64, u64, u128, i64),
) -> Result<(i64, u64, u128, i64), AddRefusal> {
    let (kept_end, kept_amount, kept_weight, kept_set_at) = kept;
    let (gone_end, gone_amount, gone_weight, gone_set_at) = gone;
    if now >= kept_end || now >= gone_end {
        return Err(AddRefusal::LockExpired);
    }
    let amount = kept_amount.checked_add(gone_amount).ok_or(AddRefusal::Overflow)?;
    let weight = kept_weight.checked_add(gone_weight).ok_or(AddRefusal::Overflow)?;
    Ok((
        kept_end.max(gone_end),
        amount,
        weight,
        kept_set_at.max(gone_set_at),
    ))
}

/* ────────────────────────── the reward engine ───────────────────────── */

/// `min(now, period_finish)` — accrual stops at the end of the funded window.
pub fn last_time_applicable(now: i64, period_finish: i64) -> i64 {
    if now < period_finish {
        now
    } else {
        period_finish
    }
}

/// Rewards-per-weight, Synthetix `rewardPerToken` with boosted weight as the divisor.
///
/// SATURATES (I-6): an overflow here must degrade into under-payment, never into a
/// revert — a revert on the accrual path is the Streamflow failure, and it would
/// take the principal exit with it. BURNS the interval (I-11) when `total_weighted`
/// is below `floor`: a desynchronised ledger that leaves a dust residue must err
/// toward surplus, not pay that residue the whole pool's emission. `dt` is clamped
/// at zero (I-15).
///
/// CORRECTED 2026-09-06 (audit INFO). This used to say the sysvar "is
/// validator-reported and not monotone". That is true of validator VOTE timestamps and
/// FALSE of the Clock sysvar: `Bank::update_clock` clamps
/// `if timestamp_estimate < ancestor_timestamp { unix_timestamp = ancestor_timestamp }`,
/// unconditionally and not feature-gated. The wrong claim made three separate reviewers
/// treat a dead path as live. The clamp below stays as free defence-in-depth — it costs
/// one comparison and removes the need to trust a runtime detail — but it is defence,
/// not a live requirement.
pub fn reward_per_weight(
    stored: u128,
    last_update: i64,
    applicable: i64,
    rate: u128,
    total_weighted: u128,
    floor: u128,
) -> u128 {
    reward_per_weight_with_residue(
        stored,
        0,
        last_update,
        applicable,
        rate,
        total_weighted,
        floor,
    )
    .0
}

/// The same accumulator step, CARRYING THE TRUNCATION REMAINDER (audit M-2).
///
/// `add = dt x rate x PRECISION / total_weighted` floors on every interval, and
/// `checkpoint` advances `last_update_time` whether or not `add` came out non-zero.
/// Checkpoint cadence therefore decides the loss, and cadence is not the operator's to
/// control — `claim` is a cheap poke and organic traffic drives it as readily as an
/// attacker. Measured pre-fix at one checkpoint per second: **7.43% of a 100k BAYLA
/// window destroyed** at full participation, with a *total* silent burn below
/// `rate < total_weighted / PRECISION`, where a successful `RewardAdded` fires and the
/// pool emits exactly nothing.
///
/// Carrying `num % total_weighted` into the next interval bounds the lifetime loss at
/// one sub-unit rather than one per interval.
///
/// THE RESIDUE IS DROPPED, NOT BANKED, when the interval is burned. I-11 burns the
/// dust-divisor and empty-pool windows deliberately; banking their remainder would leak
/// it to whoever staked next, which is the attack I-11 exists to prevent. Hence
/// `(stored, 0)` on both branches rather than `(stored, residue)`.
///
/// Rejected alternative, recorded so it is not re-proposed: do NOT instead skip
/// advancing `last_update_time` when `add == 0`. From `checkpoint`'s vantage a burned
/// interval and a truncated-to-zero interval are indistinguishable, so that guard would
/// bank the burned ones too.
pub fn reward_per_weight_with_residue(
    stored: u128,
    residue: u128,
    last_update: i64,
    applicable: i64,
    rate: u128,
    total_weighted: u128,
    floor: u128,
) -> (u128, u128) {
    if total_weighted == 0 || total_weighted < floor {
        return (stored, 0);
    }
    let dt = applicable.saturating_sub(last_update).max(0) as u128;
    let num = residue.saturating_add(dt.saturating_mul(rate).saturating_mul(PRECISION));
    (
        stored.saturating_add(num / total_weighted),
        num % total_weighted,
    )
}

/// What one checkpoint EMITTED to the whole pool: `(rpw_now - rpw_stored) x
/// total_weighted / PRECISION`. Banked into `rewards_emitted` BEFORE the checkpoint
/// moves (AUDIT C2), using the weight in force across the window just closed.
pub fn emitted_delta(rpw_now: u128, rpw_stored: u128, total_weighted: u128) -> u128 {
    emitted_delta_with_residue(rpw_now, rpw_stored, total_weighted, 0).0
}

/// The same pool-side bank, CARRYING ITS OWN TRUNCATION REMAINDER (audit L-4).
///
/// A second, independent floor from [`reward_per_weight_with_residue`]'s: this one
/// divides by `PRECISION`, and it runs once per CHECKPOINT while a position's
/// [`earned`] floors once over its WHOLE accrual span. Sum-of-floors <= floor-of-sum,
/// so `rewards_emitted` under-counts the liability it is supposed to reserve — and
/// once `rewards_paid` crosses it, `outstanding` saturates to zero and the solvency
/// guard in `notify_reward` passes vacuously. Bounded at one raw unit per second of
/// pool life (a same-second second checkpoint has `dt = 0`, so it is not
/// attacker-amplifiable), which is ~126.14 BAYLA per four-year window at six decimals
/// (the same one-unit-a-second bound read over the longer window; ~7.78 per 90 days).
///
/// Do NOT `div_ceil` this instead: that creates a permanent over-reserve which
/// `rewards_paid` can never retire, ratcheting `outstanding` upward until the guard
/// bricks `notify_reward` forever.
pub fn emitted_delta_with_residue(
    rpw_now: u128,
    rpw_stored: u128,
    total_weighted: u128,
    residue: u128,
) -> (u128, u128) {
    let num = residue.saturating_add(
        rpw_now
            .saturating_sub(rpw_stored)
            .saturating_mul(total_weighted),
    );
    (num / PRECISION, num % PRECISION)
}

/// A position's owed rewards: Synthetix `earned` with boosted weight as the
/// multiplier, plus what it was already owed. The caller MUST have checked
/// `weight <= total_weighted` (I-9) — that is what makes the product bounded.
pub fn earned(weight: u128, rpw_now: u128, rpw_paid: u128, already_owed: u128) -> u128 {
    let fresh = weight.saturating_mul(rpw_now.saturating_sub(rpw_paid)) / PRECISION;
    fresh.saturating_add(already_owed)
}

/// Invariant I-2, and THE ONE NARROWING in the program. Pay what the vault can cover;
/// the remainder STAYS OWED — never zeroed, never a revert. A revert here is exactly
/// Streamflow 6012/6013, the bug the venue routes around in production today.
pub fn payable(owed: u128, reward_vault: u64) -> (u64, u128) {
    let pay = if owed < reward_vault as u128 {
        owed as u64
    } else {
        reward_vault
    };
    // `saturating_sub`, so I-8's "saturating on every decrement" is literally true here
    // rather than merely provable. Both branches are underflow-free by construction —
    // `owed < vault` gives exactly zero, otherwise `owed >= vault` — but the reasoning
    // was not written down anywhere and a future edit should not have to re-derive it.
    (pay, owed.saturating_sub(pay as u128))
}

/// The early-exit penalty for a position of `amount` whose lock ends at `lock_end`, at
/// chain time `now`. yearn/veYFI `VotingYFI.vy` `withdraw`, line for line:
///
/// ```text
/// time_left = min(old_locked.end - block.timestamp, MAX_LOCK_DURATION)
/// penalty_ratio = min(time_left * SCALE / MAX_LOCK_DURATION, MAX_PENALTY_RATIO)
/// penalty = old_locked.amount * penalty_ratio / SCALE
/// ```
///
/// Two floors, in that order, as the source does — so the leaver never pays a base unit
/// more than the schedule and the pool never claims one it was not owed. `MAX_LOCK_SECS`
/// stands in for `MAX_LOCK_DURATION` (veYFI rounds four years down to whole weeks; this
/// ladder's four years are exact, and the ladder's own top rung is the same constant).
/// A lock that has ended (`time_left <= 0`) pays nothing — veYFI's unsigned subtraction
/// would revert there, and both callers only reach this while locked anyway.
///
/// Widen to u128 BEFORE multiplying: `u64::MAX x MAX_PENALTY_RATIO` is ~1.4e37, far inside
/// u128 and far outside u64, and under `overflow-checks = true` a u64 multiply would panic
/// both early doors — including the unconditional hatch. `penalty_for(u64::MAX, ..)` pins it.
pub fn penalty_for(amount: u64, lock_end: i64, now: i64) -> u64 {
    let time_left = lock_end.saturating_sub(now);
    if time_left <= 0 {
        return 0;
    }
    let time_left = core::cmp::min(time_left, MAX_LOCK_SECS) as u128;
    let penalty_ratio = core::cmp::min(
        time_left * PENALTY_SCALE / (MAX_LOCK_SECS as u128),
        MAX_PENALTY_RATIO,
    );
    ((amount as u128) * penalty_ratio / PENALTY_SCALE) as u64
}

/// Whether a degraded pool waives an early exit's penalty: only for a position whose weight
/// was set at or before the flag's notice began. Weight set during the notice keeps the
/// normal penalty. A stamp of 0 (a position opened before stamps existed) counts as before.
pub fn penalty_waived(degraded: bool, weight_set_at: i64, notice_start: i64) -> bool {
    degraded && weight_set_at <= notice_start
}

/// Whether a `declare_degraded` notice has begun: before `now`, and above 0. At 0 (an unset
/// value) all weight set after the upgrade would pay; below it, unstamped weight too.
pub fn notice_has_begun(notice_start: i64, now: i64) -> bool {
    0 < notice_start && notice_start < now
}

/// Synthetix `notifyRewardAmount` rate: a reload after the window ends starts fresh;
/// a reload inside it folds the unspent remainder into the new window.
pub fn new_reward_rate(amount: u64, now: i64, period_finish: i64, old_rate: u128) -> u128 {
    let dur = REWARDS_DURATION_SECS as u128;
    if now >= period_finish {
        amount as u128 / dur
    } else {
        let remaining = (period_finish - now) as u128;
        let leftover = remaining.saturating_mul(old_rate);
        (amount as u128).saturating_add(leftover) / dur
    }
}

/// THE RATE GUARD (owner decision 2026-09-17; design review I07). While a window is
/// live, a reload may not LOWER the per-second rate.
///
/// Why it exists: `new_reward_rate` folds the unspent tail into a fresh window, and
/// `notify_reward` accepts `amount == 0` with any `from_budget > 0`. Without this, a
/// copied authority key could call `notify_reward(0, 1)` over and over and decay the
/// rate toward zero at no cost — no token leaves, so every solvency check still passes,
/// but every staker who sized a lock on the published rate is stretched indefinitely.
///
/// Why `>=` and not `>`: mid-window `new = floor((S + r x R) / D)` with `r` seconds
/// remaining, so `new >= R` iff `S >= R x (D - r)` — i.e. the reload brings at least what
/// the window has emitted since the last notify. A reload of exactly that gives
/// `floor(R x D / D) == R`: `>` would refuse a reload that keeps the rate unchanged.
///
/// THE "i.e." ABOVE HOLDS ONLY WHEN `period_finish` WAS SET WITH TODAY'S `D`. `D - r`
/// equals the seconds since the last notify only because that notify set
/// `period_finish = then + D`. A program upgrade that changes [`REWARDS_DURATION_SECS`]
/// breaks the identity for exactly one window — the one live at upgrade time — because
/// its `period_finish` was written with the OLD `D`. The 2026-09-20 upgrade (90 days to
/// four years, `D` x16.2) is that case: until the live window ends, holding its rate `R`
/// needs `S >= R x (D_new - r)`, which is most of four years of `R`, not the few days
/// actually elapsed. In practice no mid-window reload lands during that window. That is
/// the owner's stated intent ("the rewards that are there can do whatever they are
/// doing") and needs no code: the guard switches itself off at that window's own
/// `period_finish`, and every window after it is written with the new `D`, restoring the
/// identity. Do not "fix" it by bypassing the guard.
///
/// Why `now >= period_finish` turns it off: that is the SAME boundary
/// `new_reward_rate` uses to start a fresh window. After it there is no tail to
/// re-spread, and a deliberate rate reduction is legitimate — it just has to wait for
/// the window to end, which is at most one window — four years — away (it was 90 days
/// before 2026-09-20). So the guard can never brick reloads, but a rate set too high now
/// stands for up to four years: size a reload before sending it, not after. The
/// first-ever notify has `period_finish == 0` and is never guarded.
///
/// What it does NOT stop, accepted: a key-holder who waits for `period_finish` can
/// restart the stream at a tiny rate. That is a visible, one-per-window step rather
/// than a free, repeatable grind; the defence for it is custody (a multisig authority).
pub fn rate_change_allowed(now: i64, period_finish: i64, old_rate: u128, new_rate: u128) -> bool {
    now >= period_finish || new_rate >= old_rate
}

/// What a new window is allowed to SCHEDULE: freshly transferred tokens plus tokens
/// already sitting in the reward vault and not yet pledged.
///
/// AUDIT H-1 (2026-09-06) — this function is the fix, and it exists because the port
/// silently dropped a capability the reference has. `LighthouseLadder.notifyRewardAmount`
/// performs NO token transfer: it schedules against the balance already held, bounded by
/// `fundableBudget()`. The port fused the transfer into the instruction so
/// `reward_funded_cumulative` would be exact, and in doing so made the rate a pure
/// function of the freshly-transferred `amount`. Consequence: lifetime emission could
/// never exceed the sum of `notify_reward` amounts, so the retained early-exit penalty
/// (25% when H-1 was found; up to 75%, by time left, since 2026-09-17), every
/// swept emergency-hatch penalty, every un-emitted second of a lapsed window and any
/// stranger's donation were **permanently unspendable by any key in the system** —
/// there is no `recover_tokens` and no `close_pool`, deliberately. One early exit of
/// 1,000,000 BAYLA stranded 250,000 at the then-25% rate (it would be 750,000 today with
/// three or more years left),
/// and `sweep_orphaned_penalty` was an economic no-op.
///
/// Interaction with [`rate_change_allowed`]: scheduling a retained penalty MID-window is
/// refused unless the reload also covers what the window has emitted since the last
/// notify. Recycle penalties at the regular reload, or after the window ends.
///
/// The solvency bound does not weaken: the caller still checks the resulting rate
/// against [`fundable`], which subtracts everything already owed from the real vault
/// balance. `from_budget` cannot conjure tokens — it can only point the schedule at
/// tokens that are physically present and unpledged.
pub fn scheduled_total(fresh: u64, from_budget: u64) -> u64 {
    fresh.saturating_add(from_budget)
}

/// Invariant I-3 (AUDIT C2): what a NEW period may actually draw on — the vault after
/// reserving everything already emitted and not yet paid. Without this, rewards
/// accrued-but-unclaimed sit physically in the vault and get offered to a second
/// period: the same tokens pledged twice.
pub fn fundable(reward_vault: u64, emitted: u128, paid: u128) -> u128 {
    (reward_vault as u128).saturating_sub(emitted.saturating_sub(paid))
}

/// MONITORING PREDICATE — not an on-chain invariant. **This function has no call
/// sites in the program**, and its docstring used to claim it was "asserted on EVERY
/// accrual" (audit L-3). It was not, and it should not be: `checkpoint` runs inside
/// `emergency_withdraw`, so a `require!` there would put a reward-accounting
/// condition in front of the unconditional principal hatch — which is Streamflow
/// 6012, the exact failure this program exists to eliminate.
///
/// The enforced bound is in `notify_reward`: outstanding liability must be
/// physically present in the vault. That is strictly stronger than this comparison,
/// because it is anchored to a real balance rather than to two counters.
///
/// Kept because it is the only way an off-chain monitor can separate authority
/// funding from penalty inflow — `reward_funded_cumulative` and
/// `penalty_collected_cumulative` exist for exactly that, and are deliberately
/// write-only on-chain.
pub fn emission_within_funding(emitted: u128, funded: u128, penalties: u128) -> bool {
    emitted <= funded.saturating_add(penalties)
}

/* ───────────────────────────────── tests ───────────────────────────────── */

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400;
    const U64_MAX: u128 = u64::MAX as u128;

    // ── the ladder ────────────────────────────────────────────────────────

    #[test]
    fn ladder_endpoints_are_toweli() {
        assert_eq!(boost_bps(7 * DAY), 4_000);
        assert_eq!(boost_bps(4 * 365 * DAY), 40_000);
        // clamped, never extrapolated
        assert_eq!(boost_bps(0), 4_000);
        assert_eq!(boost_bps(10 * 365 * DAY), 40_000);
    }

    #[test]
    fn ladder_is_linear_and_monotone() {
        // midpoint of the range lands at the midpoint of the boost
        let mid = MIN_LOCK_SECS + (MAX_LOCK_SECS - MIN_LOCK_SECS) / 2;
        assert_eq!(boost_bps(mid), 22_000);
        let mut last = 0;
        for d in 7..=(4 * 365) {
            let b = boost_bps(d * DAY);
            assert!(b >= last, "boost fell at day {d}");
            last = b;
        }
    }

    #[test]
    fn weight_is_amount_times_boost() {
        // 1,000,000 BAYLA at six decimals, four-year lock: x4.0
        assert_eq!(
            weight_for(1_000_000_000_000, 4 * 365 * DAY),
            4_000_000_000_000
        );
        // seven-day lock: x0.4
        assert_eq!(weight_for(1_000_000_000_000, 7 * DAY), 400_000_000_000);
    }

    #[test]
    fn three_base_units_is_the_smallest_non_zero_weight() {
        // the dust analysis behind HARD_MIN_STAKE_RAW
        assert_eq!(weight_for(1, 7 * DAY), 0);
        assert_eq!(weight_for(2, 7 * DAY), 0);
        assert_eq!(weight_for(3, 7 * DAY), 1);
        assert_eq!(min_weight_floor(HARD_MIN_STAKE_RAW), 4_000);
    }

    // ── extending a lock ──────────────────────────────────────────────────

    const YEAR: i64 = 365 * DAY;
    const AMT: u64 = 1_000_000_000_000; // 1,000,000 BAYLA at six decimals

    /// The request that started this: a one-year position, 28 days in, moved to four years.
    #[test]
    fn a_one_year_lock_moves_to_four_years_at_the_four_year_price() {
        let staked_at = 1_000_000_000;
        let lock_end = staked_at + YEAR;
        let weight = weight_for(AMT, YEAR);
        let now = staked_at + 28 * DAY;
        let (end, w) = extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS).unwrap();
        assert_eq!(end, now + MAX_LOCK_SECS, "the new lock is counted from NOW");
        assert_eq!(w, 4_000_000_000_000, "x4.00, exactly what a fresh four-year stake gets");
        assert!(w > weight);
    }

    /// Priced from now, never from the original stake: the result is ALWAYS the fresh-stake
    /// weight and end for the same principal and rung. A lock counted from the original
    /// start would sell the 4.00x rung for less than four years of commitment.
    #[test]
    fn an_extension_is_priced_exactly_like_a_fresh_stake() {
        let lock_end = 10 * YEAR;
        let weight = weight_for(AMT, 7 * DAY);
        for now in [lock_end - 6 * DAY, lock_end - 1] {
            for secs in [7 * DAY, 30 * DAY, 249 * DAY, YEAR, 2 * YEAR, MAX_LOCK_SECS] {
                let (end, w) = extended_lock(now, lock_end, AMT, weight, secs).unwrap();
                assert_eq!(end, now + secs);
                assert_eq!(w, weight_for(AMT, secs));
            }
        }
    }

    #[test]
    fn an_extension_stays_on_the_ladder() {
        let (now, lock_end, weight) = (YEAR, 2 * YEAR, weight_for(AMT, YEAR));
        assert_eq!(
            extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS + 1),
            Err(ExtendRefusal::LockTooLong)
        );
        assert!(extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS).is_ok());
        // Short is refused before anything else, as `stake` does, even where it would
        // also fail to extend.
        assert_eq!(
            extended_lock(now, now + 1, AMT, 0, MIN_LOCK_SECS - 1),
            Err(ExtendRefusal::LockTooShort)
        );
        assert!(extended_lock(now, now + 1, AMT, weight_for(AMT, 7 * DAY), MIN_LOCK_SECS).is_ok());
    }

    /// TegridyStaking's DEEP-DS-06: an ended lock is not revived in place. The boundary is
    /// the matured door's own (`now >= lock_end`), so a position is extendable exactly
    /// while `early_exit` would take it.
    #[test]
    fn an_ended_lock_is_refused_at_the_matured_doors_boundary() {
        let (lock_end, weight) = (2 * YEAR, weight_for(AMT, YEAR));
        for now in [lock_end, lock_end + 1, lock_end + 3 * YEAR] {
            assert_eq!(
                extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS),
                Err(ExtendRefusal::LockExpired),
                "now = lock_end + {}",
                now - lock_end
            );
        }
        assert!(extended_lock(lock_end - 1, lock_end, AMT, weight, MAX_LOCK_SECS).is_ok());
    }

    /// TegridyStaking's F-02-K-03: compared against the RESULTING end. Equal is not later.
    #[test]
    fn the_new_end_must_be_strictly_later() {
        let weight = weight_for(AMT, YEAR);
        let now = YEAR;
        // a four-year position one day in: a fresh four-year lock ends one day later
        let lock_end = now + MAX_LOCK_SECS - DAY;
        assert!(extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS).is_ok());
        assert_eq!(
            extended_lock(now, now + YEAR, AMT, weight, YEAR),
            Err(ExtendRefusal::LockNotExtended),
            "the same end is no extension"
        );
        assert_eq!(
            extended_lock(now, now + YEAR, AMT, weight_for(AMT, 30 * DAY), 300 * DAY),
            Err(ExtendRefusal::LockNotExtended),
            "an earlier end is no extension"
        );
        assert!(extended_lock(now, now + YEAR, AMT, weight, YEAR + 1).is_ok());
    }

    /// The one rule added to the Solidity. A four-year position 1,000 days in has 460 days
    /// left; a 500-day lock ends later but carries ~1.6x — refused, not quietly applied.
    #[test]
    fn the_weight_never_falls() {
        let weight = weight_for(AMT, MAX_LOCK_SECS);
        let now = 1_000 * DAY;
        let lock_end = MAX_LOCK_SECS;
        assert_eq!(
            extended_lock(now, lock_end, AMT, weight, 500 * DAY),
            Err(ExtendRefusal::BoostWouldDrop)
        );
        // POSITIVE CONTROL: equal weight at the top is allowed — the only re-lock there is.
        let (end, w) = extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS).unwrap();
        assert_eq!((end, w), (now + MAX_LOCK_SECS, weight));
        // and a rung three days shorter than the original is refused even though it ends later
        let year_weight = weight_for(AMT, YEAR);
        assert_eq!(
            extended_lock(YEAR - DAY, YEAR, AMT, year_weight, YEAR - 3 * DAY),
            Err(ExtendRefusal::BoostWouldDrop)
        );
    }

    #[test]
    fn an_end_past_i64_is_refused_not_wrapped() {
        assert_eq!(
            extended_lock(i64::MAX - 1, i64::MAX, AMT, 0, MIN_LOCK_SECS),
            Err(ExtendRefusal::Overflow)
        );
    }

    /// Lengthening a lock can only make leaving dearer: the veYFI penalty is time-left
    /// based, so the extension never opens a cheaper door than the lock it replaces.
    #[test]
    fn an_extension_never_lowers_the_early_exit_penalty() {
        let weight = weight_for(AMT, YEAR);
        let now = 100 * DAY;
        let lock_end = YEAR;
        for secs in [YEAR, 2 * YEAR, 3 * YEAR, MAX_LOCK_SECS] {
            let (end, _) = extended_lock(now, lock_end, AMT, weight, secs).unwrap();
            assert!(penalty_for(AMT, end, now) >= penalty_for(AMT, lock_end, now));
        }
        let (end, _) = extended_lock(now, lock_end, AMT, weight, MAX_LOCK_SECS).unwrap();
        assert_eq!(
            penalty_for(AMT, end, now),
            AMT * 3 / 4,
            "extend to four years and leave at once = the 75% cap"
        );
    }

    // ── adding to a lock ──────────────────────────────────────────────────

    /// The loophole the rule exists for: an old four-year lock with a week left. Priced at
    /// its original rung, the new tokens would take 4.00x for one week. Priced on time left,
    /// they take the 0.40x a fresh seven-day stake takes.
    #[test]
    fn a_top_up_a_week_before_the_end_takes_the_one_week_price() {
        let lock_end = 10 * YEAR;
        let weight = weight_for(AMT, MAX_LOCK_SECS);
        let now = lock_end - 7 * DAY;
        let (amount, w) = added_to_lock(now, lock_end, AMT, weight, AMT).unwrap();
        assert_eq!(amount, 2 * AMT);
        assert_eq!(w - weight, weight_for(AMT, 7 * DAY), "the new tokens: x0.40");
        assert_eq!(w - weight, (AMT * 4 / 10) as u128);
        assert!(w < weight_for(2 * AMT, MAX_LOCK_SECS), "nowhere near x4.00 on both");
    }

    /// Added tokens get exactly what a fresh stake ending on the same day gets, and the old
    /// tokens keep exactly what they had, at every point of a lock's life.
    #[test]
    fn a_top_up_is_priced_like_a_fresh_stake_ending_on_the_same_day() {
        let lock_end = 10 * YEAR;
        for (rung, left) in [
            (MAX_LOCK_SECS, MAX_LOCK_SECS),
            (MAX_LOCK_SECS, 3 * YEAR + 100 * DAY),
            (MAX_LOCK_SECS, 249 * DAY),
            (YEAR, 180 * DAY),
            (30 * DAY, 7 * DAY),
        ] {
            let weight = weight_for(AMT, rung);
            for received in [100_000_000, 7_777_777_777, AMT] {
                let (amount, w) = added_to_lock(lock_end - left, lock_end, AMT, weight, received).unwrap();
                assert_eq!(amount, AMT + received);
                assert_eq!(w, weight + weight_for(received, left), "rung {rung}, left {left}");
            }
        }
    }

    /// The top-up never re-rates the old tokens down (TegridyStaking's increaseAmount does,
    /// by design of its one cached boost) and never re-rates them up.
    #[test]
    fn a_top_up_leaves_the_old_tokens_weight_alone() {
        let weight = weight_for(AMT, MAX_LOCK_SECS);
        let lock_end = 10 * YEAR;
        let (_, w) = added_to_lock(lock_end - 30 * DAY, lock_end, AMT, weight, 1).unwrap();
        assert_eq!(w, weight, "one raw unit at x0.46 floors to zero: the old weight is untouched");
        let (_, w) = added_to_lock(lock_end - 30 * DAY, lock_end, AMT, weight, AMT).unwrap();
        assert!(w > weight && w < weight + weight_for(AMT, 31 * DAY));
    }

    /// The boundary is the matured door's own, as for `extended_lock`: refused from
    /// `lock_end` on, and fewer than seven days left is refused too, not sold as a shorter lock.
    #[test]
    fn a_top_up_needs_a_running_lock_with_a_week_left() {
        let (lock_end, weight) = (2 * YEAR, weight_for(AMT, YEAR));
        for now in [lock_end, lock_end + 1, lock_end + 3 * YEAR] {
            assert_eq!(added_to_lock(now, lock_end, AMT, weight, AMT), Err(AddRefusal::LockExpired));
        }
        for left in [1, DAY, MIN_LOCK_SECS - 1] {
            assert_eq!(
                added_to_lock(lock_end - left, lock_end, AMT, weight, AMT),
                Err(AddRefusal::NotEnoughLockLeft),
                "left = {left}"
            );
        }
        assert!(added_to_lock(lock_end - MIN_LOCK_SECS, lock_end, AMT, weight, AMT).is_ok());
    }

    /// Rounding only floors the added tranche, so a later extension to the position's own
    /// rung (or longer) is never refused as BoostWouldDrop for a unit of rounding.
    #[test]
    fn after_a_top_up_an_extension_to_the_same_rung_still_passes() {
        for (rung, left) in [(MAX_LOCK_SECS, 1_000 * DAY), (YEAR, 200 * DAY), (90 * DAY, 8 * DAY)] {
            let lock_end = 10 * YEAR;
            let now = lock_end - left;
            let weight = weight_for(AMT, rung);
            for received in [1, 3, 999_999, 123_456_789_011] {
                let (amount, w) = added_to_lock(now, lock_end, AMT, weight, received).unwrap();
                let (end, ext) = extended_lock(now, lock_end, amount, w, rung).unwrap();
                assert_eq!(end, now + rung);
                assert!(ext >= w);
            }
        }
    }

    #[test]
    fn a_top_up_past_u64_is_refused_not_wrapped() {
        let lock_end = 2 * YEAR;
        assert_eq!(
            added_to_lock(YEAR, lock_end, u64::MAX, 0, 1),
            Err(AddRefusal::Overflow)
        );
        assert_eq!(
            added_to_lock(YEAR, lock_end, 1, u128::MAX, AMT),
            Err(AddRefusal::Overflow)
        );
    }

    /// The penalty reads amount and lock_end only, so the new tokens pay what the old ones
    /// pay, and the end does not move.
    #[test]
    fn added_tokens_pay_the_same_early_exit_share() {
        let lock_end = 3 * YEAR;
        let now = YEAR;
        let (amount, _) = added_to_lock(now, lock_end, AMT, weight_for(AMT, MAX_LOCK_SECS), AMT).unwrap();
        assert_eq!(penalty_for(amount, lock_end, now), 2 * penalty_for(AMT, lock_end, now));
    }

    // ── combining two locks ───────────────────────────────────────────────

    /// The request: two four-year locks a month apart become one. The divisor's share of
    /// them does not move (sum), the end is the later one, the stamp the later one.
    #[test]
    fn two_locks_combine_to_the_later_end_and_the_summed_weight() {
        let now = 5 * YEAR;
        let a = (now + MAX_LOCK_SECS - 60 * DAY, AMT, weight_for(AMT, MAX_LOCK_SECS), now - 60 * DAY);
        let b = (now + MAX_LOCK_SECS - 30 * DAY, 3 * AMT, weight_for(3 * AMT, MAX_LOCK_SECS), now - 30 * DAY);
        for (kept, gone) in [(a, b), (b, a)] {
            let (end, amount, weight, set_at) = merged_locks(now, kept, gone).unwrap();
            assert_eq!(end, b.0, "the later end");
            assert_eq!(amount, 4 * AMT);
            assert_eq!(weight, a.2 + b.2, "the sum, which total_weighted already holds");
            assert_eq!(set_at, b.3, "the later stamp");
        }
    }

    /// Combining a short lock into a long one never makes leaving cheaper: the earlier
    /// position's tokens move to the later end, and the penalty is time-left based.
    #[test]
    fn combining_never_lowers_the_early_exit_penalty() {
        let now = YEAR;
        let short = (now + 10 * DAY, AMT, weight_for(AMT, 30 * DAY), now - 20 * DAY);
        let long = (now + 3 * YEAR, AMT, weight_for(AMT, MAX_LOCK_SECS), now - YEAR);
        let (end, amount, weight, _) = merged_locks(now, short, long).unwrap();
        assert!(
            penalty_for(amount, end, now) >= penalty_for(AMT, short.0, now) + penalty_for(AMT, long.0, now)
        );
        assert!(weight <= weight_for(amount, MAX_LOCK_SECS), "no boost is bought");
    }

    /// The stamp is the LATER one. The earlier would free, in a degraded pool, weight set
    /// during the notice; the later frees exactly the positions that were free on their own.
    #[test]
    fn a_combined_lock_is_waived_only_if_both_were() {
        let now = 5 * YEAR;
        let notice = now - DAY;
        let old = (now + YEAR, AMT, weight_for(AMT, YEAR), notice - 10);
        let new = (now + YEAR, AMT, weight_for(AMT, YEAR), notice + 10);
        let (_, _, _, set_at) = merged_locks(now, old, new).unwrap();
        assert!(!penalty_waived(true, set_at, notice), "weight set during the notice keeps paying");
        let (_, _, _, set_at) = merged_locks(now, old, (now + 2 * YEAR, AMT, 1, 0)).unwrap();
        assert!(penalty_waived(true, set_at, notice), "two pre-notice positions stay pre-notice");
    }

    #[test]
    fn an_ended_lock_is_not_combined_either_way() {
        let now = 2 * YEAR;
        let live = (now + YEAR, AMT, weight_for(AMT, YEAR), 0);
        for end in [now, now - 1, 0] {
            let ended = (end, AMT, weight_for(AMT, YEAR), 0);
            assert_eq!(merged_locks(now, live, ended), Err(AddRefusal::LockExpired));
            assert_eq!(merged_locks(now, ended, live), Err(AddRefusal::LockExpired));
        }
        assert!(merged_locks(now, live, (now + 1, AMT, 0, 0)).is_ok());
    }

    #[test]
    fn a_combination_past_u64_is_refused_not_wrapped() {
        let now = YEAR;
        let a = (now + DAY, u64::MAX, 1, 0);
        let b = (now + DAY, 1, 1, 0);
        assert_eq!(merged_locks(now, a, b), Err(AddRefusal::Overflow));
        let c = (now + DAY, 1, u128::MAX, 0);
        assert_eq!(merged_locks(now, c, b), Err(AddRefusal::Overflow));
    }

    // ── the engine ────────────────────────────────────────────────────────

    #[test]
    fn accrual_stops_at_period_finish() {
        assert_eq!(last_time_applicable(100, 200), 100);
        assert_eq!(last_time_applicable(300, 200), 200);
    }

    #[test]
    fn reward_per_weight_matches_synthetix_by_hand() {
        // rate 1e6/sec, 1000 s, total weight 2e9 -> add = 1e6*1e3*1e12/2e9 = 5e11
        let rpw = reward_per_weight(0, 0, 1_000, 1_000_000, 2_000_000_000, 4_000);
        assert_eq!(rpw, 500_000_000_000);
    }

    #[test]
    fn a_dust_divisor_burns_the_interval_instead_of_paying_it_everything() {
        // I-11: total weight below the floor -> accumulator does not move
        let stored = 123;
        assert_eq!(
            reward_per_weight(stored, 0, 1_000, 1_000_000, 3_999, 4_000),
            stored
        );
        assert_eq!(
            reward_per_weight(stored, 0, 1_000, 1_000_000, 0, 4_000),
            stored
        );
        // at the floor it pays normally
        assert!(reward_per_weight(stored, 0, 1_000, 1_000_000, 4_000, 4_000) > stored);
    }

    #[test]
    fn a_clock_that_goes_backwards_accrues_nothing_and_does_not_panic() {
        // I-15
        let stored = 7;
        assert_eq!(
            reward_per_weight(stored, 1_000, 900, 1_000_000, 1_000_000, 4_000),
            stored
        );
    }

    #[test]
    fn earned_is_weight_times_delta_plus_owed() {
        // weight 4e12, delta 5e11 -> 4e12*5e11/1e12 = 2e12, plus 5 owed
        assert_eq!(
            earned(4_000_000_000_000, 500_000_000_000, 0, 5),
            2_000_000_000_005
        );
        // no delta -> just what was owed
        assert_eq!(earned(4_000_000_000_000, 9, 9, 42), 42);
    }

    #[test]
    fn emitted_delta_is_the_pool_wide_mirror_of_earned() {
        // C2: what the pool emitted equals the sum of what every unit of weight earned
        let delta = emitted_delta(500_000_000_000, 0, 4_000_000_000_000);
        assert_eq!(delta, earned(4_000_000_000_000, 500_000_000_000, 0, 0));
    }

    // ── the two lessons ───────────────────────────────────────────────────

    #[test]
    fn a_position_149x_past_u64_max_still_computes() {
        // THE STREAMFLOW LESSON. Their counter narrowed to u64 and bricked forever;
        // ours stays u128 and narrows only at the transfer. Feed the engine an
        // accumulator 149x past u64::MAX — the worst live dynamic entry observed on
        // mainnet — and every step must produce a number, not a panic.
        let rpw = U64_MAX * 149;
        let owed = earned(4_000_000_000_000, rpw, 0, 0);
        assert!(owed > 0);
        let (pay, rest) = payable(owed, 884_896_033_589);
        assert_eq!(pay, 884_896_033_589);
        assert_eq!(rest, owed - 884_896_033_589);
        // and the emitted mirror does not overflow either
        let _ = emitted_delta(rpw, 0, 4_000_000_000_000);
    }

    #[test]
    fn saturation_never_wraps() {
        // I-5/I-6: pathological inputs degrade, they do not wrap to a small number
        let r = reward_per_weight(u128::MAX - 1, 0, i64::MAX, u128::MAX, 1, 0);
        assert_eq!(r, u128::MAX);
        let e = earned(u128::MAX, u128::MAX, 0, u128::MAX);
        assert_eq!(e, u128::MAX);
        // MUTATION-FOUND (2026-09-06): the assertion above is satisfied by a WRAPPING
        // multiply too — MAX x MAX wraps to 1, 1/PRECISION is 0, and the final add
        // saturates to MAX either way. These two are the cases that actually differ:
        //
        // a bare overflow with nothing owed must saturate to a LARGE number, not wrap
        // to zero (wrapping: MAX*MAX = 1, /1e12 = 0)
        assert_eq!(earned(u128::MAX, u128::MAX, 0, 0), u128::MAX / PRECISION);
        // a paid-marker AHEAD of the accumulator (ledger desync) must earn zero, not a
        // wrapped-negative fortune (wrapping: 5 - 10 = 2^128 - 5)
        assert_eq!(earned(1_000, 5, 10, 0), 0);
    }

    #[test]
    fn payable_defers_and_never_forfeits() {
        // I-2: the vault is short -> pay what it has, the rest STAYS owed
        let (pay, rest) = payable(1_000, 400);
        assert_eq!((pay, rest), (400, 600));
        // fully covered
        let (pay, rest) = payable(1_000, 5_000);
        assert_eq!((pay, rest), (1_000, 0));
        // empty vault -> nothing moves, nothing lost
        let (pay, rest) = payable(1_000, 0);
        assert_eq!((pay, rest), (0, 1_000));
        // and the narrowing is bounded by the vault, so it cannot overflow u64
        let (pay, _) = payable(u128::MAX, u64::MAX);
        assert_eq!(pay, u64::MAX);
    }

    #[test]
    fn penalty_is_veyfi_time_left_over_four_years_capped_at_three_quarters() {
        const DAY: i64 = 86_400;
        const YEAR: i64 = 365 * DAY;
        let now = 1_800_000_000i64;
        let p = |amount: u64, left: i64| penalty_for(amount, now + left, now);

        // The cap: three years left is exactly 75%, and so is anything longer — four
        // years, and past the ladder's top rung (veYFI's min(time_left, MAX) clamp).
        assert_eq!(p(1_000_000_000_000, 3 * YEAR), 750_000_000_000);
        assert_eq!(p(1_000_000_000_000, 4 * YEAR), 750_000_000_000);
        assert_eq!(p(1_000_000_000_000, 10 * YEAR), 750_000_000_000);
        // Below the cap it is time_left / 4y, exactly at the round points...
        assert_eq!(p(1_000_000_000_000, 2 * YEAR), 500_000_000_000);
        assert_eq!(p(1_000_000_000_000, YEAR), 250_000_000_000);
        // ...and floored TWICE, in veYFI's order. One day left: ratio = floor(1e18/1460)
        // = 684_931_506_849_315, then floor(1e12 x ratio / 1e18) = 684_931_506. A single
        // combined floor would give the same here; the next line is where they differ.
        assert_eq!(p(1_000_000_000_000, DAY), 684_931_506);
        // 1_460 x floor(1e18/1460) / 1e18 = 0.99999999999999990 -> 0. One combined floor
        // (1_460 x 86_400 / 126_144_000 = 1 exactly) would charge 1: the order matters.
        assert_eq!(p(1_460, DAY), 0);

        // Nothing once the lock has ended, and nothing AT lock_end (time_left == 0).
        assert_eq!(p(1_000_000_000_000, 0), 0);
        assert_eq!(p(1_000_000_000_000, -DAY), 0);
        assert_eq!(penalty_for(1_000_000_000_000, i64::MIN, i64::MAX), 0); // no overflow

        // Rounds DOWN at the cap: 3 x 0.75 = 2.25 -> 2, never the whole principal.
        assert_eq!(p(3, 4 * YEAR), 2);
        assert_eq!(p(1, 4 * YEAR), 0);
        assert_eq!(p(2, 4 * YEAR), 1);
        assert_eq!(p(4, 4 * YEAR), 3); // exact

        // Pins the u128 widening: floor(u64::MAX x 3 / 4). Do not "simplify" it:
        // `u64::MAX / 4 * 3` is ...709 and `u64::MAX - u64::MAX / 4` is ...712 (the ceil).
        assert_eq!(p(u64::MAX, 4 * YEAR), 13_835_058_055_282_163_711);
        assert_eq!(u64::MAX - p(u64::MAX, 4 * YEAR), 1u64 << 62); // what the leaver keeps
    }

    #[test]
    fn the_penalty_never_rises_as_the_lock_runs_down_and_never_passes_the_cap() {
        // Waiting must never cost more. Checked across the whole four years in hour
        // steps, for an amount large enough that the floors do not hide a step.
        let amount = u64::MAX;
        let cap = ((amount as u128) * 3 / 4) as u64;
        let lock_end = 2_000_000_000i64;
        let mut prev = u64::MAX;
        let mut t = lock_end - MAX_LOCK_SECS - 3_600;
        while t <= lock_end {
            let pen = penalty_for(amount, lock_end, t);
            assert!(pen <= prev, "penalty rose as time passed at now={t}");
            assert!(pen <= cap, "penalty passed 75% at now={t}");
            prev = pen;
            t += 3_600;
        }
        assert_eq!(prev, 0, "at lock_end the penalty is zero");
    }

    #[test]
    fn a_degraded_pool_waives_the_penalty_only_for_weight_set_before_its_notice() {
        let notice = 1_800_000_000i64;
        // Set before the notice, or in its very second: free.
        assert!(penalty_waived(true, notice - DAY, notice));
        assert!(penalty_waived(true, notice, notice));
        // Set during the notice: the normal penalty stands.
        assert!(!penalty_waived(true, notice + 1, notice));
        assert!(!penalty_waived(true, notice + 2 * DAY, notice));
        // No stamp (every position opened before stamps existed) counts as before.
        assert!(penalty_waived(true, 0, notice));
        assert!(penalty_waived(true, 0, 0));
        // Never outside a degraded pool, however old the position.
        assert!(!penalty_waived(false, 0, notice));
        assert!(!penalty_waived(false, notice - DAY, notice));
    }

    #[test]
    fn a_notice_must_have_begun_and_be_above_0() {
        let now = 1_800_000_000i64;
        assert!(notice_has_begun(1, now));
        assert!(notice_has_begun(now - 1, now));
        // Not begun yet: weight bought while the proposal waits would leave free.
        assert!(!notice_has_begun(now, now));
        assert!(!notice_has_begun(now + DAY, now));
        // At 0, all weight set after the upgrade would pay; below 0, unstamped weight too.
        assert!(!penalty_waived(true, 1, 0));
        assert!(!penalty_waived(true, 0, -1));
        assert!(!notice_has_begun(0, now));
        assert!(!notice_has_begun(-1, now));
        assert!(!notice_has_begun(i64::MIN, now));
    }

    #[test]
    fn a_mid_window_reload_may_not_lower_the_rate() {
        // Review I07, the zero-cost grief: `notify_reward(amount = 0, from_budget = 1)`
        // halfway through a window re-spreads the unspent tail over a fresh window.
        // Before the guard, a copied authority key could halve the rate for nothing.
        let old_rate: u128 = 10_000;
        let period_finish = REWARDS_DURATION_SECS; // the window started at 0
        let now = REWARDS_DURATION_SECS / 2;
        let dust = new_reward_rate(1, now, period_finish, old_rate);
        assert!(dust < old_rate, "premise: a dust reload lowers the rate");
        assert!(!rate_change_allowed(now, period_finish, old_rate, dust));
    }

    #[test]
    fn a_rate_holding_top_up_passes_at_the_exact_threshold() {
        // new >= old  iff  scheduled >= old_rate x elapsed. Floor division keeps the
        // equality exact: scheduled = R x e gives floor(R x D / D) = R. So the guard is
        // `>=`, not `>` — `>` would refuse a reload that keeps the rate unchanged and
        // demand an extra `REWARDS_DURATION_SECS` raw units (126.144 BAYLA at six
        // decimals) for no safety gain. One unit short must refuse.
        let old_rate: u128 = 10_000;
        let period_finish = REWARDS_DURATION_SECS;
        for now in [1i64, 3_600, REWARDS_DURATION_SECS / 2, REWARDS_DURATION_SECS - 1] {
            let exact = (old_rate * now as u128) as u64; // elapsed == now: window started at 0
            let held = new_reward_rate(exact, now, period_finish, old_rate);
            assert_eq!(held, old_rate, "exact threshold at now={now}");
            assert!(rate_change_allowed(now, period_finish, old_rate, held));

            let short = new_reward_rate(exact - 1, now, period_finish, old_rate);
            assert!(short < old_rate, "one unit short lowers the rate at now={now}");
            assert!(!rate_change_allowed(now, period_finish, old_rate, short));
        }
    }

    #[test]
    fn once_the_window_has_ended_the_rate_may_fall() {
        // The guard turns itself off at period_finish — the same `>=` boundary
        // new_reward_rate uses — so a deliberate reduction is always possible by
        // letting the window lapse. It can therefore never brick reloads.
        let old_rate: u128 = 10_000;
        let period_finish = REWARDS_DURATION_SECS;
        let lower = new_reward_rate(REWARDS_DURATION_SECS as u64, period_finish, period_finish, old_rate);
        assert!(lower < old_rate);
        assert!(rate_change_allowed(period_finish, period_finish, old_rate, lower)); // AT the boundary
        assert!(rate_change_allowed(period_finish + 1, period_finish, old_rate, lower));
        // The first-ever notify has period_finish == 0: never guarded.
        assert!(rate_change_allowed(0, 0, 0, 1));
        assert!(rate_change_allowed(1_788_000_000, 0, 0, 1));
    }

    #[test]
    fn reload_after_the_window_starts_fresh() {
        // `now >= period_finish`, so the old rate is IGNORED rather than folded in.
        // Stated as a multiple of the window instead of the old literal 7.776e9, which
        // only meant "1000/sec" while the window was 90 days long.
        let d = REWARDS_DURATION_SECS as u64;
        let rate = new_reward_rate(1_000 * d, 1_000, 500, 999);
        assert_eq!(rate, 1_000, "a whole window's budget at 1000/sec pays 1000/sec");
    }

    #[test]
    fn reload_inside_the_window_folds_the_remainder_in() {
        // The fold-in, pinned by its exact consequence rather than by restating the
        // formula: bring the window's budget MINUS what the unspent tail is already
        // worth, and the rate comes out unchanged. Had the leftover been dropped the
        // floor would give 999, so this assertion actually distinguishes the branches.
        let d = REWARDS_DURATION_SECS as u128;
        let old_rate: u128 = 1_000;
        let remaining: i64 = 1_000; // seconds left in the live window
        let leftover = old_rate * remaining as u128;
        let amount = (old_rate * d - leftover) as u64;

        let rate = new_reward_rate(amount, 0, remaining, old_rate);
        assert_eq!(rate, old_rate, "the unspent tail is folded in, not discarded");
        assert_eq!(
            amount as u128 / d,
            old_rate - 1,
            "premise: without the fold-in the same amount would LOWER the rate"
        );
    }

    #[test]
    fn fundable_reserves_what_is_already_owed() {
        // C2: 10,000 in the vault, 3,000 emitted of which 1,000 paid -> 2,000 owed -> 8,000 fundable
        assert_eq!(fundable(10_000, 3_000, 1_000), 8_000);
        // owed exceeds the vault -> nothing is fundable, and it does not go negative
        assert_eq!(fundable(1_000, 3_000, 0), 0);
    }

    #[test]
    fn per_second_checkpoints_do_not_shred_the_emission() {
        // AUDIT M-2. `add = dt*rate*PRECISION / total_weighted` floors EVERY interval,
        // and `checkpoint` advances `last_update_time` whether or not `add` was zero.
        // `claim` is a cheap poke, so cadence is not the operator's to control. Pre-fix
        // this destroyed 7.43% of a 100k BAYLA window at full participation; the
        // residue carry must bring it to ~0.
        let tw: u128 = 3_970_000_000_000_000; // full BAYLA supply at 4.00x
        let budget: u128 = 100_000_000_000; // 100k BAYLA at 6dp
        let rate = budget / (REWARDS_DURATION_SECS as u128);

        let (mut rpw, mut res) = (0u128, 0u128);
        for t in 0..20_000i64 {
            let (r2, e2) = reward_per_weight_with_residue(rpw, res, t, t + 1, rate, tw, 4_000);
            rpw = r2;
            res = e2;
        }
        let emitted = emitted_delta(rpw, 0, tw);
        let ideal = rate * 20_000;
        assert!(
            emitted * 1000 >= ideal * 999,
            "per-second checkpointing shredded the emission: {emitted} vs ideal {ideal}"
        );
    }

    #[test]
    fn the_pool_side_bank_does_not_under_count_the_liability() {
        // AUDIT L-4. `rewards_emitted` is the reserve `notify_reward` subtracts before
        // it will schedule anything. If it under-counts, the solvency guard eventually
        // passes vacuously. Pool-side banks once per checkpoint; a position's `earned`
        // floors once over its whole span — so without a residue the pool under-counts
        // by up to one unit per checkpoint.
        // PARAMETERS MATTER HERE, and my first attempt got them wrong: with
        // `tw = 4e12` both divisions come out exact, the truncation never happens, and
        // the test passed with the fix REMOVED. Picked deliberately so neither
        // `rate*PRECISION / tw` nor `dRpw*tw / PRECISION` divides evenly — ~250M tokens
        // staked at 4.00x on a 6-decimal mint, which is a realistic pool, not a corner.
        let tw: u128 = 999_999_999_999_983;
        let rate: u128 = 12_860;
        let (mut rpw, mut rres) = (0u128, 0u128);
        let (mut emitted, mut eres) = (0u128, 0u128);
        for t in 0..5_000i64 {
            let (r2, rr) = reward_per_weight_with_residue(rpw, rres, t, t + 1, rate, tw, 4_000);
            let (d, er) = emitted_delta_with_residue(r2, rpw, tw, eres);
            emitted += d;
            eres = er;
            rpw = r2;
            rres = rr;
        }
        // one position holding the entire weight: what it can claim must be covered
        let owed = earned(tw, rpw, 0, 0);
        assert!(
            emitted >= owed,
            "pool banked {emitted} but a position can claim {owed} — the reserve under-counts"
        );
    }

    #[test]
    fn the_residue_is_dropped_across_a_burned_or_empty_interval() {
        // The carry must NOT leak a burned interval back in later: I-11 burns the
        // dust-divisor and empty-pool windows on purpose, and banking their remainder
        // would pay it to whoever arrives next — the attack I-11 exists to prevent.
        let (rpw, res) =
            reward_per_weight_with_residue(100, 12_345, 0, 1_000, 1_000_000, 3_999, 4_000);
        assert_eq!(rpw, 100, "a burned interval must not move the accumulator");
        assert_eq!(res, 0, "a burned interval must not bank a residue");
        let (rpw2, res2) =
            reward_per_weight_with_residue(100, 12_345, 0, 1_000, 1_000_000, 0, 4_000);
        assert_eq!(
            (rpw2, res2),
            (100, 0),
            "an empty pool must not bank a residue"
        );
    }

    #[test]
    fn a_retained_penalty_is_schedulable_with_no_fresh_capital() {
        // AUDIT H-1, and the test the 19 originals could not see because none of them
        // modelled the vault across a notify. Reproduces the report's scenario (which was
        // 250,000 at the then-25% rate): one early exit of 1,000,000 BAYLA now retains
        // 750,000 in the pool as reward budget. Every downstream assertion below still
        // holds at 750e9 — recomputed, not assumed.
        // Three or more years left, so the veYFI schedule is at its 75% cap.
        let penalty = penalty_for(1_000_000_000_000, 4 * 365 * 86_400, 0);
        assert_eq!(penalty, 750_000_000_000);

        // Nothing has been emitted or paid; the vault holds exactly the penalty.
        let vault = penalty;
        let budget = fundable(vault, 0, 0);
        assert_eq!(budget, penalty as u128);

        // THE FIX: with ZERO fresh capital the operator can still schedule it.
        let scheduled = scheduled_total(0, penalty);
        assert_eq!(scheduled, penalty);
        let rate = new_reward_rate(scheduled, 0, 0, 0);
        assert!(
            rate > 0,
            "a retained penalty must be schedulable with no fresh tokens"
        );

        // ...and it fits under the solvency ceiling the caller enforces, so the fix
        // opens a door without widening what the pool may promise.
        assert!(rate <= budget / (REWARDS_DURATION_SECS as u128));

        // The ceiling still bites — but NOT at one raw unit over, and the difference
        // matters. `rate = floor(scheduled / DURATION)`, so `rate * DURATION <=
        // scheduled` always: a single extra unit is absorbed by the truncation and the
        // pool rounds in its own favour. It takes a materially larger over-schedule to
        // breach the budget, which is exactly what the caller's require! catches.
        let one_over = new_reward_rate(scheduled_total(0, penalty + 1), 0, 0, 0);
        assert!(
            one_over * (REWARDS_DURATION_SECS as u128) <= budget,
            "truncation must absorb a one-unit overage rather than over-promise"
        );
        let way_over = new_reward_rate(scheduled_total(0, penalty * 2), 0, 0, 0);
        assert!(
            way_over * (REWARDS_DURATION_SECS as u128) > budget,
            "a genuine over-schedule must exceed the fundable budget and be refused"
        );
    }

    #[test]
    fn scheduling_never_conjures_tokens_the_vault_does_not_hold() {
        // `from_budget` may only point at what is physically present. The caller's
        // ceiling is what enforces that; this pins the arithmetic it relies on.
        let vault = 10_000u64;
        let budget = fundable(vault, 3_000, 1_000); // 2,000 owed -> 8,000 fundable
        assert_eq!(budget, 8_000);
        let honest = new_reward_rate(scheduled_total(0, 8_000), 0, 0, 0);
        assert!(honest * (REWARDS_DURATION_SECS as u128) <= budget);
        // saturating, so a hostile pair cannot wrap to a small number
        assert_eq!(scheduled_total(u64::MAX, u64::MAX), u64::MAX);
    }

    #[test]
    fn the_prior_audit_failure_is_a_false_return_not_a_silent_pass() {
        // I-4: emitting more than funded + penalties must be REFUSED. This is the
        // TegridyRestaking bug as a boolean.
        assert!(emission_within_funding(100, 60, 40));
        assert!(!emission_within_funding(101, 60, 40));
        assert!(emission_within_funding(0, 0, 0));
    }

    #[test]
    fn a_full_window_emits_at_most_what_was_funded() {
        // Rate is integer-divided, so a whole window pays <= amount: the pool
        // rounds in its own favour, never the staker's.
        let amount = 7_776_000_123u64;
        let rate = new_reward_rate(amount, 0, 0, 0);
        assert!(rate * (REWARDS_DURATION_SECS as u128) <= amount as u128);
    }

    #[test]
    fn the_emission_window_is_exactly_the_maximum_lock() {
        // Owner decision 2026-09-20. The window is no longer a reload cadence picked
        // independently of the ladder: it IS the ladder's top rung. A staker who locks
        // for the maximum serves exactly one emission window, so the 4.00x boost they
        // were quoted is the boost they actually earn over the whole schedule rather
        // than a figure that outlives ~16 reloads. If someone re-tunes one of these two
        // constants and not the other, that correspondence silently breaks — which is
        // the only thing this test is here to stop.
        assert_eq!(
            REWARDS_DURATION_SECS, MAX_LOCK_SECS,
            "the emission window and the maximum lock must stay equal"
        );
    }

    #[test]
    fn a_reload_below_the_window_length_truncates_to_a_zero_rate() {
        // AUDIT L-1, pinned at the boundary rather than at a remembered number. `rate =
        // scheduled / REWARDS_DURATION_SECS` is integer division, so the smallest reload
        // that emits ANYTHING is exactly `REWARDS_DURATION_SECS` raw units: one unit
        // below it the rate floors to zero, `notify_reward` would extend the window and
        // `RewardAdded` would fire with a healthy-looking payload while the pool paid
        // out nothing. lib.rs refuses that with `RewardRateTooSmall`; this pins the
        // arithmetic the refusal is derived from.
        //
        // Stated in the constant, not in tokens, so it survives the next re-tune: at
        // six decimals the floor moved from 7.776 BAYLA to 126.144 BAYLA when the window
        // went from 90 days to four years, and it moves again with any further change.
        let d = REWARDS_DURATION_SECS as u64;

        // A fresh window (`now >= period_finish`), which is the branch an operator
        // funding the next period actually takes.
        assert_eq!(
            new_reward_rate(d - 1, 0, 0, 0),
            0,
            "one raw unit below the window length must truncate to a zero rate"
        );
        assert_eq!(
            new_reward_rate(d, 0, 0, 0),
            1,
            "exactly the window length is the smallest reload that emits at all"
        );
        assert_eq!(
            new_reward_rate(2 * d - 1, 0, 0, 0),
            1,
            "the floor repeats at every multiple: truncation is not a one-off at zero"
        );

        // And the whole-token consequence, spelled out because it is what the operator
        // reads in the runbook: below this many raw units the program refuses outright.
        assert!(
            (d - 1) / 1_000_000 == 126,
            "the six-decimal floor the runbook and lib.rs quote is 126.144 BAYLA"
        );
    }
}
