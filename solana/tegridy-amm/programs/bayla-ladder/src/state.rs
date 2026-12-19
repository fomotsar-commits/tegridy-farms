use anchor_lang::prelude::*;

/// PDA seed prefixes. Changing any of these is an account-layout break.
pub const POOL_SEED: &[u8] = b"pool";
pub const POSITION_SEED: &[u8] = b"position";
pub const USER_SEED: &[u8] = b"user";
/// TWO vaults, ALWAYS — even though stake mint == reward mint. Separate vaults are
/// what make "a reward can never be paid out of principal" a property of the account
/// layout rather than of the arithmetic: no reward instruction is ever handed the
/// stake vault (invariant I-12).
pub const STAKE_VAULT_SEED: &[u8] = b"svault";
pub const REWARD_VAULT_SEED: &[u8] = b"rvault";

/// One pool per (mint, nonce). PDA at [`POOL_SEED`, mint, nonce].
///
/// Every cumulative quantity is u128 — see `math.rs` for the Streamflow lesson.
/// `total_principal` is a TRACKED SCALAR and authoritative: it is never derived from
/// the vault balance, because any stranger can transfer into the vault, so only
/// `vault >= total_principal` is a safe statement (invariant I-1).
#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub bump: u8,
    pub nonce: u8,
    pub mint: Pubkey,
    /// Pinned at init to whatever program actually owns the mint. Every transfer is
    /// checked against it.
    pub token_program: Pubkey,
    pub decimals: u8,

    /// Admin. Two-step transfer (`propose_authority` / `accept_authority`).
    pub authority: Pubkey,
    pub pending_authority: Pubkey,

    pub stake_vault: Pubkey,
    pub reward_vault: Pubkey,

    /// Smallest stake this pool admits, in raw base units, measured on what ARRIVED.
    /// `>= math::HARD_MIN_STAKE_RAW`; it derives the I-11 divisor floor.
    pub min_stake: u64,

    /// Invariant I-13. Raise-only, on a 48 h timelock. The one lever that genuinely
    /// buys back safety for a program with no deployment record: ship it low and
    /// ratchet as the program ages.
    pub deposit_cap: u64,
    pub pending_cap: u64,
    pub pending_cap_ts: i64,

    /// AUDIT M-4. The pool-wide cap alone let ONE wallet occupy a whole low-cap pool
    /// and refuse every other depositor indefinitely — `MAX_POSITIONS` bounds client
    /// enumeration, not capital, and a single position may be the entire cap. There is
    /// no forced maturity, decay or kick, so the position simply sits there.
    ///
    /// Deliberately NOT a sentinel: there is no "0 means unlimited". A pool that wants
    /// no per-wallet limit sets this equal to `deposit_cap`, which is explicit and
    /// cannot be reached by forgetting to configure it. Carved from `_reserved`, so
    /// `8 + Pool::INIT_SPACE` stays 508.
    ///
    /// Raise-only via `raise_wallet_cap` (added 2026-10-27), never above `deposit_cap`.
    pub max_wallet_principal: u64,

    /// REAL principal, exactly as Synthetix means `_totalSupply`. Authoritative.
    pub total_principal: u64,
    /// Sum of every open position's weight. The accumulator's divisor.
    pub total_weighted: u128,

    /// Synthetix state, unchanged in meaning.
    pub reward_rate: u128,
    pub period_finish: i64,
    pub last_update_time: i64,
    pub reward_per_weight_stored: u128,

    /// AUDIT C2 (LighthouseLadder.sol): total the accumulator has ever emitted, and
    /// the part already transferred out. Their difference is the outstanding
    /// liability, reserved before any new period may be funded (I-3).
    pub rewards_emitted: u128,
    pub rewards_paid: u128,

    /// TELEMETRY, not an enforced bound (audit L-3 — both are write-only on-chain,
    /// and the docstrings that claimed otherwise were wrong). The enforced solvency
    /// check is in `notify_reward`: outstanding liability must be physically present
    /// in the reward vault.
    ///
    /// `reward_funded_cumulative` counts only tokens moved IN by `notify_reward`, so
    /// a stranger's direct transfer is usable budget but is not counted here.
    /// `penalty_collected_cumulative` counts retained early-exit penalties and swept
    /// emergency-hatch penalties. Since H-1, both categories are genuinely
    /// schedulable via `notify_reward`'s `from_budget`, so the split between them is
    /// now meaningful rather than decorative: it is how an operator answers "how much
    /// of what this pool paid came from leavers rather than from me".
    pub reward_funded_cumulative: u128,
    pub penalty_collected_cumulative: u128,

    /// A penalty charged by `emergency_withdraw`, which declares NO reward vault
    /// (I-12), is left in the stake vault and tracked here until the permissionless
    /// `sweep_orphaned_penalty` moves it to the reward vault. It is never principal:
    /// `total_principal` already excludes it.
    pub orphaned_penalty: u64,

    /// ONE-WAY, set by `declare_degraded`. Then `stake`, `extend_lock` and fresh reward
    /// tokens are refused, and both early doors are free for a position whose weight was
    /// set at or before `degraded_notice_start`; weight set later pays the normal penalty.
    /// It only frees stakers, but a key-holder with an older locked position escapes its
    /// penalty by firing it.
    pub degraded: bool,

    /// Truncation remainders (audit M-2 / L-4). Carved OUT of `_reserved` rather than
    /// appended, so `8 + Pool::INIT_SPACE` stays at its pinned 508 and no already-
    /// deployed pool would need migrating. `rpw_residue` carries
    /// `num % total_weighted` from the accumulator step; `emitted_residue` carries
    /// `num % PRECISION` from the pool-side bank. Both are dropped, never banked,
    /// across an I-11-burned or empty-pool interval.
    pub rpw_residue: u128,
    pub emitted_residue: u128,

    /// The `notice_start` passed to `declare_degraded` (unix seconds); 0 until then.
    /// Carved from `_reserved`, so `8 + Pool::INIT_SPACE` stays 508.
    pub degraded_notice_start: i64,

    pub _reserved: [u8; 80],
}

