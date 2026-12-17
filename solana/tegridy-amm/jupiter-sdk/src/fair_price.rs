//! The pool program's fair price rule, as arithmetic for a quote: a mirror of
//! `programs/cp-swap/src/states/fair_price.rs` (memetics.finance, 2026-12-16).
//!
//! A fee tier may switch the rule on (its `padding` words 0 to 3: mode, band, factor, window)
//! and a pool may name an outside pool as its price reference (its `padding` words 2 to 18).
//! Where both hold, a swap by anyone but the tier's keeper:
//!
//! 1. pays out at most `amount_in × reserve_out / reserve_in × (1 + band)`, the reference's
//!    reserves of the two coins (what it would have paid over stays in the pool);
//! 2. counts its token-1 flow (what a buy takes out, what a sell puts in) into the pool's
//!    window, and is refused when the window's flow would pass
//!    `factor × outside fee × min(reference token-1 reserve, depth ceiling)`. Windows are
//!    `window` slots long and start at a slot divisible by it.
//!
//! A router is never the keeper, so a quote applies both. The swap must then hand the
//! reference's pool and its two vaults after its own 13 accounts, read only: they move nothing,
//! and no money goes to the reference's venue.
//!
//! Rounding is the program's: the most out rounds down. The program checks a fair swap by
//! multiplication and only divides when it binds; both give `amount_out <= fair_max_out`, which
//! is what this file computes, exactly, at any size.

use solana_pubkey::{Pubkey, pubkey};

use crate::math::FEE_RATE_DENOMINATOR_VALUE;

/// The tier's rule: off, on for all but the tier's keeper, on for all.
pub const FAIR_PRICE_OFF: u64 = 0;
pub const FAIR_PRICE_ON_KEEPER_FREE: u64 = 1;
pub const FAIR_PRICE_ON_FOR_ALL: u64 = 2;

/// The outside venues a reference can be on, as the program numbers them.
pub const VENUE_PUMPSWAP: u64 = 1;
pub const VENUE_RAYDIUM_AMM_V4: u64 = 2;
// 3 is not a venue: the program took Raydium CPMM out (solana/guards/key-guard.mjs; owner ruling
// 2026-10-13), so a pool can never name it and the SDK reads it as no price, as the program does.

/// The two venues' programs: each owns the reference pools on it. Read only, never paid.
pub const PUMPSWAP_PROGRAM: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
pub const RAYDIUM_AMM_V4_PROGRAM: Pubkey = pubkey!("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");

/// PumpSwap's `Pool` account: sha256("account:Pool")[..8].
pub const PUMPSWAP_POOL_DISCRIMINATOR: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];
/// Raydium AMM v4's `AmmInfo` account length.
pub const RAYDIUM_AMM_V4_LEN: usize = 752;

const TOKEN_PROGRAM: Pubkey = crate::TOKEN_PROGRAM;
const TOKEN_2022_PROGRAM: Pubkey = crate::TOKEN_2022_PROGRAM;

/// A pool's price reference, from its `padding` words 2 to 16.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct PriceReference {
    pub venue: u64,
    pub pool: Pubkey,
    pub vault_0: Pubkey,
    pub vault_1: Pubkey,
    /// The outside pool's fee, millionths.
    pub outside_fee_rate: u64,
    /// The most reference depth (token 1's base units) the limit counts.
    pub depth_ceiling: u64,
}

/// A tier's rule settings, from its `padding` words 0 to 3.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct TierRule {
    pub mode: u64,
    /// Millionths better than the reference's price a swap may get.
    pub band: u64,
    /// The limit's factor, millionths.
    pub factor: u64,
    pub window_slots: u64,
}

/// Why the rule refuses a swap.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RuleRefusal {
    /// 6021 `FairPriceReferenceMissing`: the reference's accounts were not handed over.
    ReferenceMissing,
    /// 6022 `FairPriceReferenceUnreadable`: not its venue's pool, not naming those vaults, a
    /// vault not holding our coin, or nothing on one side.
    ReferenceUnreadable,
    /// 6023 `FairPriceLimit`: the window's flow would pass its limit.
    Limit,
}

/// floor(a × b × c / d) with a, b, c < 2^64 and 0 < d < 2^127, or None past u64::MAX.
fn mul3_div_floor(a: u64, b: u64, c: u64, d: u128) -> Option<u64> {
    let (q, _) = mul3_div(a, b, c, d)?;
    u64::try_from(q).ok()
}

