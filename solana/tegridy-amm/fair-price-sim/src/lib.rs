//! TEST ONLY: the harness tests/fair_price.rs runs the pool program in. A world is Agave 4.1's
//! runtime (LiteSVM 0.14, SBPF v3 on, v0-v2 deploys off, as mainnet since 2026-12-10) holding:
//! - one build of cp-swap at its mainnet address: the new build (FP_NEW_SO) or the deployed
//!   source's own v3 build (FP_BASE_SO: c24947dfb, sha256 3bc4fd2c..., the pack's roll-back file);
//! - the test-only program that calls another program (FP_CPI_SO, tests/cpi-caller), standing in
//!   for an aggregator's or a bot's own program;
//! - every account a swap on BAYLA/SOL and BIG BRAIN/SOL reads, and their reference pools, as
//!   mainnet held them at one slot (fixtures/, written by fixtures/snapshot.mjs), and that
//!   slot's clock.
//! Signatures are not checked (sigverify off): a test may sign as the admin or the tier's keeper.
//! Nothing else differs from mainnet's runtime. Nothing here touches any network.
use agave_feature_set::{disable_sbpf_v0_v1_v2_deployment, enable_sbpf_v3_deployment_and_execution};
use litesvm::LiteSVM;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_message::Message;
use solana_pubkey::Pubkey;
use solana_transaction::Transaction;
use std::path::PathBuf;
use std::str::FromStr;

pub const CP_SWAP: &str = "EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT";
/// lib.rs `admin::ID`, the mainnet build's
pub const ADMIN: &str = "GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd";
pub const AUTH_SEED: &[u8] = b"vault_and_lp_mint_auth_seed";

// Byte offsets in the accounts (the 8-byte discriminator counted).
/// AmmConfig: swap_guard, keeper, padding (the rule's words 0 to 3).
pub const TIER_GUARD: usize = 116;
pub const TIER_KEEPER: usize = 124;
pub const TIER_PADDING: usize = 156;
/// PoolState: padding, 28 words (the rule's words 2 to 18).
pub const POOL_PADDING: usize = 413;
pub const POOL_WINDOW_START: usize = POOL_PADDING + 8 * 17;
pub const POOL_WINDOW_FLOW: usize = POOL_PADDING + 8 * 18;

pub const VENUE_PUMPSWAP: u64 = 1;
pub const VENUE_RAYDIUM_AMM_V4: u64 = 2;

pub mod venues;

pub fn key(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}

/// A key of our own, the same in every world: sha256 of a name.
pub fn named(s: &str) -> Pubkey {
    Pubkey::new_from_array(Sha256::digest(s.as_bytes()).into())
}

pub fn cp_swap() -> Pubkey {
    key(CP_SWAP)
}

pub fn cpi_caller() -> Pubkey {
    named("cpi caller")
}

pub fn authority() -> Pubkey {
    Pubkey::find_program_address(&[AUTH_SEED], &cp_swap()).0
}

fn u64_at(d: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(d[at..at + 8].try_into().unwrap())
}

fn i64_at(d: &[u8], at: usize) -> i64 {
    i64::from_le_bytes(d[at..at + 8].try_into().unwrap())
}

/// One of our pools, its accounts and its reference's, as fixtures/manifest.json names them.
#[derive(Clone, Copy, Debug)]
pub struct Pool {
    pub name: &'static str,
    pub pool: Pubkey,
    pub config: Pubkey,
    pub vault_0: Pubkey,
    pub vault_1: Pubkey,
    pub mint_0: Pubkey,
    pub mint_1: Pubkey,
    pub observation: Pubkey,
    pub venue: u64,
    pub ref_pool: Pubkey,
    pub ref_vault_0: Pubkey,
    pub ref_vault_1: Pubkey,
}

