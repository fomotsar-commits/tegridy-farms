//! The fair price rule's answers for the site: `tests/fixtures/fair_price_vectors.json` holds
//! inputs to this crate's own fair price functions and what each returns. The site's port
//! (frontend/src/lib/solana/cpswap/fairPrice.ts, checked by fairPriceVectors.test.ts) must give
//! every one exactly.
//!
//! `WRITE=1 cargo test --test fair_price_vectors` writes the file from this crate; without it
//! the test fails unless the file is what this crate computes now. Every amount is a decimal
//! string (u64 and u128 do not fit a JavaScript number), every account's bytes are hex.

use memetics_jupiter_sdk::fair_price::{
    FairPrice, PUMPSWAP_POOL_DISCRIMINATOR, PUMPSWAP_PROGRAM, PriceReference, RAYDIUM_AMM_V4_LEN,
    RAYDIUM_AMM_V4_PROGRAM, Read, RuleRefusal, TierRule, VENUE_PUMPSWAP,
    VENUE_RAYDIUM_AMM_V4, fair_max_out, fair_min_in, next_window,
    reference_reserves, window_limit, within_limit,
};
use memetics_jupiter_sdk::state::{
    AMM_CONFIG_DISCRIMINATOR, AMM_CONFIG_LEN, AmmConfig, POOL_STATE_DISCRIMINATOR, POOL_STATE_LEN,
    PoolState, config_fields, fair_price_words as words, pool_fields,
};
use memetics_jupiter_sdk::{TOKEN_2022_PROGRAM, TOKEN_PROGRAM};
use serde_json::{Value, json};
use solana_pubkey::Pubkey;

const PATH: &str = "tests/fixtures/fair_price_vectors.json";
const MAX: u64 = u64::MAX;

fn s<T: ToString>(v: T) -> Value {
    Value::String(v.to_string())
}

fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

fn key(n: u8) -> Pubkey {
    Pubkey::new_from_array([n; 32])
}

fn put_u64(data: &mut [u8], at: usize, v: u64) {
    data[at..at + 8].copy_from_slice(&v.to_le_bytes());
}

fn put_key(data: &mut [u8], at: usize, k: &Pubkey) {
    data[at..at + 32].copy_from_slice(k.as_ref());
}

/* ─────────────────────────────── the maths ─────────────────────────────── */

fn fair_max_out_cases() -> Value {
    let cases: &[(u64, u64, u64, u64)] = &[
        (1_000_000, 50_000_000_000, 2_000_000_000_000, 0),
        (1_000_000, 50_000_000_000, 2_000_000_000_000, 2_500),
        (1, 1_000_000, 999_999, 0),
        (0, 7, 9, 0),
        (5, 7, 0, 0),
        (7, 3, 5, 999_999),
        (12_345_678_901, 987_654_321_987, 123_456_789_012_345, 777),
        (MAX, 1, MAX, 0),
        (MAX, MAX, MAX, 0),
        (MAX, MAX, MAX, 1_000_000),
        (MAX - 1, MAX, MAX - 2, 1),
        (3_000_000_000, 450_000_000_000_000, 61_000_000_000, 10_000),
    ];
    cases
        .iter()
        .map(|&(a, ri, ro, band)| {
            json!({ "amountIn": s(a), "reserveIn": s(ri), "reserveOut": s(ro), "band": s(band),
                    "out": s(fair_max_out(a, ri, ro, band)) })
        })
        .collect()
}

fn fair_min_in_cases() -> Value {
    let cases: &[(u64, u64, u64, u64)] = &[
        (1_000_000, 50_000_000_000, 2_000_000_000_000, 0),
        (40, 1, 40, 0),
        (1, 2, 3, 0),
        (0, 5, 9, 0),
        (1_000_000_000, 3_000_000_000, 7_000_000_000, 2_500),
        (MAX, MAX, 1, 0),
        (MAX, 2, 1, 1_000_000),
        (MAX, 3, 1, 1_000_000),
        (987_654_321, 123_456_789_012, 456_789_012_345_678, 333),
    ];
    cases
        .iter()
        .map(|&(o, ri, ro, band)| {
            let r = fair_min_in(o, ri, ro, band);
            json!({ "amountOut": s(o), "reserveIn": s(ri), "reserveOut": s(ro), "band": s(band),
                    "in": r.map(s).unwrap_or(Value::Null) })
        })
        .collect()
}

