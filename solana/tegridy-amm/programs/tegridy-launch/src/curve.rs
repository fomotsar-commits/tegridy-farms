//! Bonding-curve math — pure, `no_std`-friendly, and deliberately free of any
//! Solana or Anchor dependency so it can be unit-tested on the host with a plain
//! `cargo test` rather than a validator.
//!
//! # Model
//!
//! Constant product over *virtual* reserves — the Uniswap V2 invariant x*y=k applied to
//! synthetic reserves, which is the standard shape for a launch bonding curve:
//!
//! ```text
//!     k = sol_reserves * token_reserves
//! ```
//!
//! "Virtual" means the curve is seeded with reserves that do not correspond to
//! deposited capital. That is what gives a launch a sane opening price without
//! anyone having to provide liquidity first. Real deposits accumulate alongside
//! and are what actually back redemptions.
//!
//! # Rounding
//!
//! Every rounding decision favours the curve, never the trader:
//!   - tokens out on a buy  → round DOWN
//!   - lamports out on a sell → round DOWN
//!   - fees → round UP
//!
//! A trader can therefore never extract a wei of value by splitting an order into
//! many small ones; each split loses at least as much to truncation as it saves.
//! This is the standard defence against the "grind the rounding" attack and it is
//! the reason the tests below include a round-trip and a splitting property.

/// Basis-points denominator.
pub const BPS_DENOMINATOR: u64 = 10_000;

/// Hard ceiling on any fee the curve math charges: the opening fee's start, 50%.
/// Only [`opening_fee_bps`] reaches it; the config's trade fee is capped at the
/// pools' 4% (`MAX_TRADE_FEE_BPS` in lib.rs).
pub const MAX_FEE_BPS: u64 = OPENING_FEE_START_BPS;

/// The fee a buy pays at the moment its launch is created: 50% (owner, 2026-12-07).
pub const OPENING_FEE_START_BPS: u64 = 5_000;

/// Seconds the opening fee takes to fall to the launch's own trade fee.
pub const OPENING_FEE_WINDOW_SECS: i64 = 60;

/// How far a launch's listing price may sit from its final curve price, in bps.
///
/// 500 = ±5%. Config-time only, so it costs nothing at runtime. It is not a
/// restriction worth agonising over: the continuity target is proportional to
/// virtual SOL, so ANY target remains reachable by scaling the opening book with it
/// — the band only forbids combinations that are always bad for buyers.
///
/// Note the asymmetry in sensitivity: ±5% of price is roughly ±0.7% of the target,
/// so operators should take the number from [`continuity_target`] rather than
/// rounding by hand.
pub const PRICE_CONTINUITY_BAND_BPS: u64 = 500;

/// Hard ceiling on the platform reserve: the share of each launch's supply held
/// back from the curve for the protocol, in bps of total supply.
///
/// 10%, the same cap the EVM launcher enforces (`MAX_RESERVE_BPS`). The intended
/// value is 369 (3.69%); this is a backstop against a fat-fingered config, not a
/// target.
pub const MAX_PLATFORM_RESERVE_BPS: u64 = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CurveError {
    /// Arithmetic overflowed. Never expected — u128 intermediates make this
    /// unreachable for any realistic reserve size — but we surface it rather
    /// than wrap.
    Overflow,
    /// The curve cannot fill this trade (would drain a reserve to zero).
    InsufficientLiquidity,
    /// A zero-sized trade. Rejected so it cannot be used to spam state writes.
    ZeroAmount,
    /// Fee configured above `MAX_FEE_BPS`.
    FeeTooHigh,
    /// Creator fee share configured above 100%.
    ShareTooHigh,
    /// Platform reserve configured above `MAX_PLATFORM_RESERVE_BPS`.
    ReserveTooHigh,
}

/// The result of quoting a buy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuyQuote {
    /// Fee skimmed off the incoming lamports, before the curve sees them.
    pub fee_lamports: u64,
    /// Lamports that actually move along the curve (`lamports_in - fee`).
    pub lamports_to_curve: u64,
    /// Tokens the trader receives.
    pub tokens_out: u64,
}

/// The result of quoting a sell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SellQuote {
    /// Gross lamports the curve gives up, before fee.
    pub gross_lamports: u64,
    /// Fee skimmed from the proceeds.
    pub fee_lamports: u64,
    /// Lamports the trader actually receives (`gross - fee`).
    pub lamports_out: u64,
}

/// Fee, rounded UP so the protocol never loses a lamport to truncation.
///
/// Rounding up is the correct direction here: rounding down would let a trader
/// split one order into many sub-fee-sized orders and pay nothing at all.
#[inline]
pub fn fee_up(amount: u64, fee_bps: u64) -> Result<u64, CurveError> {
    if fee_bps > MAX_FEE_BPS {
        return Err(CurveError::FeeTooHigh);
    }
    if fee_bps == 0 {
        return Ok(0);
    }
    let num = (amount as u128)
        .checked_mul(fee_bps as u128)
        .ok_or(CurveError::Overflow)?;
    let d = BPS_DENOMINATOR as u128;
    // ceil(num / d) without a second division.
    let fee = num.div_ceil(d);
    u64::try_from(fee).map_err(|_| CurveError::Overflow)
}

/// How one trade's fee divides between the launch creator and the protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeSplit {
    /// The creator's cut, paid to `BondingCurve.creator` in the same trade.
    pub creator_lamports: u64,
    /// The protocol's cut, paid to `GlobalConfig.fee_recipient`.
    pub protocol_lamports: u64,
}

/// Split a trade fee between the launch creator and the protocol.
///
/// The creator's cut rounds DOWN and the protocol keeps the remainder, so the
/// two halves always sum to EXACTLY `fee` — the split can never mint or lose a
/// lamport relative to what the trade charged. Rounding toward the protocol
/// follows the module rule that truncation favours the house, never a party who
/// chooses their own trade size.
///
/// `creator_share_bps` is a share OF THE FEE (not of the trade): 5_000 sends
/// half the fee to the creator. Zero is legal and reproduces the pre-split
/// behaviour exactly; 10_000 sends the whole fee to the creator.
#[inline]
pub fn split_fee(fee: u64, creator_share_bps: u64) -> Result<FeeSplit, CurveError> {
    if creator_share_bps > BPS_DENOMINATOR {
        return Err(CurveError::ShareTooHigh);
    }
    // fee * share fits u128 trivially; the quotient is <= fee, so u64 holds it.
    let creator_lamports =
        ((fee as u128) * (creator_share_bps as u128) / (BPS_DENOMINATOR as u128)) as u64;
    // creator <= fee by construction, so plain subtraction cannot underflow.
    let protocol_lamports = fee - creator_lamports;
    Ok(FeeSplit {
        creator_lamports,
        protocol_lamports,
    })
}

/// The fee a BUY pays at chain time `now` on a launch created at `created_at` (both unix
/// seconds) whose own trade fee is `base_fee_bps`: 50% at creation, falling in a straight
/// line to `base_fee_bps` at 60 seconds, then `base_fee_bps`. Rounded UP, like every fee.
/// A clock that reads before the creation counts as the creation. Sells never pay it.
pub fn opening_fee_bps(base_fee_bps: u64, created_at: i64, now: i64) -> Result<u64, CurveError> {
    if base_fee_bps > MAX_FEE_BPS {
        return Err(CurveError::FeeTooHigh);
    }
    // i128: the difference of two i64 cannot overflow it.
    let elapsed = (now as i128) - (created_at as i128);
    if elapsed >= OPENING_FEE_WINDOW_SECS as i128 {
        return Ok(base_fee_bps);
    }
    let window = OPENING_FEE_WINDOW_SECS as u64;
    // 1..=60 seconds left; the premium is at most 5,000 * 60, far inside u64.
    let left = window - (elapsed.max(0) as u64);
    let premium = (OPENING_FEE_START_BPS - base_fee_bps) * left;
    Ok(base_fee_bps + premium.div_ceil(window))
}