/// BAYLA/SOL (WSOL is token 0), referenced to its PumpSwap pool.
pub fn bayla() -> Pool {
    Pool {
        name: "BAYLA/SOL",
        pool: key("ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4"),
        config: key("CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy"),
        vault_0: key("4HjxickXVJ98vdosH9idfKfsombYrk2nNbWZETS8PjVN"),
        vault_1: key("8YBj4RCdDKKs4MG6Ck9A3TSciRRocASr12ie7EsxLTe"),
        mint_0: key("So11111111111111111111111111111111111111112"),
        mint_1: key("7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump"),
        observation: key("CLC63CyS3SYjvEhGVo3rjEMWQuGQ5hGFSTTUEUoVKzm2"),
        venue: VENUE_PUMPSWAP,
        ref_pool: key("8z52phbctYyW8FsMbbz9KeWY2n1W4ucGJc9vCsjYpK2n"),
        ref_vault_0: key("Btyc3FTkJnbUnQ3D6jAZh8SFH94LrbuU8uwbfryNHj6o"),
        ref_vault_1: key("aiPsDnrg1yfBAVZQmWgqiRi66kaWaiUFPQNfpjwT76U"),
    }
}

/// BIG BRAIN/SOL (WSOL is token 0), referenced to its Raydium AMM v4 pool.
pub fn big_brain() -> Pool {
    Pool {
        name: "BIG BRAIN/SOL",
        pool: key("3YRW6wJscukRaWutB6QgPwtK1EQM9KA7CXcXTtmN3GJK"),
        config: key("CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy"),
        vault_0: key("8wuJFfCYqQcv9RV2yP2XavpM4Br6pkQ2K7GUET3M4gr8"),
        vault_1: key("A2SeXhLy2WtsjoFDT4PAA2KE7MgyTcDXG5kcHFa6hkgC"),
        mint_0: key("So11111111111111111111111111111111111111112"),
        mint_1: key("J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump"),
        observation: key("CQjg1wpneX4FBq6gYGQP2GXxWStznyLutNk1jrHn56FY"),
        venue: VENUE_RAYDIUM_AMM_V4,
        ref_pool: key("2wCvQzD9YgWCzMPRxAmfd4vrsiz99ko1QhCwG7sbRztW"),
        ref_vault_0: key("EnyFGyeXqbzzwoQsRFAbVVu51xEbd2AgsnnLxPB6gFKi"),
        ref_vault_1: key("121YfDeSTycotKYZErspYHpHC47ZVR7cj9wseZ3c1Nyj"),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Build {
    New,
    Base,
}

fn env_path(var: &str) -> PathBuf {
    PathBuf::from(std::env::var(var).unwrap_or_else(|_| panic!("set {var}: see README.md")))
}

fn fixtures() -> PathBuf {
    std::env::var("FP_FIXTURES")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures"))
}

/// A fixture account: the jupiter test kit's snapshot layout (lamports, data length, data,
/// owner, executable, rent epoch).
pub fn fixture(name: &str) -> Account {
    account_file(&fixtures().join("accounts").join(format!("{name}.bin")))
}

/// An account file in that layout.
pub fn account_file(path: &std::path::Path) -> Account {
    let b = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let lamports = u64_at(&b, 0);
    let len = u64_at(&b, 8) as usize;
    let data = b[16..16 + len].to_vec();
    let owner = Pubkey::new_from_array(b[16 + len..48 + len].try_into().unwrap());
    let executable = b[48 + len] != 0;
    let rent_epoch = u64_at(&b, 49 + len);
    Account { lamports, data, owner, executable, rent_epoch }
}

pub fn sha256_of_file(path: &PathBuf) -> String {
    let b = std::fs::read(path).unwrap();
    Sha256::digest(&b).iter().map(|x| format!("{x:02x}")).collect()
}

pub fn program_path(build: Build) -> PathBuf {
    env_path(match build {
        Build::New => "FP_NEW_SO",
        Build::Base => "FP_BASE_SO",
    })
}

/// What a sent transaction did: its compute units and its logs.
#[derive(Clone, Debug)]
pub struct Outcome {
    pub cu: u64,
    pub logs: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Failure {
    pub err: String,
    pub logs: Vec<String>,
}

impl Failure {
    /// Whether the program refused with this error of ours (Anchor logs its name).
    pub fn is(&self, code: &str) -> bool {
        self.logs.iter().any(|l| l.contains(&format!("Error Code: {code}.")))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// token 0 (SOL) in, token 1 (the coin) out
    Buy,
    /// token 1 in, token 0 out
    Sell,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// swap_base_input: `amount` in, at least `limit` out
    ExactIn,
    /// swap_base_output: `amount` out, at most `limit` in
    ExactOut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// an instruction of the transaction itself, as a wallet sends it
    Direct,
    /// called by another program, as an aggregator's router or a bot's own program calls it
    Cpi,
}

#[derive(Clone, Copy, Debug)]
pub struct Swap {
    pub side: Side,
    pub kind: Kind,
    pub amount: u64,
    pub limit: u64,
    /// pass the pool's three reference accounts after the swap's own
    pub with_reference: bool,
    pub route: Route,
}

/// A trader: a wallet and its token accounts for the pool's two coins.
#[derive(Clone, Copy, Debug)]
pub struct User {
    pub key: Pubkey,
    pub account_0: Pubkey,
    pub account_1: Pubkey,
}

/// The rule's settings, written into the tier's and the pool's padding exactly as
/// update_config.rs params 10-13 and lib.rs set_price_reference store them (tests/fair_price.rs
/// checks that those instructions write these same bytes).
#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub mode: u64,
    pub band: u64,
    pub factor: u64,
    pub window_slots: u64,
    /// the tier's swap guard: None leaves it as mainnet has it
    pub guard: Option<u64>,
    /// (outside fee, depth ceiling) for the pool's reference, or None for no reference
    pub reference: Option<(u64, u64)>,
}

pub struct World {
    pub svm: LiteSVM,
    pub build: Build,
}

pub fn event_discriminator(name: &str) -> [u8; 8] {
    Sha256::digest(format!("event:{name}").as_bytes())[..8].try_into().unwrap()
}

pub fn instruction_discriminator(name: &str) -> [u8; 8] {
    Sha256::digest(format!("global:{name}").as_bytes())[..8].try_into().unwrap()
}

fn base64_decode(s: &str) -> Vec<u8> {
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => (c - b'A') as u32,
            b'a'..=b'z' => (c - b'a' + 26) as u32,
            b'0'..=b'9' => (c - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("not base64"),
        }
    };
    let bytes: Vec<u8> = s.bytes().filter(|c| *c != b'=').collect();
    let mut out = Vec::new();
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= val(*c) << (18 - 6 * i);
        }
        let take = chunk.len() - 1;
        for i in 0..take {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    out
}

/// The events (Anchor's `emit!`: "Program data: ") a transaction's logs hold, raw.
pub fn events(logs: &[String]) -> Vec<Vec<u8>> {
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .map(base64_decode)
        .collect()
}

/// FairPriceKept's fields, when the logs hold one: (pool, base_input, kept, reserve_in, reserve_out).
pub fn fair_price_kept(logs: &[String]) -> Option<(Pubkey, bool, u64, u64, u64)> {
    let d = event_discriminator("FairPriceKept");
    events(logs).into_iter().find(|e| e[..8] == d).map(|e| {
        (
            Pubkey::new_from_array(e[8..40].try_into().unwrap()),
            e[40] != 0,
            u64_at(&e, 41),
            u64_at(&e, 49),
            u64_at(&e, 57),
        )
    })
}

/// floor(amount_in × reserve_out × (1 + band) / reserve_in), the rule's most out, worked here on
/// its own.
pub fn fair_max_out(amount_in: u64, reserve_in: u64, reserve_out: u64, band: u64) -> u64 {
    let n = amount_in as u128 * reserve_out as u128 * (1_000_000 + band) as u128;
    (n / (reserve_in as u128 * 1_000_000)) as u64
}

/// ceil(amount_out × reserve_in / (reserve_out × (1 + band))), the rule's least in.
pub fn fair_min_in(amount_out: u64, reserve_in: u64, reserve_out: u64, band: u64) -> u64 {
    let n = amount_out as u128 * reserve_in as u128 * 1_000_000;
    let d = reserve_out as u128 * (1_000_000 + band) as u128;
    n.div_ceil(d) as u64
}

impl World {
    pub fn new(build: Build) -> World {
        let mut fs = LiteSVM::mainnet_feature_set();
        fs.activate(&enable_sbpf_v3_deployment_and_execution::id(), 0);
        fs.activate(&disable_sbpf_v0_v1_v2_deployment::id(), 0);
        let mut svm = LiteSVM::default()
            .with_feature_set(fs)
            .with_builtins()
            .with_lamports(1_000_000_000_000_000_000)
            .with_sysvars()
            .with_feature_accounts()
            .with_default_programs()
            .with_sigverify(false)
            .with_blockhash_check(false);
        // The snapshot's own clock (read in the same call as the accounts).
        let c = fixture("SysvarC1ock11111111111111111111111111111111").data;
        svm.set_sysvar(&Clock {
            slot: u64_at(&c, 0),
            epoch_start_timestamp: i64_at(&c, 8),
            epoch: u64_at(&c, 16),
            leader_schedule_epoch: u64_at(&c, 24),
            unix_timestamp: i64_at(&c, 32),
        });
        svm.add_program(cp_swap(), &std::fs::read(program_path(build)).unwrap())
            .expect("load cp-swap");
        svm.add_program(cpi_caller(), &std::fs::read(env_path("FP_CPI_SO")).unwrap())
            .expect("load the cpi caller");
        for entry in std::fs::read_dir(fixtures().join("accounts")).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let name = name.trim_end_matches(".bin");
            if name.starts_with("Sysvar") {
                continue;
            }
            svm.set_account(key(name), fixture(name)).unwrap();
        }
        let mut w = World { svm, build };
        w.fund(&key(ADMIN));
        w
    }

    /// Both builds, each set up by `setup`.
    pub fn pair(setup: impl Fn(&mut World)) -> (World, World) {
        let mut new = World::new(Build::New);
        let mut base = World::new(Build::Base);
        setup(&mut new);
        setup(&mut base);
        (new, base)
    }

    pub fn account(&self, k: &Pubkey) -> Account {
        self.svm.get_account(k).unwrap_or_else(|| panic!("no account {k}"))
    }

    pub fn edit(&mut self, k: &Pubkey, f: impl FnOnce(&mut Account)) {
        let mut a = self.account(k);
        f(&mut a);
        self.svm.set_account(*k, a).unwrap();
    }

    pub fn word(&self, k: &Pubkey, at: usize) -> u64 {
        u64_at(&self.account(k).data, at)
    }

    pub fn set_word(&mut self, k: &Pubkey, at: usize, v: u64) {
        self.edit(k, |a| a.data[at..at + 8].copy_from_slice(&v.to_le_bytes()));
    }

    /// A token account's amount.
    pub fn amount(&self, k: &Pubkey) -> u64 {
        self.word(k, 64)
    }

    pub fn set_amount(&mut self, k: &Pubkey, v: u64) {
        self.set_word(k, 64, v)
    }

    pub fn slot(&self) -> u64 {
        self.svm.get_sysvar::<Clock>().slot
    }

    pub fn warp(&mut self, slots: u64) {
        let s = self.slot() + slots;
        self.svm.warp_to_slot(s);
    }

    pub fn fund(&mut self, k: &Pubkey) {
        self.svm
            .set_account(
                *k,
                Account {
                    lamports: 100_000_000_000,
                    data: vec![],
                    owner: solana_sdk_ids::system_program::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
    }

    pub fn keeper(&self, p: &Pool) -> Pubkey {
        Pubkey::new_from_array(self.account(&p.config).data[TIER_KEEPER..TIER_KEEPER + 32].try_into().unwrap())
    }

    /// The tier's trade fee rate (millionths).
    pub fn trade_fee_rate(&self, p: &Pool) -> u64 {
        self.word(&p.config, 12)
    }

    /// A trader `who` holding `amount_0` and `amount_1`, in token accounts copied from the pool's
    /// own vaults (so each has its mint's program, size and extensions), owned by `who`.
    pub fn user(&mut self, p: &Pool, who: Pubkey, amount_0: u64, amount_1: u64) -> User {
        self.fund(&who);
        let mut make = |vault: &Pubkey, amount: u64, tag: &str| -> Pubkey {
            let k = named(&format!("{who} {} {tag}", p.name));
            let mut a = self.account(vault);
            a.data[32..64].copy_from_slice(who.as_ref());
            a.data[64..72].copy_from_slice(&amount.to_le_bytes());
            // A wrapped-SOL account holds its amount in lamports too, above its rent reserve.
            let native = u32::from_le_bytes(a.data[109..113].try_into().unwrap()) == 1;
            a.lamports = if native { u64_at(&a.data, 113) + amount } else { a.lamports.max(2_039_280) };
            self.svm.set_account(k, a).unwrap();
            k
        };
        let account_0 = make(&p.vault_0, amount_0, "0");
        let account_1 = make(&p.vault_1, amount_1, "1");
        User { key: who, account_0, account_1 }
    }

    /// The reference's reserves of our token 0 and token 1, read here on their own: PumpSwap's
    /// quote vault plus its quote adjustment (i128 at 245); AMM v4's vaults less the profit owed
    /// (192 coin, 200 pc).
    pub fn reference_reserves(&self, p: &Pool) -> (u64, u64) {
        let (a0, a1) = (self.amount(&p.ref_vault_0), self.amount(&p.ref_vault_1));
        let d = self.account(&p.ref_pool).data;
        let vault_at = |at: usize| Pubkey::new_from_array(d[at..at + 32].try_into().unwrap());
        match p.venue {
            VENUE_PUMPSWAP => {
                let adj = i128::from_le_bytes(d[245..261].try_into().unwrap());
                // BAYLA's pool: base = our token 1, quote = our token 0 (WSOL).
                assert_eq!(vault_at(171), p.ref_vault_0);
                ((a0 as i128 + adj) as u64, a1)
            }
            VENUE_RAYDIUM_AMM_V4 => {
                let (pnl_coin, pnl_pc) = (u64_at(&d, 192), u64_at(&d, 200));
                if vault_at(336) == p.ref_vault_0 {
                    (a0 - pnl_coin, a1 - pnl_pc)
                } else {
                    (a0 - pnl_pc, a1 - pnl_coin)
                }
            }
            _ => unreachable!(),
        }
    }

    /// Writes `s` into the tier's and the pool's padding (and the guard if given).
    pub fn configure(&mut self, p: &Pool, s: Settings) {
        let words = [s.mode, s.band, s.factor, s.window_slots];
        self.edit(&p.config, |a| {
            for (i, w) in words.iter().enumerate() {
                let at = TIER_PADDING + 8 * i;
                a.data[at..at + 8].copy_from_slice(&w.to_le_bytes());
            }
            if let Some(g) = s.guard {
                a.data[TIER_GUARD..TIER_GUARD + 8].copy_from_slice(&g.to_le_bytes());
            }
        });
        let (venue, fee, ceiling) = match s.reference {
            Some((fee, ceiling)) => (p.venue, fee, ceiling),
            None => (0, 0, 0),
        };
        let keys = match s.reference {
            Some(_) => [p.ref_pool, p.ref_vault_0, p.ref_vault_1],
            None => [Pubkey::default(); 3],
        };
        self.edit(&p.pool, |a| {
            let w = |i: usize| POOL_PADDING + 8 * i;
            a.data[w(2)..w(3)].copy_from_slice(&venue.to_le_bytes());
            a.data[w(3)..w(7)].copy_from_slice(keys[0].as_ref());
            a.data[w(7)..w(11)].copy_from_slice(keys[1].as_ref());
            a.data[w(11)..w(15)].copy_from_slice(keys[2].as_ref());
            a.data[w(15)..w(16)].copy_from_slice(&fee.to_le_bytes());
            a.data[w(16)..w(17)].copy_from_slice(&ceiling.to_le_bytes());
            a.data[w(17)..w(19)].fill(0);
        });
    }

    pub fn swap_ix(&self, p: &Pool, u: &User, s: &Swap) -> Instruction {
        let (in_acct, out_acct, in_vault, out_vault, in_mint, out_mint) = match s.side {
            Side::Buy => (u.account_0, u.account_1, p.vault_0, p.vault_1, p.mint_0, p.mint_1),
            Side::Sell => (u.account_1, u.account_0, p.vault_1, p.vault_0, p.mint_1, p.mint_0),
        };
        let program_of = |m: &Pubkey| self.account(m).owner;
        let mut accounts = vec![
            AccountMeta::new_readonly(u.key, true),
            AccountMeta::new_readonly(authority(), false),
            AccountMeta::new_readonly(p.config, false),
            AccountMeta::new(p.pool, false),
            AccountMeta::new(in_acct, false),
            AccountMeta::new(out_acct, false),
            AccountMeta::new(in_vault, false),
            AccountMeta::new(out_vault, false),
            AccountMeta::new_readonly(program_of(&in_mint), false),
            AccountMeta::new_readonly(program_of(&out_mint), false),
            AccountMeta::new_readonly(in_mint, false),
            AccountMeta::new_readonly(out_mint, false),
            AccountMeta::new(p.observation, false),
        ];
        if s.with_reference {
            accounts.extend([
                AccountMeta::new_readonly(p.ref_pool, false),
                AccountMeta::new_readonly(p.ref_vault_0, false),
                AccountMeta::new_readonly(p.ref_vault_1, false),
            ]);
        }
        let (name, a, b) = match s.kind {
            Kind::ExactIn => ("swap_base_input", s.amount, s.limit),
            Kind::ExactOut => ("swap_base_output", s.limit, s.amount),
        };
        let mut data = instruction_discriminator(name).to_vec();
        data.extend_from_slice(&a.to_le_bytes());
        data.extend_from_slice(&b.to_le_bytes());
        let ix = Instruction { program_id: cp_swap(), accounts, data };
        match s.route {
            Route::Direct => ix,
            Route::Cpi => {
                let mut accounts = vec![AccountMeta::new_readonly(cp_swap(), false)];
                accounts.extend(ix.accounts);
                Instruction { program_id: cpi_caller(), accounts, data: ix.data }
            }
        }
    }

    pub fn send(&mut self, payer: &Pubkey, ixs: &[Instruction]) -> Result<Outcome, Failure> {
        let tx = Transaction::new_unsigned(Message::new(ixs, Some(payer)));
        match self.svm.send_transaction(tx) {
            Ok(m) => Ok(Outcome { cu: m.compute_units_consumed, logs: m.logs }),
            Err(e) => Err(Failure { err: format!("{:?}", e.err), logs: e.meta.logs }),
        }
    }

    pub fn swap(&mut self, p: &Pool, u: &User, s: Swap) -> Result<Outcome, Failure> {
        let ix = self.swap_ix(p, u, &s);
        self.send(&u.key.clone(), &[ix])
    }

    pub fn set_price_reference_ix(p: &Pool, signer: Pubkey, venue: u64, fee: u64, ceiling: u64, vaults: [Pubkey; 2]) -> Instruction {
        let mut data = instruction_discriminator("set_price_reference").to_vec();
        for v in [venue, fee, ceiling] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        Instruction {
            program_id: cp_swap(),
            accounts: vec![
                AccountMeta::new_readonly(signer, true),
                AccountMeta::new(p.pool, false),
                AccountMeta::new_readonly(p.ref_pool, false),
                AccountMeta::new_readonly(vaults[0], false),
                AccountMeta::new_readonly(vaults[1], false),
            ],
            data,
        }
    }

    pub fn update_amm_config_ix(config: Pubkey, signer: Pubkey, param: u8, value: u64) -> Instruction {
        let mut data = instruction_discriminator("update_amm_config").to_vec();
        data.push(param);
        data.extend_from_slice(&value.to_le_bytes());
        Instruction {
            program_id: cp_swap(),
            accounts: vec![AccountMeta::new_readonly(signer, true), AccountMeta::new(config, false)],
            data,
        }
    }

    /// The accounts a swap on `p` by `u` writes, as they stand.
    pub fn swap_state(&self, p: &Pool, u: &User) -> Vec<(Pubkey, Account)> {
        [p.pool, p.vault_0, p.vault_1, u.account_0, u.account_1, p.observation, p.config]
            .iter()
            .map(|k| (*k, self.account(k)))
            .collect()
    }
}
