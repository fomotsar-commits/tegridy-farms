// The public reward funds (owner decisions 2026-12-09, repo-root REWARD-FUNDS-2026-12-09.md
// in the owner's checkout). Anyone can send any coin to two vaults of the team's Squads
// multisig. Each month the list builder (scripts/reward-funds-build.mjs) turns the hourly
// records (scripts/reward-funds-record.mjs) into claim lists, paid out by Jito's merkle
// distributor, a program nobody can change any more (its upgrade authority is gone).
//
// Plain JS with no imports, so the hourly recorder can load it with no npm install (no
// third-party code runs next to the service key) and the site and the scripts share it.
// Every address here is pinned to scripts/addresses.json by rewardFunds.registry.test.ts.

/** Squads v4 and the team's multisig; vault 0 is the treasury. */
export const SQUADS_PROGRAM = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
export const TEAM_MULTISIG = 'EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK';
export const TREASURY_VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';

/**
 * The two public funds: vault indexes 1 and 2 of the same multisig, so the same two
 * signers and the same 48 h time lock as the treasury, with separate balances.
 */
export const FUNDS = Object.freeze({
  stakers: Object.freeze({ id: 'stakers', vaultIndex: 1, address: 'DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk' }),
  lps: Object.freeze({ id: 'lps', vaultIndex: 2, address: '9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk' }),
});

/** Jito's merkle distributor (the JTO airdrop's). Upgrade authority: none since slot 234,207,504. */
export const JITO_DISTRIBUTOR = 'mERKcfxMC5SqJn4Ld4BUris3WKZZ1ojjWJ3A3J5CKxv';

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const NATIVE_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

/**
 * The staking program (the ladder) and its pools, each staking and paying its own coin: BAYLA,
 * the four rooms', and btrumpet's (Call to Arms, a pool of the venue's own, created 2026-12-17).
 *
 * `notify`: a Token-2022 coin, which Jito's program cannot pay. That coin sent to the staker
 * fund is paid through its own pool's rewards instead: vault 1 sends it to the treasury's
 * account for the coin, then the treasury vault (the pool's authority) calls notify_reward
 * from that account into the pool's reward vault. Read on chain 2026-12-17: BAYLA and
 * btrumpet are Token-2022, the rooms' four coins classic SPL.
 */
export const LADDER_PROGRAM = 'EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ';
export const LADDER_POOLS = Object.freeze([
  Object.freeze({
    symbol: 'BAYLA',
    pool: 'Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV',
    mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump',
    decimals: 6,
    notify: Object.freeze({ rewardVault: '3yFvfhdRS9WNJEwVec7fgB3KRcKAi7Lo4jUyzzDMPAK1', treasuryAccount: '4HUXwHSie4q52eZiazheRqTHCABQZXJ4Yx3GkdBAwavy' }),
  }),
  Object.freeze({ symbol: 'BOBO', pool: 'CX24Ti8vamGXAVF2T9bgJj3EfX627Na4tcXbfkaDz1pT', mint: '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump', decimals: 6 }),
  Object.freeze({ symbol: 'SOY', pool: '3woT5BZgznYQGvemUQmaKesbUmXJRWxaGUxAYkudSYBn', mint: '8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump', decimals: 6 }),
  Object.freeze({ symbol: 'BRAINLET', pool: '9LunTnw1r4Xtjb86Cf9UeMTQMREmx3yc61CqzVLyBdGG', mint: '4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump', decimals: 6 }),
  Object.freeze({ symbol: 'RIZZ', pool: 'AenisnJhCvL7cPz49T7UHhePvBi1bjhJAfY4bV2t1Hgw', mint: '5ad4puH6yDBoeCcrQfwV5s9bxvPnAeWDoYDj3uLyBS8k', decimals: 6 }),
  Object.freeze({
    symbol: 'btrumpet',
    pool: '9jFFoisaLGVFyHMCeM4F2sUoia9xuS5RjwJ5bjDd5uF4',
    mint: '5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump',
    decimals: 6,
    // The treasury's btrumpet account is not on chain yet (2026-12-17): `reward-funds-payout.mjs
    // create` makes it. The pool pays nothing through here until the vault holds it (proposal #43):
    // `propose` reads the pool's authority and leaves btrumpet in the fund until then.
    notify: Object.freeze({ rewardVault: '3NwzLmaYyMTmu5grQyBWGienyB5tBzi4QMKGiTe9kGCJ', treasuryAccount: 'H7bpoBaABvPyDZpQJat6VovDEpfWxeEHQzE7skAJZgBu' }),
  }),
]);
/** Where every coin with no staking pool of its own goes (rule 5): BAYLA stakers. */
export const DEFAULT_LADDER_POOL = LADDER_POOLS[0].pool;
/** The pools whose own coin is paid through the pool's rewards (`notify`), in LADDER_POOLS order. */
export const NOTIFY_POOLS = Object.freeze(LADDER_POOLS.filter((l) => l.notify));
/** BAYLA's two accounts of that route, by name (the address registry has a row for each). */
export const BAYLA_REWARD_VAULT = LADDER_POOLS[0].notify.rewardVault;
export const TREASURY_BAYLA_ACCOUNT = LADDER_POOLS[0].notify.treasuryAccount;

/** Our two pool programs: standard pools (cp-swap) and range pools. */
export const CP_SWAP_PROGRAM = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
export const RANGE_PROGRAM = '7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso';

export const RULES = Object.freeze({
  /** A wallet's share under this many dollars (at the build's prices) waits for next month. */
  minPayoutUsd: 1,
  /** A coin worth less than this in all (or with no market price) waits: each list costs rent. */
  minListUsd: 5,
  /** Unclaimed coins go back to the same fund this many days after the list goes out. */
  clawbackDays: 182,
  /** A vault keeps this much SOL: a system account below it is refused (rent). */
  solReserveLamports: 890880n,
});

/** One month, written 'YYYY-MM', as [start, end) in ms (UTC). */
export function periodBounds(period) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(period));
  if (!m) throw new Error(`a period is YYYY-MM, not ${period}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new Error(`a period is YYYY-MM, not ${period}`);
  return [Date.UTC(y, mo - 1, 1), Date.UTC(y, mo, 1)];
}