/// Would crediting `amount` to an account currently holding `balance` leave it below
/// its own rent-exempt floor?
///
/// ## Why a fee decision lives in the math module
///
/// Because it is the one rule BOTH fee legs must apply identically, and they had
/// drifted: the creator leg carried the check and the protocol leg did not, so a
/// treasury at zero lamports reverted every trade under ~0.171 SOL — sells included,
/// which are the holders' only exit — with `InsufficientFundsForRent`, a runtime
/// fault that carries none of this program's error codes and reads as an RPC fault.
///
/// The band exists because Solana rejects an Uninitialized -> RentPaying transition:
/// an account at 0 lamports that receives less than `minimum_balance(data_len)` fails
/// the WHOLE transaction. `rent_floor` is that minimum, measured against the
/// recipient's own data length by the caller — a data-carrying PDA has a higher one.
///
/// What each leg does about a `true` here differs, and must: the creator's cut folds
/// into the protocol's (the trade's total is unchanged), while the protocol's has
/// nowhere to fold and is waived. Only the PREDICATE is shared. Keeping it here keeps
/// it host-testable with no validator, which is the whole reason this module has no
/// Solana dependency.
#[inline]
pub fn lands_in_rent_band(balance: u64, amount: u64, rent_floor: u64) -> Result<bool, CurveError> {
    if amount == 0 {
        return Ok(false);
    }
    let after = balance.checked_add(amount).ok_or(CurveError::Overflow)?;
    Ok(after < rent_floor)
}

/// Quote a buy: lamports in, tokens out.
///
/// `sol_reserves` / `token_reserves` are the *effective* (virtual + real)
/// reserves the curve is currently priced on.
pub fn quote_buy(
    sol_reserves: u64,
    token_reserves: u64,
    lamports_in: u64,
    fee_bps: u64,
) -> Result<BuyQuote, CurveError> {
    if lamports_in == 0 {
        return Err(CurveError::ZeroAmount);
    }
    if sol_reserves == 0 || token_reserves == 0 {
        return Err(CurveError::InsufficientLiquidity);
    }

    let fee_lamports = fee_up(lamports_in, fee_bps)?;
    // A trade so small the fee eats all of it would mint zero tokens while still
    // charging — reject rather than silently take the fee for nothing.
    let lamports_to_curve = lamports_in
        .checked_sub(fee_lamports)
        .ok_or(CurveError::Overflow)?;
    if lamports_to_curve == 0 {
        return Err(CurveError::ZeroAmount);
    }

    let x = sol_reserves as u128;
    let y = token_reserves as u128;
    let dx = lamports_to_curve as u128;

    // k = x*y ; y' = k / (x+dx) ; out = y - y'
    // Computed as out = (y * dx) / (x + dx), which is algebraically identical and
    // avoids forming k explicitly (k can be huge; this keeps intermediates small).
    let new_x = x.checked_add(dx).ok_or(CurveError::Overflow)?;
    let numerator = y.checked_mul(dx).ok_or(CurveError::Overflow)?;
    // Truncating division = rounds DOWN = favours the curve.
    let tokens_out_u128 = numerator / new_x;

    let tokens_out = u64::try_from(tokens_out_u128).map_err(|_| CurveError::Overflow)?;
    if tokens_out == 0 {
        return Err(CurveError::ZeroAmount);
    }
    // Cannot hand out the entire reserve — that would leave k undefined.
    if tokens_out >= token_reserves {
        return Err(CurveError::InsufficientLiquidity);
    }

    Ok(BuyQuote {
        fee_lamports,
        lamports_to_curve,
        tokens_out,
    })
}

/// Quote a sell: tokens in, lamports out.
pub fn quote_sell(
    sol_reserves: u64,
    token_reserves: u64,
    tokens_in: u64,
    fee_bps: u64,
) -> Result<SellQuote, CurveError> {
    if tokens_in == 0 {
        return Err(CurveError::ZeroAmount);
    }
    if sol_reserves == 0 || token_reserves == 0 {
        return Err(CurveError::InsufficientLiquidity);
    }

    let x = sol_reserves as u128;
    let y = token_reserves as u128;
    let dy = tokens_in as u128;

    // out = (x * dy) / (y + dy) — the mirror of the buy branch.
    let new_y = y.checked_add(dy).ok_or(CurveError::Overflow)?;
    let numerator = x.checked_mul(dy).ok_or(CurveError::Overflow)?;
    let gross_u128 = numerator / new_y; // rounds DOWN, favours the curve

    let gross_lamports = u64::try_from(gross_u128).map_err(|_| CurveError::Overflow)?;
    if gross_lamports == 0 {
        return Err(CurveError::ZeroAmount);
    }
    if gross_lamports >= sol_reserves {
        return Err(CurveError::InsufficientLiquidity);
    }

    let fee_lamports = fee_up(gross_lamports, fee_bps)?;
    let lamports_out = gross_lamports
        .checked_sub(fee_lamports)
        .ok_or(CurveError::Overflow)?;
    // A sell whose whole proceeds are eaten by the fee pays the seller NOTHING while
    // still moving their tokens onto the curve and still splitting a fee. `quote_buy`
    // rejects its mirror image of this (`lamports_to_curve == 0`); this path used to
    // return Ok. Reachable at any non-zero fee whenever `gross` rounds to the fee
    // itself — at 100 bps, whenever `gross == 1`. The loss is the trader's, so it is a
    // consistency defect rather than an extraction path, but an asymmetry a later
    // reader would assume was deliberate is worth a lamport of arithmetic to remove.
    if lamports_out == 0 {
        return Err(CurveError::ZeroAmount);
    }

    Ok(SellQuote {
        gross_lamports,
        fee_lamports,
        lamports_out,
    })
}

/// The largest `lamports_in` that moves real SOL reserves exactly to
/// `target_real_sol` and no further.
///
/// This exists for the graduation edge: a buy that would push the curve past its
/// graduation threshold must be CAPPED at the threshold, not rejected and not
/// allowed to overshoot. Rejecting would make the final buy unfillable (a
/// permanent stall one lamport from graduating); overshooting would let the last
/// buyer size the migrated pool. The caller fills `capped` and refunds the rest.
///
/// Returns `None` when the curve has already reached the target.
pub fn lamports_until_target(
    real_sol_reserves: u64,
    target_real_sol: u64,
    fee_bps: u64,
) -> Result<Option<u64>, CurveError> {
    if real_sol_reserves >= target_real_sol {
        return Ok(None);
    }
    let remaining_to_curve = target_real_sol
        .checked_sub(real_sol_reserves)
        .ok_or(CurveError::Overflow)?;

    // `remaining_to_curve` is post-fee. Gross it back up so the caller charges the
    // fee on the full amount: gross = ceil(net * BPS / (BPS - fee_bps)).
    if fee_bps >= BPS_DENOMINATOR {
        return Err(CurveError::FeeTooHigh);
    }
    let denom = (BPS_DENOMINATOR - fee_bps) as u128;
    let gross = (remaining_to_curve as u128)
        .checked_mul(BPS_DENOMINATOR as u128)
        .ok_or(CurveError::Overflow)?
        .div_ceil(denom);

    Ok(Some(u64::try_from(gross).map_err(|_| CurveError::Overflow)?))
}

