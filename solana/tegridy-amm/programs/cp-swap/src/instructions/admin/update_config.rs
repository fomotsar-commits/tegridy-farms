use crate::curve::fees::FEE_RATE_DENOMINATOR_VALUE;
use crate::error::ErrorCode;
use crate::states::*;
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct UpdateAmmConfig<'info> {
    /// The amm config owner or admin
    #[account(address = crate::admin::ID @ ErrorCode::InvalidOwner)]
    pub owner: Signer<'info>,

    /// Amm config account to be changed
    #[account(mut)]
    pub amm_config: Account<'info, AmmConfig>,
}

pub fn update_amm_config(ctx: Context<UpdateAmmConfig>, param: u8, value: u64) -> Result<()> {
    let amm_config = &mut ctx.accounts.amm_config;
    let match_param = Some(param);
    match match_param {
        Some(0) => update_trade_fee_rate(amm_config, value),
        Some(1) => update_protocol_fee_rate(amm_config, value),
        Some(2) => update_fund_fee_rate(amm_config, value),
        Some(3) => {
            let new_procotol_owner = *ctx.remaining_accounts.iter().next().unwrap().key;
            set_new_protocol_owner(amm_config, new_procotol_owner)?;
        }
        Some(4) => {
            let new_fund_owner = *ctx.remaining_accounts.iter().next().unwrap().key;
            set_new_fund_owner(amm_config, new_fund_owner)?;
        }
        Some(5) => {
            // memetics.finance: at most 1 SOL, as in create_amm_config (lib.rs).
            assert!(value <= MAX_CREATE_POOL_FEE);
            amm_config.create_pool_fee = value
        }
        Some(6) => amm_config.disable_create_pool = if value == 0 { false } else { true },
        Some(7) => update_creator_fee_rate(amm_config, value),
        // memetics.finance: the tier's swap guard, off (0) or on (1), and the one signer it
        // lets through (states/config.rs). The System Program's address, all zeros, is nobody.
        Some(8) => set_swap_guard(amm_config, value)?,
        Some(9) => {
            let keeper = ctx.remaining_accounts.iter().next().ok_or(ErrorCode::InvalidInput)?;
            set_keeper(amm_config, *keeper.key)?;
        }
        // memetics.finance, 2026-12-16: the tier's fair price rule (states/fair_price.rs):
        // 10 = off (0), on for all but the keeper (1), on for all (2); 11 = the band, 12 = the
        // limit's factor (both millionths), 13 = the window in slots (a multiple of 4).
        Some(param @ 10..=13) => {
            set_fair_price_setting(amm_config, param, value)?;
            emit!(FairPriceSettingChanged {
                amm_config: amm_config.key(),
                param,
                value,
            });
        }
        _ => return err!(ErrorCode::InvalidInput),
    }

    Ok(())
}

fn set_swap_guard(amm_config: &mut Account<AmmConfig>, swap_guard: u64) -> Result<()> {
    require!(swap_guard <= 1, ErrorCode::InvalidInput);
    amm_config.swap_guard = swap_guard;
    // memetics.finance, 2026-11-14: logged, so a watcher sees the guard change.
    emit!(SwapGuardChanged {
        amm_config: amm_config.key(),
        swap_guard,
    });
    Ok(())
}

/// memetics.finance, 2026-11-14: names the tier's keeper, or clears it with the all-zero key.
/// Only a wallet's key may be named (states/config.rs `may_name_keeper`): a program's address
/// would let that program's every caller swap free and pass the guard. Logged, so a watcher
/// (and an LP) sees who swaps free on the tier.
fn set_keeper(amm_config: &mut Account<AmmConfig>, keeper: Pubkey) -> Result<()> {
    require!(may_name_keeper(&keeper), ErrorCode::KeeperNotAWallet);
    let old_keeper = amm_config.keeper;
    amm_config.keeper = keeper;
    emit!(KeeperChanged {
        amm_config: amm_config.key(),
        old_keeper,
        new_keeper: keeper,
        resigned: false,
    });
    Ok(())
}

fn update_protocol_fee_rate(amm_config: &mut Account<AmmConfig>, protocol_fee_rate: u64) {
    assert!(protocol_fee_rate <= FEE_RATE_DENOMINATOR_VALUE);
    assert!(protocol_fee_rate + amm_config.fund_fee_rate <= MAX_PROTOCOL_AND_FUND_FEE_RATE);
    amm_config.protocol_fee_rate = protocol_fee_rate;
}

fn update_trade_fee_rate(amm_config: &mut Account<AmmConfig>, trade_fee_rate: u64) {
    // memetics.finance: never 0, as in create_amm_config (lib.rs).
    assert!(trade_fee_rate > 0);
    assert!(trade_fee_rate + amm_config.creator_fee_rate <= MAX_FEE_RATE_NUMERATOR);
    amm_config.trade_fee_rate = trade_fee_rate;
}