fn within_limit_cases() -> Value {
    let cases: &[(u128, u64, u64, u64, u64)] = &[
        (0, 1_000_000_000_000, MAX, 2_500, 1_000_000),
        (2_500_000_000, 1_000_000_000_000, MAX, 2_500, 1_000_000),
        (2_500_000_001, 1_000_000_000_000, MAX, 2_500, 1_000_000),
        (2_500_000_000, 1_000_000_000_000_000, 1_000_000_000_000, 2_500, 1_000_000),
        (2_500_000_001, 1_000_000_000_000_000, 1_000_000_000_000, 2_500, 1_000_000),
        (u128::MAX, MAX, MAX, MAX, MAX),
        (u128::MAX, 1, MAX, 1, 1),
        (1, 1_000_000_000_000, MAX, 0, 1_000_000),
        (0, 0, MAX, 2_500, 1_000_000),
        (3_750_000_000, 1_000_000_000_000, MAX, 2_500, 1_500_000),
        (3_750_000_001, 1_000_000_000_000, MAX, 2_500, 1_500_000),
        (MAX as u128 * 2, MAX, MAX, 1_000_000, 2_000_000),
    ];
    cases
        .iter()
        .map(|&(flow, r1, ceiling, fee, factor)| {
            json!({ "flow": s(flow), "reserve1": s(r1), "depthCeiling": s(ceiling),
                    "outsideFeeRate": s(fee), "factor": s(factor),
                    "within": within_limit(flow, r1, ceiling, fee, factor) })
        })
        .collect()
}

fn window_limit_cases() -> Value {
    let cases: &[(u64, u64, u64, u64)] = &[
        (1_000_000_000_000, MAX, 2_500, 1_000_000),
        (1_000_000_000_000, 400_000_000_000, 2_500, 1_000_000),
        (999_999, MAX, 3, 7),
        (3_333_333_333_333, MAX, 2_500, 1_500_000),
        (0, MAX, 2_500, 1_000_000),
        // Past u64: the SDK (as the program) casts the quotient with `as u64`.
        (MAX, MAX, 1_000_000, 1 << 40),
    ];
    cases
        .iter()
        .map(|&(r1, ceiling, fee, factor)| {
            json!({ "reserve1": s(r1), "depthCeiling": s(ceiling), "outsideFeeRate": s(fee),
                    "factor": s(factor), "limit": s(window_limit(r1, ceiling, fee, factor)) })
        })
        .collect()
}

fn next_window_cases() -> Value {
    let cases: &[(u64, u64, u64, u64, u64)] = &[
        (100, 5, 101, 4, 7),
        (100, 5, 103, 4, 7),
        (100, 5, 104, 4, 7),
        (100, 5, 1_000_003, 4, 7),
        (200, 9, 150, 8, 3),
        (100, 5, 100, 0, 2),
        (MAX - 2, 1, MAX - 1, 8, 1),
        (0, 0, 123_456_789, 150, 10),
        (0, MAX, 0, 4, MAX),
        (4_000, 77, 4_003, 4, 0),
    ];
    cases
        .iter()
        .map(|&(start, used, slot, ws, flow)| {
            let (new_start, new_used) = next_window(start, used, slot, ws, flow);
            json!({ "start": s(start), "used": s(used), "slot": s(slot), "windowSlots": s(ws),
                    "flow": s(flow), "newStart": s(new_start), "newUsed": s(new_used) })
        })
        .collect()
}

/* ─────────────────────────────── the readers ─────────────────────────────── */

const MINT_0: u8 = 10;
const MINT_1: u8 = 11;
const VAULT_0: u8 = 20;
const VAULT_1: u8 = 21;
const REF_POOL: u8 = 30;
const STRANGER: u8 = 40;

struct Acc {
    owner: Pubkey,
    data: Vec<u8>,
}

fn token(mint: u8, amount: u64) -> Acc {
    let mut data = vec![0u8; 165];
    put_key(&mut data, 0, &key(mint));
    put_key(&mut data, 32, &key(99));
    put_u64(&mut data, 64, amount);
    data[108] = 1;
    Acc { owner: TOKEN_PROGRAM, data }
}

fn pumpswap(len: usize, base: u8, quote: u8, adjustment: i128) -> Acc {
    let mut data = vec![0u8; len];
    data[..8].copy_from_slice(&PUMPSWAP_POOL_DISCRIMINATOR);
    put_key(&mut data, 139, &key(base));
    put_key(&mut data, 171, &key(quote));
    if len >= 261 {
        data[245..261].copy_from_slice(&adjustment.to_le_bytes());
    }
    Acc { owner: PUMPSWAP_PROGRAM, data }
}