/// Split a launch's total supply into what the curve may sell and what is held
/// back for the protocol. Returns `(curve_supply, reserve)`, which always sum to
/// `total_supply` exactly.
///
/// The reserve rounds DOWN, exactly as the EVM launcher's
/// `TOTAL_SUPPLY * reserveBps / BPS` does, so the curve keeps any rounding dust.
///
/// ## Why every economic check takes the CURVE supply, not the total
///
/// The reserve is paid to the treasury at `create_launch` and is never in
/// `real_token_reserves`: the curve never sells it and migration never deposits
/// it. So as far as pricing,
/// reachability and the listing price are concerned, the launch has
/// `curve_supply` tokens, and checking against the total would pass configs that
/// list above the curve's final price. At 369 bps an unretuned config reads
/// 10,488 bps against a 10,500 ceiling — inside the band, so nothing would warn.
///
/// Scaling `initial_virtual_token` by the same `(1 - bps)` leaves the continuity
/// target, and so the SOL raised, unchanged; see the tests below.
#[inline]
pub fn curve_supply(total_supply: u64, reserve_bps: u64) -> Result<(u64, u64), CurveError> {
    if reserve_bps > MAX_PLATFORM_RESERVE_BPS {
        return Err(CurveError::ReserveTooHigh);
    }
    // total * bps fits u128 trivially, and the quotient is at most total / 10, so
    // it fits u64 and the subtraction cannot underflow.
    let reserve =
        ((total_supply as u128) * (reserve_bps as u128) / (BPS_DENOMINATOR as u128)) as u64;
    Ok((total_supply - reserve, reserve))
}

/// The most real SOL a curve can EVER accumulate, given its opening parameters.
///
/// This bound exists because the curve prices on `virtual + real` reserves on
/// **both** legs. Starting from `k = V_s · (V_t + S)`, the token leg bottoms out
/// at `V_t` once the whole supply `S` has been bought, so the SOL leg tops out at
/// `k / V_t` — i.e. real SOL is capped at:
///
/// ```text
///     V_s · S / V_t
/// ```
///
/// ## What this value IS, and what it is not
///
/// It is a **conservative estimate of the reachable maximum**, safe to use on the
/// strict side of a `required < ceiling` gate and nowhere else.
///
/// It was documented, and tested, as an EXCLUSIVE UPPER BOUND on realised real SOL.
/// That is false. Every buy rounds tokens out DOWN, and the truncated dust stays on
/// the curve, so a sequence of small buys extracts less token per lamport than the
/// closed form assumes and real SOL walks straight past this number. `Vs = Vt = S =
/// 10` returns 10, and buys of 3, 7 then 2 — each one passing `quote_buy` and the
/// caller's real-token check exactly as the program applies them — land on real SOL
/// 12, twenty percent above the "bound", with real tokens at 0.
///
/// Nothing downstream is unsafe, because understating a ceiling makes a
/// `required < ceiling` comparison STRICTER, not looser, and `buy` independently caps
/// the raise at `target + reserve`. But do not weaken that comparison, do not use this
/// as a solvency bound, and do not re-document it as exclusive: a load-bearing
/// invariant written backwards with a green test under it is worse than no invariant.
///
/// # Why this is a safety check, not a curiosity
///
/// A graduation target set above this bound produces a launch that can **never
/// graduate**. Buyers keep paying in until the token reserve runs down, `buy`
/// then fails on the reserve check, and `graduate` never qualifies. Holders can
/// still sell out, so it is not a fund-loss bug — but the launch is permanently
/// dead and can never reach the AMM, which is the entire point of the product.
/// Configuration must be rejected up front rather than discovered by a launch
/// that silently cannot finish.
pub fn max_reachable_real_sol(
    virtual_sol: u64,
    virtual_token: u64,
    token_supply: u64,
) -> Result<u64, CurveError> {
    if virtual_sol == 0 || virtual_token == 0 || token_supply == 0 {
        return Err(CurveError::ZeroAmount);
    }
    let numerator = (virtual_sol as u128)
        .checked_mul(token_supply as u128)
        .ok_or(CurveError::Overflow)?;
    // Round DOWN: this is used as a ceiling to compare a target against, so
    // understating it keeps the check conservative.
    let max = numerator / (virtual_token as u128);
    u64::try_from(max).map_err(|_| CurveError::Overflow)
}