fn update_fund_fee_rate(amm_config: &mut Account<AmmConfig>, fund_fee_rate: u64) {
    assert!(fund_fee_rate <= FEE_RATE_DENOMINATOR_VALUE);
    assert!(fund_fee_rate + amm_config.protocol_fee_rate <= MAX_PROTOCOL_AND_FUND_FEE_RATE);
    amm_config.fund_fee_rate = fund_fee_rate;
}

fn update_creator_fee_rate(amm_config: &mut Account<AmmConfig>, creator_fee_rate: u64) {
    assert!(creator_fee_rate + amm_config.trade_fee_rate <= MAX_FEE_RATE_NUMERATOR);
    amm_config.creator_fee_rate = creator_fee_rate;
}

fn set_new_protocol_owner(amm_config: &mut Account<AmmConfig>, new_owner: Pubkey) -> Result<()> {
    require_keys_neq!(new_owner, Pubkey::default());
    #[cfg(feature = "enable-log")]
    msg!(
        "amm_config, old_protocol_owner:{}, new_owner:{}",
        amm_config.protocol_owner.to_string(),
        new_owner.key().to_string()
    );
    amm_config.protocol_owner = new_owner;
    Ok(())
}

fn set_new_fund_owner(amm_config: &mut Account<AmmConfig>, new_fund_owner: Pubkey) -> Result<()> {
    // memetics.finance: the admin hands a tier's fund fee over once, while it still holds it
    // (create_amm_config makes it the fund owner); after that only a program upgrade can move it.
    require_keys_eq!(amm_config.fund_owner, crate::admin::ID, ErrorCode::InvalidOwner);
    require_keys_neq!(new_fund_owner, Pubkey::default());
    #[cfg(feature = "enable-log")]
    msg!(
        "amm_config, old_fund_owner:{}, new_fund_owner:{}",
        amm_config.fund_owner.to_string(),
        new_fund_owner.key().to_string()
    );
    amm_config.fund_owner = new_fund_owner;
    Ok(())
}

/// A fee tier as the update helpers take it.
#[cfg(test)]
fn test_tier(config: AmmConfig) -> Account<'static, AmmConfig> {
    let mut data = Vec::new();
    config.try_serialize(&mut data).unwrap();
    let info: &'static AccountInfo<'static> = Box::leak(Box::new(AccountInfo::new(
        Box::leak(Box::new(Pubkey::new_unique())),
        false,
        true,
        Box::leak(Box::new(1_000_000u64)),
        Box::leak(data.into_boxed_slice()),
        Box::leak(Box::new(crate::id())),
        false,
        0,
    )));
    Account::try_from(info).unwrap()
}

#[cfg(test)]
mod fee_ceiling_test {
    use super::*;

    fn tier(trade: u64, creator: u64, protocol: u64, fund: u64) -> Account<'static, AmmConfig> {
        test_tier(AmmConfig {
            trade_fee_rate: trade,
            creator_fee_rate: creator,
            protocol_fee_rate: protocol,
            fund_fee_rate: fund,
            ..Default::default()
        })
    }

    // The two tiers on mainnet: fee settings 0 and 1 in frontend/scripts/addresses.json.
    fn launch_tier() -> Account<'static, AmmConfig> {
        tier(2_500, 5_000, 130_000, 70_000)
    }
    fn public_tier() -> Account<'static, AmmConfig> {
        tier(10_000, 0, 104_000, 56_000)
    }

    #[test]
    #[should_panic(expected = "trade_fee_rate + amm_config.creator_fee_rate <= MAX_FEE_RATE_NUMERATOR")]
    fn a_trade_fee_above_4_percent_is_refused() {
        update_trade_fee_rate(&mut public_tier(), 40_001);
    }

    #[test]
    #[should_panic(expected = "creator_fee_rate + amm_config.trade_fee_rate <= MAX_FEE_RATE_NUMERATOR")]
    fn a_creator_fee_taking_the_total_above_4_percent_is_refused() {
        update_creator_fee_rate(&mut public_tier(), 30_001);
    }

    #[test]
    #[should_panic(expected = "trade_fee_rate > 0")]
    fn a_zero_trade_fee_is_refused() {
        update_trade_fee_rate(&mut public_tier(), 0);
    }

    #[test]
    #[should_panic(
        expected = "protocol_fee_rate + amm_config.fund_fee_rate <= MAX_PROTOCOL_AND_FUND_FEE_RATE"
    )]
    fn a_protocol_rate_taking_the_pair_above_20_percent_is_refused() {
        update_protocol_fee_rate(&mut public_tier(), 144_001);
    }

    #[test]
    #[should_panic(
        expected = "fund_fee_rate + amm_config.protocol_fee_rate <= MAX_PROTOCOL_AND_FUND_FEE_RATE"
    )]
    fn a_fund_rate_taking_the_pair_above_20_percent_is_refused() {
        update_fund_fee_rate(&mut public_tier(), 96_001);
    }

    // Controls: both live tiers can be set to their own values again, and each ceiling
    // itself is accepted (the launch tier sits exactly on the 20% one).
    #[test]
    fn the_live_tiers_and_each_ceiling_itself_are_accepted() {
        for mut t in [launch_tier(), public_tier()] {
            let (trade, creator) = (t.trade_fee_rate, t.creator_fee_rate);
            let (protocol, fund) = (t.protocol_fee_rate, t.fund_fee_rate);
            update_trade_fee_rate(&mut t, trade);
            update_creator_fee_rate(&mut t, creator);
            update_protocol_fee_rate(&mut t, protocol);
            update_fund_fee_rate(&mut t, fund);
        }
        let mut t = public_tier();
        update_trade_fee_rate(&mut t, 40_000);
        update_protocol_fee_rate(&mut t, 144_000);
        assert_eq!(t.trade_fee_rate, 40_000);
        assert_eq!(t.protocol_fee_rate + t.fund_fee_rate, 200_000);
        let mut c = public_tier();
        update_creator_fee_rate(&mut c, 30_000);
        update_fund_fee_rate(&mut c, 96_000);
        assert_eq!(c.trade_fee_rate + c.creator_fee_rate, 40_000);
        assert_eq!(c.protocol_fee_rate + c.fund_fee_rate, 200_000);
    }
}

