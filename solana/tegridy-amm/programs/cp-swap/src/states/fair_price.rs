//! memetics.finance, 2026-12-16: the fair price rule (arb bottt/FAIR-PRICE-PLAN.md, step 2).
//!
//! Each pool may name one outside pool, the deepest market for the same two coins, as its price
//! reference. A swap on a tier whose rule is on then reads that pool's reserves in the same
//! instruction, and two rules hold for everyone but the tier's keeper:
//!
//! 1. **Fair price.** A swap never gets a better price than the reference's own price at that
//!    moment, widened by the tier's band: what the pool pays out, per unit it takes in, is at
//!    most the reference's reserve of the output coin over its reserve of the input coin, times
//!    (1 + band). When our pool is stale the trader pays the outside price and the difference
//!    stays in the pool, for its LPs. A swap at a fair price is not touched at all.
//! 2. **The limit.** Within a window of a few slots, the swaps on a pool may move at most
//!    `factor × outside fee × reference depth` of token 1 through it. Faking the reference's
//!    price for one bundle costs about `outside fee × reference depth × the move`; trading our
//!    pool against the faked price gains at most `flow × the move`; so under the limit faking
//!    the price costs more than it can win. The depth is the reference's token-1 reserve, but
//!    never more than the ceiling the admin set for the pool: liquidity added to the reference
//!    in the same bundle (a flash deposit) makes faking cheaper for its owner, and must not
//!    raise the limit. The windows are the chain's own leader groups (each block producer gets
//!    4 slots in a row, starting at a slot divisible by 4) or runs of them: a window covers the
//!    slots `[n × window, (n + 1) × window)`, so one producer's group never falls in two windows
//!    and a fake it holds through its own slots buys one window's flow, not two.
//!
//! Swaps stay instant and callable from any program: the rule only prices and sizes a swap, from
//! on-chain accounts alone (our pool, its tier, the reference's pool and vaults, the clock), so
//! an aggregator can quote it exactly. With the tier's rule off, or no reference named for the
//! pool, a swap is upstream's to the unit and reads no extra account.
//!
//! Where the settings live, so no account grows and no IDL type changes:
//! - the tier (AmmConfig `padding`, which every tier holds as zeros): the rule's mode, the
//!   band, the limit's factor and the window's length. Set by update_config.rs params 10-13.
//! - the pool (PoolState `padding`, words 2 to 18; words 0 and 1 are trunk's price record of
//!   2026-11-24): the reference (venue, pool, the vault for each of our two coins), the outside
//!   fee, the depth ceiling, and the window's start slot and the flow counted in it. Set by
//!   lib.rs `set_price_reference`.
use crate::curve::{fees::FEE_RATE_DENOMINATOR_VALUE, SwapResult, TradeDirection};
use crate::error::ErrorCode;
use crate::states::{AmmConfig, PoolState};
use crate::utils::U256;
use anchor_lang::prelude::*;
use anchor_lang::Discriminator;

/// The tier's rule: off (upstream's swap), on for everyone but the tier's keeper, or on for
/// everyone, the keeper included.
pub const FAIR_PRICE_OFF: u64 = 0;
pub const FAIR_PRICE_ON_KEEPER_FREE: u64 = 1;
pub const FAIR_PRICE_ON_FOR_ALL: u64 = 2;

/// The widest band a tier may set: 1% better than the reference. A plain arbitrage pays the
/// outside pool's fee to sell what it bought here, so a band at or under that fee leaves it
/// nothing.
pub const MAX_FAIR_PRICE_BAND: u64 = 10_000;
/// The limit's factor is at most 1 (in millionths): above it, faking the reference pays.
pub const MAX_FAIR_PRICE_FACTOR: u64 = 1_000_000;
/// The slots each block producer gets in a row (Solana's NUM_CONSECUTIVE_LEADER_SLOTS): a
/// producer's group starts at a slot divisible by 4, as every epoch does. A window is a whole
/// number of groups.
pub const LEADER_GROUP_SLOTS: u64 = 4;
/// The longest window: 148 slots (37 groups), about a minute.
pub const MAX_FAIR_PRICE_WINDOW_SLOTS: u64 = 148;
/// The highest outside fee a reference may be given: 10%.
pub const MAX_OUTSIDE_FEE_RATE: u64 = 100_000;

/// The outside venues a reference can be on. Each has its own reader, because each keeps its
/// reserves its own way: none of them is just the two vault balances.
pub const VENUE_PUMPSWAP: u64 = 1;
pub const VENUE_RAYDIUM_AMM_V4: u64 = 2;
// 3 stays unused: Raydium CPMM was a venue in the first draft, taken out because its program id
// is one upstream hard-codes (solana/guards/key-guard.mjs; owner ruling 2026-10-13).

pub const PUMPSWAP_PROGRAM: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
pub const RAYDIUM_AMM_V4_PROGRAM: Pubkey = pubkey!("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");

/// PumpSwap's `Pool` account: sha256("account:Pool")[..8].
const PUMPSWAP_POOL_DISCRIMINATOR: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];
const RAYDIUM_AMM_V4_LEN: usize = 752;

// AmmConfig `padding` words.
const TIER_MODE: usize = 0;
const TIER_BAND: usize = 1;
const TIER_FACTOR: usize = 2;
const TIER_WINDOW_SLOTS: usize = 3;

// PoolState `padding` words. 0 and 1 are trunk's price record (2026-11-24): never used here.
const POOL_VENUE: usize = 2;
const POOL_REFERENCE_POOL: usize = 3; // 4 words
const POOL_REFERENCE_VAULT_0: usize = 7; // 4 words
const POOL_REFERENCE_VAULT_1: usize = 11; // 4 words
const POOL_OUTSIDE_FEE: usize = 15;
const POOL_DEPTH_CEILING: usize = 16;
const POOL_WINDOW_START: usize = 17;
const POOL_WINDOW_FLOW: usize = 18;
/// The last padding word the rule uses; 19 to 27 stay free.
pub const POOL_LAST_WORD: usize = POOL_WINDOW_FLOW;

/// A key as the pool keeps it: four little-endian words of its padding. The rule only ever asks
/// whether an account, or a venue pool's field, is this key; it never makes a key out of bytes
/// (solana/guards/key-guard.mjs refuses any code that does).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct KeyWords(pub [u64; 4]);

impl KeyWords {
    pub fn of(key: &Pubkey) -> Self {
        let bytes = key.to_bytes();
        let mut words = [0u64; 4];
        for (i, w) in words.iter_mut().enumerate() {
            *w = u64::from_le_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap());
        }
        KeyWords(words)
    }

    /// Whether `key` is this key.
    pub fn is(&self, key: &Pubkey) -> bool {
        *self == Self::of(key)
    }

    /// Whether the 32 bytes of `data` at `at` are this key.
    fn is_at(&self, data: &[u8], at: usize) -> bool {
        (0..4).all(|i| word(data, at + i * 8) == self.0[i])
    }
}

/// A pool's price reference: the outside pool, the vault holding each of our two coins there,
/// the outside pool's fee (millionths, at most its real fee) and the ceiling on the depth the
/// limit counts (token 1's base units, at most the reference's lasting token-1 reserve).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct PriceReference {
    pub venue: u64,
    pub pool: KeyWords,
    pub vault_0: KeyWords,
    pub vault_1: KeyWords,
    pub outside_fee_rate: u64,
    pub depth_ceiling: u64,
}

fn words4(padding: &[u64], at: usize) -> KeyWords {
    KeyWords(padding[at..at + 4].try_into().unwrap())
}

impl PoolState {
    /// The pool's price reference, or None when it names none (every pool until the admin sets one).
    pub fn price_reference(&self) -> Option<PriceReference> {
        let padding = self.padding;
        if padding[POOL_VENUE] == 0 {
            return None;
        }
        Some(PriceReference {
            venue: padding[POOL_VENUE],
            pool: words4(&padding, POOL_REFERENCE_POOL),
            vault_0: words4(&padding, POOL_REFERENCE_VAULT_0),
            vault_1: words4(&padding, POOL_REFERENCE_VAULT_1),
            outside_fee_rate: padding[POOL_OUTSIDE_FEE],
            depth_ceiling: padding[POOL_DEPTH_CEILING],
        })
    }