/// One position. PDA at [`POSITION_SEED`, pool, owner, nonce_le]. Every stake is its
/// OWN position — there is no top-up, so there is no boost blending and no way to buy
/// a high multiplier for a short commitment.
///
/// A closed position is DELETED (`close = owner`), never zeroed and left behind.
/// All three criticals in the EVM design review began with a record that outlived
/// its close (invariant I-7).
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub bump: u8,
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    /// Principal, in raw base units — what ARRIVED.
    pub amount: u64,
    /// `amount x boost / BPS`, frozen at stake time. `extend_lock` (added 2026-10-29) is
    /// the one later writer: it re-prices from its own `now` and never lowers it.
    pub weight: u128,
    /// Only ever moved LATER, and only by `extend_lock` while the lock still runs.
    pub lock_end: i64,
    /// Synthetix `userRewardPerTokenPaid`.
    pub reward_per_weight_paid: u128,
    /// Synthetix `rewards[]` — accrued and not yet paid. Deferred, never forfeited,
    /// when the vault is short (I-2).
    pub rewards_owed: u128,

    /// When the weight was last set (unix seconds), by `stake` or `extend_lock`. 0 means
    /// no stamp: a position opened before this field existed, which counts as set before
    /// any degraded notice. Carved from `_reserved`, so the size stays 205.
    pub weight_set_at: i64,

    /// Upgrade padding (audit L-8). Growing this struct would fail every live position
    /// (Borsh 3003), so a new field is carved out of these bytes, which are zero on every
    /// existing account. Reordering or widening a field breaks every account too.
    pub _reserved: [u8; 56],
}

/// Per-(pool, wallet) bookkeeping. PDA at [`USER_SEED`, pool, owner].
///
/// The nonce is PROGRAM-ASSIGNED and monotone, so a client can never collide with
/// itself, and no `Vec<Pubkey>` of position ids lives on-chain — the client
/// enumerates with `getProgramAccounts` + memcmp on `owner`, exactly as
/// `bungalowStaking.ts` already does against Streamflow.
#[account]
#[derive(InitSpace)]
pub struct UserStats {
    pub bump: u8,
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub next_nonce: u32,
    pub open_positions: u8,
    /// Rewards a position was owed when it closed through a path that could not (or
    /// did not fully) pay them — the emergency hatch, which has no reward vault, or an
    /// exit against a short vault. AUDIT C3 in the Solidity keeps these in a per-
    /// account `rewards[]` that survives the position; this is that ledger. Paid by
    /// `claim_carried` under the same I-2 rule: what the vault holds now, the rest
    /// deferred. Deferred, never forfeited.
    pub rewards_carried: u128,

    /// This wallet's live principal in this pool, against `Pool::max_wallet_principal`
    /// (audit M-4). MUST be decremented on every close — `debit_closed` does it — or a
    /// wallet self-locks out of the pool after its first exit, which would turn a
    /// fairness guard into a denial of service against honest users.
    pub principal: u64,

    /// See `Position::_reserved` — same reasoning, smaller struct (audit L-8).
    pub _reserved: [u8; 24],
}

