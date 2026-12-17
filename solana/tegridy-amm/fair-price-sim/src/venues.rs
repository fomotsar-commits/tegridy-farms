//! TEST ONLY: the outside venues themselves, for tests/rehearsal.rs. Their mainnet programs
//! (PumpSwap, its fee program, Raydium AMM v4) and the accounts a PumpSwap swap reads besides
//! the pool and its vaults, as fixtures/venues.mjs read them; the pools and vaults stay the
//! snapshot's. With these loaded a test trades the reference pools through their own code, so
//! what moving a reference costs is the venue's own arithmetic and fees, not a model of them.
use crate::{account_file, key, Pool, Side, User, World, VENUE_PUMPSWAP, VENUE_RAYDIUM_AMM_V4};
use sha2::{Digest, Sha256};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use std::path::PathBuf;

pub const PUMPSWAP: &str = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
pub const PUMP_FEES: &str = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ";
pub const AMM_V4: &str = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
pub const AMM_V4_AUTHORITY: &str = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const TOKEN: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

// PumpSwap's accounts for BAYLA's pool (fixtures/venues/manifest.json).
const GLOBAL_CONFIG: &str = "ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw";
const PROTOCOL_FEE_RECIPIENT: &str = "2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp";
const PROTOCOL_FEE_RECIPIENT_TOKEN_ACCOUNT: &str = "CsDLPvWtEm5hZHVzPwxsZaurz19Lu4aGWo6twx65tZ1r";
const COIN_CREATOR_VAULT_AUTHORITY: &str = "EWoBu6u9qRqMZ364a7UkcQnBdk3Bx9ia4Ru8vNCSkHgM";
pub const COIN_CREATOR_VAULT_ATA: &str = "CYrpkD5yiPZ13F4S8yPQM7yRSfpVrvMkm2H3gVJXvLGk";
const GLOBAL_VOLUME_ACCUMULATOR: &str = "C2aFPdENg4A2HQsmrd5rTw5TaYBX5Ku887cWjbFKtZpw";
const FEE_CONFIG: &str = "5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx";
const EVENT_AUTHORITY: &str = "GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR";
// Passed last by every trade since 2026-11 (not in PumpSwap's published IDL; the robot's
// directLegs.ts): the pool's v2 address ["pool-v2", base mint], a buyback fee recipient and its
// wrapped-SOL account. Without them PumpSwap refuses with 6062 InvalidPoolV2.
const POOL_V2: &str = "7GgcWpwcSfRiyBctY3iNYrVJ391QMZbKgRcjwVUCe7VQ";
const BUYBACK_FEE_RECIPIENT: &str = "5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD";
const BUYBACK_FEE_RECIPIENT_TOKEN_ACCOUNT: &str = "HjQjngTDqoHE6aaGhUqfz9aQ7WZcBRjy5xB8PScLSr8i";

fn venues_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures").join("venues")
}

/// Whether fixtures/venues.mjs has been run (the venue programs are not kept in the repository).
pub fn venues_present() -> bool {
    [PUMPSWAP, PUMP_FEES, AMM_V4].iter().all(|p| venues_dir().join("programs").join(format!("{p}.so")).exists())
}

fn anchor_ix(name: &str) -> [u8; 8] {
    Sha256::digest(format!("global:{name}").as_bytes())[..8].try_into().unwrap()
}