    /// Names `reference` (None clears it) and starts the window afresh. Words 0, 1 and 19 to 27
    /// are left as they are.
    pub fn set_price_reference(&mut self, reference: Option<&PriceReference>) {
        let mut padding = self.padding;
        let r = reference.copied().unwrap_or_default();
        padding[POOL_VENUE] = r.venue;
        padding[POOL_REFERENCE_POOL..POOL_REFERENCE_POOL + 4].copy_from_slice(&r.pool.0);
        padding[POOL_REFERENCE_VAULT_0..POOL_REFERENCE_VAULT_0 + 4].copy_from_slice(&r.vault_0.0);
        padding[POOL_REFERENCE_VAULT_1..POOL_REFERENCE_VAULT_1 + 4].copy_from_slice(&r.vault_1.0);
        padding[POOL_OUTSIDE_FEE] = r.outside_fee_rate;
        padding[POOL_DEPTH_CEILING] = r.depth_ceiling;
        padding[POOL_WINDOW_START] = 0;
        padding[POOL_WINDOW_FLOW] = 0;
        self.padding = padding;
    }

    /// The window's first slot and the token-1 flow counted in it so far.
    pub fn fair_price_window(&self) -> (u64, u64) {
        let padding = self.padding;
        (padding[POOL_WINDOW_START], padding[POOL_WINDOW_FLOW])
    }

    fn set_fair_price_window(&mut self, start: u64, flow: u64) {
        let mut padding = self.padding;
        padding[POOL_WINDOW_START] = start;
        padding[POOL_WINDOW_FLOW] = flow;
        self.padding = padding;
    }
}

impl AmmConfig {
    pub fn fair_price_mode(&self) -> u64 {
        self.padding[TIER_MODE]
    }
    pub fn fair_price_band(&self) -> u64 {
        self.padding[TIER_BAND]
    }
    pub fn fair_price_factor(&self) -> u64 {
        self.padding[TIER_FACTOR]
    }
    pub fn fair_price_window_slots(&self) -> u64 {
        self.padding[TIER_WINDOW_SLOTS]
    }
}

/// The settings update_config.rs params 10 to 13 write. Each refuses a value the rule cannot
/// run on: the rule turns on only once its factor and window are set, and neither can then be
/// set to 0 (a limit of 0 would close every swap).
pub fn set_fair_price_setting(config: &mut AmmConfig, param: u8, value: u64) -> Result<()> {
    match param {
        10 => {
            require!(value <= FAIR_PRICE_ON_FOR_ALL, ErrorCode::InvalidInput);
            if value != FAIR_PRICE_OFF {
                require!(
                    config.fair_price_factor() > 0 && config.fair_price_window_slots() > 0,
                    ErrorCode::InvalidInput
                );
            }
            config.padding[TIER_MODE] = value;
        }
        11 => {
            require!(value <= MAX_FAIR_PRICE_BAND, ErrorCode::InvalidInput);
            config.padding[TIER_BAND] = value;
        }
        12 => {
            require!(value > 0 && value <= MAX_FAIR_PRICE_FACTOR, ErrorCode::InvalidInput);
            config.padding[TIER_FACTOR] = value;
        }
        13 => {
            require!(
                value > 0 && value <= MAX_FAIR_PRICE_WINDOW_SLOTS && value % LEADER_GROUP_SLOTS == 0,
                ErrorCode::InvalidInput
            );
            config.padding[TIER_WINDOW_SLOTS] = value;
        }
        _ => return err!(ErrorCode::InvalidInput),
    }
    Ok(())
}

/// The most a swap may pay out for `amount_in` (both as the pool counts them: after the input
/// coin's own transfer fee, before the output coin's) when the reference holds `reserve_in`
/// of the input coin and `reserve_out` of the output coin:
/// floor(amount_in × reserve_out × (1 + band) / reserve_in). u64::MAX when that does not fit.
pub fn fair_max_out(amount_in: u64, reserve_in: u64, reserve_out: u64, band: u64) -> u64 {
    // In u128 when the product fits (every real swap: 2^64 × 2^64 does not, 2^40 × 2^50 × 2^20
    // does), else in U256: the same floor either way, at a fraction of the compute.
    let product = amount_in as u128 * reserve_out as u128;
    if let Some(numerator) = product.checked_mul((FEE_RATE_DENOMINATOR_VALUE + band) as u128) {
        let out = numerator / (reserve_in as u128 * FEE_RATE_DENOMINATOR_VALUE as u128);
        return u64::try_from(out).unwrap_or(u64::MAX);
    }
    let numerator = U256::from(amount_in)
        * U256::from(reserve_out)
        * U256::from(FEE_RATE_DENOMINATOR_VALUE + band);
    let denominator = U256::from(reserve_in) * U256::from(FEE_RATE_DENOMINATOR_VALUE);
    let out = numerator / denominator;
    if out > U256::from(u64::MAX) {
        u64::MAX
    } else {
        out.as_u64()
    }
}

/// The least a swap paying out `amount_out` must take in, the mirror of `fair_max_out`:
/// ceil(amount_out × reserve_in / (reserve_out × (1 + band))). None when it does not fit a u64.
pub fn fair_min_in(amount_out: u64, reserve_in: u64, reserve_out: u64, band: u64) -> Option<u64> {
    // In u128 when the product fits, as fair_max_out.
    let product = amount_out as u128 * reserve_in as u128;
    if let Some(numerator) = product.checked_mul(FEE_RATE_DENOMINATOR_VALUE as u128) {
        let denominator = reserve_out as u128 * (FEE_RATE_DENOMINATOR_VALUE + band) as u128;
        return u64::try_from(numerator.div_ceil(denominator)).ok();
    }
    let numerator = U256::from(amount_out)
        * U256::from(reserve_in)
        * U256::from(FEE_RATE_DENOMINATOR_VALUE);
    let denominator = U256::from(reserve_out) * U256::from(FEE_RATE_DENOMINATOR_VALUE + band);
    let mut least = numerator / denominator;
    if least * denominator != numerator {
        least = least + U256::from(1u8);
    }
    if least > U256::from(u64::MAX) {
        None
    } else {
        Some(least.as_u64())
    }
}

/// Whether paying out `amount_out` for `amount_in` keeps to the fair price: amount_out ≤
/// fair_max_out(..). By multiplication alone when it fits a u128 (on SBF a u128 division costs a
/// swap about a thousand compute units), else by fair_max_out itself. A swap at a fair price
/// then divides nothing.
pub fn is_fair_out(amount_out: u128, amount_in: u64, reserve_in: u64, reserve_out: u64, band: u64) -> bool {
    let paid = amount_out
        .checked_mul(reserve_in as u128)
        .and_then(|x| x.checked_mul(FEE_RATE_DENOMINATOR_VALUE as u128));
    let allowed = (amount_in as u128 * reserve_out as u128).checked_mul((FEE_RATE_DENOMINATOR_VALUE + band) as u128);
    match (paid, allowed) {
        (Some(paid), Some(allowed)) => paid <= allowed,
        _ => amount_out <= fair_max_out(amount_in, reserve_in, reserve_out, band) as u128,
    }
}

/// Whether taking in `amount_in` for `amount_out` keeps to the fair price: amount_in ≥
/// fair_min_in(..), the same way.
pub fn is_fair_in(amount_in: u128, amount_out: u64, reserve_in: u64, reserve_out: u64, band: u64) -> bool {
    let taken = amount_in
        .checked_mul(reserve_out as u128)
        .and_then(|x| x.checked_mul((FEE_RATE_DENOMINATOR_VALUE + band) as u128));
    let asked = (amount_out as u128 * reserve_in as u128).checked_mul(FEE_RATE_DENOMINATOR_VALUE as u128);
    match (taken, asked) {
        (Some(taken), Some(asked)) => taken >= asked,
        _ => fair_min_in(amount_out, reserve_in, reserve_out, band).is_some_and(|least| amount_in >= least as u128),
    }
}