/// An account the admin's instructions take beside the tier: a signer, or a program.
#[cfg(test)]
fn test_account(key: Pubkey, is_signer: bool, executable: bool) -> &'static AccountInfo<'static> {
    Box::leak(Box::new(AccountInfo::new(
        Box::leak(Box::new(key)),
        is_signer,
        true,
        Box::leak(Box::new(1_000_000_000u64)),
        Box::leak(Vec::new().into_boxed_slice()),
        Box::leak(Box::new(anchor_lang::system_program::ID)),
        executable,
        0,
    )))
}

// The opening-fee ceiling through both instructions that write the fee, as the admin sends them.
#[cfg(test)]
mod opening_fee_ceiling_test {
    use super::*;
    use crate::instructions::{CreateAmmConfig, CreateAmmConfigBumps};

    const ONE_SOL: u64 = 1_000_000_000;

    /// `create_amm_config` for a tier of the 1% shape that charges `fee` to open a pool.
    fn create_with(fee: u64) -> u64 {
        let mut accounts = CreateAmmConfig {
            owner: Signer::try_from(test_account(crate::admin::ID, true, false)).unwrap(),
            amm_config: test_tier(AmmConfig::default()),
            system_program: Program::try_from(test_account(
                anchor_lang::system_program::ID,
                false,
                true,
            ))
            .unwrap(),
        };
        let bumps = CreateAmmConfigBumps { amm_config: 255 };
        crate::raydium_cp_swap::create_amm_config(
            Context::new(&crate::id(), &mut accounts, &[], bumps),
            1,
            10_000,
            104_000,
            56_000,
            fee,
            0,
        )
        .unwrap();
        accounts.amm_config.create_pool_fee
    }

    /// `update_amm_config` param 5 setting `fee` on a tier that charges 0.15 SOL, as the 1% one does.
    fn update_to(fee: u64) -> u64 {
        let mut accounts = UpdateAmmConfig {
            owner: Signer::try_from(test_account(crate::admin::ID, true, false)).unwrap(),
            amm_config: test_tier(AmmConfig {
                create_pool_fee: 150_000_000,
                ..Default::default()
            }),
        };
        update_amm_config(
            Context::new(&crate::id(), &mut accounts, &[], UpdateAmmConfigBumps {}),
            5,
            fee,
        )
        .unwrap();
        accounts.amm_config.create_pool_fee
    }

    #[test]
    #[should_panic(expected = "create_pool_fee <= MAX_CREATE_POOL_FEE")]
    fn a_new_tier_charging_more_than_1_sol_to_open_a_pool_is_refused() {
        create_with(ONE_SOL + 1);
    }

    #[test]
    #[should_panic(expected = "value <= MAX_CREATE_POOL_FEE")]
    fn raising_a_tiers_opening_fee_above_1_sol_is_refused() {
        update_to(ONE_SOL + 1);
    }

