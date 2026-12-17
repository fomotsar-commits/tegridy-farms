//! The fair price rule (programs/cp-swap/src/states/fair_price.rs), run as mainnet would run it:
//! the new build and the deployed source's own build side by side, on BAYLA/SOL (reference: its
//! PumpSwap pool) and BIG BRAIN/SOL (reference: its Raydium AMM v4 pool) as mainnet held them at
//! slot 482,219,461. src/lib.rs says what a world is. Run with --test-threads=1 --nocapture to see
//! the compute units.
use fair_price_sim::*;
use solana_account::Account;
use solana_instruction::Instruction;
use solana_pubkey::Pubkey;

const SOL: u64 = 1_000_000_000;
// Factor 1: with windows on the chain's 4-slot leader groups, one fake buys one window.
const FACTOR: u64 = 1_000_000;
const WINDOW: u64 = 4;
/// What the tests give each reference as its outside fee: PumpSwap's and AMM v4's are 0.25% or more.
const OUTSIDE_FEE: u64 = 2_500;

/// The rule on for everyone but the keeper, with `band`, and the pool's own reference named,
/// its depth ceiling at the reference's token-1 reserve now.
fn on(w: &World, p: &Pool, band: u64, guard: Option<u64>) -> Settings {
    Settings {
        mode: 1,
        band,
        factor: FACTOR,
        window_slots: WINDOW,
        guard,
        reference: Some((OUTSIDE_FEE, w.reference_reserves(p).1)),
    }
}

/// The window's limit, worked here on its own: factor × fee × min(reserve, ceiling).
fn limit_for(reserve_1: u64, ceiling: u64) -> u64 {
    (reserve_1.min(ceiling) as u128 * OUTSIDE_FEE as u128 * FACTOR as u128 / 1_000_000_000_000) as u64
}

/// About `sol` worth of the pool's coin at our pool's price.
fn coin_for(w: &World, p: &Pool, sol: u64) -> u64 {
    (sol as u128 * w.amount(&p.vault_1) as u128 / w.amount(&p.vault_0) as u128) as u64
}

/// A swap of about `sol` worth, with no slippage limit, direct, with no reference accounts.
fn sized(w: &World, p: &Pool, side: Side, kind: Kind, sol: u64) -> Swap {
    let (amount, limit) = match (side, kind) {
        (Side::Buy, Kind::ExactIn) => (sol, 1),
        (Side::Buy, Kind::ExactOut) => (coin_for(w, p, sol), u64::MAX),
        (Side::Sell, Kind::ExactIn) => (coin_for(w, p, sol), 1),
        (Side::Sell, Kind::ExactOut) => (sol, u64::MAX),
    };
    Swap { side, kind, amount, limit, with_reference: false, route: Route::Direct }
}

fn with_reference(s: Swap) -> Swap {
    Swap { with_reference: true, ..s }
}

/// A trader with 20 SOL and about 20 SOL of the coin.
fn trader(w: &mut World, p: &Pool, name: &str) -> User {
    let coin = coin_for(w, p, 20 * SOL);
    w.user(p, named(name), 20 * SOL, coin)
}

/// The accounts a swap writes, with the pool's window words (17, 18) blanked.
fn without_window(mut state: Vec<(Pubkey, Account)>) -> Vec<(Pubkey, Account)> {
    state[0].1.data[POOL_WINDOW_START..POOL_WINDOW_FLOW + 8].fill(0);
    state
}

fn window(w: &World, p: &Pool) -> (u64, u64) {
    (w.word(&p.pool, POOL_WINDOW_START), w.word(&p.pool, POOL_WINDOW_FLOW))
}

fn balances(w: &World, u: &User) -> (u64, u64) {
    (w.amount(&u.account_0), w.amount(&u.account_1))
}

/// What a trader paid in and got out on a swap: (in, out), each in its own coin.
fn moved(w: &World, u: &User, side: Side, before: (u64, u64)) -> (u64, u64) {
    let (a0, a1) = balances(w, u);
    match side {
        Side::Buy => (before.0 - a0, a1 - before.1),
        Side::Sell => (before.1 - a1, a0 - before.0),
    }
}