/// The token-1 flow a window allows: factor × outside fee × min(reserve, ceiling), the factor
/// and the fee in millionths. The swap itself checks it with `within_limit`.
pub fn window_limit(reference_reserve_1: u64, depth_ceiling: u64, outside_fee_rate: u64, factor: u64) -> u64 {
    let depth = reference_reserve_1.min(depth_ceiling) as u128;
    let limit = depth * outside_fee_rate as u128 * factor as u128
        / (FEE_RATE_DENOMINATOR_VALUE as u128 * FEE_RATE_DENOMINATOR_VALUE as u128);
    limit as u64 // depth ≤ u64::MAX and both rates ≤ 1, so it fits
}

/// Whether a window's `flow` of token 1 is within its limit: flow ≤ window_limit(..), by
/// multiplication alone (depth × fee × factor < 2^64 × 2^17 × 2^20).
pub fn within_limit(flow: u128, reference_reserve_1: u64, depth_ceiling: u64, outside_fee_rate: u64, factor: u64) -> bool {
    let depth = reference_reserve_1.min(depth_ceiling) as u128;
    let allowed = depth.saturating_mul(outside_fee_rate as u128).saturating_mul(factor as u128);
    flow.saturating_mul(FEE_RATE_DENOMINATOR_VALUE as u128 * FEE_RATE_DENOMINATOR_VALUE as u128) <= allowed
}

/// The window after a swap moving `flow` of token 1 at `slot`, as (its first slot, the flow
/// counted in it). Windows are `window_slots` long and start at a slot divisible by it (a whole
/// number of leader groups), so every window edge is a group edge. A swap after the counted
/// window ended opens the window its slot is in.
pub fn next_window(start: u64, used: u64, slot: u64, window_slots: u64, flow: u64) -> (u64, u128) {
    let (start, used) = if slot >= start.saturating_add(window_slots) || slot < start {
        (slot - slot.checked_rem(window_slots).unwrap_or(0), 0)
    } else {
        (start, used)
    };
    (start, used as u128 + flow as u128)
}

fn token_amount(account: &AccountInfo, mint: &Pubkey) -> Result<u64> {
    require!(
        *account.owner == anchor_spl::token::ID || *account.owner == anchor_spl::token_2022::ID,
        ErrorCode::FairPriceReferenceUnreadable
    );
    let data = account.try_borrow_data()?;
    // A token account: mint 0..32, owner 32..64, amount 64..72 (Token-2022's base layout too).
    require!(data.len() >= 165, ErrorCode::FairPriceReferenceUnreadable);
    require!(data[0..32] == mint.to_bytes(), ErrorCode::FairPriceReferenceUnreadable);
    Ok(u64::from_le_bytes(data[64..72].try_into().unwrap()))
}