fn amm_v4(coin: u8, pc: u8, pnl_coin: u64, pnl_pc: u64) -> Acc {
    let mut data = vec![0u8; RAYDIUM_AMM_V4_LEN];
    put_u64(&mut data, 192, pnl_coin);
    put_u64(&mut data, 200, pnl_pc);
    put_key(&mut data, 336, &key(coin));
    put_key(&mut data, 368, &key(pc));
    Acc { owner: RAYDIUM_AMM_V4_PROGRAM, data }
}

fn acc_json(a: &Acc) -> Value {
    json!({ "owner": a.owner.to_string(), "data": hex(&a.data) })
}

fn reader_case(name: &str, venue: u64, pool: Acc, vault_0: Acc, vault_1: Acc) -> Value {
    let reference = PriceReference {
        venue,
        pool: key(REF_POOL),
        vault_0: key(VAULT_0),
        vault_1: key(VAULT_1),
        outside_fee_rate: 2_500,
        depth_ceiling: MAX,
    };
    let read = |a: &Acc| -> (Pubkey, Vec<u8>) { (a.owner, a.data.clone()) };
    let (po, pd) = read(&pool);
    let (v0o, v0d) = read(&vault_0);
    let (v1o, v1d) = read(&vault_1);
    let result = reference_reserves(
        &reference,
        &Read { owner: &po, data: &pd },
        &Read { owner: &v0o, data: &v0d },
        &Read { owner: &v1o, data: &v1d },
        &key(MINT_0),
        &key(MINT_1),
    );
    let reserves = match result {
        Ok((r0, r1)) => json!({ "reserve0": s(r0), "reserve1": s(r1) }),
        Err(RuleRefusal::ReferenceUnreadable) => Value::Null,
        Err(other) => panic!("{name}: a reader refuses only as unreadable, got {other:?}"),
    };
    json!({
        "name": name,
        "reference": { "venue": s(venue), "pool": key(REF_POOL).to_string(),
                       "vault0": key(VAULT_0).to_string(), "vault1": key(VAULT_1).to_string() },
        "mint0": key(MINT_0).to_string(),
        "mint1": key(MINT_1).to_string(),
        "pool": acc_json(&pool),
        "vault0": acc_json(&vault_0),
        "vault1": acc_json(&vault_1),
        "reserves": reserves,
    })
}