/// The reference's price moved `percent` (SOL a coin up when positive): its SOL side changed,
/// as when traders buy or sell there and our pool has not followed yet.
fn move_reference(w: &mut World, p: &Pool, percent: i64) {
    let (r0, _) = w.reference_reserves(p);
    let delta = (r0 as i128 * percent as i128 / 100) as i64;
    let a = w.amount(&p.ref_vault_0) as i64 + delta;
    w.set_amount(&p.ref_vault_0, a as u64);
}

const SIDES_AND_KINDS: [(Side, Kind); 4] = [
    (Side::Buy, Kind::ExactIn),
    (Side::Buy, Kind::ExactOut),
    (Side::Sell, Kind::ExactIn),
    (Side::Sell, Kind::ExactOut),
];

#[test]
fn the_builds_are_the_ones_named() {
    for build in [Build::New, Build::Base] {
        let path = program_path(build);
        let b = std::fs::read(&path).unwrap();
        let e_flags = u32::from_le_bytes(b[48..52].try_into().unwrap());
        println!("{build:?}: {} ({} B, e_flags {e_flags}, sha256 {})", path.display(), b.len(), sha256_of_file(&path));
        assert_eq!(e_flags, 3, "an SBPF v3 file, as mainnet takes since 2026-12-10");
    }
    // The base: the deployed source's v3 build (c24947dfb, the pack's roll-back file), or the
    // build FP_BASE_SHA256 names (on trunk: trunk's own v3 build, the rule's commits left out).
    let base = std::env::var("FP_BASE_SHA256").unwrap_or_else(|_| "3bc4fd2c".into());
    assert!(sha256_of_file(&program_path(Build::Base)).starts_with(&base), "base is not {base}");
}

// 1. With the tier's rule off (every tier today) a swap is the deployed program's to the byte:
//    the same amounts, the same events, the same bytes in every account it writes.
#[test]
fn with_the_rule_off_every_swap_is_the_deployed_programs_to_the_byte() {
    for p in [bayla(), big_brain()] {
        for (side, kind) in SIDES_AND_KINDS {
            let (mut new, mut base) = World::pair(|_| {});
            let s = sized(&new, &p, side, kind, SOL / 2);
            let (un, ub) = (trader(&mut new, &p, "trader"), trader(&mut base, &p, "trader"));
            let on = new.swap(&p, &un, s).unwrap_or_else(|f| panic!("{} {side:?} {kind:?}: {f:?}", p.name));
            let ob = base.swap(&p, &ub, s).unwrap();
            assert!(new.swap_state(&p, &un) == base.swap_state(&p, &ub), "{} {side:?} {kind:?}", p.name);
            assert_eq!(events(&on.logs), events(&ob.logs));
            // Reference accounts passed to a tier whose rule is off are not read.
            let (mut new2, _) = World::pair(|_| {});
            let u2 = trader(&mut new2, &p, "trader");
            new2.swap(&p, &u2, with_reference(s)).unwrap();
            assert!(new2.swap_state(&p, &u2) == base.swap_state(&p, &ub));
            println!("off    {:14} {side:?} {kind:?}: {} CU (deployed {})", p.name, on.cu, ob.cu);
        }
    }
}