/// Integer square root by Newton's method. No float, no dependencies.
fn isqrt_u128(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    // Seed with n/2 + 1, NOT (n+1)/2: the latter overflows at u128::MAX, which in
    // release wraps to 0 and then divides by zero on the first iteration. Our inputs
    // never come close, but a latent panic in a helper is not worth keeping.
    //
    // The invariant that makes the loop overflow-free is x >= sqrt(n), so
    // n/x <= sqrt(n) <= x and therefore x + n/x <= 2x, which cannot exceed the seed.
    let mut x = n / 2 + 1;
    let mut y = (x + n / x) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

/// Ratio of the pool's opening price to the curve's final price, in bps.
///
/// `10_000` means a launch lists at exactly the price its last curve buyer paid.
///
/// # Why this is not a curiosity either
///
/// The curve prices on `virtual + real` on both legs, but the pool is seeded with
/// **real reserves only** — `graduation_target` SOL against every unsold token. Those
/// two prices coincide for exactly one target, and away from it the token GAPS the
/// instant it lists. At this repo's original parameters (30 virtual SOL, a 2 SOL
/// target) the pool opened at 14% of the curve's final price: a ~7x instant drop,
/// indistinguishable from a rug to everyone holding it, with nothing stolen.
///
/// The migration reserve counts. It is raised from traders on top of the target, so
/// the curve keeps selling tokens while it accrues — but only the target is deposited.
/// Ignoring it silently misprices every launch that uses one.
///
/// Continuity is `(Vs + T + R)² · Vt = Vs · (Vt + S) · (Vs + R)`; see
/// [`continuity_target`] for the target that satisfies it.
pub fn graduation_price_ratio_bps(
    virtual_sol: u64,
    virtual_token: u64,
    token_supply: u64,
    graduation_target: u64,
    migration_reserve: u64,
) -> Result<u64, CurveError> {
    if virtual_sol == 0 || virtual_token == 0 || token_supply == 0 || graduation_target == 0 {
        return Err(CurveError::ZeroAmount);
    }
    let vs = virtual_sol as u128;
    let vt = virtual_token as u128;
    let s = token_supply as u128;
    let t = graduation_target as u128;
    let r = migration_reserve as u128;

    // k is fixed by the opening book: k = Vs · (Vt + S).
    let k = vs
        .checked_mul(vt.checked_add(s).ok_or(CurveError::Overflow)?)
        .ok_or(CurveError::Overflow)?;
    // State at migration: the curve has taken in target AND reserve.
    let x = vs
        .checked_add(t)
        .ok_or(CurveError::Overflow)?
        .checked_add(r)
        .ok_or(CurveError::Overflow)?;
    let y = k / x;
    // Unsold tokens — everything the pool receives. Zero or negative means the
    // target is past the curve's reach; `max_reachable_real_sol` owns that check.
    let remaining = y
        .checked_sub(vt)
        .ok_or(CurveError::InsufficientLiquidity)?;
    if remaining == 0 {
        return Err(CurveError::InsufficientLiquidity);
    }

    // pool/curve = [T / remaining] / [x / y] = T·y / (remaining·x)
    let num = t
        .checked_mul(y)
        .ok_or(CurveError::Overflow)?
        .checked_mul(BPS_DENOMINATOR as u128)
        .ok_or(CurveError::Overflow)?;
    let den = remaining.checked_mul(x).ok_or(CurveError::Overflow)?;
    u64::try_from(num / den).map_err(|_| CurveError::Overflow)
}

/// The graduation target that lists a launch at exactly its final curve price.
///
/// Solves `S·Vs² − Vs·(2·Vt·(T+R) − (Vt+S)·R) − Vt·(T+R)² = 0` rearranged for `T`:
/// `T = sqrt( Vs·(Vt+S)·(Vs+R) / Vt ) − Vs − R`.
///
/// Advisory — [`graduation_price_ratio_bps`] is the authoritative check. Operators
/// need this because the band is unforgiving in the target: a ±5% price tolerance is
/// only about ±0.7% in `T`, so nobody is going to land it by picking a round number.
pub fn continuity_target(
    virtual_sol: u64,
    virtual_token: u64,
    token_supply: u64,
    migration_reserve: u64,
) -> Result<u64, CurveError> {
    if virtual_sol == 0 || virtual_token == 0 || token_supply == 0 {
        return Err(CurveError::ZeroAmount);
    }
    let vs = virtual_sol as u128;
    let vt = virtual_token as u128;
    let s = token_supply as u128;
    let r = migration_reserve as u128;

    // Divide before the second multiply so large books do not overflow.
    let scaled = vs
        .checked_mul(vt.checked_add(s).ok_or(CurveError::Overflow)?)
        .ok_or(CurveError::Overflow)?
        / vt;
    let inner = scaled
        .checked_mul(vs.checked_add(r).ok_or(CurveError::Overflow)?)
        .ok_or(CurveError::Overflow)?;
    let x = isqrt_u128(inner);
    let t = x
        .checked_sub(vs)
        .and_then(|v| v.checked_sub(r))
        .ok_or(CurveError::InsufficientLiquidity)?;
    u64::try_from(t).map_err(|_| CurveError::Overflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOL: u64 = 1_000_000_000;
    // A plausible opening book: 30 virtual SOL against 1.07B tokens.
    const V_SOL: u64 = 30 * SOL;
    const V_TOK: u64 = 1_073_000_000_000_000;

    #[test]
    fn buy_returns_tokens_and_charges_fee() {
        let q = quote_buy(V_SOL, V_TOK, SOL, 100).unwrap();
        assert_eq!(q.fee_lamports, SOL / 100);
        assert_eq!(q.lamports_to_curve, SOL - q.fee_lamports);
        assert!(q.tokens_out > 0);
        assert!(q.tokens_out < V_TOK);
    }

    #[test]
    fn zero_fee_sends_everything_to_the_curve() {
        let q = quote_buy(V_SOL, V_TOK, SOL, 0).unwrap();
        assert_eq!(q.fee_lamports, 0);
        assert_eq!(q.lamports_to_curve, SOL);
    }

    #[test]
    fn price_rises_as_the_curve_fills() {
        // The same spend must buy strictly fewer tokens once reserves have moved.
        let first = quote_buy(V_SOL, V_TOK, SOL, 0).unwrap();
        let later = quote_buy(V_SOL + 10 * SOL, V_TOK - first.tokens_out, SOL, 0).unwrap();
        assert!(
            later.tokens_out < first.tokens_out,
            "price must increase along the curve: {} !< {}",
            later.tokens_out,
            first.tokens_out
        );
    }

    /// The core anti-extraction property. Buying then immediately selling back
    /// must never return more than was put in — with zero fee it may at best
    /// break even minus truncation dust.
    #[test]
    fn round_trip_never_profits() {
        for spend in [SOL / 1000, SOL, 5 * SOL, 25 * SOL] {
            let buy = quote_buy(V_SOL, V_TOK, spend, 0).unwrap();
            let sol_after = V_SOL + buy.lamports_to_curve;
            let tok_after = V_TOK - buy.tokens_out;
            let sell = quote_sell(sol_after, tok_after, buy.tokens_out, 0).unwrap();
            assert!(
                sell.lamports_out <= spend,
                "round trip profited: put in {}, got back {}",
                spend,
                sell.lamports_out
            );
        }
    }

    /// Splitting a buy into many small buys must not beat one large buy. If it
    /// did, the curve would be farmable by order-slicing.
    #[test]
    fn splitting_a_buy_never_beats_one_shot() {
        let total = 10 * SOL;
        let one_shot = quote_buy(V_SOL, V_TOK, total, 0).unwrap().tokens_out;

        let mut sol = V_SOL;
        let mut tok = V_TOK;
        let mut acc: u64 = 0;
        for _ in 0..10 {
            let q = quote_buy(sol, tok, total / 10, 0).unwrap();
            sol += q.lamports_to_curve;
            tok -= q.tokens_out;
            acc += q.tokens_out;
        }
        assert!(
            acc <= one_shot,
            "slicing beat one-shot: {} > {}",
            acc,
            one_shot
        );
    }

    /// Fees round up, so slicing cannot dodge them either.
    #[test]
    fn fee_rounds_up_so_dust_trades_still_pay() {
        // 1 lamport at 1 bps would be 0.0001 → must still charge 1.
        assert_eq!(fee_up(1, 1).unwrap(), 1);
        assert_eq!(fee_up(0, 100).unwrap(), 0);
        assert_eq!(fee_up(10_000, 100).unwrap(), 100);
        // Exactly divisible must NOT be pushed to the next lamport.
        assert_eq!(fee_up(20_000, 100).unwrap(), 200);
    }

    /// The split invariant: creator + protocol == fee, for every share, always.
    /// A split that loses or mints even one lamport would silently desync the
    /// curve's balance from its accounting.
    #[test]
    fn split_fee_conserves_every_lamport() {
        for fee in [0u64, 1, 7, 99, 10_000, 123_457, u64::MAX / BPS_DENOMINATOR] {
            for share in [0u64, 1, 2_500, 5_000, 7_499, 9_999, 10_000] {
                let s = split_fee(fee, share).unwrap();
                assert_eq!(
                    s.creator_lamports + s.protocol_lamports,
                    fee,
                    "split lost/minted lamports at fee={fee} share={share}"
                );
            }
        }
    }

    /// Creator rounds DOWN; the protocol keeps the remainder.
    #[test]
    fn split_fee_rounds_toward_the_protocol() {
        // 3 lamports at 50%: creator gets 1 (1.5 floored), protocol gets 2.
        let s = split_fee(3, 5_000).unwrap();
        assert_eq!(s.creator_lamports, 1);
        assert_eq!(s.protocol_lamports, 2);
        // 1 lamport at 99.99%: still floors to 0 — dust never leaks to the creator.
        let s = split_fee(1, 9_999).unwrap();
        assert_eq!(s.creator_lamports, 0);
        assert_eq!(s.protocol_lamports, 1);
    }

    /// Zero share reproduces pre-split behaviour; full share hands the fee over.
    #[test]
    fn split_fee_endpoints() {
        let s = split_fee(10_000, 0).unwrap();
        assert_eq!((s.creator_lamports, s.protocol_lamports), (0, 10_000));
        let s = split_fee(10_000, 10_000).unwrap();
        assert_eq!((s.creator_lamports, s.protocol_lamports), (10_000, 0));
    }

    #[test]
    fn split_fee_share_above_100pct_is_rejected() {
        assert_eq!(
            split_fee(10_000, BPS_DENOMINATOR + 1),
            Err(CurveError::ShareTooHigh)
        );
    }

    #[test]
    fn fee_above_ceiling_is_rejected() {
        assert_eq!(fee_up(SOL, MAX_FEE_BPS + 1), Err(CurveError::FeeTooHigh));
        assert_eq!(
            quote_buy(V_SOL, V_TOK, SOL, MAX_FEE_BPS + 1),
            Err(CurveError::FeeTooHigh)
        );
    }

    #[test]
    fn zero_and_empty_are_rejected() {
        assert_eq!(quote_buy(V_SOL, V_TOK, 0, 0), Err(CurveError::ZeroAmount));
        assert_eq!(quote_sell(V_SOL, V_TOK, 0, 0), Err(CurveError::ZeroAmount));
        assert_eq!(
            quote_buy(0, V_TOK, SOL, 0),
            Err(CurveError::InsufficientLiquidity)
        );
        assert_eq!(
            quote_sell(V_SOL, 0, 1, 0),
            Err(CurveError::InsufficientLiquidity)
        );
    }

    /// A buy whose entire input is consumed by the fee must revert, not silently
    /// pocket the fee and mint nothing.
    #[test]
    fn dust_buy_fully_eaten_by_fee_reverts() {
        assert_eq!(quote_buy(V_SOL, V_TOK, 1, 10_000), Err(CurveError::FeeTooHigh));
        // At the max legal fee, 1 lamport rounds entirely to fee → nothing reaches
        // the curve → reject.
        assert_eq!(quote_buy(V_SOL, V_TOK, 1, MAX_FEE_BPS), Err(CurveError::ZeroAmount));
    }

    /// The reserve can never be fully drained — but NOT because the guard trips.
    /// `out = y*dx/(x+dx)` approaches `y` asymptotically and never reaches it, so
    /// the protection is the curve itself. (An earlier version of this test
    /// asserted `InsufficientLiquidity` on a huge buy; that was wrong — a spend of
    /// u64::MAX/4 against a 1,000-token reserve legitimately returns 999. The
    /// `tokens_out >= token_reserves` check in `quote_buy` is therefore
    /// belt-and-braces against a future change to the formula or its rounding,
    /// not a live branch. Kept deliberately: it is nearly free and this is a
    /// fund-holding path.)
    #[test]
    fn can_never_take_the_entire_token_reserve() {
        for reserves in [1_000u64, 1_000_000, V_TOK] {
            for spend in [u64::MAX / 4, u64::MAX / 2] {
                let q = quote_buy(V_SOL, reserves, spend, 0).unwrap();
                assert!(
                    q.tokens_out < reserves,
                    "drained the reserve: took {} of {}",
                    q.tokens_out,
                    reserves
                );
            }
        }
    }

    #[test]
    fn extreme_reserves_do_not_overflow() {
        // u64::MAX-scale reserves must still resolve through the u128 intermediates.
        let q = quote_buy(u64::MAX / 2, u64::MAX / 2, SOL, 0);
        assert!(q.is_ok(), "large reserves overflowed: {q:?}");
    }

    #[test]
    fn target_cap_grosses_up_the_fee() {
        // 10 SOL still needed, 1% fee → gross must exceed 10 SOL so that the
        // post-fee amount lands exactly on target.
        let gross = lamports_until_target(0, 10 * SOL, 100).unwrap().unwrap();
        assert!(gross > 10 * SOL);
        let fee = fee_up(gross, 100).unwrap();
        assert!(
            gross - fee >= 10 * SOL,
            "net {} fell short of target {}",
            gross - fee,
            10 * SOL
        );
    }

    #[test]
    fn target_cap_is_none_once_reached() {
        assert_eq!(lamports_until_target(10 * SOL, 10 * SOL, 100).unwrap(), None);
        assert_eq!(lamports_until_target(11 * SOL, 10 * SOL, 100).unwrap(), None);
    }

    /// At realistic scale the estimate holds and is tight — which is the only thing
    /// the config check needs from it.
    ///
    /// This test used to be titled `max_reachable_sol_is_a_true_ceiling` and was cited
    /// as PROOF that the returned value is an exclusive upper bound on realised real
    /// SOL. It is not proof of that, and cannot be: it walks a book of 30 virtual SOL
    /// against 1.073e15 virtual tokens in 0.1 SOL steps, where the per-buy truncation
    /// that actually breaks the bound is far below one lamport. See
    /// [`rounding_carries_real_sol_above_the_estimate`] for the case that does break
    /// it, and `max_reachable_real_sol`'s doc comment for what the value really is.
    #[test]
    fn max_reachable_sol_holds_and_is_tight_at_realistic_scale() {
        let supply: u64 = 1_000_000_000_000_000;
        let predicted = max_reachable_real_sol(V_SOL, V_TOK, supply).unwrap();

        let mut eff_sol = V_SOL;
        let mut eff_tok = V_TOK + supply;
        let mut real_sol: u64 = 0;
        let mut real_tok = supply;

        // Step size matters: a quote is computed against EFFECTIVE (virtual+real)
        // token reserves but can only be paid out of REAL ones, so an over-large
        // buy quotes more tokens than exist and is rejected outright. Walk the
        // curve in small steps instead — which is also how it fills in practice.
        for _ in 0..5_000 {
            let spend = SOL / 10;
            let q = match quote_buy(eff_sol, eff_tok, spend, 0) {
                Ok(q) => q,
                Err(_) => break,
            };
            if q.tokens_out > real_tok {
                break;
            }
            eff_sol += q.lamports_to_curve;
            eff_tok -= q.tokens_out;
            real_sol += q.lamports_to_curve;
            real_tok -= q.tokens_out;
        }

        assert!(
            real_sol <= predicted,
            "accumulated {} exceeded the predicted ceiling {}",
            real_sol,
            predicted
        );
        // And the bound should be tight enough to be useful, not vacuous.
        assert!(
            real_sol * 2 > predicted,
            "ceiling {} is far above what is actually reachable ({}) — too loose to be a useful check",
            predicted,
            real_sol
        );
    }

    /// THE COUNTEREXAMPLE. `max_reachable_real_sol` is documented as a conservative
    /// ESTIMATE, not an exclusive bound, and this is why: replay the exact loop the
    /// program applies — `quote_buy`, then the caller's `tokens_out <=
    /// real_token_reserves` check — at reserves small enough that per-buy truncation
    /// is visible, and real SOL finishes ABOVE the returned value with real tokens at
    /// zero.
    ///
    /// Pinned as a test rather than left in prose because the previous test's name
    /// asserted the opposite and nothing contradicted it. Nothing downstream is
    /// unsafe — understating a ceiling only tightens `required < ceiling` — but if
    /// this ever starts passing as an inequality the other way, the doc comment on
    /// `max_reachable_real_sol` needs rewriting, not this test.
    #[test]
    fn rounding_carries_real_sol_above_the_estimate() {
        // Vs = Vt = S = 10: the smallest book where a single lamport of truncation is
        // a meaningful fraction of the trade.
        let (v_sol, v_tok, supply) = (10u64, 10u64, 10u64);
        let estimate = max_reachable_real_sol(v_sol, v_tok, supply).unwrap();
        assert_eq!(estimate, 10, "fixture drifted; the rest of this test assumes 10");

        let mut eff_sol = v_sol;
        let mut eff_tok = v_tok + supply;
        let mut real_sol = 0u64;
        let mut real_tok = supply;

        for spend in [3u64, 7, 2] {
            let q = quote_buy(eff_sol, eff_tok, spend, 0).expect("buy must be quotable");
            assert!(
                q.tokens_out <= real_tok,
                "the program's own real-token check would have rejected this buy"
            );
            eff_sol += q.lamports_to_curve;
            eff_tok -= q.tokens_out;
            real_sol += q.lamports_to_curve;
            real_tok -= q.tokens_out;
        }

        assert_eq!(real_tok, 0, "the walk must exhaust the real token reserve");
        assert!(
            real_sol > estimate,
            "expected realised real SOL ({}) to exceed the estimate ({}) — if this now \
             holds the other way the estimate's doc comment must be re-derived, not relaxed",
            real_sol,
            estimate
        );
    }

    #[test]
    fn max_reachable_sol_scales_as_the_formula_says() {
        // Use a supply that divides exactly, so the relationship is not obscured
        // by truncation. (Asserting floor(2x) == 2*floor(x) on arbitrary inputs
        // is simply false — an earlier version of this test made that mistake and
        // failed 55 vs 54.)
        let v_tok: u64 = 1_000_000_000_000;
        let v_sol: u64 = 10 * SOL;
        let supply: u64 = 2_000_000_000_000;

        let a = max_reachable_real_sol(v_sol, v_tok, supply).unwrap();
        assert_eq!(a, v_sol * 2, "V_s * S / V_t with S = 2*V_t must be 2*V_s");

        // Doubling the virtual SOL leg doubles the ceiling.
        assert_eq!(max_reachable_real_sol(v_sol * 2, v_tok, supply).unwrap(), a * 2);
        // Doubling the virtual TOKEN leg halves it.
        assert_eq!(max_reachable_real_sol(v_sol, v_tok * 2, supply).unwrap(), a / 2);
    }

    #[test]
    fn max_reachable_sol_rejects_degenerate_input() {
        assert_eq!(
            max_reachable_real_sol(0, V_TOK, 1),
            Err(CurveError::ZeroAmount)
        );
        assert_eq!(
            max_reachable_real_sol(V_SOL, 0, 1),
            Err(CurveError::ZeroAmount)
        );
        assert_eq!(
            max_reachable_real_sol(V_SOL, V_TOK, 0),
            Err(CurveError::ZeroAmount)
        );
    }

    #[test]
    fn sell_mirrors_buy_direction() {
        // Selling into a bigger token reserve yields less per token.
        let a = quote_sell(V_SOL, V_TOK, 1_000_000_000, 0).unwrap();
        let b = quote_sell(V_SOL, V_TOK * 2, 1_000_000_000, 0).unwrap();
        assert!(b.lamports_out < a.lamports_out);
    }

    // ── graduation price continuity ──────────────────────────────────────────

    const SUPPLY: u64 = 1_000_000_000_000_000;

    /// The defect this check exists to prevent, pinned as a number.
    ///
    /// 30 virtual SOL with a 2 SOL target — the parameters this repo's rehearsal
    /// actually used — opens the pool at ~14% of the curve's final price. Nothing is
    /// stolen; the pool simply receives every unsold token against 2 SOL. To anyone
    /// holding it, it is a ~7x drop at listing.
    #[test]
    fn the_original_parameters_gapped_badly() {
        let r = graduation_price_ratio_bps(30 * SOL, V_TOK, SUPPLY, 2 * SOL, SOL / 4).unwrap();
        assert!(r < 2_000, "expected a severe gap, got {r} bps");
    }

    #[test]
    fn continuity_target_lists_at_the_curve_price() {
        for &(vs, reserve) in &[
            (30 * SOL, SOL / 2),
            (5 * SOL, SOL / 4),
            (100 * SOL, 0),
            (7 * SOL, 3 * SOL),
        ] {
            let t = continuity_target(vs, V_TOK, SUPPLY, reserve).unwrap();
            let r = graduation_price_ratio_bps(vs, V_TOK, SUPPLY, t, reserve).unwrap();
            assert!(
                (9_900..=10_100).contains(&r),
                "vs={vs} reserve={reserve}: target {t} gave {r} bps"
            );
        }
    }

    /// The reserve is raised from traders too, so the curve keeps selling while it
    /// accrues — but only the target is deposited. A check that ignored it would
    /// misprice every launch that uses one.
    #[test]
    fn the_migration_reserve_moves_the_continuity_target() {
        let a = continuity_target(30 * SOL, V_TOK, SUPPLY, 0).unwrap();
        let b = continuity_target(30 * SOL, V_TOK, SUPPLY, 5 * SOL).unwrap();
        assert!(b < a, "a larger reserve must lower the target: {a} vs {b}");
        // And pricing at the reserve-blind target really is outside a 5% band.
        let r = graduation_price_ratio_bps(30 * SOL, V_TOK, SUPPLY, a, 5 * SOL).unwrap();
        assert!(!(9_500..=10_500).contains(&r), "expected out of band, got {r}");
    }

    #[test]
    fn ratio_rises_monotonically_with_the_target() {
        let mut prev = 0;
        for mult in 1..=10u64 {
            let r =
                graduation_price_ratio_bps(30 * SOL, V_TOK, SUPPLY, mult * SOL, 0).unwrap();
            assert!(r > prev, "not monotonic at {mult} SOL: {r} <= {prev}");
            prev = r;
        }
    }

    #[test]
    fn continuity_target_always_sits_under_the_reachable_ceiling() {
        // If these could conflict, the two config checks would be jointly
        // unsatisfiable and no launch could ever be configured.
        for &vs in &[SOL, 5 * SOL, 30 * SOL, 500 * SOL] {
            let t = continuity_target(vs, V_TOK, SUPPLY, 0).unwrap();
            let ceiling = max_reachable_real_sol(vs, V_TOK, SUPPLY).unwrap();
            assert!(t < ceiling, "vs={vs}: target {t} >= ceiling {ceiling}");
        }
    }

    #[test]
    fn isqrt_is_exact_on_perfect_squares_and_never_overshoots() {
        for n in [0u128, 1, 2, 3, 4, 99, 100, 101, 1 << 60, u128::MAX] {
            let r = isqrt_u128(n);
            assert!(r.saturating_mul(r) <= n, "overshoot at {n}");
            let next = r + 1;
            assert!(next.checked_mul(next).map_or(true, |v| v > n), "undershoot at {n}");
        }
    }

    // ── The rent band ─────────────────────────────────────────────────────────
    //
    // `minimum_balance(0)` on mainnet. Written as a literal rather than derived,
    // because the point of these cases is the exact threshold the SVM enforces.
    const ZERO_DATA_FLOOR: u64 = 890_880;

    /// A drained treasury (or creator wallet) is the reachable state, and it is what
    /// used to revert every small trade — sells included.
    #[test]
    fn a_credit_into_an_empty_account_below_the_floor_is_in_the_band() {
        assert_eq!(
            lands_in_rent_band(0, ZERO_DATA_FLOOR - 1, ZERO_DATA_FLOOR),
            Ok(true)
        );
        // Exactly the floor lands ON rent exemption, which is legal.
        assert_eq!(
            lands_in_rent_band(0, ZERO_DATA_FLOOR, ZERO_DATA_FLOOR),
            Ok(false)
        );
    }

    /// The common case: an already-funded recipient is never in the band, so no
    /// trade on a healthy venue is ever altered by either leg's guard.
    #[test]
    fn an_already_rent_exempt_account_is_never_in_the_band() {
        for credit in [1u64, 7, 1_000, 5_000_000_000] {
            assert_eq!(
                lands_in_rent_band(ZERO_DATA_FLOOR, credit, ZERO_DATA_FLOOR),
                Ok(false),
                "a funded recipient must not have its fee touched (credit {credit})"
            );
        }
    }

    /// A zero credit is not a transition at all — reporting it as banded would waive
    /// or fold nothing while suggesting something happened.
    #[test]
    fn a_zero_credit_is_not_in_the_band() {
        assert_eq!(lands_in_rent_band(0, 0, ZERO_DATA_FLOOR), Ok(false));
    }

    /// A data-carrying recipient has a proportionally higher floor, so the same
    /// credit can be deliverable to one account and banded for another. The caller
    /// supplies the floor precisely so this stays true.
    #[test]
    fn the_floor_is_the_callers_to_choose() {
        let big_floor = ZERO_DATA_FLOOR * 5;
        assert_eq!(lands_in_rent_band(0, ZERO_DATA_FLOOR, big_floor), Ok(true));
        assert_eq!(lands_in_rent_band(0, big_floor, big_floor), Ok(false));
    }

    #[test]
    fn a_credit_that_would_overflow_the_recipient_fails_closed() {
        assert_eq!(
            lands_in_rent_band(u64::MAX, 1, ZERO_DATA_FLOOR),
            Err(CurveError::Overflow)
        );
    }

    /// THE FEE-EATS-EVERYTHING SELL. A sell whose gross rounds down to the fee itself
    /// paid the seller nothing while still moving their tokens onto the curve and
    /// still splitting a fee to the creator and treasury. `quote_buy` has always
    /// rejected the mirror case; this path returned Ok.
    #[test]
    fn a_sell_whose_whole_proceeds_are_eaten_by_the_fee_is_rejected() {
        // Reserves at the live graduation point, where a 35,472-unit sell quotes
        // gross = 1 and, at 100 bps, fee = 1.
        let eff_sol: u64 = 41_871_942_308;
        let eff_tok: u64 = 1_485_242_000_000_000;

        let gross_one = (eff_sol as u128 * 35_472u128) / (eff_tok as u128 + 35_472u128);
        assert_eq!(gross_one, 1, "fixture drifted; this case needs gross == 1");

        assert_eq!(
            quote_sell(eff_sol, eff_tok, 35_472, 100),
            Err(CurveError::ZeroAmount)
        );
        // With no fee the same sell is fine — the rejection is about the fee eating
        // the proceeds, not about the size.
        assert!(quote_sell(eff_sol, eff_tok, 35_472, 0).is_ok());
    }

    /// `migrate_to_amm` now gates on `real_sol_reserves >= target + reserve` rather
    /// than on the target alone. That is only safe if the buy path can actually reach
    /// the sum — otherwise every launch would stall one gate short of graduating.
    ///
    /// Replays the cap the handler applies (`lamports_until_target` against
    /// `target + reserve`) and asserts the raise lands EXACTLY on the ceiling: not
    /// under it, which would make the new gate unsatisfiable, and not over it, which
    /// would let the last buyer size the migrated pool.
    #[test]
    fn the_buy_cap_lands_exactly_on_target_plus_reserve() {
        const TARGET: u64 = 11_621_942_308;
        const RESERVE: u64 = 250_000_000;
        const FEE_BPS: u64 = 100;
        let ceiling = TARGET + RESERVE;

        let mut real_sol = 0u64;
        let mut eff_sol = V_SOL;
        let mut eff_tok = V_TOK + SUPPLY;
        let mut real_tok = SUPPLY;

        for _ in 0..10_000 {
            let limit = match lamports_until_target(real_sol, ceiling, FEE_BPS).unwrap() {
                Some(l) => l,
                None => break,
            };
            // A whale offering far more than remains is the interesting case: the cap,
            // not the trader, decides where the raise stops.
            let capped = core::cmp::min(2 * SOL, limit);
            let q = quote_buy(eff_sol, eff_tok, capped, FEE_BPS).unwrap();
            assert!(q.tokens_out <= real_tok, "the real-token guard would reject this");
            real_sol += q.lamports_to_curve;
            eff_sol += q.lamports_to_curve;
            eff_tok -= q.tokens_out;
            real_tok -= q.tokens_out;
            assert!(
                real_sol <= ceiling,
                "the cap overshot: {real_sol} > {ceiling}"
            );
        }

        assert_eq!(
            real_sol, ceiling,
            "a funded curve must reach target + reserve exactly, or the migration gate \
             is unsatisfiable and no launch can ever graduate"
        );
    }

    // ── the platform reserve ─────────────────────────────────────────────────

    /// The intended carve: 3.69% of supply, matching the EVM launcher.
    const RESERVE_BPS: u64 = 369;
    /// 369 bps of 1e15.
    const CARVE: u64 = 36_900_000_000_000;
    /// The operator example's migration reserve: exactly cp-swap's rent floor.
    const RENT_FLOOR_RESERVE: u64 = 42_156_720;

    #[test]
    fn curve_supply_carves_369_bps_of_a_billion_tokens() {
        assert_eq!(
            curve_supply(SUPPLY, RESERVE_BPS),
            Ok((963_100_000_000_000, CARVE))
        );
    }

    /// Rounds DOWN, like the EVM launcher, and never loses or mints a unit.
    #[test]
    fn curve_supply_rounds_the_reserve_down_and_conserves_supply() {
        // 10_001 * 369 / 10_000 = 369.04 -> 369. Rounding up would give 370.
        assert_eq!(curve_supply(10_001, RESERVE_BPS), Ok((9_632, 369)));
        for total in [0u64, 1, 9_999, 10_001, SUPPLY, u64::MAX] {
            for bps in [0u64, 1, RESERVE_BPS, 999, MAX_PLATFORM_RESERVE_BPS] {
                let (curve, reserve) = curve_supply(total, bps).unwrap();
                assert_eq!(
                    curve as u128 + reserve as u128,
                    total as u128,
                    "split lost or minted supply at total={total} bps={bps}"
                );
            }
        }
    }

    /// Zero bps is the pre-reserve behaviour: the whole supply goes on the curve.
    #[test]
    fn a_zero_reserve_leaves_the_whole_supply_on_the_curve() {
        assert_eq!(curve_supply(SUPPLY, 0), Ok((SUPPLY, 0)));
    }

    /// The cap is inclusive, as on the EVM (`reserveBps > MAX_RESERVE_BPS` reverts).
    #[test]
    fn the_reserve_cap_is_ten_percent_inclusive() {
        assert_eq!(
            curve_supply(SUPPLY, MAX_PLATFORM_RESERVE_BPS),
            Ok((900_000_000_000_000, 100_000_000_000_000))
        );
        assert_eq!(
            curve_supply(SUPPLY, MAX_PLATFORM_RESERVE_BPS + 1),
            Err(CurveError::ReserveTooHigh)
        );
    }

    /// THE RETUNE RECIPE. Scale virtual tokens by the same `(1 - bps)` as the supply
    /// and the continuity target does not move by a single lamport, so the SOL a
    /// launch raises is unchanged by the carve. This is what the operator runbook
    /// tells an operator to do; pinned so the recipe stays true.
    #[test]
    fn scaling_virtual_tokens_with_the_carve_keeps_the_continuity_target() {
        let (curve_s, _) = curve_supply(SUPPLY, RESERVE_BPS).unwrap();
        let vt_scaled = V_TOK / BPS_DENOMINATOR * (BPS_DENOMINATOR - RESERVE_BPS);
        assert_eq!(vt_scaled, 1_033_406_300_000_000, "fixture drifted");

        let before = continuity_target(V_SOL, V_TOK, SUPPLY, RENT_FLOOR_RESERVE).unwrap();
        let after = continuity_target(V_SOL, vt_scaled, curve_s, RENT_FLOOR_RESERVE).unwrap();
        assert_eq!(before, 11_685_689_681);
        assert_eq!(after, before, "the retune must leave the SOL raise unchanged");

        let ratio =
            graduation_price_ratio_bps(V_SOL, vt_scaled, curve_s, after, RENT_FLOOR_RESERVE)
                .unwrap();
        assert!(
            (9_990..=10_010).contains(&ratio),
            "a retuned config must list at the curve's final price, got {ratio} bps"
        );
    }

    /// Why the economics check must be fed the CURVE supply. Carving 3.69% without
    /// retuning lists the pool 4.9% ABOVE the curve's final price — and 10,488 still
    /// sits inside the ±5% band, so the program accepts it; only the operator tool's
    /// listing gate refuses it. Measured against the total supply instead, the same
    /// config reads as a perfect listing.
    #[test]
    fn an_unretuned_carve_lists_high_and_only_the_curve_supply_shows_it() {
        let (curve_s, _) = curve_supply(SUPPLY, RESERVE_BPS).unwrap();
        let t = 11_685_689_681;
        assert_eq!(
            graduation_price_ratio_bps(V_SOL, V_TOK, curve_s, t, RENT_FLOOR_RESERVE).unwrap(),
            10_488
        );
        let blind = graduation_price_ratio_bps(V_SOL, V_TOK, SUPPLY, t, RENT_FLOOR_RESERVE)
            .unwrap();
        assert!(
            (9_990..=10_010).contains(&blind),
            "against the total supply the gap is invisible, got {blind} bps"
        );
    }

    /// Replays the program's buy loop on a retuned 3.69% config and checks the carve
    /// is never reached: `real_token_reserves` starts at the curve supply, the raise
    /// completes at exactly target + reserve, and real tokens are still left for the
    /// pool. The carve is not in any number the loop can touch.
    #[test]
    fn a_full_raise_never_reaches_the_carve() {
        const FEE_BPS: u64 = 100;
        let (curve_s, carve) = curve_supply(SUPPLY, RESERVE_BPS).unwrap();
        let vt_scaled = V_TOK / BPS_DENOMINATOR * (BPS_DENOMINATOR - RESERVE_BPS);
        let target = continuity_target(V_SOL, vt_scaled, curve_s, RENT_FLOOR_RESERVE).unwrap();
        let ceiling = target + RENT_FLOOR_RESERVE;

        let mut eff_sol = V_SOL;
        let mut eff_tok = vt_scaled + curve_s;
        let mut real_sol = 0u64;
        let mut real_tok = curve_s;
        for _ in 0..10_000 {
            let limit = match lamports_until_target(real_sol, ceiling, FEE_BPS).unwrap() {
                Some(l) => l,
                None => break,
            };
            let q = quote_buy(eff_sol, eff_tok, core::cmp::min(2 * SOL, limit), FEE_BPS).unwrap();
            assert!(q.tokens_out <= real_tok, "the real-token guard would reject this");
            eff_sol += q.lamports_to_curve;
            real_sol += q.lamports_to_curve;
            eff_tok -= q.tokens_out;
            real_tok -= q.tokens_out;
        }
        assert_eq!(real_sol, ceiling, "the raise must complete");

        // The vault holds the whole supply; what left it is `curve_s - real_tok`.
        let vault = SUPPLY - (curve_s - real_tok);
        assert_eq!(vault - real_tok, carve, "the carve must be untouched at graduation");
        // Sold ~56.1%, pool ~40.2%, carve 3.69% of supply.
        let lp_bps = real_tok as u128 * 10_000 / SUPPLY as u128;
        assert!((4_000..=4_040).contains(&lp_bps), "pool share moved: {lp_bps} bps");
    }

    // ── the opening fee (owner, 2026-12-07) ──────────────────────────────────

    const CREATED: i64 = 1_765_000_000;

    /// 50% at creation, a straight line down to the trade fee at 60 s, the trade fee
    /// after. Every second of the window, at the live 1% fee.
    #[test]
    fn the_opening_fee_falls_from_half_to_the_trade_fee_in_a_minute() {
        let at = |s: i64| opening_fee_bps(100, CREATED, CREATED + s).unwrap();
        assert_eq!(at(0), 5_000);
        assert_eq!(at(30), 2_550);
        assert_eq!(at(59), 182, "4,900 / 60 = 81.67 rounds up to 82");
        assert_eq!(at(60), 100);
        assert_eq!(at(61), 100);
        assert_eq!(at(86_400), 100);
        let mut last = u64::MAX;
        for s in 0..=60 {
            let f = at(s);
            let left = (60 - s) as u64;
            assert_eq!(f, 100 + (4_900 * left).div_ceil(60), "second {s}");
            assert!(f <= last && (100..=5_000).contains(&f), "second {s}: {f}");
            last = f;
        }
    }

    /// The premium rounds UP, so the fee never reads below the straight line.
    #[test]
    fn the_opening_fee_rounds_up() {
        assert_eq!(opening_fee_bps(0, CREATED, CREATED + 1).unwrap(), 4_917, "5,000*59/60 = 4,916.67");
        assert_eq!(opening_fee_bps(400, CREATED, CREATED + 7).unwrap(), 4_464, "400 + 4,600*53/60 = 4,463.33");
        assert_eq!(opening_fee_bps(0, CREATED, CREATED + 59).unwrap(), 84, "5,000/60 = 83.33");
        assert_eq!(opening_fee_bps(MAX_FEE_BPS, CREATED, CREATED).unwrap(), MAX_FEE_BPS);
        assert_eq!(opening_fee_bps(MAX_FEE_BPS + 1, CREATED, CREATED + 61), Err(CurveError::FeeTooHigh));
    }

    /// A clock behind the creation (a validator's timestamp is a vote, not a law) charges
    /// the full opening fee, never less; the widest gaps neither overflow nor panic.
    #[test]
    fn a_clock_before_the_creation_counts_as_the_creation() {
        assert_eq!(opening_fee_bps(100, CREATED, CREATED - 1).unwrap(), 5_000);
        assert_eq!(opening_fee_bps(100, i64::MAX, i64::MIN).unwrap(), 5_000);
        assert_eq!(opening_fee_bps(100, i64::MIN, i64::MAX).unwrap(), 100);
        assert_eq!(opening_fee_bps(100, i64::MAX, i64::MAX).unwrap(), 5_000);
        assert_eq!(opening_fee_bps(100, 0, 59).unwrap(), 182);
    }

    /// At the opening fee a 1 SOL buy puts half a SOL on the curve, and the buy cap still
    /// lands exactly on target + reserve while the fee falls second by second.
    #[test]
    fn the_buy_cap_lands_exactly_on_the_ceiling_during_the_opening() {
        let q = quote_buy(V_SOL, V_TOK, SOL, OPENING_FEE_START_BPS).unwrap();
        assert_eq!((q.fee_lamports, q.lamports_to_curve), (SOL / 2, SOL / 2));

        const CEILING: u64 = 11_621_942_308 + 250_000_000;
        let (mut real_sol, mut eff_sol, mut eff_tok) = (0u64, V_SOL, V_TOK + SUPPLY);
        for s in 0..10_000i64 {
            let fee = opening_fee_bps(100, CREATED, CREATED + s / 4).unwrap();
            let limit = match lamports_until_target(real_sol, CEILING, fee).unwrap() {
                Some(l) => l,
                None => break,
            };
            let q = quote_buy(eff_sol, eff_tok, core::cmp::min(SOL, limit), fee).unwrap();
            real_sol += q.lamports_to_curve;
            eff_sol += q.lamports_to_curve;
            eff_tok -= q.tokens_out;
            assert!(real_sol <= CEILING, "the cap overshot at {fee} bps");
        }
        assert_eq!(real_sol, CEILING);
    }

    // ── the steeper curve (owner, 2026-12-07) ────────────────────────────────

    /// How many times the price rises from the opening to graduation, in bps: the curve
    /// prices at effective SOL / effective tokens with their product fixed, so the rise is
    /// ((Vs + T + R) / Vs)^2.
    fn rise_bps(vs: u64, target: u64, reserve: u64) -> u128 {
        let end = (vs + target + reserve) as u128;
        end * end * 10_000 / (vs as u128 * vs as u128)
    }

    /// The live book: pump.fun's whole opening book (1.073e15, scaled by the 3.69% carve)
    /// was ported as the VIRTUAL part alone, so the price rises under 2x. Read from the
    /// chain 2026-12-07: 64.15 SOL virtual, a 25 SOL target, 0.05 SOL reserve.
    #[test]
    fn the_live_book_rises_under_two_fold() {
        let (s, _) = curve_supply(SUPPLY, RESERVE_BPS).unwrap();
        let (vs, vt, t, r) = (64_149_589_128, 1_033_406_300_000_000, 25_000_000_000, 50_000_000);
        assert!(graduation_price_ratio_bps(vs, vt, s, t, r).unwrap().abs_diff(10_000) <= 500);
        assert_eq!(rise_bps(vs, t, r), 19_334);
    }

    /// The steep book: the virtual part is pump.fun's book minus what the curve sells,
    /// 1,033,406,300,000,000 - 963,100,000,000,000. At pump.fun's 30 SOL it opens at about
    /// 29 SOL of market value, raises 85.06 SOL and rises 14.7x; at today's 25 SOL raise it
    /// opens at about 8.5 SOL and rises 14.8x. Both list where the curve ends.
    #[test]
    fn the_steep_book_rises_about_fifteen_fold_and_lists_continuously() {
        const VT_STEEP: u64 = 70_306_300_000_000;
        let (s, _) = curve_supply(SUPPLY, RESERVE_BPS).unwrap();
        assert_eq!(VT_STEEP + s, 1_033_406_300_000_000);
        let r = 50_000_000;
        let t = continuity_target(V_SOL, VT_STEEP, s, r).unwrap();
        assert_eq!(t, 85_062_184_708);
        assert!(graduation_price_ratio_bps(V_SOL, VT_STEEP, s, t, r).unwrap().abs_diff(10_000) <= 500);
        assert!(t + r < max_reachable_real_sol(V_SOL, VT_STEEP, s).unwrap());
        assert_eq!(rise_bps(V_SOL, t, r), 147_231);
        // Opening market value of the whole supply: 30 SOL * 1e15 / (Vt + S).
        assert_eq!(V_SOL as u128 * SUPPLY as u128 / (VT_STEEP + s) as u128, 29_030_208_157);

        let vs_25 = 8_805_699_345;
        let t_25 = 25_000_000_000;
        assert!(graduation_price_ratio_bps(vs_25, VT_STEEP, s, t_25, r).unwrap().abs_diff(10_000) <= 500);
        assert_eq!(rise_bps(vs_25, t_25, r), 147_820);
    }
}