#[event]
pub struct Staked {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    pub amount: u64,
    pub lock_secs: i64,
    pub weight: u128,
}

#[event]
pub struct Withdrawn {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    /// What the staker RECEIVED.
    pub amount: u64,
    /// What the pool kept. Zero on a matured withdrawal.
    pub penalty: u64,
    /// true = the reward-vault-free hatch; false = a normal exit.
    pub emergency: bool,
}

#[event]
pub struct LockExtended {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    /// The new lock, counted from this instruction's clock.
    pub lock_secs: i64,
    pub lock_end: i64,
    pub previous_weight: u128,
    pub weight: u128,
}

#[event]
pub struct AmountAdded {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    /// What ARRIVED in the stake vault (I-10), not what was asked for.
    pub amount: u64,
    /// The position's principal after the top-up.
    pub total: u64,
    /// Unchanged by a top-up: the added tokens are priced on the time left to it.
    pub lock_end: i64,
    pub previous_weight: u128,
    pub weight: u128,
}

#[event]
pub struct PositionsMerged {
    pub pool: Pubkey,
    pub owner: Pubkey,
    /// The position that stays, holding both.
    pub nonce: u32,
    /// The position that was closed into it.
    pub merged_nonce: u32,
    /// The kept position's principal after the merge.
    pub amount: u64,
    /// The later of the two ends.
    pub lock_end: i64,
    /// The sum of the two weights. The pool's total does not move.
    pub weight: u128,
}

#[event]
pub struct RewardPaid {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u32,
    pub amount: u64,
    /// What is STILL owed after this payment — non-zero means the vault was short and
    /// the balance is deferred, not lost.
    pub deferred: u128,
}

#[event]
pub struct RewardAdded {
    pub pool: Pubkey,
    /// Fresh tokens transferred in by this call.
    pub amount: u64,
    /// Tokens already in the vault that this call scheduled (AUDIT H-1). An indexer
    /// must add the two to get what the window will actually pay.
    pub from_budget: u64,
    pub reward_rate: u128,
    pub period_finish: i64,
}

#[event]
pub struct Degraded {
    pub pool: Pubkey,
}

/// AUDIT L-11. The admin surface emitted nothing typed. Anchor injects
/// `msg!("Instruction: <Name>")` into every handler so nothing was silent, but the log
/// carries the NAME and not the VALUES — an indexer had to make a second
/// `getTransaction` hop to learn what changed. `sweep_orphaned_penalty` was also the
/// only token-moving instruction with no `emit!` at all. IDL-additive; no pinned size
/// moves, because events are not accounts.
#[event]
pub struct AuthorityProposed {
    pub pool: Pubkey,
    pub current: Pubkey,
    pub proposed: Pubkey,
}

#[event]
pub struct AuthorityAccepted {
    pub pool: Pubkey,
    pub previous: Pubkey,
    pub current: Pubkey,
}

#[event]
pub struct CapRaiseProposed {
    pub pool: Pubkey,
    pub current_cap: u64,
    pub proposed_cap: u64,
    /// When `execute_cap_raise` becomes callable.
    pub executable_at: i64,
}

#[event]
pub struct CapRaised {
    pub pool: Pubkey,
    pub previous_cap: u64,
    pub new_cap: u64,
}

#[event]
pub struct WalletCapRaised {
    pub pool: Pubkey,
    pub previous_cap: u64,
    pub new_cap: u64,
}

#[event]
pub struct CapRaiseCancelled {
    pub pool: Pubkey,
    pub abandoned_cap: u64,
}

#[event]
pub struct PenaltySwept {
    pub pool: Pubkey,
    /// Moved stake vault -> reward vault, and now schedulable via `notify_reward`'s
    /// `from_budget` (audit H-1). Before that fix this event would have described a
    /// no-op.
    pub amount: u64,
}

// `Default` cannot be derived: std implements it for `[u8; N]` only up to N = 32, and
// both structs carry larger upgrade padding (audit L-8). Test-only, so the padding
// never has to shrink to satisfy a convenience trait — the padding is the point.
#[cfg(test)]
impl Default for Pool {
    fn default() -> Self {
        // SAFETY: every field is a plain-old-data type with a valid all-zero
        // representation (integers, bools, Pubkeys and byte arrays). No enums, no
        // NonZero, no references.
        unsafe { core::mem::zeroed() }
    }
}

#[cfg(test)]
impl Default for Position {
    fn default() -> Self {
        // SAFETY: as above.
        unsafe { core::mem::zeroed() }
    }
}