// 2. With the rule on, a pool that names no reference, and the tier's keeper (our robot) on a
//    pool that does, swap as today: no reference accounts, not counted, to the byte.
#[test]
fn with_the_rule_on_the_keeper_and_pools_without_a_reference_swap_as_today() {
    let (b, bb) = (bayla(), big_brain());
    let setup = |w: &mut World| {
        let s = on(w, &b, 0, None);
        w.configure(&b, s); // BAYLA names its reference; BIG BRAIN, on the same tier, names none
    };
    // BIG BRAIN: no reference, so any trader swaps as today.
    for (side, kind) in SIDES_AND_KINDS {
        let (mut new, mut base) = World::pair(setup);
        let s = sized(&new, &bb, side, kind, SOL / 2);
        let (un, ub) = (trader(&mut new, &bb, "trader"), trader(&mut base, &bb, "trader"));
        let on = new.swap(&bb, &un, s).unwrap();
        let ob = base.swap(&bb, &ub, s).unwrap();
        assert!(new.swap_state(&bb, &un) == base.swap_state(&bb, &ub));
        assert_eq!(events(&on.logs), events(&ob.logs));
    }
    // BAYLA: the keeper, with no reference accounts, swaps as today, free, and is not counted,
    // even where the reference says its trade is a gift (the reference moved 5%).
    for stale in [0, 5] {
        for (side, kind) in SIDES_AND_KINDS {
            let (mut new, mut base) = World::pair(|w| {
                setup(w);
                move_reference(w, &b, if side == Side::Buy { stale } else { -stale });
            });
            let keeper = new.keeper(&b);
            assert_ne!(keeper, Pubkey::default(), "the tier names its keeper");
            let s = sized(&new, &b, side, kind, 2 * SOL);
            let coin = coin_for(&new, &b, 20 * SOL);
            let (un, ub) = (new.user(&b, keeper, 20 * SOL, coin), base.user(&b, keeper, 20 * SOL, coin));
            let on = new.swap(&b, &un, s).unwrap_or_else(|f| panic!("keeper {side:?} {kind:?}: {f:?}"));
            let ob = base.swap(&b, &ub, s).unwrap();
            assert!(new.swap_state(&b, &un) == base.swap_state(&b, &ub));
            assert_eq!(events(&on.logs), events(&ob.logs));
            assert_eq!(window(&new, &b), (0, 0));
        }
    }
    // Mode 2 binds the keeper too: then it must pass the reference like anyone.
    let mut new = World::new(Build::New);
    let mut s = on(&new, &b, 0, None);
    s.mode = 2;
    new.configure(&b, s);
    let keeper = new.keeper(&b);
    let coin = coin_for(&new, &b, 20 * SOL);
    let u = new.user(&b, keeper, 20 * SOL, coin);
    let swap = sized(&new, &b, Side::Buy, Kind::ExactIn, SOL / 10);
    assert!(new.swap(&b, &u, swap).unwrap_err().is("FairPriceReferenceMissing"));
    new.swap(&b, &u, with_reference(swap)).unwrap();
    assert_ne!(window(&new, &b).1, 0);
}

// 3. An aggregator's route (a program calling the swap, the guard off) at a fair price passes
//    untouched: the same amounts and bytes as the deployed program, only the window counted.
#[test]
fn an_aggregator_route_at_a_fair_price_passes_untouched() {
    for p in [bayla(), big_brain()] {
        // At this slot our BAYLA sits 1.04% above PumpSwap's price and our BIG BRAIN 0.33% under
        // AMM v4's; after our 1% fee no route beats either. Each route is 0.05 SOL: the window's
        // limit (test 5) is about 0.75 SOL on BAYLA and 0.23 SOL on BIG BRAIN at these settings.
        let band = 0;
        for (side, kind) in SIDES_AND_KINDS {
            let (mut new, mut base) = World::pair(|w| {
                let s = on(w, &p, band, Some(0));
                w.configure(&p, s)
            });
            let s = Swap { route: Route::Cpi, ..with_reference(sized(&new, &p, side, kind, SOL / 20)) };
            let (un, ub) = (trader(&mut new, &p, "router"), trader(&mut base, &p, "router"));
            let before = balances(&base, &ub);
            let slot = new.slot();
            let on = new.swap(&p, &un, s).unwrap_or_else(|f| panic!("{} {side:?} {kind:?}: {f:?}", p.name));
            let ob = base.swap(&p, &ub, s).unwrap();
            assert!(
                without_window(new.swap_state(&p, &un)) == without_window(base.swap_state(&p, &ub)),
                "{} {side:?} {kind:?}",
                p.name
            );
            assert_eq!(events(&on.logs), events(&ob.logs), "no FairPriceKept, the same SwapEvent");
            assert!(fair_price_kept(&on.logs).is_none());
            // The window counts token 1: what a buy took out, what a sell put in.
            let (paid, got) = moved(&base, &ub, side, before);
            let flow = if side == Side::Buy { got } else { paid };
            // The window is the slot's leader group: it starts at a slot divisible by 4.
            assert_eq!(window(&new, &p), (slot - slot % WINDOW, flow));
            println!("route  {:14} {side:?} {kind:?}: {} CU (deployed {}, +{})", p.name, on.cu, ob.cu, on.cu - ob.cu);
        }
    }
    // A route bigger than the window's limit is refused whole, at any price: the limit closes
    // it (the owner's rule says no rule may; the write-up weighs this).
    let p = big_brain();
    let mut w = World::new(Build::New);
    let s = on(&w, &p, 0, Some(0));
    w.configure(&p, s);
    let u = trader(&mut w, &p, "router");
    let f = w.swap(&p, &u, Swap { route: Route::Cpi, ..with_reference(sized(&w, &p, Side::Buy, Kind::ExactIn, SOL / 2)) }).unwrap_err();
    assert!(f.is("FairPriceLimit"), "{f:?}");

    // Only a BAYLA sell under about 0.015 SOL beat PumpSwap's price at this slot, by at most
    // 0.025% (our price after our fee, at the margin). At band 0 it gets PumpSwap's price; what it
    // would have got over that stays in the pool.
    let p = bayla();
    let (mut new, mut base) = World::pair(|w| {
        let s = on(w, &p, 0, Some(0));
        w.configure(&p, s)
    });
    let s = Swap { route: Route::Cpi, ..with_reference(sized(&new, &p, Side::Sell, Kind::ExactIn, SOL / 200)) };
    let (un, ub) = (trader(&mut new, &p, "router"), trader(&mut base, &p, "router"));
    let before = balances(&base, &ub);
    let on = new.swap(&p, &un, s).unwrap();
    base.swap(&p, &ub, s).unwrap();
    let (_, got_base) = moved(&base, &ub, Side::Sell, before);
    let (_, _, kept, r_in, r_out) = fair_price_kept(&on.logs).expect("kept");
    let (r0, r1) = new.reference_reserves(&p);
    assert_eq!((r_in, r_out), (r1, r0));
    assert_eq!(got_base - kept, fair_max_out(s.amount, r1, r0, 0));
    assert_eq!(new.amount(&un.account_0), base.amount(&ub.account_0) - kept);
    println!("BAYLA sell of {} at band 0: {kept} lamports kept, {:.4}% of {got_base}", s.amount, kept as f64 * 100.0 / got_base as f64);
}