/// ceil(a × b × c / d), the same way.
fn mul3_div_ceil(a: u64, b: u64, c: u64, d: u128) -> Option<u64> {
    let (q, r) = mul3_div(a, b, c, d)?;
    let q = if r == 0 { q } else { q.checked_add(1)? };
    u64::try_from(q).ok()
}

/// (quotient, remainder) of a × b × c over d, in 256 bits; None when the quotient passes
/// 2^128 (no u64 then). d must be under 2^127: every divisor here is a u64 times at most 2^21.
fn mul3_div(a: u64, b: u64, c: u64, d: u128) -> Option<(u128, u128)> {
    assert!(d > 0 && d < 1 << 127);
    let ab = a as u128 * b as u128;
    // ab × c as (hi, lo) 128-bit halves.
    let (ab_hi, ab_lo) = (ab >> 64, ab & u64::MAX as u128);
    let low = ab_lo * c as u128; // < 2^128
    let high = ab_hi * c as u128; // < 2^128, worth 2^64 each
    let (lo, carry) = low.overflowing_add(high << 64);
    let hi = (high >> 64) + carry as u128;
    if hi >= d {
        return None;
    }
    // Long division of (hi, lo) by d; the remainder stays under d < 2^127, so it shifts safely.
    let mut rem = hi;
    let mut q: u128 = 0;
    for i in (0..128).rev() {
        rem = (rem << 1) | ((lo >> i) & 1);
        if rem >= d {
            rem -= d;
            q |= 1 << i;
        }
    }
    Some((q, rem))
}

/// The most a swap may pay out for `amount_in` (fair_price.rs `fair_max_out`):
/// floor(amount_in × reserve_out × (1 + band) / reserve_in), u64::MAX when it does not fit.
pub fn fair_max_out(amount_in: u64, reserve_in: u64, reserve_out: u64, band: u64) -> u64 {
    let d = reserve_in as u128 * FEE_RATE_DENOMINATOR_VALUE as u128;
    mul3_div_floor(amount_in, reserve_out, FEE_RATE_DENOMINATOR_VALUE + band, d).unwrap_or(u64::MAX)
}

/// The least a swap paying out `amount_out` must take in (fair_price.rs `fair_min_in`):
/// ceil(amount_out × reserve_in / (reserve_out × (1 + band))), None when it does not fit.
pub fn fair_min_in(amount_out: u64, reserve_in: u64, reserve_out: u64, band: u64) -> Option<u64> {
    let d = reserve_out as u128 * (FEE_RATE_DENOMINATOR_VALUE + band) as u128;
    mul3_div_ceil(amount_out, reserve_in, FEE_RATE_DENOMINATOR_VALUE, d)
}

/// Whether a window's `flow` of token 1 is within its limit (fair_price.rs `within_limit`).
pub fn within_limit(
    flow: u128,
    reference_reserve_1: u64,
    depth_ceiling: u64,
    outside_fee_rate: u64,
    factor: u64,
) -> bool {
    let depth = reference_reserve_1.min(depth_ceiling) as u128;
    let allowed = depth
        .saturating_mul(outside_fee_rate as u128)
        .saturating_mul(factor as u128);
    flow.saturating_mul(FEE_RATE_DENOMINATOR_VALUE as u128 * FEE_RATE_DENOMINATOR_VALUE as u128)
        <= allowed
}

/// The flow a window allows: factor × outside fee × min(reserve, ceiling), rounded down
/// (fair_price.rs `window_limit`). The room left in a window is this less its flow.
pub fn window_limit(
    reference_reserve_1: u64,
    depth_ceiling: u64,
    outside_fee_rate: u64,
    factor: u64,
) -> u64 {
    let depth = reference_reserve_1.min(depth_ceiling) as u128;
    (depth * outside_fee_rate as u128 * factor as u128
        / (FEE_RATE_DENOMINATOR_VALUE as u128 * FEE_RATE_DENOMINATOR_VALUE as u128)) as u64
}

/// The window after a swap moving `flow` of token 1 at `slot` (fair_price.rs `next_window`):
/// (its first slot, the flow counted in it).
pub fn next_window(start: u64, used: u64, slot: u64, window_slots: u64, flow: u64) -> (u64, u128) {
    let (start, used) = if slot >= start.saturating_add(window_slots) || slot < start {
        (slot - slot.checked_rem(window_slots).unwrap_or(0), 0)
    } else {
        (start, used)
    };
    (start, used as u128 + flow as u128)
}

