//! The rehearsal (FAIR-PRICE-PLAN.md step 3): the best attacker I can build, against the build
//! with the rule on, on the mainnet snapshot, with the reference pools traded through their
//! own programs (src/venues.rs). Needs `node fixtures/venues.mjs` first, so these tests are
//! ignored by default: `cargo test --test rehearsal -- --ignored --nocapture --test-threads=1`.
use fair_price_sim::venues::{venues_present, COIN_CREATOR_VAULT_ATA};
use fair_price_sim::*;

fn world() -> World {
    assert!(venues_present(), "run `node fixtures/venues.mjs` first");
    let mut w = World::new(Build::New);
    w.add_venues();
    w
}

/// The reference's price check: what the venue's own program pays for a small trade, against
/// the reserves our reader takes (src/lib.rs reference_reserves, the program's reader).
#[test]
#[ignore = "needs fixtures/venues (node fixtures/venues.mjs)"]
fn the_venues_trade_through_their_own_programs() {
    for p in [bayla(), big_brain()] {
        let mut w = world();
        let who = named(&format!("venue check {}", p.name));
        let u = w.user(&p, who, 10_000_000_000, 10_000_000_000_000);
        if p.venue == VENUE_PUMPSWAP {
            w.send(&who, &[World::pumpswap_user_ix(who)]).expect("volume account");
        }
        for (side, amount) in [(Side::Buy, 100_000_000u64), (Side::Sell, 0)] {
            let (r0, r1) = w.reference_reserves(&p);
            let amount = if side == Side::Sell { (amount_for_sol(r0, r1, 100_000_000)).max(1) } else { amount };
            let (got_before, gave_before) = match side {
                Side::Buy => (w.amount(&u.account_1), w.amount(&u.account_0)),
                Side::Sell => (w.amount(&u.account_0), w.amount(&u.account_1)),
            };
            let ix = w.outside_swap_ix(&p, &u, side, amount);
            let o = w.send(&who, &[ix]).unwrap_or_else(|f| panic!("{} {side:?}: {}\n{}", p.name, f.err, f.logs.join("\n")));
            let (got, gave) = match side {
                Side::Buy => (w.amount(&u.account_1) - got_before, gave_before - w.amount(&u.account_0)),
                Side::Sell => (w.amount(&u.account_0) - got_before, gave_before - w.amount(&u.account_1)),
            };
            // The fee-free constant-product output on the reserves our reader takes.
            let (rin, rout) = match side {
                Side::Buy => (r0, r1),
                Side::Sell => (r1, r0),
            };
            let ideal = (gave as u128 * rout as u128 / (rin as u128 + gave as u128)) as u64;
            println!(
                "{} {side:?}: gave {gave}, got {got}; fee-free on our reserves {ideal}: venue kept {:.4}% ({} CU)",
                p.name,
                100.0 * (1.0 - got as f64 / ideal as f64),
                o.cu
            );
        }
    }
}

/// Token 1 worth about `sol` lamports at the reserves' price.
fn amount_for_sol(r0: u64, r1: u64, sol: u64) -> u64 {
    (sol as u128 * r1 as u128 / r0 as u128) as u64
}

const SOL: u64 = 1_000_000_000;
/// The limit counts the outside fee no attacker can take back: PumpSwap charges BAYLA trades
/// 1.05%, but 0.80% of it is the coin creator's, so a creator faking the price pays 0.25%
/// (its LP and protocol shares); AMM v4 charges 0.25%.
const OUTSIDE_FEE: u64 = 2_500;
/// The limit factor (millionths): 1 unless FP_FACTOR names another, to measure the choice.
fn factor() -> u64 {
    std::env::var("FP_FACTOR").map_or(1_000_000, |f| f.parse().expect("FP_FACTOR: millionths"))
}
const WINDOW: u64 = 4;

/// Which way our pool is stale: its coin cheaper than the reference (a bot buys it from us and
/// sells it outside), or dearer (a bot buys outside and sells to us).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Gap {
    Cheap,
    Dear,
}

/// One starting point: our pool `gap` by `g_ppm` (millionths) off its reference, the rule on or
/// off, and an attacker holding plenty of both coins, at the start of a 4-slot group.
struct Bench {
    w: World,
    p: Pool,
    u: User,
    gap: Gap,
    rule_on: bool,
    /// the reference's reserves before the attack (its fair price)
    r: (u64, u64),
    full_push: u64,
}

fn copy(w: &World) -> World {
    World { svm: w.svm.clone(), build: w.build }
}

/// Our pool's reserves as its swap counts them: vaults less the fees it owes (protocol 341/349,
/// fund 357/365, creator 397/405).
fn our_reserves(w: &World, p: &Pool) -> (u64, u64) {
    let owed = |a, b, c| w.word(&p.pool, a) + w.word(&p.pool, b) + w.word(&p.pool, c);
    (w.amount(&p.vault_0) - owed(341, 357, 397), w.amount(&p.vault_1) - owed(349, 365, 405))
}