    // Controls: 1 SOL itself, and both live tiers' fees (read on mainnet 2026-11-15: 0 on the
    // launch tier, 0.15 SOL on the 1% tier), through both instructions.
    #[test]
    fn one_sol_itself_and_both_live_tiers_fees_are_accepted() {
        assert_eq!(MAX_CREATE_POOL_FEE, ONE_SOL);
        for fee in [ONE_SOL, 150_000_000, 0] {
            assert_eq!(create_with(fee), fee);
            assert_eq!(update_to(fee), fee);
        }
    }
}

#[cfg(test)]
mod fund_owner_test {
    use super::*;

    /// A tier whose fund fee belongs to `fund_owner`; its protocol owner is the admin, as on
    /// every real tier (create_amm_config sets both roles to the admin).
    fn owned_by(fund_owner: Pubkey) -> Account<'static, AmmConfig> {
        test_tier(AmmConfig {
            fund_owner,
            protocol_owner: crate::admin::ID,
            ..Default::default()
        })
    }

    fn refused_by_the_hand_over_rule(r: Result<()>) -> bool {
        matches!(r, Err(e) if format!("{e:?}").contains("InvalidOwner"))
    }

    // Both live tiers' fund fee belongs to the island's Workshop, not to the admin.
    #[test]
    fn the_admin_cannot_point_a_handed_over_fund_fee_back_at_itself() {
        let island = Pubkey::new_unique();
        let mut t = owned_by(island);
        assert!(refused_by_the_hand_over_rule(set_new_fund_owner(&mut t, crate::admin::ID)));
        assert_eq!(t.fund_owner, island);
    }

    #[test]
    fn the_admin_cannot_point_a_handed_over_fund_fee_at_another_wallet() {
        let island = Pubkey::new_unique();
        let mut t = owned_by(island);
        assert!(refused_by_the_hand_over_rule(set_new_fund_owner(&mut t, Pubkey::new_unique())));
        assert_eq!(t.fund_owner, island);
    }

    // The rule reads the admin key, not the tier's protocol owner: param 3 can move the protocol
    // role, so a tier whose two roles both sit with the island must refuse the admin too.
    #[test]
    fn the_rule_reads_the_admin_key_not_the_tiers_protocol_owner() {
        let island = Pubkey::new_unique();
        let mut t = test_tier(AmmConfig {
            fund_owner: island,
            protocol_owner: island,
            ..Default::default()
        });
        assert!(refused_by_the_hand_over_rule(set_new_fund_owner(&mut t, crate::admin::ID)));
        assert_eq!(t.fund_owner, island);
    }

    // Control: a new tier, whose fund owner create_amm_config makes the admin, is handed over.
    #[test]
    fn the_admin_hands_a_new_tiers_fund_fee_over() {
        let island = Pubkey::new_unique();
        let mut t = owned_by(crate::admin::ID);
        set_new_fund_owner(&mut t, island).unwrap();
        assert_eq!(t.fund_owner, island);
    }
}

#[cfg(test)]
mod keeper_setting_test {
    use super::*;

    fn refused(r: Result<()>, code: &str) -> bool {
        matches!(r, Err(e) if format!("{e:?}").contains(code))
    }

    /// A key on the curve, as every wallet's is.
    fn a_wallet_key() -> Pubkey {
        (0..).map(|_| Pubkey::new_unique()).find(|k| k.is_on_curve()).unwrap()
    }

    #[test]
    fn the_admin_names_a_wallet_and_clears_it() {
        let mut t = test_tier(AmmConfig::default());
        let wallet = a_wallet_key();
        set_keeper(&mut t, wallet).unwrap();
        assert_eq!(t.keeper, wallet);
        set_keeper(&mut t, Pubkey::default()).unwrap();
        assert_eq!(t.keeper, Pubkey::default());
    }

    #[test]
    fn a_program_address_is_refused_and_nothing_changes() {
        let mut t = test_tier(AmmConfig::default());
        let (pda, _) = Pubkey::find_program_address(&[crate::AUTH_SEED.as_bytes()], &crate::id());
        assert!(refused(set_keeper(&mut t, pda), "KeeperNotAWallet"));
        assert_eq!(t.keeper, Pubkey::default());
    }
}

#[cfg(test)]
mod swap_guard_setting_test {
    use super::*;

    #[test]
    fn the_guard_is_set_on_and_off_and_nothing_else() {
        let mut t = test_tier(AmmConfig::default());
        set_swap_guard(&mut t, 1).unwrap();
        assert_eq!(t.swap_guard, 1);
        set_swap_guard(&mut t, 0).unwrap();
        assert_eq!(t.swap_guard, 0);
        let refused = set_swap_guard(&mut t, 2);
        assert!(matches!(refused, Err(e) if format!("{e:?}").contains("InvalidInput")));
        assert_eq!(t.swap_guard, 0);
    }
}
