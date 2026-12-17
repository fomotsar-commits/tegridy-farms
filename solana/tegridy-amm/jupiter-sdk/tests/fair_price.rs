//! The fair price rule as the SDK quotes it, on the BAYLA/SOL snapshot with the rule written
//! into its tier and pool and a PumpSwap reference made up here (the program's own parity with
//! these quotes is checked in `../fair-price-sim`, `tests/sdk_parity.rs`, against the build
//! that carries the rule):
//!
//! - rule off, or no reference: the quote and the 13 accounts are today's;
//! - rule on at a fair price: the same quote, and the reference's three accounts after the 13,
//!   read only (nothing is paid to another venue);
//! - rule on, our pool stale: the quote is the reference's price, rounded down;
//! - the limit: a swap past the window's room gets no quote, and the next window gives one;
//! - a reference the provider lacks, or that is not its venue's, gives no quote at all.

mod common;

use std::collections::HashMap;
use std::sync::atomic::Ordering;

use jupiter_amm_interface::{Amm, AmmContext, ClockRef, KeyedAccount, Quote, QuoteParams, SwapMode, SwapParams};
use memetics_jupiter_sdk::fair_price::{
    PUMPSWAP_POOL_DISCRIMINATOR, PUMPSWAP_PROGRAM, RAYDIUM_AMM_V4_PROGRAM,
    VENUE_PUMPSWAP, fair_max_out, window_limit,
};
use memetics_jupiter_sdk::state::{PoolState, config_fields, fair_price_words as w, pool_fields};
use memetics_jupiter_sdk::{MemeticsAmm, TOKEN_PROGRAM};
use solana_account::Account;
use solana_pubkey::Pubkey;

const POOL: Pubkey = common::BAYLA_SOL_POOL;
const WSOL: Pubkey = solana_pubkey::pubkey!("So11111111111111111111111111111111111111112");
const OUTSIDE_FEE: u64 = 2_500;

struct World {
    accounts: HashMap<Pubkey, Account>,
    clock: ClockRef,
    pool: PoolState,
    /// The reference's pool and its vaults of our token 0 and token 1.
    reference: (Pubkey, Pubkey, Pubkey),
}

fn put_word(data: &mut [u8], at: usize, index: usize, value: u64) {
    data[at + index * 8..at + index * 8 + 8].copy_from_slice(&value.to_le_bytes());
}

fn put_key(data: &mut [u8], at: usize, index: usize, key: &Pubkey) {
    data[at + index * 8..at + index * 8 + 32].copy_from_slice(key.as_ref());
}

