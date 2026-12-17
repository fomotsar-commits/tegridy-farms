use crate::error::ErrorCode;
use crate::states::*;
use anchor_lang::prelude::*;

/// memetics.finance, 2026-12-16: names a pool's price reference for the fair price rule
/// (states/fair_price.rs), or clears it. Only the admin may.
#[derive(Accounts)]
pub struct SetPriceReference<'info> {
    /// The admin
    #[account(address = crate::admin::ID @ ErrorCode::InvalidOwner)]
    pub owner: Signer<'info>,

    /// The pool whose reference is set
    #[account(mut)]
    pub pool_state: AccountLoader<'info, PoolState>,

    /// CHECK: the outside pool, read by its venue's reader (states/fair_price.rs
    /// read_reference_reserves), which checks its owner program and layout. Any account when
    /// the reference is cleared.
    pub reference_pool: UncheckedAccount<'info>,

    /// CHECK: the outside pool's vault of this pool's token 0, checked by the same reader.
    pub reference_vault_0: UncheckedAccount<'info>,

    /// CHECK: the outside pool's vault of this pool's token 1, checked by the same reader.
    pub reference_vault_1: UncheckedAccount<'info>,
}

/// `venue` 0 clears the reference: the pool's swaps are upstream's again. Otherwise it names
/// the outside pool on that venue (states/fair_price.rs VENUE_*), with the outside pool's fee
/// (millionths: never above its real fee, or the limit is set too high) and the ceiling on the
/// depth the limit counts (token 1's base units: at most the reference's lasting token-1
/// reserve). The reference is read here with the swap's own reader, so one that the swap could
/// not read is refused now, not on a trader's swap.
pub fn set_price_reference(
    ctx: Context<SetPriceReference>,
    venue: u64,
    outside_fee_rate: u64,
    depth_ceiling: u64,
) -> Result<()> {
    let pool_id = ctx.accounts.pool_state.key();
    let pool_state = &mut ctx.accounts.pool_state.load_mut()?;
    let reference = if venue == 0 {
        None
    } else {
        require!(
            outside_fee_rate > 0 && outside_fee_rate <= MAX_OUTSIDE_FEE_RATE && depth_ceiling > 0,
            ErrorCode::InvalidInput
        );
        let reference = PriceReference {
            venue,
            pool: KeyWords::of(ctx.accounts.reference_pool.key),
            vault_0: KeyWords::of(ctx.accounts.reference_vault_0.key),
            vault_1: KeyWords::of(ctx.accounts.reference_vault_1.key),
            outside_fee_rate,
            depth_ceiling,
        };
        let accounts = [
            ctx.accounts.reference_pool.to_account_info(),
            ctx.accounts.reference_vault_0.to_account_info(),
            ctx.accounts.reference_vault_1.to_account_info(),
        ];
        let (token_0_mint, token_1_mint) = (pool_state.token_0_mint, pool_state.token_1_mint);
        read_reference_reserves(&reference, &accounts, &token_0_mint, &token_1_mint)?;
        Some(reference)
    };
    pool_state.set_price_reference(reference.as_ref());
    let r = reference.unwrap_or_default();
    // The keys the reference names, as passed (all zero when it is cleared).
    let named = |key: &Pubkey| if reference.is_some() { *key } else { Pubkey::default() };
    emit!(PriceReferenceSet {
        pool_id,
        venue: r.venue,
        reference_pool: named(ctx.accounts.reference_pool.key),
        reference_vault_0: named(ctx.accounts.reference_vault_0.key),
        reference_vault_1: named(ctx.accounts.reference_vault_1.key),
        outside_fee_rate: r.outside_fee_rate,
        depth_ceiling: r.depth_ceiling,
    });
    Ok(())
}