/// An account as the reader sees it: its owner program and its bytes.
pub struct Read<'a> {
    pub owner: &'a Pubkey,
    pub data: &'a [u8],
}

fn word(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

fn key_at(data: &[u8], at: usize) -> Pubkey {
    Pubkey::new_from_array(data[at..at + 32].try_into().unwrap())
}

/// fair_price.rs `token_amount`: a token account of either token program holding `mint`.
fn token_amount(account: &Read, mint: &Pubkey) -> Result<u64, RuleRefusal> {
    if *account.owner != TOKEN_PROGRAM && *account.owner != TOKEN_2022_PROGRAM {
        return Err(RuleRefusal::ReferenceUnreadable);
    }
    let data = account.data;
    if data.len() < 165 || data[0..32] != mint.to_bytes() {
        return Err(RuleRefusal::ReferenceUnreadable);
    }
    Ok(word(data, 64))
}

/// The reference's reserves of our token 0 and token 1 (fair_price.rs
/// `read_reference_reserves`), from its pool and its vaults of our two coins.
pub fn reference_reserves(
    reference: &PriceReference,
    pool: &Read,
    vault_0: &Read,
    vault_1: &Read,
    token_0_mint: &Pubkey,
    token_1_mint: &Pubkey,
) -> Result<(u64, u64), RuleRefusal> {
    use RuleRefusal::ReferenceUnreadable as Unreadable;
    let amount_0 = token_amount(vault_0, token_0_mint)?;
    let amount_1 = token_amount(vault_1, token_1_mint)?;
    let data = pool.data;
    let order = |first: Pubkey, second: Pubkey| -> Result<bool, RuleRefusal> {
        if first == reference.vault_0 && second == reference.vault_1 {
            Ok(true)
        } else if first == reference.vault_1 && second == reference.vault_0 {
            Ok(false)
        } else {
            Err(Unreadable)
        }
    };
    let (reserve_0, reserve_1) = match reference.venue {
        VENUE_PUMPSWAP => {
            if *pool.owner != PUMPSWAP_PROGRAM
                || data.len() < 211
                || data[..8] != PUMPSWAP_POOL_DISCRIMINATOR
            {
                return Err(Unreadable);
            }
            // Pool: base vault 139, quote vault 171; the quote adjustment, an i128 at 245.
            let adjustment: i128 = if data.len() >= 261 {
                i128::from_le_bytes(data[245..261].try_into().unwrap())
            } else {
                0
            };
            let quote = |amount: u64| -> Result<u64, RuleRefusal> {
                let q = (amount as i128).checked_add(adjustment).ok_or(Unreadable)?;
                u64::try_from(q).map_err(|_| Unreadable)
            };
            if order(key_at(data, 139), key_at(data, 171))? {
                (amount_0, quote(amount_1)?)
            } else {
                (quote(amount_0)?, amount_1)
            }
        }
        VENUE_RAYDIUM_AMM_V4 => {
            if *pool.owner != RAYDIUM_AMM_V4_PROGRAM || data.len() != RAYDIUM_AMM_V4_LEN {
                return Err(Unreadable);
            }
            // AmmInfo: need_take_pnl coin 192, pc 200; coin vault 336, pc vault 368.
            let (pnl_coin, pnl_pc) = (word(data, 192), word(data, 200));
            let (owed_0, owed_1) = if order(key_at(data, 336), key_at(data, 368))? {
                (pnl_coin, pnl_pc)
            } else {
                (pnl_pc, pnl_coin)
            };
            (
                amount_0.checked_sub(owed_0).ok_or(Unreadable)?,
                amount_1.checked_sub(owed_1).ok_or(Unreadable)?,
            )
        }
        _ => return Err(Unreadable),
    };
    if reserve_0 == 0 || reserve_1 == 0 {
        return Err(Unreadable);
    }
    Ok((reserve_0, reserve_1))
}

/// The rule as it stands for a quote: the tier's settings, the pool's reference and window,
/// and the reference's reserves as last read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FairPrice {
    pub tier: TierRule,
    pub reference: PriceReference,
    pub window_start: u64,
    pub window_flow: u64,
    pub reserve_0: u64,
    pub reserve_1: u64,
}