fn token_account(mint: &Pubkey, amount: u64) -> Account {
    let mut data = vec![0u8; 165];
    data[..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(Pubkey::new_unique().as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    Account { lamports: 2_039_280, data, owner: TOKEN_PROGRAM, executable: false, rent_epoch: 0 }
}

/// Our pool's reserves as the curve counts them (each vault less the fees booked in it).
fn our_reserves(w: &World) -> (u64, u64) {
    let p = &w.pool;
    let amount = |k: &Pubkey| u64::from_le_bytes(w.accounts[k].data[64..72].try_into().unwrap());
    (
        amount(&p.token_0_vault) - p.protocol_fees_token_0 - p.fund_fees_token_0 - p.creator_fees_token_0,
        amount(&p.token_1_vault) - p.protocol_fees_token_1 - p.fund_fees_token_1 - p.creator_fees_token_1,
    )
}

/// The snapshot with the tier's rule set to `mode` (band 0, factor 1, 4-slot windows) and a
/// PumpSwap reference ten times our depth whose price of token 1 is ours times
/// `(1 + percent / 100)`, with `adjustment` on its quote (SOL) side.
fn world(mode: u64, percent: i64, adjustment: i64) -> World {
    let snapshot = common::snapshot(&POOL);
    let mut accounts = common::accounts_to_update(&snapshot, &POOL);
    let pool = PoolState::decode(&accounts[&POOL].data).unwrap();
    let clock = ClockRef::from(snapshot.clock().expect("clock"));
    let (ref_pool, ref_v0, ref_v1) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let mut w = World { accounts, clock, pool, reference: (ref_pool, ref_v0, ref_v1) };
    let (r0, r1) = our_reserves(&w);
    // Price of token 1 in token 0 is r0 / r1; the reference's is that times (1 + percent).
    let ref_r1 = r1 as u128 * 10;
    let ref_r0 = r0 as u128 * 10 * (100 + percent) as u128 / 100;
    accounts = std::mem::take(&mut w.accounts);
    let p = &w.pool;
    let sol_is_0 = p.token_0_mint == WSOL;
    let (ref_r0, ref_r1) = (ref_r0 as u64, ref_r1 as u64);
    // The vaults hold the reserves less the quote adjustment on the SOL side.
    let (a0, a1) = if sol_is_0 {
        ((ref_r0 as i128 - adjustment as i128) as u64, ref_r1)
    } else {
        (ref_r0, (ref_r1 as i128 - adjustment as i128) as u64)
    };
    accounts.insert(ref_v0, token_account(&p.token_0_mint, a0));
    accounts.insert(ref_v1, token_account(&p.token_1_mint, a1));
    // PumpSwap's Pool: base vault (the coin's) at 139, quote vault (SOL's) at 171, adjustment at 245.
    let mut data = vec![0u8; 301];
    data[..8].copy_from_slice(&PUMPSWAP_POOL_DISCRIMINATOR);
    let (base, quote) = if sol_is_0 { (ref_v1, ref_v0) } else { (ref_v0, ref_v1) };
    data[139..171].copy_from_slice(base.as_ref());
    data[171..203].copy_from_slice(quote.as_ref());
    data[245..261].copy_from_slice(&(adjustment as i128).to_le_bytes());
    accounts.insert(ref_pool, Account { lamports: 1, data, owner: PUMPSWAP_PROGRAM, executable: false, rent_epoch: 0 });
    // The tier: the rule's four words.
    let c = config_fields::PADDING.offset;
    let tier = &mut accounts.get_mut(&p.amm_config).unwrap().data;
    put_word(tier, c, w::TIER_MODE, mode);
    put_word(tier, c, w::TIER_BAND, 0);
    put_word(tier, c, w::TIER_FACTOR, 1_000_000);
    put_word(tier, c, w::TIER_WINDOW_SLOTS, 4);
    // The pool: its reference, no ceiling below the depth, a fresh window.
    let o = pool_fields::PADDING.offset;
    let pd = &mut accounts.get_mut(&POOL).unwrap().data;
    put_word(pd, o, w::POOL_VENUE, VENUE_PUMPSWAP);
    put_key(pd, o, w::POOL_REFERENCE_POOL, &ref_pool);
    put_key(pd, o, w::POOL_REFERENCE_VAULT_0, &ref_v0);
    put_key(pd, o, w::POOL_REFERENCE_VAULT_1, &ref_v1);
    put_word(pd, o, w::POOL_OUTSIDE_FEE, OUTSIDE_FEE);
    put_word(pd, o, w::POOL_DEPTH_CEILING, u64::MAX);
    w.pool = PoolState::decode(&accounts[&POOL].data).unwrap();
    w.accounts = accounts;
    w
}

fn amm(w: &World) -> Result<MemeticsAmm, jupiter_amm_interface::AmmError> {
    let context = AmmContext { clock_ref: w.clock.clone() };
    let keyed = KeyedAccount { key: POOL, account: w.accounts[&POOL].clone(), params: None };
    let mut amm = MemeticsAmm::from_keyed_account(&keyed, &context)?;
    // Exactly what it asks for.
    let wanted: HashMap<Pubkey, &Account> = amm
        .get_accounts_to_update()
        .iter()
        .filter_map(|k| w.accounts.get(k).map(|a| (*k, a)))
        .collect();
    amm.update(wanted)?;
    Ok(amm)
}

fn quote(amm: &MemeticsAmm, input: Pubkey, output: Pubkey, amount: u64) -> Result<Quote, String> {
    amm.quote(&QuoteParams {
        amount,
        input_mint: input,
        output_mint: output,
        swap_mode: SwapMode::ExactIn,
        fee_mode: Default::default(),
    })
    .map_err(|e| e.to_string())
}

fn metas(amm: &MemeticsAmm, input: Pubkey, output: Pubkey) -> Vec<solana_instruction::AccountMeta> {
    // The same trader every time, so two AMMs' lists compare.
    let trader = Pubkey::new_from_array([7; 32]);
    amm.get_swap_and_account_metas(&SwapParams {
        swap_mode: SwapMode::ExactIn,
        in_amount: 1_000,
        out_amount: 1,
        source_mint: input,
        destination_mint: output,
        source_token_account: Pubkey::new_from_array([8; 32]),
        destination_token_account: Pubkey::new_from_array([9; 32]),
        token_transfer_authority: trader,
        user: trader,
        payer: trader,
        quote_mint_to_referrer: None,
        jupiter_program_id: &Pubkey::new_from_array([10; 32]),
        missing_dynamic_accounts_as_default: false,
    })
    .unwrap()
    .account_metas
}

const SOL: u64 = 1_000_000_000;

#[test]
fn rule_off_the_quote_and_the_accounts_are_todays() {
    let today = common::amm(&POOL);
    let w = world(0, -10, 0);
    let off = amm(&w).unwrap();
    let mints = off.get_reserve_mints();
    for (i, o) in [(mints[0], mints[1]), (mints[1], mints[0])] {
        let amount = if i == WSOL { SOL / 20 } else { 10_000_000_000 }; // 10,000 BAYLA
        assert_eq!(quote(&off, i, o, amount).unwrap().out_amount, quote(&today, i, o, amount).unwrap().out_amount);
        assert_eq!(metas(&off, i, o), metas(&today, i, o));
    }
    assert_eq!(off.get_accounts_len(), 13);
    // It still asks for the reference, so a tier switched on is quoted right at the next update.
    assert_eq!(off.get_accounts_to_update().len(), 9);
}

#[test]
fn at_a_fair_price_the_quote_is_todays_and_the_reference_is_read_only() {
    let today = common::amm(&POOL);
    // Token 1 2% cheaper outside: a buy of it here pays less than outside. 2% dearer: so does
    // a sell. Each direction on a reference where our pool pays less than it.
    for (percent, buy_token_1) in [(-2i64, true), (2, false)] {
        let w = world(1, percent, 0);
        let on = amm(&w).unwrap();
        let p = &w.pool;
        let (i, o) = if buy_token_1 { (p.token_0_mint, p.token_1_mint) } else { (p.token_1_mint, p.token_0_mint) };
        let amount = if i == WSOL { SOL / 20 } else { 10_000_000_000 }; // 10,000 BAYLA
        assert_eq!(quote(&on, i, o, amount).unwrap().out_amount, quote(&today, i, o, amount).unwrap().out_amount, "{percent}");
        let m = metas(&on, i, o);
        assert_eq!(m.len(), 16);
        assert_eq!(on.get_accounts_len(), 16);
        assert_eq!(&m[..13], &metas(&today, i, o)[..]);
        let (rp, rv0, rv1) = w.reference;
        assert_eq!(m[13..].iter().map(|a| a.pubkey).collect::<Vec<_>>(), vec![rp, rv0, rv1]);
        assert!(m[13..].iter().all(|a| !a.is_writable && !a.is_signer), "the reference is read only");
    }
}

#[test]
fn on_a_stale_pool_the_quote_is_the_reference_price_rounded_down() {
    let today = common::amm(&POOL);
    for adjustment in [0i64, -3_000_000_000, 5_000_000_000] {
        // Token 1 10% dearer outside: a buy here would get more than outside. 10% cheaper: a sell.
        for (percent, buy_token_1) in [(10i64, true), (-10, false)] {
            let w = world(1, percent, adjustment);
            let on = amm(&w).unwrap();
            let p = &w.pool;
            let (i, o) = if buy_token_1 { (p.token_0_mint, p.token_1_mint) } else { (p.token_1_mint, p.token_0_mint) };
            let amount = if i == WSOL { SOL / 20 } else { 10_000_000_000 }; // 10,000 BAYLA
            let (r0, r1) = our_reserves(&w);
            let (ref_r0, ref_r1) = (r0 as u128 * 10 * (100 + percent) as u128 / 100, r1 as u128 * 10);
            let (r_in, r_out) = if buy_token_1 { (ref_r0, ref_r1) } else { (ref_r1, ref_r0) };
            let want = (amount as u128 * r_out / r_in) as u64; // band 0, rounded down
            let got = quote(&on, i, o, amount).unwrap().out_amount;
            assert_eq!(got, want, "{percent}% adjustment {adjustment}");
            assert_eq!(got, fair_max_out(amount, r_in as u64, r_out as u64, 0));
            assert!(got < quote(&today, i, o, amount).unwrap().out_amount);
        }
    }
}

#[test]
fn past_the_windows_room_there_is_no_quote_until_the_next_window() {
    let mut w = world(1, 2, 0);
    let p = w.pool.clone();
    let (_, r1) = our_reserves(&w);
    let limit = window_limit(r1 * 10, u64::MAX, OUTSIDE_FEE, 1_000_000);
    let slot = w.clock.slot.load(Ordering::Relaxed);
    let start = slot - slot % 4;
    // A sell of token 1 counts what it puts in: the window holds all but `room` units.
    let room = 10_000_000;
    let o = pool_fields::PADDING.offset;
    let pd = &mut w.accounts.get_mut(&POOL).unwrap().data;
    put_word(pd, o, w::POOL_WINDOW_START, start);
    put_word(pd, o, w::POOL_WINDOW_FLOW, limit - room);
    let on = amm(&w).unwrap();
    let (i, out) = (p.token_1_mint, p.token_0_mint);
    assert!(quote(&on, i, out, room).is_ok());
    let refused = quote(&on, i, out, room + 1).unwrap_err();
    assert!(refused.contains("Limit"), "{refused}");
    // The last slot of the group: still that window.
    w.clock.slot.store(start + 3, Ordering::Relaxed);
    assert!(quote(&on, i, out, room + 1).is_err());
    // The next group: a new window, the whole limit again.
    w.clock.slot.store(start + 4, Ordering::Relaxed);
    assert!(quote(&on, i, out, room + 1).is_ok());
    assert!(quote(&on, i, out, limit).is_ok());
    assert!(quote(&on, i, out, limit + 1).unwrap_err().contains("Limit"));
}

#[test]
fn a_reference_missing_or_not_its_venues_gives_no_quote() {
    // Missing: the provider does not have it.
    let mut w = world(1, 2, 0);
    let (rp, rv0, _) = w.reference;
    w.accounts.remove(&rv0);
    assert!(amm(&w).is_err());
    // Not PumpSwap's.
    let mut w = world(1, 2, 0);
    w.accounts.get_mut(&rp_of(&w)).unwrap().owner = Pubkey::new_unique();
    assert!(amm(&w).err().expect("refused").to_string().contains("ReferenceUnreadable"));
    // A vault holding another coin.
    let mut w = world(1, 2, 0);
    let (_, _, rv1) = w.reference;
    w.accounts.get_mut(&rv1).unwrap().data[..32].copy_from_slice(Pubkey::new_unique().as_ref());
    assert!(amm(&w).is_err());
    // Empty on one side.
    let mut w = world(1, 2, 0);
    let (_, rv0, _) = w.reference;
    w.accounts.get_mut(&rv0).unwrap().data[64..72].fill(0);
    assert!(amm(&w).is_err());
    // A reference pool naming other vaults.
    let mut w = world(1, 2, 0);
    w.accounts.get_mut(&rp_of(&w)).unwrap().data[139..171].copy_from_slice(Pubkey::new_unique().as_ref());
    assert!(amm(&w).is_err());
    let _ = rp;
}

fn rp_of(w: &World) -> Pubkey {
    w.reference.0
}

/// The two venue programs the SDK names are the program's (states/fair_price.rs).
#[test]
fn the_venue_programs_are_the_programs() {
    let src = std::fs::read_to_string("../programs/cp-swap/src/states/fair_price.rs")
        .expect("read the program's fair_price.rs: run inside the repository");
    for (name, key) in [
        ("PUMPSWAP_PROGRAM", PUMPSWAP_PROGRAM),
        ("RAYDIUM_AMM_V4_PROGRAM", RAYDIUM_AMM_V4_PROGRAM),
    ] {
        assert!(src.contains(&format!("pub const {name}: Pubkey = pubkey!(\"{key}\");")), "{name}");
    }
    assert!(src.contains(&format!(
        "const PUMPSWAP_POOL_DISCRIMINATOR: [u8; 8] = {:?};",
        PUMPSWAP_POOL_DISCRIMINATOR
    )));
}
