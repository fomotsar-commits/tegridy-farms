use super::swap_base_input::Swap;
use crate::curve::calculator::CurveCalculator;
use crate::error::ErrorCode;
use crate::states::*;
use crate::utils::token::*;
use anchor_lang::prelude::*;
use anchor_lang::solana_program;

pub fn swap_base_output(
    ctx: Context<Swap>,
    max_amount_in: u64,
    amount_out_received: u64,
) -> Result<()> {
    // memetics.finance: the swap guard, as in swap_base_input (states/config.rs refuses_swap).
    require!(
        !ctx.accounts.amm_config.refuses_swap(
            solana_program::instruction::get_stack_height(),
            ctx.accounts.payer.key
        ),
        ErrorCode::SwapNotDirect
    );
    require_gt!(amount_out_received, 0);
    let block_timestamp = solana_program::clock::Clock::get()?.unix_timestamp as u64;
    let pool_id = ctx.accounts.pool_state.key();
    let pool_state = &mut ctx.accounts.pool_state.load_mut()?;
    if !pool_state.get_status_by_bit(PoolStatusBitIndex::Swap)
        || block_timestamp < pool_state.open_time
    {
        return err!(ErrorCode::NotApproved);
    }
    let out_transfer_fee = get_transfer_inverse_fee(
        &ctx.accounts.output_token_mint.to_account_info(),
        amount_out_received,
    )?;
    let amount_out_with_transfer_fee = amount_out_received.checked_add(out_transfer_fee).unwrap();

    let SwapParams {
        trade_direction,
        total_input_token_amount,
        total_output_token_amount,
        token_0_price_x64,
        token_1_price_x64,
        is_creator_fee_on_input,
    } = pool_state.get_swap_params(
        ctx.accounts.input_vault.key(),
        ctx.accounts.output_vault.key(),
        ctx.accounts.input_vault.amount,
        ctx.accounts.output_vault.amount,
    )?;
    // memetics.finance, 2026-11-24: the price booked for the time since the last swap is the
    // one that swap left, not one read from the vaults now (states/pool.rs recorded_price_x32):
    // coins sent straight into a vault since then are in no average.
    let (token_0_price_x64, token_1_price_x64) = pool_state
        .recorded_price_x32()
        .unwrap_or((token_0_price_x64, token_1_price_x64));
    let constant_before = u128::from(total_input_token_amount)
        .checked_mul(u128::from(total_output_token_amount))
        .unwrap();

    // memetics.finance, 2026-11-11: the tier's keeper swaps free of the trade and creator fees
    // (states/config.rs swap_fee_rates); everyone else pays both, as upstream.
    let (trade_fee_rate, creator_fee_rate, creator_fee_taken_on_input) =
        ctx.accounts.amm_config.swap_fee_rates(
            ctx.accounts.payer.key,
            pool_state.adjust_creator_fee_rate(ctx.accounts.amm_config.creator_fee_rate),
            is_creator_fee_on_input,
        );
    let mut result = CurveCalculator::swap_base_output(
        u128::from(amount_out_with_transfer_fee),
        u128::from(total_input_token_amount),
        u128::from(total_output_token_amount),
        trade_fee_rate,
        creator_fee_rate,
        ctx.accounts.amm_config.protocol_fee_rate,
        ctx.accounts.amm_config.fund_fee_rate,
        creator_fee_taken_on_input,
    )
    .ok_or(ErrorCode::ZeroTradingTokens)?;

    // memetics.finance, 2026-12-16: the fair price rule, as in swap_base_input.rs: where it
    // applies, the swap takes in at least what the reference pool's price asks (what it takes
    // over the curve's price stays in the reserves) and counts toward the pool's limit.
    if let Some(rule) =
        fair_price_for(&ctx.accounts.amm_config, pool_state, ctx.accounts.payer.key)
    {
        rule.apply_to_base_output(
            pool_id,
            pool_state,
            ctx.remaining_accounts,
            trade_direction,
            &mut result,
        )?;
    }

    let constant_after = u128::from(result.new_input_vault_amount)
        .checked_mul(u128::from(result.new_output_vault_amount))
        .unwrap();

    #[cfg(feature = "enable-log")]
    msg!(
        "input_amount:{}, output_amount:{}, trade_fee:{}, output_transfer_fee:{}, constant_before:{}, constant_after:{}, is_creator_fee_on_input:{}, creator_fee:{}",
        result.input_amount,
        result.output_amount,
        result.trade_fee,
        out_transfer_fee,
        constant_before,
        constant_after,
        is_creator_fee_on_input,
        result.creator_fee,
    );

    // Re-calculate the source amount swapped based on what the curve says
    let (input_transfer_amount, input_transfer_fee) = {
        let input_amount = u64::try_from(result.input_amount).unwrap();
        require_gt!(input_amount, 0);
        let transfer_fee = get_transfer_inverse_fee(
            &ctx.accounts.input_token_mint.to_account_info(),
            input_amount,
        )?;
        let input_transfer_amount = input_amount.checked_add(transfer_fee).unwrap();
        require_gte!(
            max_amount_in,
            input_transfer_amount,
            ErrorCode::ExceededSlippage
        );
        (input_transfer_amount, transfer_fee)
    };
    require_eq!(
        u64::try_from(result.output_amount).unwrap(),
        amount_out_with_transfer_fee
    );
    let (output_transfer_amount, output_transfer_fee) =
        (amount_out_with_transfer_fee, out_transfer_fee);

    pool_state.update_fees(
        u64::try_from(result.protocol_fee).unwrap(),
        u64::try_from(result.fund_fee).unwrap(),
        u64::try_from(result.creator_fee).unwrap(),
        trade_direction,
    )?;

    emit!(SwapEvent {
        pool_id,
        input_vault_before: total_input_token_amount,
        output_vault_before: total_output_token_amount,
        input_amount: u64::try_from(result.input_amount).unwrap(),
        output_amount: u64::try_from(result.output_amount).unwrap(),
        input_transfer_fee,
        output_transfer_fee,
        base_input: false,
        input_mint: ctx.accounts.input_token_mint.key(),
        output_mint: ctx.accounts.output_token_mint.key(),
        trade_fee: u64::try_from(result.trade_fee).unwrap(),
        creator_fee: u64::try_from(result.creator_fee).unwrap(),
        creator_fee_on_input: is_creator_fee_on_input,
    });
    require_gte!(constant_after, constant_before);

    transfer_from_user_to_pool_vault(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.input_token_account.to_account_info(),
        ctx.accounts.input_vault.to_account_info(),
        ctx.accounts.input_token_mint.to_account_info(),
        ctx.accounts.input_token_program.to_account_info(),
        input_transfer_amount,
        ctx.accounts.input_token_mint.decimals,
    )?;

    transfer_from_pool_vault_to_user(
        ctx.accounts.authority.to_account_info(),
        ctx.accounts.output_vault.to_account_info(),
        ctx.accounts.output_token_account.to_account_info(),
        ctx.accounts.output_token_mint.to_account_info(),
        ctx.accounts.output_token_program.to_account_info(),
        output_transfer_amount,
        ctx.accounts.output_token_mint.decimals,
        &[&[crate::AUTH_SEED.as_bytes(), &[pool_state.auth_bump]]],
    )?;

    // memetics.finance, 2026-11-24: what this swap left in the two vaults, for the next one's
    // price record. The vault gets the amount less the coin's own transfer fee.
    pool_state.record_balances_after_swap(
        trade_direction,
        ctx.accounts.input_vault.amount.checked_add(input_transfer_amount - input_transfer_fee).ok_or(ErrorCode::MathOverflow)?,
        ctx.accounts.output_vault.amount.checked_sub(output_transfer_amount).ok_or(ErrorCode::MathOverflow)?,
    )?;

    // update the previous price to the observation
    ctx.accounts.observation_state.load_mut()?.update(
        oracle::block_timestamp(),
        token_0_price_x64,
        token_1_price_x64,
    )?;
    pool_state.recent_epoch = Clock::get()?.epoch;

    Ok(())
}