fn bench(p: Pool, gap: Gap, g_ppm: u64, rule_on: bool) -> Bench {
    let mut w = world();
    let who = named(&format!("attacker {}", p.name));
    let (r0, r1) = w.reference_reserves(&p);
    let u = w.user(&p, who, 2_000 * SOL, amount_for_sol(r0, r1, 2_000 * SOL));
    if p.venue == VENUE_PUMPSWAP {
        w.send(&who, &[World::pumpswap_user_ix(who)]).expect("volume account");
    }
    if rule_on {
        w.configure(&p, Settings { mode: 1, band: 0, factor: factor(), window_slots: WINDOW, guard: None, reference: Some((OUTSIDE_FEE, r1)) });
    }
    // Our pool stale: its token-1 reserve set so its price is the reference's -/+ g.
    let (x0, x1) = our_reserves(&w, &p);
    let target = match gap {
        Gap::Cheap => x0 as u128 * r1 as u128 * 1_000_000 / (r0 as u128 * (1_000_000 - g_ppm) as u128),
        Gap::Dear => x0 as u128 * r1 as u128 * 1_000_000 / (r0 as u128 * (1_000_000 + g_ppm) as u128),
    } as u64;
    let vault_1 = w.amount(&p.vault_1) - x1 + target;
    w.set_amount(&p.vault_1, vault_1);
    let off = w.slot() % WINDOW;
    if off != 0 {
        w.warp(WINDOW - off);
    }
    // The push that moves a constant-product reference by g (before its fee).
    let g = g_ppm as f64 / 1e6;
    let full_push = match gap {
        Gap::Cheap => r0 as f64 * (1.0 / (1.0 - g).sqrt() - 1.0),
        Gap::Dear => r0 as f64 * ((1.0 + g).sqrt() - 1.0),
    } as u64;
    Bench { w, p, u, gap, rule_on, r: (r0, r1), full_push }
}

/// The attacker's play: push the reference by `push` lamports' worth (0: a plain arbitrage), trade
/// our pool for `x` lamports' worth in `pieces` swaps in each of `windows` windows (one fake held
/// across them, as a block producer holding that many 4-slot groups could), then close on the
/// reference until it holds exactly the coin it started with. The push and the first window's
/// swaps are one transaction (a bundle: all or nothing). Some(net lamports), or None when that
/// first transaction is refused. A `creator` attacker is also the coin's creator on PumpSwap, so
/// the creator fee its trades pay there comes back to it.
fn play(b: &Bench, push: u64, x: u64, pieces: u64, windows: u64, creator: bool) -> Option<i128> {
    let mut w = copy(&b.w);
    let (p, u) = (b.p, b.u);
    let (sol0, coin0) = (w.amount(&u.account_0), w.amount(&u.account_1));
    let creator_vault = key(COIN_CREATOR_VAULT_ATA);
    let creator0 = if creator { w.amount(&creator_vault) } else { 0 };
    let (r0, r1) = b.r;
    let mut first = vec![];
    if push > 0 {
        first.push(match b.gap {
            Gap::Cheap => w.outside_swap_ix(&p, &u, Side::Sell, amount_for_sol(r0, r1, push)),
            Gap::Dear => w.outside_swap_ix(&p, &u, Side::Buy, push),
        });
    }
    let ours = |w: &World| -> Vec<_> {
        let (side, amount) = match b.gap {
            Gap::Cheap => (Side::Buy, x / pieces),
            Gap::Dear => (Side::Sell, amount_for_sol(r0, r1, x) / pieces),
        };
        let s = Swap { side, kind: Kind::ExactIn, amount, limit: 0, with_reference: b.rule_on, route: Route::Direct };
        (0..pieces).map(|_| w.swap_ix(&p, &u, &s)).collect()
    };
    first.extend(ours(&w));
    w.send(&u.key, &first).ok()?;
    for _ in 1..windows {
        w.warp(WINDOW);
        let ixs = ours(&w);
        // A window whose swaps are refused is a window the attacker sits out.
        let _ = w.send(&u.key, &ixs);
    }
    let coin = w.amount(&u.account_1);
    if coin > coin0 {
        let ix = w.outside_swap_ix(&p, &u, Side::Sell, coin - coin0);
        w.send(&u.key, &[ix]).unwrap_or_else(|f| panic!("close: {}\n{}", f.err, f.logs.join("\n")));
    } else if coin < coin0 {
        let ix = w.outside_buy_exact_ix(&p, &u, coin0 - coin, w.amount(&u.account_0));
        w.send(&u.key, &[ix]).unwrap_or_else(|f| panic!("close: {}\n{}", f.err, f.logs.join("\n")));
    }
    assert_eq!(w.amount(&u.account_1), coin0, "the attacker ends with the coin it started with");
    let back = if creator { w.amount(&creator_vault) as i128 - creator0 as i128 } else { 0 };
    Some(w.amount(&u.account_0) as i128 - sol0 as i128 + back)
}

const SIZES: [u64; 11] = [10, 30, 100, 200, 350, 500, 750, 1_000, 1_500, 2_500, 4_000]; // millisol
const FAKES: [f64; 5] = [0.25, 0.5, 0.75, 1.0, 1.25]; // of the full push