fn reader_cases() -> Value {
    const A0: u64 = 81_000_000_000_000;
    const A1: u64 = 2_400_000_000_000;
    let t0 = || token(MINT_0, A0);
    let t1 = || token(MINT_1, A1);
    let with_owner = |mut a: Acc, owner: Pubkey| {
        a.owner = owner;
        a
    };
    let short = |mut a: Acc, len: usize| {
        a.data.truncate(len);
        a
    };
    let p = VENUE_PUMPSWAP;
    let r4 = VENUE_RAYDIUM_AMM_V4;
    let mut wrong_disc = pumpswap(301, VAULT_0, VAULT_1, 0);
    wrong_disc.data[0] ^= 1;
    vec![
        // PumpSwap.
        reader_case("pumpswap base is token 0", p, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), t1()),
        reader_case("pumpswap base is token 1, adjustment +", p, pumpswap(301, VAULT_1, VAULT_0, 123_456_789), t0(), t1()),
        reader_case("pumpswap quote adjustment -", p, pumpswap(301, VAULT_0, VAULT_1, -987_654_321), t0(), t1()),
        reader_case("pumpswap adjustment empties the quote side", p, pumpswap(301, VAULT_0, VAULT_1, -(A1 as i128)), t0(), t1()),
        reader_case("pumpswap adjustment below zero", p, pumpswap(301, VAULT_0, VAULT_1, -(A1 as i128) - 1), t0(), t1()),
        reader_case("pumpswap adjustment past u64", p, pumpswap(301, VAULT_0, VAULT_1, MAX as i128), t0(), t1()),
        reader_case("pumpswap adjustment i128 min", p, pumpswap(301, VAULT_0, VAULT_1, i128::MIN), t0(), t1()),
        reader_case("pumpswap 211 bytes, no adjustment", p, short(pumpswap(301, VAULT_0, VAULT_1, 5_000), 211), t0(), t1()),
        reader_case("pumpswap 260 bytes, no adjustment", p, short(pumpswap(301, VAULT_0, VAULT_1, 5_000), 260), t0(), t1()),
        reader_case("pumpswap 261 bytes, adjustment", p, short(pumpswap(301, VAULT_0, VAULT_1, 5_000), 261), t0(), t1()),
        reader_case("pumpswap 210 bytes", p, short(pumpswap(301, VAULT_0, VAULT_1, 0), 210), t0(), t1()),
        reader_case("pumpswap wrong discriminator", p, wrong_disc, t0(), t1()),
        reader_case("pumpswap wrong owner", p, with_owner(pumpswap(301, VAULT_0, VAULT_1, 0), RAYDIUM_AMM_V4_PROGRAM), t0(), t1()),
        reader_case("pumpswap names another vault", p, pumpswap(301, VAULT_0, STRANGER, 0), t0(), t1()),
        reader_case("pumpswap names one vault twice", p, pumpswap(301, VAULT_0, VAULT_0, 0), t0(), t1()),
        reader_case("vault 0 holds another mint", p, pumpswap(301, VAULT_0, VAULT_1, 0), token(MINT_1, A0), t1()),
        reader_case("vault 1 under Token-2022", p, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), with_owner(t1(), TOKEN_2022_PROGRAM)),
        reader_case("vault 0 not a token account", p, pumpswap(301, VAULT_0, VAULT_1, 0), with_owner(t0(), PUMPSWAP_PROGRAM), t1()),
        reader_case("vault 1 164 bytes", p, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), short(t1(), 164)),
        reader_case("vault 0 empty", p, pumpswap(301, VAULT_0, VAULT_1, 0), token(MINT_0, 0), t1()),
        // Raydium AMM v4.
        reader_case("amm v4 coin is token 0", r4, amm_v4(VAULT_0, VAULT_1, 1_000, 2_000), t0(), t1()),
        reader_case("amm v4 coin is token 1", r4, amm_v4(VAULT_1, VAULT_0, 1_000, 2_000), t0(), t1()),
        reader_case("amm v4 owes more than a vault", r4, amm_v4(VAULT_0, VAULT_1, 0, A1 + 1), t0(), t1()),
        reader_case("amm v4 owes all of a vault", r4, amm_v4(VAULT_0, VAULT_1, A0, 0), t0(), t1()),
        reader_case("amm v4 751 bytes", r4, short(amm_v4(VAULT_0, VAULT_1, 0, 0), 751), t0(), t1()),
        reader_case("amm v4 wrong owner", r4, with_owner(amm_v4(VAULT_0, VAULT_1, 0, 0), PUMPSWAP_PROGRAM), t0(), t1()),
        reader_case("amm v4 names another vault", r4, amm_v4(STRANGER, VAULT_1, 0, 0), t0(), t1()),
        // No venue the program knows.
        reader_case("venue 0", 0, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), t1()),
        // 3 was Raydium CPMM in the first draft; the program took it out.
        reader_case("venue 3", 3, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), t1()),
        reader_case("venue 4", 4, pumpswap(301, VAULT_0, VAULT_1, 0), t0(), t1()),
    ]
    .into()
}

/* ─────────────────────────── the rule on a swap ─────────────────────────── */

fn rule(band: u64, factor: u64, window_slots: u64, ceiling: u64, window: (u64, u64), reserves: (u64, u64)) -> FairPrice {
    FairPrice {
        tier: TierRule { mode: 2, band, factor, window_slots },
        reference: PriceReference {
            venue: VENUE_PUMPSWAP,
            pool: key(REF_POOL),
            vault_0: key(VAULT_0),
            vault_1: key(VAULT_1),
            outside_fee_rate: 2_500,
            depth_ceiling: ceiling,
        },
        window_start: window.0,
        window_flow: window.1,
        reserve_0: reserves.0,
        reserve_1: reserves.1,
    }
}