impl World {
    /// Loads the venues' programs and PumpSwap's other accounts.
    pub fn add_venues(&mut self) {
        let dir = venues_dir();
        for p in [PUMPSWAP, PUMP_FEES, AMM_V4] {
            let so = std::fs::read(dir.join("programs").join(format!("{p}.so")))
                .unwrap_or_else(|e| panic!("{p}.so: {e}: run `node fixtures/venues.mjs` first"));
            self.svm.add_program(key(p), &so).unwrap_or_else(|e| panic!("load {p}: {e:?}"));
        }
        for entry in std::fs::read_dir(dir.join("accounts")).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_stem().unwrap().to_str().unwrap().to_string();
            self.svm.set_account(key(&name), account_file(&path)).unwrap();
        }
    }

    /// PumpSwap's per-user volume account, made the way PumpSwap makes it.
    pub fn pumpswap_user_ix(user: Pubkey) -> Instruction {
        let program = key(PUMPSWAP);
        let uva = Pubkey::find_program_address(&[b"user_volume_accumulator", user.as_ref()], &program).0;
        Instruction {
            program_id: program,
            accounts: vec![
                AccountMeta::new(user, true),
                AccountMeta::new_readonly(user, false),
                AccountMeta::new(uva, false),
                AccountMeta::new_readonly(solana_sdk_ids::system_program::ID, false),
                AccountMeta::new_readonly(key(EVENT_AUTHORITY), false),
                AccountMeta::new_readonly(program, false),
            ],
            data: anchor_ix("init_user_volume_accumulator").to_vec(),
        }
    }

    /// A swap of exactly `amount_in` on `p`'s reference pool, through the venue's own program,
    /// from and to `u`'s token accounts. `side` as on our pool: Buy spends token 0 (SOL) for
    /// token 1, Sell spends token 1 for SOL.
    pub fn outside_swap_ix(&self, p: &Pool, u: &User, side: Side, amount_in: u64) -> Instruction {
        self.outside_ix(p, u, side, amount_in, None)
    }

    /// A buy of exactly `token_1_out` on `p`'s reference pool, paying at most `max_in` SOL.
    pub fn outside_buy_exact_ix(&self, p: &Pool, u: &User, token_1_out: u64, max_in: u64) -> Instruction {
        self.outside_ix(p, u, Side::Buy, max_in, Some(token_1_out))
    }

    fn outside_ix(&self, p: &Pool, u: &User, side: Side, amount_in: u64, exact_out: Option<u64>) -> Instruction {
        match p.venue {
            VENUE_PUMPSWAP => {
                // BAYLA's pool: base = our token 1, quote = our token 0 (WSOL).
                let program = key(PUMPSWAP);
                let base_program = self.account(&p.mint_1).owner;
                let quote_program = self.account(&p.mint_0).owner;
                let mut accounts = vec![
                    AccountMeta::new(p.ref_pool, false),
                    AccountMeta::new(u.key, true),
                    AccountMeta::new_readonly(key(GLOBAL_CONFIG), false),
                    AccountMeta::new_readonly(p.mint_1, false),
                    AccountMeta::new_readonly(p.mint_0, false),
                    AccountMeta::new(u.account_1, false),
                    AccountMeta::new(u.account_0, false),
                    AccountMeta::new(p.ref_vault_1, false),
                    AccountMeta::new(p.ref_vault_0, false),
                    AccountMeta::new_readonly(key(PROTOCOL_FEE_RECIPIENT), false),
                    AccountMeta::new(key(PROTOCOL_FEE_RECIPIENT_TOKEN_ACCOUNT), false),
                    AccountMeta::new_readonly(base_program, false),
                    AccountMeta::new_readonly(quote_program, false),
                    AccountMeta::new_readonly(solana_sdk_ids::system_program::ID, false),
                    AccountMeta::new_readonly(key(ATA_PROGRAM), false),
                    AccountMeta::new_readonly(key(EVENT_AUTHORITY), false),
                    AccountMeta::new_readonly(program, false),
                    AccountMeta::new(key(COIN_CREATOR_VAULT_ATA), false),
                    AccountMeta::new_readonly(key(COIN_CREATOR_VAULT_AUTHORITY), false),
                ];
                let data = match side {
                    Side::Sell => {
                        let mut d = anchor_ix("sell").to_vec();
                        d.extend_from_slice(&amount_in.to_le_bytes());
                        d.extend_from_slice(&0u64.to_le_bytes());
                        d
                    }
                    Side::Buy => {
                        let uva = Pubkey::find_program_address(&[b"user_volume_accumulator", u.key.as_ref()], &program).0;
                        accounts.push(AccountMeta::new_readonly(key(GLOBAL_VOLUME_ACCUMULATOR), false));
                        accounts.push(AccountMeta::new(uva, false));
                        let mut d = match exact_out {
                            // buy: base_amount_out, max_quote_amount_in
                            Some(out) => [anchor_ix("buy").as_slice(), &out.to_le_bytes(), &amount_in.to_le_bytes()].concat(),
                            // buy_exact_quote_in: spendable_quote_in, min_base_amount_out
                            None => [anchor_ix("buy_exact_quote_in").as_slice(), &amount_in.to_le_bytes(), &1u64.to_le_bytes()].concat(),
                        };
                        d.push(0); // track_volume: false
                        d
                    }
                };
                accounts.push(AccountMeta::new_readonly(key(FEE_CONFIG), false));
                accounts.push(AccountMeta::new_readonly(key(PUMP_FEES), false));
                accounts.push(AccountMeta::new_readonly(key(POOL_V2), false));
                accounts.push(AccountMeta::new_readonly(key(BUYBACK_FEE_RECIPIENT), false));
                accounts.push(AccountMeta::new(key(BUYBACK_FEE_RECIPIENT_TOKEN_ACCOUNT), false));
                Instruction { program_id: program, accounts, data }
            }
            VENUE_RAYDIUM_AMM_V4 => {
                // swap_base_in_v2 (16, amount in, least out) and swap_base_out_v2 (17, most in,
                // amount out): no OpenBook accounts.
                let (source, dest) = match side {
                    Side::Buy => (u.account_0, u.account_1),
                    Side::Sell => (u.account_1, u.account_0),
                };
                let d = self.account(&p.ref_pool).data;
                let vault_at = |at: usize| Pubkey::new_from_array(d[at..at + 32].try_into().unwrap());
                let data = match exact_out {
                    Some(out) => [&[17u8][..], &amount_in.to_le_bytes(), &out.to_le_bytes()].concat(),
                    None => [&[16u8][..], &amount_in.to_le_bytes(), &0u64.to_le_bytes()].concat(),
                };
                Instruction {
                    program_id: key(AMM_V4),
                    accounts: vec![
                        AccountMeta::new_readonly(key(TOKEN), false),
                        AccountMeta::new(p.ref_pool, false),
                        AccountMeta::new_readonly(key(AMM_V4_AUTHORITY), false),
                        AccountMeta::new(vault_at(336), false),
                        AccountMeta::new(vault_at(368), false),
                        AccountMeta::new(source, false),
                        AccountMeta::new(dest, false),
                        AccountMeta::new_readonly(u.key, true),
                    ],
                    data,
                }
            }
            v => panic!("venue {v}"),
        }
    }
}