#[derive(Clone, Copy, Debug)]
struct Best {
    net: i128,
    x: u64,
    push: u64,
    pieces: u64,
}

fn best(b: &Bench, windows: u64, pushes: &[f64], pieces: &[u64]) -> Best {
    best_as(b, windows, pushes, pieces, false)
}

fn best_as(b: &Bench, windows: u64, pushes: &[f64], pieces: &[u64], creator: bool) -> Best {
    let mut best = Best { net: i128::MIN, x: 0, push: 0, pieces: 0 };
    for &f in pushes {
        let push = (b.full_push as f64 * f) as u64;
        for &n in pieces {
            for ms in SIZES {
                let x = ms * SOL / 1_000;
                if let Some(net) = play(b, push, x, n, windows, creator) {
                    if net > best.net {
                        best = Best { net, x, push, pieces: n };
                    }
                }
            }
        }
    }
    best
}

fn sol(l: i128) -> String {
    format!("{:+.6}", l as f64 / 1e9)
}

/// Every play the attacker has, on both pools, both ways, our pool 1%, 3% and 10% stale: with
/// the rule off it profits; with the rule on, in one window, its best play loses.
#[test]
#[ignore = "needs fixtures/venues (node fixtures/venues.mjs)"]
fn the_attacker_loses_with_the_rule_on() {
    let mut rows = vec![];
    for p in [bayla(), big_brain()] {
        for gap in [Gap::Cheap, Gap::Dear] {
            for g_ppm in [10_000u64, 30_000, 100_000] {
                let off = best(&bench(p, gap, g_ppm, false), 1, &[0.0], &[1]);
                let on_bench = bench(p, gap, g_ppm, true);
                let plain = best(&on_bench, 1, &[0.0], &[1]);
                let fake = best(&on_bench, 1, &FAKES, &[1, 4]);
                let creator = (p.venue == VENUE_PUMPSWAP).then(|| best_as(&on_bench, 1, &FAKES, &[1, 4], true));
                let limit = on_bench.w.reference_reserves(&p).1 as u128 * OUTSIDE_FEE as u128 * factor() as u128 / 1_000_000_000_000;
                let shown = |r: &Best| format!("{} (x {} SOL, push {:.3} SOL, {} piece(s))", sol(r.net), r.x as f64 / 1e9, r.push as f64 / 1e9, r.pieces);
                let row = format!(
                    "| {} | {:?} {}% | {} (x {} SOL) | {} | {} | {} | {:.3} SOL | {:.3} SOL |",
                    p.name, gap, g_ppm / 10_000,
                    sol(off.net), off.x as f64 / 1e9,
                    sol(plain.net),
                    shown(&fake),
                    creator.as_ref().map_or("(no creator fee)".into(), shown),
                    on_bench.full_push as f64 / 1e9,
                    limit as f64 * on_bench.r.0 as f64 / on_bench.r.1 as f64 / 1e9,
                );
                println!("{row}");
                let worst = plain.net.max(fake.net).max(creator.map_or(i128::MIN, |c| c.net));
                rows.push((row, off.net, worst));
            }
        }
    }
    println!("| pool | our pool stale | rule off: best | rule on: plain arbitrage | rule on: best fake | rule on: best fake by the coin's creator | full fake | limit per window |");
    println!("|---|---|---|---|---|---|---|---|");
    for (r, _, _) in &rows {
        println!("{r}");
    }
    for (r, off, on) in &rows {
        assert!(*on <= 0, "the attacker profits with the rule on: {r}");
        assert!(*off > 0 || r.contains(" 1% "), "a stale pool pays with the rule off: {r}");
    }
}

/// One fake held across k windows (a block producer holding k 4-slot groups in a row): the limit
/// is per window, so the attacker's room grows with k while the fake costs the same.
#[test]
#[ignore = "needs fixtures/venues (node fixtures/venues.mjs)"]
fn a_fake_held_across_windows() {
    println!("factor {}", factor());
    println!("| pool | our pool stale | windows | best net | x per window | push | best net, the coin's creator |");
    println!("|---|---|---|---|---|---|---|");
    for p in [bayla(), big_brain()] {
        for g_ppm in [30_000u64, 100_000] {
            let b = bench(p, Gap::Cheap, g_ppm, true);
            for k in 1..=4u64 {
                let r = best(&b, k, &FAKES, &[1]);
                let c = (p.venue == VENUE_PUMPSWAP).then(|| best_as(&b, k, &FAKES, &[1], true));
                println!(
                    "| {} | Cheap {}% | {k} | {} | {} SOL | {:.3} of {:.3} SOL | {} |",
                    p.name, g_ppm / 10_000, sol(r.net), r.x as f64 / 1e9, r.push as f64 / 1e9, b.full_push as f64 / 1e9,
                    c.map_or("(no creator fee)".into(), |c| format!("{} (x {} SOL)", sol(c.net), c.x as f64 / 1e9))
                );
            }
        }
    }
}
