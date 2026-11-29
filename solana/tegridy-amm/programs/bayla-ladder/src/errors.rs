use anchor_lang::prelude::*;

/// ERROR CODES ARE A CLIENT CONTRACT. Anchor numbers these from 6000 in declaration
/// order, so inserting a variant renumbers everything after it. New variants go LAST;
/// `layout_tests::error_codes_are_stable` in `lib.rs` pins the ones in circulation.
#[error_code]
pub enum LadderError {
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Amount resolves to zero")]
    ZeroAmount,
    #[msg("Lock is shorter than the seven-day floor")]
    LockTooShort,
    #[msg("Lock is longer than the four-year ceiling")]
    LockTooLong,
    #[msg("Stake is below the pool minimum — measured on what arrived, not what was sent")]
    BelowMinStake,
    #[msg("This wallet already holds the maximum number of open positions on this pool")]
    TooManyPositions,
    #[msg("Deposit would exceed the pool's cap")]
    DepositCapExceeded,
    #[msg("Position is still locked — use early_exit or emergency_withdraw (penalty: time left / 4 years, up to 75%)")]
    StillLocked,
    #[msg("Position has matured — use withdraw_matured; it must not eat a penalty by accident")]
    UseWithdrawMatured,
    #[msg("Only the configured authority may do this")]
    Unauthorized,
    #[msg("Program not initialized by the designated deployer")]
    NotDeployAuthority,
    #[msg("Mint carries a freeze authority — it could freeze the vault and trap every staker's principal")]
    MintHasFreezeAuthority,
    #[msg("Mint carries an extension this pool does not accept (transfer fee, hook, permanent delegate, ...)")]
    UnsupportedMintExtension,
    #[msg("Token program does not match the mint's owner")]
    WrongTokenProgram,
    #[msg("Reward rate exceeds what the vault can fund after reserving what is already owed")]
    RewardTooHigh,
    #[msg("The deposit cap can only be raised, never lowered")]
    CapCanOnlyRaise,
    #[msg("The timelock on this change has not elapsed")]
    TimelockNotElapsed,
    #[msg("There is no pending change to execute")]
    NoPendingChange,
    #[msg("Configured value is outside its permitted range")]
    InvalidParameter,
    #[msg("Pool is already degraded — the flag is one-way")]
    AlreadyDegraded,
    #[msg("Emission exceeds funding plus collected penalties — refusing to pay rewards out of principal")]
    EmissionExceedsFunding,
    #[msg("Stake vault holds less than tracked principal — refusing to proceed")]
    PrincipalInvariant,
    #[msg("Position weight exceeds pool total — ledger is desynchronised")]
    WeightInvariant,
    #[msg("Nothing to sweep")]
    NothingToSweep,
    #[msg("Reward amount is too small to express as a per-second rate over the window — it would emit nothing")]
    RewardRateTooSmall,
    #[msg("Mint carries a live mint authority — it could conjure the asset this pool prices")]
    MintHasMintAuthority,
    #[msg("This pool has been declared degraded: it takes no new stakes, top-ups, lock extensions, combined locks or fresh reward tokens")]
    PoolDegraded,
    #[msg("This wallet already holds its maximum share of the pool")]
    WalletCapExceeded,
    // 6028, added 2026-09-17 with the rate guard. APPENDED LAST so no code in circulation
    // moves. The message is plain ASCII on purpose: it is mirrored byte-for-byte into the
    // committed IDL, which CI diffs against a fresh build.
    #[msg("A reload inside a live window may not lower the reward rate: schedule at least reward_rate x seconds elapsed, or wait for period_finish")]
    RewardRateWouldDecrease,
    // 6029-6031, added 2026-10-29 with extend_lock. APPENDED LAST, plain ASCII, as 6028.
    #[msg("This lock has ended: use withdraw_matured, then stake again for a new lock")]
    LockExpired,
    #[msg("The new lock must end later than the current one")]
    LockNotExtended,
    #[msg("That lock would lower this position's boost: pick one at least as long as the lock it was opened with")]
    BoostWouldDrop,
    // 6032-6033, added 2026-11-29 with add_to_position and merge_positions. APPENDED LAST,
    // plain ASCII, as 6028.
    #[msg("Fewer than 7 days are left on this lock: extend it first, then add")]
    NotEnoughLockLeft,
    #[msg("A lock cannot be combined with itself")]
    SamePosition,
}