// 4. A stale pool: the outside price moved 10% and ours has not. A trader (a rival bot taking the
//    gap) gets the outside price, not ours; what it would have got over that stays in the pool.
#[test]
fn on_a_stale_pool_a_swap_gets_the_reference_price_and_the_rest_stays_in_the_pool() {
    for p in [bayla(), big_brain()] {
        for band in [0, 2_500] {
            for (side, kind) in SIDES_AND_KINDS {
                let route = if kind == Kind::ExactIn { Route::Direct } else { Route::Cpi };
                let (mut new, mut base) = World::pair(|w| {
                    let s = on(w, &p, band, Some(0));
                    w.configure(&p, s);
                    // The coin up 10% outside: buying it here is the gift; down 10%: selling it is.
                    move_reference(w, &p, if side == Side::Buy { 10 } else { -10 });
                });
                let s = Swap { route, ..with_reference(sized(&new, &p, side, kind, SOL / 20)) };
                let (un, ub) = (trader(&mut new, &p, "rival"), trader(&mut base, &p, "rival"));
                let (bn, bb) = (balances(&new, &un), balances(&base, &ub));
                let on = new.swap(&p, &un, s).unwrap_or_else(|f| panic!("{} {side:?} {kind:?}: {f:?}", p.name));
                base.swap(&p, &ub, s).unwrap();
                let (paid_n, got_n) = moved(&new, &un, side, bn);
                let (paid_b, got_b) = moved(&base, &ub, side, bb);
                let (r0, r1) = new.reference_reserves(&p);
                let (r_in, r_out) = if side == Side::Buy { (r0, r1) } else { (r1, r0) };
                let (pool, base_input, kept, ev_in, ev_out) = fair_price_kept(&on.logs).expect("the rule kept some");
                assert_eq!((pool, ev_in, ev_out), (p.pool, r_in, r_out));
                // Neither coin has a transfer fee: what the pool counts is what moved.
                let out_vault = if side == Side::Buy { p.vault_1 } else { p.vault_0 };
                let in_vault = if side == Side::Buy { p.vault_0 } else { p.vault_1 };
                match kind {
                    Kind::ExactIn => {
                        assert!(base_input);
                        assert_eq!(paid_n, paid_b);
                        assert_eq!(got_n, fair_max_out(paid_n, r_in, r_out, band));
                        assert_eq!(kept, got_b - got_n);
                        assert_eq!(new.amount(&out_vault), base.amount(&out_vault) + kept);
                    }
                    Kind::ExactOut => {
                        assert!(!base_input);
                        assert_eq!(got_n, got_b);
                        assert_eq!(paid_n, fair_min_in(got_n, r_in, r_out, band));
                        assert_eq!(kept, paid_n - paid_b);
                        assert_eq!(new.amount(&in_vault), base.amount(&in_vault) + kept);
                    }
                }
                // The pool's fees owed are the curve's, as the deployed program's: the kept part is the LPs'.
                let fees = |w: &World| (341..413).step_by(8).map(|at| w.word(&p.pool, at)).collect::<Vec<_>>();
                assert_eq!(fees(&new), fees(&base));
                let kept_pct = kept as f64 * 100.0 / if kind == Kind::ExactIn { got_b } else { paid_b } as f64;
                println!("stale  {:14} band {band:>5} {side:?} {kind:?}: kept {kept} ({kept_pct:.2}%), {} CU", p.name, on.cu);
            }
        }
    }
    // A trader's slippage limit still holds against the fair price: asking for the curve's input
    // on a stale pool is refused, not filled at a worse price.
    let p = bayla();
    let (mut new, mut base) = World::pair(|w| {
        let s = on(w, &p, 0, None);
        w.configure(&p, s);
        move_reference(w, &p, 10);
    });
    let s = with_reference(sized(&new, &p, Side::Buy, Kind::ExactOut, SOL / 5));
    let (un, ub) = (trader(&mut new, &p, "rival"), trader(&mut base, &p, "rival"));
    let bb = balances(&base, &ub);
    base.swap(&p, &ub, s).unwrap();
    let (paid_b, _) = moved(&base, &ub, Side::Buy, bb);
    let f = new.swap(&p, &un, Swap { limit: paid_b, ..s }).unwrap_err();
    assert!(f.is("ExceededSlippage"), "{f:?}");
}