fn swap_cases() -> Value {
    // Token 0 SOL-like, token 1 the coin: 500 SOL against 2e15 coin units. Room per window at
    // factor 1: 2e15 × 0.25% = 5e12 of token 1.
    let r = (500_000_000_000, 2_000_000_000_000_000);
    let plain = rule(0, 1_000_000, 4, MAX, (100, 0), r);
    let cases: Vec<(&str, FairPrice, bool, u64, u64, u64)> = vec![
        ("buy, curve pays over the reference", plain, true, 1_000_000_000, 4_100_000_000, 101),
        ("buy, curve pays under the reference", plain, true, 1_000_000_000, 3_900_000_000, 101),
        ("sell, curve pays over the reference", plain, false, 4_000_000_000, 1_100_000, 101),
        ("sell, curve pays under the reference", plain, false, 4_000_000_000, 900_000, 101),
        ("band lets a little over through", rule(2_500, 1_000_000, 4, MAX, (100, 0), r), true, 1_000_000_000, 4_100_000_000, 101),
        ("sell exactly the room", plain, false, 5_000_000_000_000, 1, 101),
        ("sell one past the room", plain, false, 5_000_000_000_001, 1, 101),
        ("window nearly full", rule(0, 1_000_000, 4, MAX, (100, 4_999_999_000_000), r), false, 1_000_001, 1, 103),
        ("window full, next window", rule(0, 1_000_000, 4, MAX, (100, 4_999_999_000_000), r), false, 1_000_001, 1, 104),
        ("buy past the room", plain, true, 2_000_000_000_000, 7_000_000_000_000, 101),
        ("ceiling below the depth", rule(0, 1_000_000, 4, 1_000_000_000_000_000, (100, 0), r), false, 2_500_000_000_001, 1, 101),
        ("factor 1.5", rule(0, 1_500_000, 4, MAX, (100, 0), r), false, 7_500_000_000_000, 1, 101),
        ("factor 0 refuses any flow", rule(0, 0, 4, MAX, (100, 0), r), false, 1, 0, 101),
        ("factor 0, a buy paying nothing", rule(0, 0, 4, MAX, (100, 0), r), true, 1, 0, 101),
        ("window already past its limit", rule(0, 1_000_000, 4, MAX, (100, 9_000_000_000_000), r), true, 1, 0, 102),
        ("slot before the window", rule(0, 1_000_000, 150, MAX, (1_500, 5_000_000_000_000), r), false, 1_000, 1, 1_449),
        ("windows of 0 slots", rule(0, 1_000_000, 0, MAX, (100, 5_000_000_000_000), r), false, 1_000, 1, 100),
    ];
    cases
        .into_iter()
        .map(|(name, f, input_is_token_0, amount_in, output_amount, slot)| {
            let result = match f.apply_exact_in(input_is_token_0, amount_in, output_amount, slot) {
                Ok(out) => json!({ "out": s(out) }),
                Err(RuleRefusal::Limit) => json!({ "refused": "limit" }),
                Err(other) => panic!("{name}: a swap refuses only on the limit here, got {other:?}"),
            };
            json!({
                "name": name,
                "rule": {
                    "tier": { "mode": s(f.tier.mode), "band": s(f.tier.band), "factor": s(f.tier.factor),
                              "windowSlots": s(f.tier.window_slots) },
                    "outsideFeeRate": s(f.reference.outside_fee_rate),
                    "depthCeiling": s(f.reference.depth_ceiling),
                    "windowStart": s(f.window_start),
                    "windowFlow": s(f.window_flow),
                    "reserve0": s(f.reserve_0),
                    "reserve1": s(f.reserve_1),
                },
                "inputIsToken0": input_is_token_0,
                "amountIn": s(amount_in),
                "outputAmount": s(output_amount),
                "slot": s(slot),
                "result": result,
                "room": s(f.room(slot)),
            })
        })
        .collect()
}

/* ─────────────────────── the padding words, decoded ─────────────────────── */