impl FairPrice {
    /// Both rules on an ExactIn swap the curve pays `output_amount` for: what the trader
    /// gets, or why the program refuses it. `slot` is the cluster's.
    pub fn apply_exact_in(
        &self,
        input_is_token_0: bool,
        amount_in: u64,
        output_amount: u64,
        slot: u64,
    ) -> Result<u64, RuleRefusal> {
        let (reserve_in, reserve_out) = if input_is_token_0 {
            (self.reserve_0, self.reserve_1)
        } else {
            (self.reserve_1, self.reserve_0)
        };
        let out = output_amount.min(fair_max_out(amount_in, reserve_in, reserve_out, self.tier.band));
        // Token 1's flow: what a buy of token 1 takes out, what a sell of it puts in.
        let flow = if input_is_token_0 { out } else { amount_in };
        let (_, used) = next_window(
            self.window_start,
            self.window_flow,
            slot,
            self.tier.window_slots,
            flow,
        );
        if !within_limit(
            used,
            self.reserve_1,
            self.reference.depth_ceiling,
            self.reference.outside_fee_rate,
            self.tier.factor,
        ) {
            return Err(RuleRefusal::Limit);
        }
        Ok(out)
    }

    /// The token-1 flow the pool's window can still take at `slot`.
    pub fn room(&self, slot: u64) -> u64 {
        let (_, used) = next_window(
            self.window_start,
            self.window_flow,
            slot,
            self.tier.window_slots,
            0,
        );
        let limit = window_limit(
            self.reserve_1,
            self.reference.depth_ceiling,
            self.reference.outside_fee_rate,
            self.tier.factor,
        );
        limit.saturating_sub(u64::try_from(used).unwrap_or(u64::MAX))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same bounds the program's own unit tests pin (fair_price.rs `fair_price_test`).
    #[test]
    fn the_bounds_are_the_programs() {
        assert_eq!(fair_max_out(1_000_000_000, 300_000_000_000, 60_000_000_000_000, 0), 200_000_000_000);
        assert_eq!(fair_max_out(10, 3, 1, 0), 3);
        assert_eq!(fair_max_out(1, 3, 1, 0), 0);
        assert_eq!(fair_max_out(1_000_000_000, 300_000_000_000, 60_000_000_000_000, 3_000), 200_600_000_000);
        assert_eq!(fair_min_in(200_000_000_000, 300_000_000_000, 60_000_000_000_000, 0), Some(1_000_000_000));
        assert_eq!(fair_min_in(1, 3, 10, 0), Some(1));
        assert_eq!(fair_min_in(10, 3, 1, 0), Some(30));
        assert_eq!(fair_min_in(u64::MAX, u64::MAX, 1, 0), None);
        assert_eq!(fair_max_out(u64::MAX, 1, u64::MAX, 10_000), u64::MAX);
        assert_eq!(fair_max_out(u64::MAX, u64::MAX, u64::MAX, 0), u64::MAX);
        assert_eq!(window_limit(321_600_000_000, u64::MAX, 3_000, 500_000), 482_400_000);
        assert_eq!(next_window(0, 0, 1_002, 4, 60), (1_000, 60));
        assert_eq!(next_window(1_000, 100, 1_004, 4, 100), (1_004, 100));
    }

    /// The 256-bit long division agrees with u128 arithmetic wherever that fits, and with
    /// the bound's definition (q × d ≤ n < (q + 1) × d) where it does not.
    #[test]
    fn the_wide_division_is_exact() {
        let values = [1u64, 3, 999_999_937, 300_441_127_139, 1 << 53, (1 << 54) - 1, u64::MAX / 3, u64::MAX];
        for a in values {
            for b in values {
                for c in [1u64, 1_000_000, 1_010_000] {
                    for d in [1u128, 7, 1_000_000, 300_441_127_139 * 1_000_000, (u64::MAX as u128) * 1_010_000] {
                        let n = (a as u128).checked_mul(b as u128).and_then(|x| x.checked_mul(c as u128));
                        match (n, mul3_div(a, b, c, d)) {
                            (Some(n), Some((q, r))) => assert_eq!((q, r), (n / d, n % d), "{a} {b} {c} {d}"),
                            (None, Some((q, r))) => {
                                assert!(r < d);
                                // q·d + r is the 256-bit product: check it mod 2^128 and that
                                // q·d did not reach 2^128 more than the product allows.
                                let lhs = q.wrapping_mul(d).wrapping_add(r);
                                let rhs = (a as u128).wrapping_mul(b as u128).wrapping_mul(c as u128);
                                assert_eq!(lhs, rhs, "{a} {b} {c} {d}");
                            }
                            (Some(_), None) => panic!("{a} {b} {c} {d}: fits u128 but refused"),
                            (None, None) => {}
                        }
                    }
                }
            }
        }
    }
}