// 5. The limit: within a window of 4 slots the swaps on a pool move at most factor × outside
//    fee × reference depth of token 1, the depth never above the ceiling the admin set.
#[test]
fn the_limit_caps_each_window_and_a_flash_deposit_outside_does_not_raise_it() {
    let p = bayla();
    let mut w = World::new(Build::New);
    let s = on(&w, &p, 2_500, Some(0));
    let ceiling = s.reference.unwrap().1;
    w.configure(&p, s);
    let (r0, r1) = w.reference_reserves(&p);
    let limit = limit_for(r1, ceiling);
    println!("BAYLA limit: {limit} BAYLA units a window ({:.4} SOL at PumpSwap's price)", limit as f64 * r0 as f64 / r1 as f64 / 1e9);
    let u = trader(&mut w, &p, "trader");
    let sell = |amount: u64| Swap { side: Side::Sell, kind: Kind::ExactIn, amount, limit: 1, with_reference: true, route: Route::Direct };
    let buy = |sol: u64| Swap { side: Side::Buy, kind: Kind::ExactIn, amount: sol, limit: 1, with_reference: true, route: Route::Direct };

    // From the first slot of a leader group: a buy opens the group's window and counts what it
    // took out.
    let off = w.slot() % WINDOW;
    if off != 0 {
        w.warp(WINDOW - off);
    }
    let start = w.slot();
    assert_eq!(start % WINDOW, 0);
    let before = balances(&w, &u);
    w.swap(&p, &u, buy(SOL / 5)).unwrap();
    let (_, got) = moved(&w, &u, Side::Buy, before);
    assert_eq!(window(&w, &p), (start, got));
    // A sell counts what it puts in: one unit past what is left is refused, what is left passes.
    let left = limit - got;
    assert!(w.swap(&p, &u, sell(left + 1)).unwrap_err().is("FairPriceLimit"));
    w.swap(&p, &u, sell(left)).unwrap();
    assert_eq!(window(&w, &p), (start, limit));
    // Full: anything more in this window is refused, by any route, to the group's last slot.
    assert!(w.swap(&p, &u, buy(SOL / 100)).unwrap_err().is("FairPriceLimit"));
    w.warp(WINDOW - 1);
    assert!(w.swap(&p, &u, Swap { route: Route::Cpi, ..sell(1_000_000) }).unwrap_err().is("FairPriceLimit"));
    // The tier's keeper is not counted and not stopped (mode 1).
    let keeper = w.keeper(&p);
    let coin = coin_for(&w, &p, 20 * SOL);
    let k = w.user(&p, keeper, 20 * SOL, coin);
    w.swap(&p, &k, sized(&w, &p, Side::Buy, Kind::ExactIn, SOL)).unwrap();
    assert_eq!(window(&w, &p), (start, limit));
    // The next group's first slot: a new window.
    w.warp(1);
    let before = balances(&w, &u);
    w.swap(&p, &u, buy(SOL / 5)).unwrap();
    let (_, got) = moved(&w, &u, Side::Buy, before);
    assert_eq!(window(&w, &p), (start + WINDOW, got));
    // One swap alone over the limit is refused in a fresh window; the limit itself passes.
    w.warp(WINDOW);
    assert!(w.swap(&p, &u, sell(limit + 1)).unwrap_err().is("FairPriceLimit"));
    assert!(w.swap(&p, &u, buy(SOL)).unwrap_err().is("FairPriceLimit"));
    w.swap(&p, &u, sell(limit)).unwrap();

    // A flash deposit triples PumpSwap's pool (its price kept): the limit stays at the ceiling.
    w.warp(WINDOW);
    let (a0, a1) = (w.amount(&p.ref_vault_0), w.amount(&p.ref_vault_1));
    let adjustment = r0 - a0;
    w.set_amount(&p.ref_vault_0, 3 * r0 - adjustment);
    w.set_amount(&p.ref_vault_1, 3 * a1);
    assert_eq!(w.reference_reserves(&p), (3 * r0, 3 * r1));
    assert!(w.swap(&p, &u, sell(limit + 1)).unwrap_err().is("FairPriceLimit"));
    w.swap(&p, &u, sell(limit)).unwrap();

    // Liquidity that leaves lowers it at once: half the depth, half the limit.
    w.warp(WINDOW);
    w.set_amount(&p.ref_vault_0, r0 / 2 - adjustment);
    w.set_amount(&p.ref_vault_1, a1 / 2);
    let half = limit_for(a1 / 2, ceiling);
    assert!(w.swap(&p, &u, sell(half + 1)).unwrap_err().is("FairPriceLimit"));
    w.swap(&p, &u, sell(half)).unwrap();

    // An empty reference is no price: the swap is refused, never priced at nothing.
    w.warp(WINDOW);
    w.set_amount(&p.ref_vault_1, 0);
    assert!(w.swap(&p, &u, sell(1_000_000)).unwrap_err().is("FairPriceReferenceUnreadable"));
}