fn decode_cases() -> Value {
    use words::*;
    let tier = |mode: u64, band: u64, factor: u64, ws: u64| {
        let mut data = vec![0u8; AMM_CONFIG_LEN];
        data[..8].copy_from_slice(&AMM_CONFIG_DISCRIMINATOR);
        let at = config_fields::PADDING.offset;
        put_u64(&mut data, at + TIER_MODE * 8, mode);
        put_u64(&mut data, at + TIER_BAND * 8, band);
        put_u64(&mut data, at + TIER_FACTOR * 8, factor);
        put_u64(&mut data, at + TIER_WINDOW_SLOTS * 8, ws);
        // Words past the rule's stay the program's own: set to show they are not read.
        put_u64(&mut data, at + 4 * 8, 0xdead_beef);
        data
    };
    let pool = |venue: u64, window: (u64, u64)| {
        let mut data = vec![0u8; POOL_STATE_LEN];
        data[..8].copy_from_slice(&POOL_STATE_DISCRIMINATOR);
        let at = pool_fields::PADDING.offset;
        // Words 0 and 1 are the price record's: set to show the rule does not read them.
        put_u64(&mut data, at, 1_234);
        put_u64(&mut data, at + 8, 5_678);
        put_u64(&mut data, at + POOL_VENUE * 8, venue);
        put_key(&mut data, at + POOL_REFERENCE_POOL * 8, &key(REF_POOL));
        put_key(&mut data, at + POOL_REFERENCE_VAULT_0 * 8, &key(VAULT_0));
        put_key(&mut data, at + POOL_REFERENCE_VAULT_1 * 8, &key(VAULT_1));
        put_u64(&mut data, at + POOL_OUTSIDE_FEE * 8, 2_500);
        put_u64(&mut data, at + POOL_DEPTH_CEILING * 8, 7_000_000_000_000);
        put_u64(&mut data, at + POOL_WINDOW_START * 8, window.0);
        put_u64(&mut data, at + POOL_WINDOW_FLOW * 8, window.1);
        data
    };
    let tiers: Vec<Value> = [(0, 0, 0, 0), (0, 2_500, 1_000_000, 4), (1, 0, 1_000_000, 4), (2, 2_500, 1_500_000, 150)]
        .iter()
        .map(|&(mode, band, factor, ws)| {
            let data = tier(mode, band, factor, ws);
            let c = AmmConfig::decode(&data).expect("a tier decodes");
            json!({ "data": hex(&data), "mode": s(c.fair_price.mode), "band": s(c.fair_price.band),
                    "factor": s(c.fair_price.factor), "windowSlots": s(c.fair_price.window_slots) })
        })
        .collect();
    let pools: Vec<Value> = [(0, (0, 0)), (0, (400, 9)), (VENUE_PUMPSWAP, (0, 0)), (VENUE_RAYDIUM_AMM_V4, (123_456_000, 4_000_000_000))]
        .iter()
        .map(|&(venue, window)| {
            let data = pool(venue, window);
            let p = PoolState::decode(&data).expect("a pool decodes");
            let reference = p.price_reference.map(|r| {
                json!({ "venue": s(r.venue), "pool": r.pool.to_string(), "vault0": r.vault_0.to_string(),
                        "vault1": r.vault_1.to_string(), "outsideFeeRate": s(r.outside_fee_rate),
                        "depthCeiling": s(r.depth_ceiling) })
            });
            json!({ "data": hex(&data), "reference": reference.unwrap_or(Value::Null),
                    "windowStart": s(p.window_start), "windowFlow": s(p.window_flow) })
        })
        .collect();
    json!({ "tiers": tiers, "pools": pools })
}

fn build() -> Value {
    json!({
        "about": "The Jupiter SDK's fair price functions (src/fair_price.rs, src/state.rs) on these inputs. Written by tests/fair_price_vectors.rs with WRITE=1; checked by it and by the site's fairPriceVectors.test.ts.",
        "fairMaxOut": fair_max_out_cases(),
        "fairMinIn": fair_min_in_cases(),
        "withinLimit": within_limit_cases(),
        "windowLimit": window_limit_cases(),
        "nextWindow": next_window_cases(),
        "readers": reader_cases(),
        "swaps": swap_cases(),
        "decode": decode_cases(),
    })
}

#[test]
fn fair_price_vectors() {
    let built = build();
    if std::env::var("WRITE").as_deref() == Ok("1") {
        let text = serde_json::to_string_pretty(&built).expect("vectors serialise");
        std::fs::write(PATH, text + "\n").expect("write vectors");
        return;
    }
    let text = std::fs::read_to_string(PATH).expect("read vectors (WRITE=1 writes them)");
    let file: Value = serde_json::from_str(&text).expect("vectors are JSON");
    assert_eq!(file, built, "the vectors file is not what the SDK computes now: rerun with WRITE=1 if the SDK changed on purpose");
}

/// The file covers what it says: every venue, both vault orders, each refusal.
#[test]
fn the_vectors_cover_the_rule() {
    let built = build();
    let readers = built["readers"].as_array().unwrap();
    let ok = readers.iter().filter(|c| !c["reserves"].is_null()).count();
    assert!(ok >= 8 && readers.len() - ok >= 15, "{ok} readable of {}", readers.len());
    let swaps = built["swaps"].as_array().unwrap();
    assert!(swaps.iter().any(|c| c["result"]["refused"] == "limit"));
    assert!(swaps.iter().filter(|c| c["result"]["out"].is_string()).count() >= 8);
    assert!(built["fairMinIn"].as_array().unwrap().iter().any(|c| c["in"].is_null()));
    assert!(!built["withinLimit"].as_array().unwrap().iter().all(|c| c["within"] == true));
}