fn word(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

/// The reference's reserves of our token 0 and token 1, from `accounts` = [the reference pool,
/// its vault of our token 0, its vault of our token 1] (a swap's first three remaining accounts).
/// Each must be the account the pool names, each vault must hold our coin, and the pool must be
/// one of its venue's own (owner program and layout), naming those two vaults as its own. What
/// each venue counts as its reserves:
/// - PumpSwap: the base vault; the quote vault plus the pool's signed quote adjustment (an i128
///   at byte 245 on newer pools: BAYLA's pool reads 7% off its price without it).
/// - Raydium AMM v4: each vault less the profit the pool still owes on it (need_take_pnl, bytes
///   192 and 200), as its swap counts it for a pool without an order book.
pub fn read_reference_reserves(
    reference: &PriceReference,
    accounts: &[AccountInfo],
    token_0_mint: &Pubkey,
    token_1_mint: &Pubkey,
) -> Result<(u64, u64)> {
    require!(
        accounts.len() >= 3
            && reference.pool.is(accounts[0].key)
            && reference.vault_0.is(accounts[1].key)
            && reference.vault_1.is(accounts[2].key),
        ErrorCode::FairPriceReferenceMissing
    );
    let (pool, vault_0, vault_1) = (&accounts[0], &accounts[1], &accounts[2]);
    let amount_0 = token_amount(vault_0, token_0_mint)?;
    let amount_1 = token_amount(vault_1, token_1_mint)?;
    let data = pool.try_borrow_data()?;
    let unreadable = || error!(ErrorCode::FairPriceReferenceUnreadable);
    // Whether the venue pool's own (first, second) vaults, the keys at those bytes of its
    // account, are our (vault_0, vault_1) in that order, the other order, or not ours at all.
    let order = |first: usize, second: usize| -> Result<bool> {
        let (v0, v1) = (&reference.vault_0, &reference.vault_1);
        if v0.is_at(&data, first) && v1.is_at(&data, second) {
            Ok(true)
        } else if v1.is_at(&data, first) && v0.is_at(&data, second) {
            Ok(false)
        } else {
            Err(unreadable())
        }
    };
    let (reserve_0, reserve_1) = match reference.venue {
        VENUE_PUMPSWAP => {
            require!(
                *pool.owner == PUMPSWAP_PROGRAM && data.len() >= 211 && data[..8] == PUMPSWAP_POOL_DISCRIMINATOR,
                ErrorCode::FairPriceReferenceUnreadable
            );
            // Pool: base vault 139, quote vault 171; quote adjustment i128 at 245 when present.
            let adjustment: i128 = if data.len() >= 261 {
                i128::from_le_bytes(data[245..261].try_into().unwrap())
            } else {
                0
            };
            let quote = |amount: u64| -> Result<u64> {
                let q = (amount as i128).checked_add(adjustment).ok_or_else(unreadable)?;
                u64::try_from(q).map_err(|_| unreadable())
            };
            if order(139, 171)? {
                (amount_0, quote(amount_1)?)
            } else {
                (quote(amount_0)?, amount_1)
            }
        }
        VENUE_RAYDIUM_AMM_V4 => {
            require!(
                *pool.owner == RAYDIUM_AMM_V4_PROGRAM && data.len() == RAYDIUM_AMM_V4_LEN,
                ErrorCode::FairPriceReferenceUnreadable
            );
            // AmmInfo: need_take_pnl coin 192, pc 200; coin vault 336, pc vault 368.
            let (pnl_coin, pnl_pc) = (word(&data, 192), word(&data, 200));
            let (owed_0, owed_1) = if order(336, 368)? {
                (pnl_coin, pnl_pc)
            } else {
                (pnl_pc, pnl_coin)
            };
            (
                amount_0.checked_sub(owed_0).ok_or_else(unreadable)?,
                amount_1.checked_sub(owed_1).ok_or_else(unreadable)?,
            )
        }
        _ => return Err(unreadable()),
    };
    require!(reserve_0 > 0 && reserve_1 > 0, ErrorCode::FairPriceReferenceUnreadable);
    Ok((reserve_0, reserve_1))
}

/// Logged when the fair price rule kept part of a swap in the pool: `kept` of the output coin
/// (a swap of an exact input) or of the input coin (a swap for an exact output), at the
/// reference's reserves of the input and output coins it was priced at.
#[event]
pub struct FairPriceKept {
    pub pool_id: Pubkey,
    pub base_input: bool,
    pub kept: u64,
    pub reference_reserve_in: u64,
    pub reference_reserve_out: u64,
}

/// Logged when the admin names or clears a pool's reference (lib.rs `set_price_reference`).
#[event]
pub struct PriceReferenceSet {
    pub pool_id: Pubkey,
    /// 0 when the reference was cleared
    pub venue: u64,
    pub reference_pool: Pubkey,
    pub reference_vault_0: Pubkey,
    pub reference_vault_1: Pubkey,
    pub outside_fee_rate: u64,
    pub depth_ceiling: u64,
}

/// Logged when the admin changes a tier's fair price setting (update_config.rs params 10-13).
#[event]
pub struct FairPriceSettingChanged {
    pub amm_config: Pubkey,
    pub param: u8,
    pub value: u64,
}

/// The rule as it applies to one swap.
pub struct FairPrice {
    pub band: u64,
    pub factor: u64,
    pub window_slots: u64,
    pub reference: PriceReference,
}

/// The rule for a swap `payer` signs on `pool`, or None when it does not apply: the tier's rule
/// is off, the pool names no reference, or the payer is the tier's keeper and the tier leaves
/// its keeper free.
pub fn fair_price_for(config: &AmmConfig, pool: &PoolState, payer: &Pubkey) -> Option<FairPrice> {
    match config.fair_price_mode() {
        FAIR_PRICE_OFF => return None,
        FAIR_PRICE_ON_KEEPER_FREE if config.is_keeper(payer) => return None,
        _ => {}
    }
    Some(FairPrice {
        band: config.fair_price_band(),
        factor: config.fair_price_factor(),
        window_slots: config.fair_price_window_slots(),
        reference: pool.price_reference()?,
    })
}

impl FairPrice {
    /// (reference reserve of the input coin, of the output coin, of token 1)
    fn reserves(&self, accounts: &[AccountInfo], pool: &PoolState, direction: TradeDirection) -> Result<(u64, u64, u64)> {
        let (token_0_mint, token_1_mint) = (pool.token_0_mint, pool.token_1_mint);
        let (r0, r1) = read_reference_reserves(&self.reference, accounts, &token_0_mint, &token_1_mint)?;
        Ok(match direction {
            TradeDirection::ZeroForOne => (r0, r1, r1),
            TradeDirection::OneForZero => (r1, r0, r1),
        })
    }

    /// Rule 2: counts the swap's token-1 flow into the pool's window, or refuses it.
    fn count_flow(&self, pool: &mut PoolState, flow: u128, reference_reserve_1: u64) -> Result<()> {
        let flow = u64::try_from(flow).map_err(|_| error!(ErrorCode::FairPriceLimit))?;
        let (start, used) = pool.fair_price_window();
        let slot = Clock::get()?.slot;
        let (start, used) = next_window(start, used, slot, self.window_slots, flow);
        require!(
            within_limit(
                used,
                reference_reserve_1,
                self.reference.depth_ceiling,
                self.reference.outside_fee_rate,
                self.factor,
            ),
            ErrorCode::FairPriceLimit
        );
        // Within the limit, so under u64::MAX / 10.
        pool.set_fair_price_window(start, used as u64);
        Ok(())
    }

    /// Both rules on a swap of an exact input. `result` is the curve's; on return it pays out
    /// no more than the fair price allows, and whatever it no longer pays out stays in the
    /// pool's reserves.
    pub fn apply_to_base_input(
        &self,
        pool_id: Pubkey,
        pool: &mut PoolState,
        accounts: &[AccountInfo],
        direction: TradeDirection,
        result: &mut SwapResult,
    ) -> Result<()> {
        let (reserve_in, reserve_out, reserve_1) = self.reserves(accounts, pool, direction)?;
        let amount_in = u64::try_from(result.input_amount).map_err(|_| error!(ErrorCode::MathOverflow))?;
        if !is_fair_out(result.output_amount, amount_in, reserve_in, reserve_out, self.band) {
            let most = u128::from(fair_max_out(amount_in, reserve_in, reserve_out, self.band));
            let kept = result.output_amount - most;
            result.output_amount = most;
            result.new_output_vault_amount = result
                .new_output_vault_amount
                .checked_add(kept)
                .ok_or(ErrorCode::MathOverflow)?;
            emit!(FairPriceKept {
                pool_id,
                base_input: true,
                kept: u64::try_from(kept).map_err(|_| error!(ErrorCode::MathOverflow))?,
                reference_reserve_in: reserve_in,
                reference_reserve_out: reserve_out,
            });
        }
        let flow = match direction {
            TradeDirection::ZeroForOne => result.output_amount,
            TradeDirection::OneForZero => result.input_amount,
        };
        self.count_flow(pool, flow, reserve_1)
    }

    /// Both rules on a swap for an exact output. On return `result` takes in at least what the
    /// fair price asks, and whatever it takes in over the curve's price stays in the reserves.
    pub fn apply_to_base_output(
        &self,
        pool_id: Pubkey,
        pool: &mut PoolState,
        accounts: &[AccountInfo],
        direction: TradeDirection,
        result: &mut SwapResult,
    ) -> Result<()> {
        let (reserve_in, reserve_out, reserve_1) = self.reserves(accounts, pool, direction)?;
        let amount_out = u64::try_from(result.output_amount).map_err(|_| error!(ErrorCode::MathOverflow))?;
        if !is_fair_in(result.input_amount, amount_out, reserve_in, reserve_out, self.band) {
            let least = u128::from(
                fair_min_in(amount_out, reserve_in, reserve_out, self.band).ok_or(ErrorCode::MathOverflow)?,
            );
            let kept = least - result.input_amount;
            result.input_amount = least;
            result.new_input_vault_amount = result
                .new_input_vault_amount
                .checked_add(kept)
                .ok_or(ErrorCode::MathOverflow)?;
            emit!(FairPriceKept {
                pool_id,
                base_input: false,
                kept: u64::try_from(kept).map_err(|_| error!(ErrorCode::MathOverflow))?,
                reference_reserve_in: reserve_in,
                reference_reserve_out: reserve_out,
            });
        }
        let flow = match direction {
            TradeDirection::ZeroForOne => result.output_amount,
            TradeDirection::OneForZero => result.input_amount,
        };
        self.count_flow(pool, flow, reserve_1)
    }
}

#[cfg(test)]
mod fair_price_test {
    use super::*;

    const M: u64 = FEE_RATE_DENOMINATOR_VALUE;
    const FACTOR_HALF: u64 = 500_000;

    #[test]
    fn the_most_out_is_the_reference_price_rounded_down() {
        // 1 SOL in, reference 300 SOL : 60,000,000 coin (200,000 coin a SOL): at most 200,000.
        assert_eq!(fair_max_out(1_000_000_000, 300_000_000_000, 60_000_000_000_000, 0), 200_000_000_000);
        // Rounded down, never up.
        assert_eq!(fair_max_out(10, 3, 1, 0), 3);
        assert_eq!(fair_max_out(1, 3, 1, 0), 0);
        // A band of 0.3% lets 0.3% more out.
        assert_eq!(fair_max_out(1_000_000_000, 300_000_000_000, 60_000_000_000_000, 3_000), 200_600_000_000);
    }

    #[test]
    fn the_least_in_is_the_reference_price_rounded_up() {
        assert_eq!(fair_min_in(200_000_000_000, 300_000_000_000, 60_000_000_000_000, 0), Some(1_000_000_000));
        assert_eq!(fair_min_in(1, 3, 10, 0), Some(1)); // 0.3 rounds up to 1
        assert_eq!(fair_min_in(10, 3, 1, 0), Some(30));
        assert_eq!(fair_min_in(u64::MAX, u64::MAX, 1, 0), None);
    }

    // The two directions agree: what the least input buys is at least the output asked, and
    // one unit less buys less.
    #[test]
    fn the_least_in_and_the_most_out_are_each_others_bound() {
        let cases = [(17u64, 3u64, 11u64, 0u64), (999_999, 123_456_789, 987_654, 2_500), (1, 1, 1, 10_000)];
        for (out, r_in, r_out, band) in cases {
            let least = fair_min_in(out, r_in, r_out, band).unwrap();
            assert!(fair_max_out(least, r_in, r_out, band) >= out, "{out} {r_in} {r_out} {band}");
            assert!(least == 0 || fair_max_out(least - 1, r_in, r_out, band) < out);
        }
    }

    // The u128 fast path and U256 give the same answer, on both sides of where u128 runs out.
    #[test]
    fn the_fast_path_and_u256_agree() {
        let wide_max_out = |a: u64, r_in: u64, r_out: u64, band: u64| {
            let n = U256::from(a) * U256::from(r_out) * U256::from(M + band);
            let q = n / (U256::from(r_in) * U256::from(M));
            if q > U256::from(u64::MAX) { u64::MAX } else { q.as_u64() }
        };
        let wide_min_in = |a: u64, r_in: u64, r_out: u64, band: u64| {
            let n = U256::from(a) * U256::from(r_in) * U256::from(M);
            let d = U256::from(r_out) * U256::from(M + band);
            let mut q = n / d;
            if q * d != n {
                q = q + U256::from(1u8);
            }
            if q > U256::from(u64::MAX) { None } else { Some(q.as_u64()) }
        };
        let values = [1u64, 3, 999_999_937, 300_441_127_139, 68_275_798_562_547, 1 << 53, (1 << 54) - 1, u64::MAX / 3, u64::MAX];
        for a in values {
            for r_in in values {
                for r_out in values {
                    for band in [0, 2_500, MAX_FAIR_PRICE_BAND] {
                        assert_eq!(fair_max_out(a, r_in, r_out, band), wide_max_out(a, r_in, r_out, band), "{a} {r_in} {r_out} {band}");
                        assert_eq!(fair_min_in(a, r_in, r_out, band), wide_min_in(a, r_in, r_out, band), "{a} {r_in} {r_out} {band}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_most_out_never_overflows() {
        assert_eq!(fair_max_out(u64::MAX, 1, u64::MAX, MAX_FAIR_PRICE_BAND), u64::MAX);
        assert_eq!(fair_max_out(u64::MAX, u64::MAX, u64::MAX, 0), u64::MAX);
    }

    #[test]
    fn the_window_limit_is_factor_times_fee_times_the_smaller_of_depth_and_ceiling() {
        // 321.6 SOL deep, 0.30% fee, factor 0.5: 0.4824 SOL a window.
        assert_eq!(window_limit(321_600_000_000, u64::MAX, 3_000, 500_000), 482_400_000);
        // A flash deposit that triples the depth does not raise the limit past the ceiling.
        assert_eq!(window_limit(964_800_000_000, 321_600_000_000, 3_000, 500_000), 482_400_000);
        // Liquidity that leaves lowers it at once.
        assert_eq!(window_limit(100_000_000_000, 321_600_000_000, 3_000, 500_000), 150_000_000);
        // The widest settings on the deepest pool still fit.
        assert_eq!(window_limit(u64::MAX, u64::MAX, MAX_OUTSIDE_FEE_RATE, M), u64::MAX / 10);
    }

    #[test]
    fn a_window_counts_flow_until_it_ends_and_refuses_what_passes_its_limit() {
        // A limit of 100: depth 1,000, a 10% fee, factor 1.
        let fits = |flow: u128| within_limit(flow, 1_000, u64::MAX, 100_000, M);
        assert_eq!(window_limit(1_000, u64::MAX, 100_000, M), 100);
        // The first swap opens the window its slot is in: slots 1,000 to 1,003, one group.
        assert_eq!(next_window(0, 0, 1_002, 4, 60), (1_000, 60));
        // The same window adds up, to the limit itself.
        let (start, used) = next_window(1_000, 60, 1_003, 4, 40);
        assert_eq!((start, used), (1_000, 100));
        assert!(fits(used));
        // One unit past it is refused.
        assert!(!fits(next_window(1_000, 100, 1_003, 4, 1).1));
        // A swap alone over the limit is refused even in a fresh window.
        assert_eq!(next_window(1_000, 0, 2_001, 4, 101), (2_000, 101));
        assert!(!fits(101));
        // At the next group's first slot a new window starts from nothing.
        assert_eq!(next_window(1_000, 100, 1_004, 4, 100), (1_004, 100));
        assert_eq!(next_window(1_000, 100, 1_007, 4, 100), (1_004, 100));
        // An 8-slot window is two groups, from a slot divisible by 8.
        assert_eq!(next_window(0, 0, 1_013, 8, 5), (1_008, 5));
        assert_eq!(next_window(1_008, 5, 1_015, 8, 5), (1_008, 10));
        assert_eq!(next_window(1_008, 10, 1_016, 8, 5), (1_016, 5));
        // A slot before the window's start (never on a real chain) starts one too.
        assert_eq!(next_window(1_000, 100, 999, 4, 7), (996, 7));
        // The largest flows cannot wrap.
        assert_eq!(next_window(0, u64::MAX, 1, 4, u64::MAX).1, 2 * u64::MAX as u128);
        assert!(!within_limit(2 * u64::MAX as u128, u64::MAX, u64::MAX, MAX_OUTSIDE_FEE_RATE, MAX_FAIR_PRICE_FACTOR));
    }

    // One producer's group of 4 slots is always inside one window, whatever window the pool
    // counted before and whatever length (a whole number of groups) the tier set; window edges
    // are group edges.
    #[test]
    fn a_producers_four_slots_never_fall_in_two_windows() {
        for window in [4u64, 8, 12, 64, MAX_FAIR_PRICE_WINDOW_SLOTS] {
            for group in [0u64, 1, 2, 37, 120_554_865, u64::MAX / 4 - 1] {
                let first = group * LEADER_GROUP_SLOTS;
                for prior in [0u64, first.saturating_sub(window), first.saturating_sub(1), first] {
                    let prior = prior - prior % window;
                    let mut state = (prior, 0u64);
                    let mut starts = Vec::new();
                    for slot in first..first + LEADER_GROUP_SLOTS {
                        let (start, used) = next_window(state.0, state.1, slot, window, 1);
                        assert_eq!(start % window, 0);
                        assert!(start <= slot && (slot as u128) < start as u128 + window as u128);
                        starts.push(start);
                        state = (start, used as u64);
                    }
                    assert!(starts.iter().all(|s| *s == starts[0]), "window {window}, group {group}: {starts:?}");
                }
            }
        }
    }

    // The checks by multiplication agree with the divisions, at the bound and one past it.
    #[test]
    fn the_checks_by_multiplication_agree_with_the_bounds() {
        let values = [1u64, 3, 999_999_937, 300_441_127_139, 68_275_798_562_547, (1 << 54) - 1, u64::MAX / 3, u64::MAX];
        for a in values {
            for r_in in values {
                for r_out in values {
                    for band in [0, 2_500, MAX_FAIR_PRICE_BAND] {
                        let most = fair_max_out(a, r_in, r_out, band) as u128;
                        assert!(is_fair_out(most, a, r_in, r_out, band));
                        assert!(most == u64::MAX as u128 || !is_fair_out(most + 1, a, r_in, r_out, band));
                        match fair_min_in(a, r_in, r_out, band) {
                            Some(least) => {
                                assert!(is_fair_in(least as u128, a, r_in, r_out, band));
                                assert!(least == 0 || !is_fair_in(least as u128 - 1, a, r_in, r_out, band));
                            }
                            None => assert!(!is_fair_in(u64::MAX as u128, a, r_in, r_out, band)),
                        }
                    }
                }
            }
        }
        for depth in values {
            for fee in [1u64, 2_500, MAX_OUTSIDE_FEE_RATE] {
                for factor in [1u64, FACTOR_HALF, M] {
                    let limit = window_limit(depth, u64::MAX, fee, factor) as u128;
                    assert!(within_limit(limit, depth, u64::MAX, fee, factor));
                    assert!(!within_limit(limit + 1, depth, u64::MAX, fee, factor));
                }
            }
        }
    }

    #[test]
    fn a_pool_reference_round_trips_through_the_padding_and_leaves_the_price_record_alone() {
        let mut pool = PoolState::default();
        let mut padding = pool.padding;
        padding[0] = 11;
        padding[1] = 22;
        padding[27] = 33;
        pool.padding = padding;
        assert_eq!(pool.price_reference(), None);
        let r = PriceReference {
            venue: VENUE_PUMPSWAP,
            pool: KeyWords::of(&Pubkey::new_unique()),
            vault_0: KeyWords::of(&Pubkey::new_unique()),
            vault_1: KeyWords::of(&Pubkey::new_unique()),
            outside_fee_rate: 3_000,
            depth_ceiling: 300_000_000_000,
        };
        pool.set_fair_price_window(5, 6);
        pool.set_price_reference(Some(&r));
        assert_eq!(pool.price_reference(), Some(r));
        assert_eq!(pool.fair_price_window(), (0, 0), "a new reference starts a new window");
        let padding = pool.padding;
        assert_eq!((padding[0], padding[1], padding[27]), (11, 22, 33));
        assert!(padding[POOL_LAST_WORD + 1..27].iter().all(|w| *w == 0));
        pool.set_price_reference(None);
        assert_eq!(pool.price_reference(), None);
        let padding = pool.padding;
        assert!(padding[2..=POOL_LAST_WORD].iter().all(|w| *w == 0));
        assert_eq!((padding[0], padding[1], padding[27]), (11, 22, 33));
    }

    fn tier(mode: u64, keeper: Pubkey) -> AmmConfig {
        let mut t = AmmConfig { keeper, ..Default::default() };
        t.padding[TIER_MODE] = mode;
        t.padding[TIER_FACTOR] = 500_000;
        t.padding[TIER_WINDOW_SLOTS] = 4;
        t
    }

    fn pool_with_reference() -> PoolState {
        let mut pool = PoolState::default();
        pool.set_price_reference(Some(&PriceReference {
            venue: VENUE_RAYDIUM_AMM_V4,
            pool: KeyWords::of(&Pubkey::new_unique()),
            vault_0: KeyWords::of(&Pubkey::new_unique()),
            vault_1: KeyWords::of(&Pubkey::new_unique()),
            outside_fee_rate: 2_500,
            depth_ceiling: 1,
        }));
        pool
    }

    #[test]
    fn who_the_rule_applies_to() {
        let keeper = Pubkey::new_unique();
        let anyone = Pubkey::new_unique();
        let pool = pool_with_reference();
        // Off: nobody, as upstream.
        assert!(fair_price_for(&tier(FAIR_PRICE_OFF, keeper), &pool, &anyone).is_none());
        // On, keeper free: everyone but the keeper.
        assert!(fair_price_for(&tier(FAIR_PRICE_ON_KEEPER_FREE, keeper), &pool, &anyone).is_some());
        assert!(fair_price_for(&tier(FAIR_PRICE_ON_KEEPER_FREE, keeper), &pool, &keeper).is_none());
        // With no keeper named, nobody is free, not even the all-zero key.
        let t = tier(FAIR_PRICE_ON_KEEPER_FREE, Pubkey::default());
        assert!(fair_price_for(&t, &pool, &Pubkey::default()).is_some());
        // On for all: the keeper too.
        assert!(fair_price_for(&tier(FAIR_PRICE_ON_FOR_ALL, keeper), &pool, &keeper).is_some());
        // A pool with no reference: nobody, whatever the tier.
        assert!(fair_price_for(&tier(FAIR_PRICE_ON_FOR_ALL, keeper), &PoolState::default(), &anyone).is_none());
    }

    #[test]
    fn the_tier_settings_refuse_what_the_rule_cannot_run_on() {
        let mut t = AmmConfig::default();
        let refused = |r: Result<()>| matches!(r, Err(e) if format!("{e:?}").contains("InvalidInput"));
        // It cannot be turned on before its factor and window are set.
        assert!(refused(set_fair_price_setting(&mut t, 10, FAIR_PRICE_ON_KEEPER_FREE)));
        set_fair_price_setting(&mut t, 12, 500_000).unwrap();
        assert!(refused(set_fair_price_setting(&mut t, 10, FAIR_PRICE_ON_KEEPER_FREE)));
        set_fair_price_setting(&mut t, 13, 4).unwrap();
        set_fair_price_setting(&mut t, 10, FAIR_PRICE_ON_KEEPER_FREE).unwrap();
        assert_eq!(t.fair_price_mode(), FAIR_PRICE_ON_KEEPER_FREE);
        set_fair_price_setting(&mut t, 10, FAIR_PRICE_ON_FOR_ALL).unwrap();
        assert!(refused(set_fair_price_setting(&mut t, 10, 3)));
        // Neither the factor nor the window can then be set to 0, or past its ceiling.
        assert!(refused(set_fair_price_setting(&mut t, 12, 0)));
        assert!(refused(set_fair_price_setting(&mut t, 12, MAX_FAIR_PRICE_FACTOR + 1)));
        assert!(refused(set_fair_price_setting(&mut t, 13, 0)));
        assert!(refused(set_fair_price_setting(&mut t, 13, MAX_FAIR_PRICE_WINDOW_SLOTS + LEADER_GROUP_SLOTS)));
        // A window is a whole number of the chain's 4-slot leader groups.
        for w in [1, 2, 3, 5, 6, 7, 9, 150] {
            assert!(refused(set_fair_price_setting(&mut t, 13, w)), "{w}");
        }
        set_fair_price_setting(&mut t, 13, MAX_FAIR_PRICE_WINDOW_SLOTS).unwrap();
        set_fair_price_setting(&mut t, 13, 4).unwrap();
        set_fair_price_setting(&mut t, 11, MAX_FAIR_PRICE_BAND).unwrap();
        assert!(refused(set_fair_price_setting(&mut t, 11, MAX_FAIR_PRICE_BAND + 1)));
        assert!(refused(set_fair_price_setting(&mut t, 14, 1)));
        // Off is always allowed.
        set_fair_price_setting(&mut t, 10, FAIR_PRICE_OFF).unwrap();
        assert_eq!(
            (t.fair_price_mode(), t.fair_price_band(), t.fair_price_factor(), t.fair_price_window_slots()),
            (0, MAX_FAIR_PRICE_BAND, 500_000, 4)
        );
        // The guard and the keeper keep their bytes (116 and 124): the rule takes padding only.
        assert!(t.padding[4..].iter().all(|w| *w == 0));
    }

    // Reference reading, with accounts built in memory.
    struct Acc {
        key: Pubkey,
        owner: Pubkey,
        lamports: u64,
        data: Vec<u8>,
    }

    fn token_account(mint: &Pubkey, amount: u64) -> Vec<u8> {
        let mut d = vec![0u8; 165];
        d[0..32].copy_from_slice(mint.as_ref());
        d[64..72].copy_from_slice(&amount.to_le_bytes());
        d[108] = 1;
        d
    }

    fn infos(accs: &mut [Acc]) -> Vec<AccountInfo<'_>> {
        accs.iter_mut()
            .map(|a| AccountInfo::new(&a.key, false, false, &mut a.lamports, &mut a.data[..], &a.owner, false, 0))
            .collect()
    }

    struct Setup {
        reference: PriceReference,
        mint_0: Pubkey,
        mint_1: Pubkey,
        accounts: Vec<Acc>,
    }

    /// A PumpSwap pool whose base is our token 1 and quote our token 0 (as BAYLA/SOL: WSOL is
    /// our token 0, PumpSwap's quote), with `adjustment` on its quote.
    fn pumpswap(base_amount: u64, quote_amount: u64, adjustment: i128) -> Setup {
        let (mint_0, mint_1) = (Pubkey::new_unique(), Pubkey::new_unique());
        let (pool, vault_0, vault_1) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
        let mut data = vec![0u8; 301];
        data[..8].copy_from_slice(&PUMPSWAP_POOL_DISCRIMINATOR);
        data[43..75].copy_from_slice(mint_1.as_ref());
        data[75..107].copy_from_slice(mint_0.as_ref());
        data[139..171].copy_from_slice(vault_1.as_ref());
        data[171..203].copy_from_slice(vault_0.as_ref());
        data[245..261].copy_from_slice(&adjustment.to_le_bytes());
        Setup {
            reference: reference(VENUE_PUMPSWAP, pool, vault_0, vault_1, 3_000),
            mint_0,
            mint_1,
            accounts: vec![
                Acc { key: pool, owner: PUMPSWAP_PROGRAM, lamports: 1, data },
                Acc { key: vault_0, owner: anchor_spl::token::ID, lamports: 1, data: token_account(&mint_0, quote_amount) },
                Acc { key: vault_1, owner: anchor_spl::token_2022::ID, lamports: 1, data: token_account(&mint_1, base_amount) },
            ],
        }
    }

    fn reference(venue: u64, pool: Pubkey, vault_0: Pubkey, vault_1: Pubkey, outside_fee_rate: u64) -> PriceReference {
        PriceReference {
            venue,
            pool: KeyWords::of(&pool),
            vault_0: KeyWords::of(&vault_0),
            vault_1: KeyWords::of(&vault_1),
            outside_fee_rate,
            depth_ceiling: u64::MAX,
        }
    }

    fn read(s: &mut Setup) -> Result<(u64, u64)> {
        let (r, m0, m1) = (s.reference, s.mint_0, s.mint_1);
        let infos = infos(&mut s.accounts);
        read_reference_reserves(&r, &infos, &m0, &m1)
    }

    fn fails_with(r: Result<(u64, u64)>, code: &str) -> bool {
        matches!(r, Err(e) if format!("{e:?}").contains(code))
    }

    #[test]
    fn pumpswap_counts_its_quote_adjustment() {
        // BAYLA's PumpSwap pool at slot 482,219,461 (fair-price-sim/fixtures): 282.84 SOL in the
        // quote vault and 17.60 SOL of adjustment.
        let mut s = pumpswap(68_275_798_562_547, 282_838_303_559, 17_602_823_580);
        assert_eq!(read(&mut s).unwrap(), (300_441_127_139, 68_275_798_562_547));
        // A negative adjustment is taken off.
        let mut s = pumpswap(10, 100, -40);
        assert_eq!(read(&mut s).unwrap(), (60, 10));
        // One that would leave nothing is no price.
        let mut s = pumpswap(10, 100, -100);
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
    }

    #[test]
    fn a_reference_must_be_the_accounts_the_pool_names_in_order() {
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts.swap(1, 2);
        assert!(fails_with(read(&mut s), "FairPriceReferenceMissing"));
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts.truncate(2);
        assert!(fails_with(read(&mut s), "FairPriceReferenceMissing"));
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[0].key = Pubkey::new_unique();
        assert!(fails_with(read(&mut s), "FairPriceReferenceMissing"));
    }

    #[test]
    fn a_reference_must_be_its_venues_own_pool_and_name_those_vaults() {
        // Not PumpSwap's account.
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[0].owner = Pubkey::new_unique();
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // PumpSwap's, but not a Pool.
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[0].data[0] ^= 1;
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // A pool naming other vaults.
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[0].data[139..171].copy_from_slice(Pubkey::new_unique().as_ref());
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // A vault of another coin.
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[2].data[0..32].copy_from_slice(Pubkey::new_unique().as_ref());
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // A vault not held by a token program.
        let mut s = pumpswap(1_000, 2_000, 0);
        s.accounts[1].owner = Pubkey::new_unique();
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // An empty side is no price.
        let mut s = pumpswap(0, 2_000, 0);
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // The control reads.
        let mut s = pumpswap(1_000, 2_000, 0);
        assert_eq!(read(&mut s).unwrap(), (2_000, 1_000));
    }

    fn amm_v4(coin_is_token_0: bool, coin: u64, pc: u64, pnl_coin: u64, pnl_pc: u64) -> Setup {
        let (mint_0, mint_1) = (Pubkey::new_unique(), Pubkey::new_unique());
        let (pool, vault_0, vault_1) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
        let mut data = vec![0u8; RAYDIUM_AMM_V4_LEN];
        data[0..8].copy_from_slice(&6u64.to_le_bytes());
        data[192..200].copy_from_slice(&pnl_coin.to_le_bytes());
        data[200..208].copy_from_slice(&pnl_pc.to_le_bytes());
        let (coin_vault, pc_vault) = if coin_is_token_0 { (vault_0, vault_1) } else { (vault_1, vault_0) };
        data[336..368].copy_from_slice(coin_vault.as_ref());
        data[368..400].copy_from_slice(pc_vault.as_ref());
        let (a0, a1) = if coin_is_token_0 { (coin, pc) } else { (pc, coin) };
        Setup {
            reference: reference(VENUE_RAYDIUM_AMM_V4, pool, vault_0, vault_1, 2_500),
            mint_0,
            mint_1,
            accounts: vec![
                Acc { key: pool, owner: RAYDIUM_AMM_V4_PROGRAM, lamports: 1, data },
                Acc { key: vault_0, owner: anchor_spl::token::ID, lamports: 1, data: token_account(&mint_0, a0) },
                Acc { key: vault_1, owner: anchor_spl::token::ID, lamports: 1, data: token_account(&mint_1, a1) },
            ],
        }
    }

    #[test]
    fn amm_v4_takes_off_the_profit_it_still_owes_on_each_side() {
        let mut s = amm_v4(true, 1_000_000, 5_000_000, 7, 11);
        assert_eq!(read(&mut s).unwrap(), (999_993, 4_999_989));
        let mut s = amm_v4(false, 1_000_000, 5_000_000, 7, 11);
        assert_eq!(read(&mut s).unwrap(), (4_999_989, 999_993));
        // Owing more than it holds is no price.
        let mut s = amm_v4(true, 5, 5_000_000, 7, 0);
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
        // Its account has one size.
        let mut s = amm_v4(true, 1_000_000, 5_000_000, 0, 0);
        s.accounts[0].data.push(0);
        assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"));
    }

    // Venue 3 (Raydium CPMM in the first draft) and any other number are not venues.
    #[test]
    fn a_venue_without_a_reader_is_unreadable() {
        for venue in [3, 4, u64::MAX] {
            let mut s = pumpswap(1_000, 2_000, 0);
            s.reference.venue = venue;
            assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"), "{venue}");
        }
    }

    // A key is the same key in an account, in the pool's words and in a venue pool's bytes.
    #[test]
    fn key_words_name_one_key() {
        let (a, b) = (Pubkey::new_unique(), Pubkey::new_unique());
        let w = KeyWords::of(&a);
        assert!(w.is(&a) && !w.is(&b));
        let mut data = vec![0u8; 40];
        data[5..37].copy_from_slice(a.as_ref());
        assert!(w.is_at(&data, 5) && !w.is_at(&data, 4) && !KeyWords::of(&b).is_at(&data, 5));
        let mut padding = [0u64; 28];
        padding[3..7].copy_from_slice(&w.0);
        assert_eq!(words4(&padding, 3), w);
    }

    // ---- Added after mutation testing (cargo-mutants, 2026-12-16): each test below kills
    // mutants the earlier tests let live. ----

    // A window's two words read back what was written, and only those two change.
    #[test]
    fn the_window_words_read_back_what_was_written() {
        let mut pool = pool_with_reference();
        let before = pool.price_reference();
        pool.set_fair_price_window(1_004, 77);
        assert_eq!(pool.fair_price_window(), (1_004, 77));
        assert_eq!(pool.price_reference(), before);
        pool.set_fair_price_window(0, 0);
        assert_eq!(pool.fair_price_window(), (0, 0));
    }

    // A second swap in the very slot that opened the window adds to it.
    #[test]
    fn a_swap_in_the_windows_first_slot_adds_to_it() {
        assert_eq!(next_window(1_000, 60, 1_000, 4, 40), (1_000, 100));
        assert_eq!(next_window(1_000, 60, 1_001, 4, 40), (1_000, 100));
    }

    // A venue pool naming one of our vaults and a stranger is not our reference, whichever of
    // our vaults it names and wherever it names it.
    #[test]
    fn a_reference_naming_one_vault_right_and_one_wrong_is_unreadable() {
        let stranger = Pubkey::new_unique();
        for (base, quote) in [(Some(0), None), (None, Some(1)), (None, Some(0)), (Some(1), None)] {
            let mut s = pumpswap(1_000, 2_000, 0);
            let ours = |i: usize| s.accounts[i + 1].key;
            let (b, q) = (base.map_or(stranger, ours), quote.map_or(stranger, ours));
            s.accounts[0].data[139..171].copy_from_slice(b.as_ref());
            s.accounts[0].data[171..203].copy_from_slice(q.as_ref());
            assert!(fails_with(read(&mut s), "FairPriceReferenceUnreadable"), "{base:?} {quote:?}");
        }
    }

    /// The cluster's clock for unit tests: a syscall stub that reads SLOT. Tests that use it hold
    /// its lock, so they run one at a time. (Anchor's own solana_program leaves the stubs out;
    /// the associated token crate re-exports the one Clock::get calls.)
    mod clock {
        use anchor_spl::associated_token::spl_associated_token_account::solana_program::program_stubs::{
            set_syscall_stubs, SyscallStubs,
        };
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::{Mutex, MutexGuard, Once};

        static SLOT: AtomicU64 = AtomicU64::new(0);
        static SERIAL: Mutex<()> = Mutex::new(());
        static INSTALL: Once = Once::new();

        struct Stubs;
        impl SyscallStubs for Stubs {
            fn sol_get_clock_sysvar(&self, var_addr: *mut u8) -> u64 {
                let clock = anchor_lang::prelude::Clock { slot: SLOT.load(Ordering::SeqCst), ..Default::default() };
                unsafe { std::ptr::write(var_addr as *mut anchor_lang::prelude::Clock, clock) };
                0
            }
        }

        /// The clock at `slot` while the guard lives.
        pub fn at(slot: u64) -> MutexGuard<'static, ()> {
            INSTALL.call_once(|| {
                set_syscall_stubs(Box::new(Stubs));
            });
            let guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
            SLOT.store(slot, Ordering::SeqCst);
            guard
        }

        pub fn set(slot: u64) {
            SLOT.store(slot, Ordering::SeqCst);
        }
    }

    /// A pool on PumpSwap reference `s` (token 0 reserve 2,000,000, token 1 reserve 1,000,000:
    /// one token 1 is two token 0; outside fee 0.3%, so a window allows 3,000 token 1 at factor 1).
    fn on_reference(s: &Setup, band: u64) -> (FairPrice, PoolState) {
        let mut pool = PoolState::default();
        pool.token_0_mint = s.mint_0;
        pool.token_1_mint = s.mint_1;
        pool.set_price_reference(Some(&s.reference));
        (FairPrice { band, factor: M, window_slots: 4, reference: s.reference }, pool)
    }

    fn curve(input: u128, output: u128) -> SwapResult {
        SwapResult {
            new_input_vault_amount: 10_000_000 + input,
            new_output_vault_amount: 10_000_000 - output,
            input_amount: input,
            output_amount: output,
            trade_fee: 0,
            protocol_fee: 0,
            fund_fee: 0,
            creator_fee: 0,
        }
    }

    #[test]
    fn an_exact_input_swap_is_capped_at_the_reference_price_and_counted() {
        let _clock = clock::at(1_001);
        let mut s = pumpswap(1_000_000, 2_000_000, 0);
        let (rule, mut pool) = on_reference(&s, 0);
        let (rule_band, _) = on_reference(&s, 10_000);
        let id = Pubkey::new_unique();
        let infos = infos(&mut s.accounts);
        // A buy of token 1 for 1,000 token 0: at most 500 out. The curve's 400 is fair: untouched.
        let mut r = curve(1_000, 400);
        let before = (r.new_input_vault_amount, r.new_output_vault_amount);
        rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!((r.output_amount, r.new_input_vault_amount, r.new_output_vault_amount), (400, before.0, before.1));
        // The window opens at the slot's group and counts what the buy took out.
        assert_eq!(pool.fair_price_window(), (1_000, 400));
        // The curve's 600 is not: 500 out, the other 100 stays in the output vault.
        let mut r = curve(1_000, 600);
        let before = r.new_output_vault_amount;
        rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!((r.output_amount, r.new_output_vault_amount), (500, before + 100));
        assert_eq!(pool.fair_price_window(), (1_000, 900));
        // A sell of 1,000 token 1: at most 2,000 token 0 out; the window counts what it put in.
        let mut r = curve(1_000, 2_100);
        let before = r.new_output_vault_amount;
        rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap();
        assert_eq!((r.output_amount, r.new_output_vault_amount), (2_000, before + 100));
        assert_eq!(pool.fair_price_window(), (1_000, 1_900));
        // A band of 1% lets 1% more out.
        let mut r = curve(1_000, 600);
        rule_band.apply_to_base_input(id, &mut pool, &infos, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!(r.output_amount, 505);
        assert_eq!(pool.fair_price_window(), (1_000, 2_405));
        // 595 more fills the window's 3,000 to the unit; one more is refused and counts nothing.
        let mut r = curve(595, 1_000);
        rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap();
        assert_eq!(pool.fair_price_window(), (1_000, 3_000));
        let mut r = curve(1, 1);
        let e = rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap_err();
        assert!(format!("{e:?}").contains("FairPriceLimit"));
        assert_eq!(pool.fair_price_window(), (1_000, 3_000));
        // The next group is a new window.
        clock::set(1_004);
        let mut r = curve(1, 1);
        rule.apply_to_base_input(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap();
        assert_eq!(pool.fair_price_window(), (1_004, 1));
    }

    #[test]
    fn an_exact_output_swap_pays_at_least_the_reference_price_and_is_counted() {
        let _clock = clock::at(2_002);
        let mut s = pumpswap(1_000_000, 2_000_000, 0);
        let (rule, mut pool) = on_reference(&s, 0);
        let id = Pubkey::new_unique();
        let infos = infos(&mut s.accounts);
        // 500 token 1 out costs at least 1,000 token 0. The curve's 1,100 is fair: untouched.
        let mut r = curve(1_100, 500);
        let before = (r.new_input_vault_amount, r.new_output_vault_amount);
        rule.apply_to_base_output(id, &mut pool, &infos, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!((r.input_amount, r.new_input_vault_amount, r.new_output_vault_amount), (1_100, before.0, before.1));
        assert_eq!(pool.fair_price_window(), (2_000, 500));
        // The curve's 900 is not: 1,000 in, the other 100 stays in the input vault.
        let mut r = curve(900, 500);
        let before = r.new_input_vault_amount;
        rule.apply_to_base_output(id, &mut pool, &infos, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!((r.input_amount, r.new_input_vault_amount), (1_000, before + 100));
        assert_eq!(pool.fair_price_window(), (2_000, 1_000));
        // 2,000 token 0 out costs at least 1,000 token 1 in, which is the flow counted.
        let mut r = curve(950, 2_000);
        let before = r.new_input_vault_amount;
        rule.apply_to_base_output(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap();
        assert_eq!((r.input_amount, r.new_input_vault_amount), (1_000, before + 50));
        assert_eq!(pool.fair_price_window(), (2_000, 2_000));
        // Past the window's 3,000: refused, nothing counted.
        let mut r = curve(1_001, 2_002);
        let e = rule.apply_to_base_output(id, &mut pool, &infos, TradeDirection::OneForZero, &mut r).unwrap_err();
        assert!(format!("{e:?}").contains("FairPriceLimit"));
        assert_eq!(pool.fair_price_window(), (2_000, 2_000));
    }

    // The rule prices each direction with the reference's reserves the right way round, and
    // refuses when the swap does not hand the reference over.
    #[test]
    fn the_rule_reads_the_reference_the_swap_hands_it() {
        let _clock = clock::at(5);
        let mut s = pumpswap(3_000_000, 1_000_000, 0); // one token 1 is a third of a token 0
        let (rule, mut pool) = on_reference(&s, 0);
        let id = Pubkey::new_unique();
        let infos_all = infos(&mut s.accounts);
        let mut r = curve(300, 1_000);
        rule.apply_to_base_input(id, &mut pool, &infos_all, TradeDirection::ZeroForOne, &mut r).unwrap();
        assert_eq!(r.output_amount, 900);
        let mut r = curve(900, 1_000);
        rule.apply_to_base_input(id, &mut pool, &infos_all, TradeDirection::OneForZero, &mut r).unwrap();
        assert_eq!(r.output_amount, 300);
        let mut r = curve(300, 1_000);
        let e = rule.apply_to_base_input(id, &mut pool, &infos_all[..2], TradeDirection::ZeroForOne, &mut r).unwrap_err();
        assert!(format!("{e:?}").contains("FairPriceReferenceMissing"));
    }
}