// 6. A swap that leaves out the reference, or passes another one, is refused: it is never
//    priced against accounts the pool did not name.
#[test]
fn a_swap_must_pass_the_reference_its_pool_names() {
    let (p, other) = (bayla(), big_brain());
    let fresh = || {
        let mut w = World::new(Build::New);
        let s = on(&w, &p, 0, Some(0));
        w.configure(&p, s);
        let u = trader(&mut w, &p, "trader");
        (w, u)
    };
    let (mut w, u) = fresh();
    let s = sized(&w, &p, Side::Buy, Kind::ExactIn, SOL / 20);
    // None at all, directly or through a program.
    assert!(w.swap(&p, &u, s).unwrap_err().is("FairPriceReferenceMissing"));
    assert!(w.swap(&p, &u, Swap { route: Route::Cpi, ..s }).unwrap_err().is("FairPriceReferenceMissing"));
    // Its vaults in the other order, or another pool's reference.
    let mut ix = w.swap_ix(&p, &u, &with_reference(s));
    ix.accounts.swap(14, 15);
    assert!(w.send(&u.key, &[ix]).unwrap_err().is("FairPriceReferenceMissing"));
    let mut ix = w.swap_ix(&p, &u, &with_reference(s));
    ix.accounts[13].pubkey = other.ref_pool;
    ix.accounts[14].pubkey = other.ref_vault_0;
    ix.accounts[15].pubkey = other.ref_vault_1;
    assert!(w.send(&u.key, &[ix]).unwrap_err().is("FairPriceReferenceMissing"));
    // The named accounts, but no longer PumpSwap's pool (its owner changed).
    let (mut w, u) = fresh();
    w.edit(&p.ref_pool, |a| a.owner = solana_sdk_ids::system_program::ID);
    assert!(w.swap(&p, &u, with_reference(s)).unwrap_err().is("FairPriceReferenceUnreadable"));
    // The control: the right accounts pass.
    let (mut w, u) = fresh();
    w.swap(&p, &u, with_reference(s)).unwrap();
}

// 7. Only the admin names references and sets the tier's rule, and the bytes they write are the
//    ones the swaps above were set up with.
#[test]
fn the_admin_alone_sets_the_rule_and_writes_the_bytes_the_swaps_read() {
    let (b, bb) = (bayla(), big_brain());
    let mut w = World::new(Build::New);
    let admin = key(ADMIN);
    let stranger = named("stranger");
    w.fund(&stranger);
    let (_, r1) = w.reference_reserves(&b);
    let vaults = [b.ref_vault_0, b.ref_vault_1];
    let refused = |w: &mut World, ix: Instruction, signer: &Pubkey, code: &str| {
        let f = w.send(signer, &[ix]).unwrap_err();
        assert!(f.is(code), "{code}: {f:?}");
    };

    // The pool's reference.
    let set = |signer, venue, fee, ceiling, vaults| World::set_price_reference_ix(&b, signer, venue, fee, ceiling, vaults);
    refused(&mut w, set(stranger, 1, OUTSIDE_FEE, r1, vaults), &stranger, "InvalidOwner");
    refused(&mut w, set(admin, 1, OUTSIDE_FEE, r1, [b.ref_vault_1, b.ref_vault_0]), &admin, "FairPriceReferenceUnreadable");
    refused(&mut w, set(admin, 2, OUTSIDE_FEE, r1, vaults), &admin, "FairPriceReferenceUnreadable");
    refused(&mut w, set(admin, 3, OUTSIDE_FEE, r1, vaults), &admin, "FairPriceReferenceUnreadable");
    refused(&mut w, set(admin, 9, OUTSIDE_FEE, r1, vaults), &admin, "FairPriceReferenceUnreadable");
    refused(&mut w, set(admin, 1, 0, r1, vaults), &admin, "InvalidInput");
    refused(&mut w, set(admin, 1, 100_001, r1, vaults), &admin, "InvalidInput");
    refused(&mut w, set(admin, 1, OUTSIDE_FEE, 0, vaults), &admin, "InvalidInput");
    let o = w.send(&admin, &[set(admin, 1, OUTSIDE_FEE, r1, vaults)]).unwrap();
    let d = event_discriminator("PriceReferenceSet");
    assert!(events(&o.logs).iter().any(|e| e[..8] == d));
    let mut twin = World::new(Build::New);
    twin.configure(&b, Settings { mode: 0, band: 0, factor: 0, window_slots: 0, guard: None, reference: Some((OUTSIDE_FEE, r1)) });
    assert_eq!(w.account(&b.pool).data, twin.account(&b.pool).data, "set_price_reference writes what configure writes");
    println!("set_price_reference (PumpSwap): {} CU", o.cu);
    // BIG BRAIN on AMM v4.
    let (_, bb1) = w.reference_reserves(&bb);
    let o = w
        .send(&admin, &[World::set_price_reference_ix(&bb, admin, 2, OUTSIDE_FEE, bb1, [bb.ref_vault_0, bb.ref_vault_1])])
        .unwrap();
    println!("set_price_reference (AMM v4): {} CU", o.cu);
    // Cleared: venue 0, every word it used back to 0 and the rest as it was.
    let fixture_pool = fixture(&b.pool.to_string()).data;
    w.send(&admin, &[set(admin, 0, 0, 0, vaults)]).unwrap();
    assert_eq!(w.account(&b.pool).data, fixture_pool);

    // The tier's settings (update_amm_config params 10-13).
    let cfg = |signer, param, value| World::update_amm_config_ix(b.config, signer, param, value);
    refused(&mut w, cfg(stranger, 12, FACTOR), &stranger, "InvalidOwner");
    refused(&mut w, cfg(admin, 10, 1), &admin, "InvalidInput"); // not before its factor and window
    for (param, value) in [(12u8, FACTOR), (13, WINDOW), (11, 2_500), (10, 1)] {
        let o = w.send(&admin, &[cfg(admin, param, value)]).unwrap();
        let d = event_discriminator("FairPriceSettingChanged");
        assert!(events(&o.logs).iter().any(|e| e[..8] == d));
    }
    refused(&mut w, cfg(admin, 10, 3), &admin, "InvalidInput");
    refused(&mut w, cfg(admin, 11, 10_001), &admin, "InvalidInput");
    refused(&mut w, cfg(admin, 12, 0), &admin, "InvalidInput");
    refused(&mut w, cfg(admin, 13, 151), &admin, "InvalidInput");
    let mut twin = World::new(Build::New);
    twin.configure(&b, Settings { mode: 1, band: 2_500, factor: FACTOR, window_slots: WINDOW, guard: None, reference: None });
    assert_eq!(w.account(&b.config).data, twin.account(&b.config).data, "update_amm_config writes what configure writes");
    // Off again leaves the other settings, and the guard and keeper, as they were.
    w.send(&admin, &[cfg(admin, 10, 0)]).unwrap();
    let t = w.account(&b.config).data;
    let f = fixture(&b.config.to_string()).data;
    assert_eq!(t[..TIER_PADDING], f[..TIER_PADDING]);
    assert_eq!(w.word(&b.config, TIER_PADDING), 0);
}

// 8. What the rule costs in compute units, against the deployed source's own v3 build.
#[test]
fn compute_units() {
    #[derive(Clone, Copy)]
    enum Who {
        Trader,
        Keeper,
    }
    let measure = |build: Build, p: &Pool, kind: Kind, rule: bool, who: Who, route: Route, stale: bool| -> u64 {
        let mut w = World::new(build);
        let mut s = on(&w, p, 0, Some(0));
        if !rule {
            s = Settings { mode: 0, reference: None, ..s };
        }
        w.configure(p, s);
        if stale {
            move_reference(&mut w, p, 10);
        }
        let payer = match who {
            Who::Trader => named("trader"),
            Who::Keeper => w.keeper(p),
        };
        let coin = coin_for(&w, p, 20 * SOL);
        let u = w.user(p, payer, 20 * SOL, coin);
        let with_ref = rule && matches!(who, Who::Trader) && build == Build::New;
        let swap = Swap { route, with_reference: with_ref, ..sized(&w, p, Side::Buy, kind, SOL / 20) };
        let o = w.swap(p, &u, swap).unwrap_or_else(|f| panic!("{f:?}"));
        if stale && with_ref {
            assert!(fair_price_kept(&o.logs).is_some());
        }
        o.cu
    };
    let mut table = String::from("| pool (reference) | swap | deployed build | new, rule off | new, rule on: keeper | new, rule on: trader at a fair price | new, rule on: trader on a stale pool | deployed, through a program | new, rule on, through a program |\n|---|---|---|---|---|---|---|---|---|\n");
    for p in [bayla(), big_brain()] {
        for kind in [Kind::ExactIn, Kind::ExactOut] {
            let base = measure(Build::Base, &p, kind, false, Who::Trader, Route::Direct, false);
            let off = measure(Build::New, &p, kind, false, Who::Trader, Route::Direct, false);
            let base_keeper = measure(Build::Base, &p, kind, false, Who::Keeper, Route::Direct, false);
            let keeper = measure(Build::New, &p, kind, true, Who::Keeper, Route::Direct, false);
            let fair = measure(Build::New, &p, kind, true, Who::Trader, Route::Direct, false);
            let stale = measure(Build::New, &p, kind, true, Who::Trader, Route::Direct, true);
            let base_cpi = measure(Build::Base, &p, kind, false, Who::Trader, Route::Cpi, false);
            let cpi = measure(Build::New, &p, kind, true, Who::Trader, Route::Cpi, false);
            let d = |x: u64, b: u64| format!("{x} ({:+})", x as i64 - b as i64);
            let venue = if p.venue == VENUE_PUMPSWAP { "PumpSwap" } else { "AMM v4" };
            table.push_str(&format!(
                "| {} ({venue}) | {} | {base} | {} | {} (deployed keeper {base_keeper}) | {} | {} | {base_cpi} | {} |\n",
                p.name,
                if kind == Kind::ExactIn { "base input" } else { "base output" },
                d(off, base),
                d(keeper, base_keeper),
                d(fair, base),
                d(stale, base),
                d(cpi, base_cpi),
            ));
            // What the report states, with about 100 CU of headroom: a change that makes the rule
            // dearer (losing the multiplication-only check at a fair price costs about 200 more)
            // fails here.
            assert!(fair - base <= 2_250 && stale - base <= 3_250 && cpi - base_cpi <= 4_400, "{table}");
            assert!(off.abs_diff(base) <= 24 && keeper.abs_diff(base_keeper) <= 40, "{table}");
        }
    }
    println!("{table}");
    if let Ok(path) = std::env::var("FP_CU_OUT") {
        std::fs::write(path, &table).unwrap();
    }
}
