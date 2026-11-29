// `bayla-ladder` — program identity, PDAs, and account decoding.
//
// THIS IS A PORT, NOT A REWRITE. Every constant, offset and derivation here comes
// from `frontend/scripts/bayla-ladder-ops.mjs`, which was verified field-by-field
// against the program's own IDL (0 mismatches across 8 instruction discriminators,
// 3 account discriminators, and every account's position and writable/signer flag)
// and then driven successfully against the live program on devnet — pool created,
// funded, staked, claimed, both exit doors, the hatch, carried rewards and the
// sweep. Eight instructions, real transactions. Do not "improve" a value here
// without re-checking it against a built IDL; the CLI's test file
// (`scripts/bayla-ladder-ops.test.mjs`) is the pinned reference.
//
// Module split follows `src/lib/launcher/solana/curve/`: `program.ts` holds identity
// + decoding, `ix.ts` holds pure instruction builders, `read.ts` classifies what came
// back. Same `Decoded<T>` convention: a failure returns a REASON, never a zeroed
// struct, because this venue's repeated defect is a zero that no read produced.
//
// ── THE THREE THINGS A LADDER POOL HAS THAT A STREAMFLOW POOL DOES NOT ───────
//  1. DEPOSIT GATES. `minStake` (immutable — no setter exists), `depositCap`
//     (raise-only, 48h timelock) and `maxWalletPrincipal` are all enforced on-chain.
//     A UI that does not pre-check them turns a refusal into a confusing failure.
//  2. `rewardsCarried` — a per-wallet balance the hatch and a closing exit deposit,
//     claimable separately. It is real money sitting in a field, and a UI that never
//     shows it is hiding a balance.
//  3. `degraded` — a one-way, authority-set flag that makes BOTH early doors free
//     while locked and refuses new stakes. It does not touch existing weights. It
//     changes what the exit doors cost, so it changes what the UI must say.
//
// ⚠️ THE HATCH IS NOT FREE WHILE LOCKED. `emergency_withdraw` charges the same
// penalty as `early_exit` when `now < lock_end` and the pool is not degraded
// (bayla-ladder/src/lib.rs, `emergency_withdraw`) — since 2026-09-17, veYFI's schedule:
// the time left on the lock over four years, capped at 75%.
// Confirmed on chain against the superseded 25% build: the `Withdrawn` event on a
// 500-token locked position decoded to `amount=375, penalty=125`, while the
// `transfer_checked` in that same transaction moved only 375 — so the penalty is
// invisible to anything watching token transfers, and to a raw simulation. It has to
// be computed and shown. An earlier version of the CLI and the runbook both said
// "no penalty"; a review caught it before anyone lost money to it.
import { PublicKey } from '@solana/web3.js';
import { curveWriteEnvOverridesAllowed } from '../launcher/solana/curveWriteFlag';

/* ─────────────────────────── identity ─────────────────────────── */

/**
 * The deployed program.
 *
 * Env-driven and ABSENT BY DEFAULT, and it stays that way now that the program IS on
 * mainnet (`EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ`, deployed 2026-09-20 — see
 * `frontend/scripts/addresses.json`, id `bayla-ladder-program`). The original reason was
 * that a hardcoded devnet id would be a live-looking address on a cluster the app does
 * not talk to. That reason is spent; the one that replaces it is the go-live gate itself.
 * The card must not mount until the operator turns it on, and unlike the Streamflow rail
 * above there is no honest hardcoded fallback to turn on WITH — a pool id and a program
 * id have to agree, so the env var is the switch. `isLadderConfigured()` is the gate
 * every caller must pass before deriving anything.
 */
export const MAINNET_LADDER_PROGRAM_ID = 'EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ';

/**
 * The env var stays the go-live SWITCH, but in a production build it can only switch
 * on the committed program: every stake signs with the staker's BAYLA account
 * writable, so a wrong id (a hosting-dashboard edit, a mistaken paste) would hand
 * that program the BAYLA. Any other value leaves the ladder off, the same rule the
 * launcher applies to its own ids (launcher/solana/write/config.ts). A dev server or
 * the named e2e build may point at a devnet deployment.
 */
export function resolveLadderProgramId(raw: string | undefined, envOverridesAllowed: boolean): string {
  const id = raw?.trim() ?? '';
  if (id === '' || envOverridesAllowed) return id;
  return id === MAINNET_LADDER_PROGRAM_ID ? id : '';
}

export const LADDER_PROGRAM_ID: string = resolveLadderProgramId(
  import.meta.env.VITE_BAYLA_LADDER_PROGRAM as string | undefined,
  curveWriteEnvOverridesAllowed(),
);

/** True once an operator has pointed the app at a deployed ladder program. */
export function isLadderConfigured(): boolean {
  return LADDER_PROGRAM_ID.length > 0;
}

/** Throws rather than deriving addresses off an empty program id. */
export function ladderProgramId(): PublicKey {
  if (!isLadderConfigured()) {
    throw new Error('bayla-ladder is not configured — set VITE_BAYLA_LADDER_PROGRAM');
  }
  return new PublicKey(LADDER_PROGRAM_ID);
}

export const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const TOKEN_LEGACY_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const SYSTEM_PROGRAM_ID = new PublicKey('11111111111111111111111111111111');

/* ─────────────────── the program's own bounds (math.rs) ─────────────────── */

export const MIN_LOCK_SECS = 7 * 86_400;
export const MAX_LOCK_SECS = 4 * 365 * 86_400;
/**
 * The emission window of THIS source's build: four years, equal to `MAX_LOCK_SECS`.
 * `program.test.ts` reads math.rs's value back, so this copy cannot drift from the source.
 * The site never sizes a window with it: it reads `reward_rate` and `period_finish` from
 * chain, so it stays right whichever build is live.
 */
export const REWARDS_DURATION_SECS = 4 * 365 * 86_400;
/**
 * The CAP on the early-exit penalty: 75%, reached with three or more years left. The
 * penalty itself is veYFI's schedule — see `penaltyFor`. `program.test.ts` reads this and
 * `PENALTY_SCALE` back out of math.rs. NOT the EVM `LighthouseLadder.sol`, which still
 * charges a flat 25%.
 */
export const MAX_EARLY_EXIT_PENALTY_BPS = 7_500;
export const BPS = 10_000;
/** veYFI's `SCALE`: the penalty ratio is fixed-point at 1e18, as math.rs does it. */
export const PENALTY_SCALE = 1_000_000_000_000_000_000n;
/** veYFI's `MAX_PENALTY_RATIO`, `SCALE * 3 / 4`, derived from the bps cap. */
export const MAX_PENALTY_RATIO = (PENALTY_SCALE * BigInt(MAX_EARLY_EXIT_PENALTY_BPS)) / BigInt(BPS);
/** The ladder's ends, in bps: 0.40x at the 7-day floor, 4.00x at 4 years. */
export const MIN_BOOST_BPS = 4_000;
export const MAX_BOOST_BPS = 40_000;
/** Positions per wallet per pool — this is what bounds client enumeration. */
export const MAX_POSITIONS = 20;

/* ─────────────────────────── discriminators ─────────────────────────── */

// `sha256("global:<snake_case>")[0..8]` and `sha256("account:<PascalCase>")[0..8]`.
// TRANSCRIBED FROM THE BUILT IDL rather than recomputed: recomputing sha256 on both
// sides agrees with itself and proves nothing, so the literal is the witness.
export const IX_DISCRIMINATOR = {
  initializePool: Uint8Array.from([95, 180, 10, 172, 84, 174, 232, 40]),
  stake: Uint8Array.from([206, 176, 202, 18, 200, 209, 179, 108]),
  claim: Uint8Array.from([62, 198, 214, 193, 213, 159, 108, 210]),
  withdrawMatured: Uint8Array.from([250, 148, 159, 141, 164, 95, 1, 80]),
  earlyExit: Uint8Array.from([57, 50, 147, 224, 231, 173, 36, 75]),
  emergencyWithdraw: Uint8Array.from([239, 45, 203, 64, 150, 73, 218, 92]),
  claimCarried: Uint8Array.from([173, 173, 45, 126, 170, 32, 215, 248]),
  notifyReward: Uint8Array.from([252, 51, 75, 132, 223, 48, 177, 213]),
  // Added 2026-10-29. Live only once the vault upgrade that carries it has executed.
  extendLock: Uint8Array.from([68, 151, 140, 144, 139, 122, 118, 170]),
  // Added 2026-11-29. Live only once the vault upgrade that carries them has executed.
  addToPosition: Uint8Array.from([72, 12, 8, 117, 219, 61, 161, 105]),
  mergePositions: Uint8Array.from([115, 76, 72, 172, 120, 248, 70, 208]),
} as const;

export const ACCOUNT_DISCRIMINATOR = {
  Pool: Uint8Array.from([241, 154, 109, 4, 17, 177, 109, 188]),
  Position: Uint8Array.from([170, 188, 143, 228, 122, 64, 247, 208]),
  UserStats: Uint8Array.from([176, 223, 136, 27, 122, 79, 32, 227]),
} as const;

/* ─────────────────────────── seeds + PDAs ─────────────────────────── */

const enc = (s: string) => new TextEncoder().encode(s);
export const POOL_SEED = enc('pool');
export const POSITION_SEED = enc('position');
export const USER_SEED = enc('user');
export const STAKE_VAULT_SEED = enc('svault');
export const REWARD_VAULT_SEED = enc('rvault');

const u32le = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};

/** One pool per (mint, nonce). The nonce is a **u8** — 256 would wrap to 0. */
export function poolPda(programId: PublicKey, mint: PublicKey, nonce: number): PublicKey {
  if (!Number.isInteger(nonce) || nonce < 0 || nonce > 255) {
    throw new Error(`pool nonce must be a u8 (0-255), got ${nonce}`);
  }
  return PublicKey.findProgramAddressSync(
    [POOL_SEED, mint.toBytes(), Uint8Array.from([nonce])], programId)[0];
}

export const stakeVaultPda = (programId: PublicKey, pool: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([STAKE_VAULT_SEED, pool.toBytes()], programId)[0];

export const rewardVaultPda = (programId: PublicKey, pool: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([REWARD_VAULT_SEED, pool.toBytes()], programId)[0];

export const userStatsPda = (programId: PublicKey, pool: PublicKey, owner: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([USER_SEED, pool.toBytes(), owner.toBytes()], programId)[0];

/** The position nonce is a **u32 LE**, assigned by the program from `next_nonce`. */
export function positionPda(
  programId: PublicKey, pool: PublicKey, owner: PublicKey, nonce: number,
): PublicKey {
  if (!Number.isInteger(nonce) || nonce < 0 || nonce > 0xffffffff) {
    throw new Error(`position nonce must be a u32, got ${nonce}`);
  }
  return PublicKey.findProgramAddressSync(
    [POSITION_SEED, pool.toBytes(), owner.toBytes(), u32le(nonce)], programId)[0];
}

/**
 * The owner's associated token account.
 *
 * The program constrains `owner_ata` only by `mint == pool.mint && owner == owner`,
 * so ANY token account of the right mint and owner is accepted — but the canonical
 * ATA is the one a wallet actually holds, and the one a UI can create idempotently.
 */
export function associatedTokenAddress(
  mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}

/* ─────────────────────────── account layouts ─────────────────────────── */

// Offsets INCLUDE the 8-byte anchor discriminator, and the totals are the sizes the
// program pins as literals in its own Rust test (`account_sizes_are_pinned`). That
// agreement is what makes the offsets trustworthy — a decoder wrong by one byte
// still returns a plausible number.
export const POOL_SIZE = 508;
export const POSITION_SIZE = 205;
export const USER_STATS_SIZE = 126;

const POOL_L = {
  bump: 8, nonce: 9, mint: 10, tokenProgram: 42, decimals: 74, authority: 75,
  pendingAuthority: 107, stakeVault: 139, rewardVault: 171, minStake: 203,
  depositCap: 211, pendingCap: 219, pendingCapTs: 227, maxWalletPrincipal: 235,
  totalPrincipal: 243, totalWeighted: 251, rewardRate: 267, periodFinish: 283,
  lastUpdateTime: 291, rewardPerWeightStored: 299, rewardsEmitted: 315,
  rewardsPaid: 331, rewardFundedCumulative: 347, penaltyCollectedCumulative: 363,
  orphanedPenalty: 379, degraded: 387, rpwResidue: 388,
} as const;

const POSITION_L = {
  bump: 8, pool: 9, owner: 41, nonce: 73, amount: 77, weight: 85, lockEnd: 101,
  rewardPerWeightPaid: 109, rewardsOwed: 125,
} as const;

const USER_L = {
  bump: 8, pool: 9, owner: 41, nextNonce: 73, openPositions: 77,
  rewardsCarried: 78, principal: 94,
} as const;

/** The decoders' offsets. heldThrough.test.ts holds the published layouts to them. */
export { POOL_L as POOL_LAYOUT, POSITION_L as POSITION_LAYOUT, USER_L as USER_STATS_LAYOUT };

/* ─────────────────────────── views ─────────────────────────── */

export interface LadderPoolView {
  address: string;
  bump: number;
  nonce: number;
  mint: string;
  /** Pinned at init to whatever program ACTUALLY owns the mint. Never assumed. */
  tokenProgram: string;
  decimals: number;
  authority: string;
  pendingAuthority: string;
  stakeVault: string;
  rewardVault: string;
  /** Immutable. There is no `set_min_stake` anywhere in the program. */
  minStakeRaw: bigint;
  /** Raise-only, behind a 48h timelock. */
  depositCapRaw: bigint;
  pendingCapRaw: bigint;
  pendingCapTs: bigint;
  maxWalletPrincipalRaw: bigint;
  totalPrincipalRaw: bigint;
  totalWeighted: bigint;
  rewardRate: bigint;
  periodFinish: bigint;
  lastUpdateTime: bigint;
  /** Synthetix `rewardPerTokenStored`, scaled by PRECISION. */
  rewardPerWeightStored: bigint;
  /** `num % total_weighted` carried across checkpoints (audit M-2). */
  rpwResidueRaw: bigint;
  rewardsEmitted: bigint;
  rewardsPaid: bigint;
  rewardFundedCumulative: bigint;
  penaltyCollectedCumulative: bigint;
  orphanedPenaltyRaw: bigint;
  /** Set by the authority, one-way. Both early doors are free while it is set. */
  degraded: boolean;
}

export interface LadderPositionView {
  address: string;
  pool: string;
  owner: string;
  nonce: number;
  amountRaw: bigint;
  weight: bigint;
  lockEnd: bigint;
  /** Synthetix `userRewardPerTokenPaid`. */
  rewardPerWeightPaid: bigint;
  /**
   * Rewards banked at this position's LAST interaction - NOT what it has earned
   * since. Use `earnedNow()`; showing this raw is a stale number wearing a live
   * label, and for a position nobody has touched it is a zero.
   */
  rewardsOwed: bigint;
}

export interface LadderUserStatsView {
  address: string;
  nextNonce: number;
  openPositions: number;
  /** Rewards the hatch (or a closing exit) deferred. Claimable via `claim_carried`. */
  rewardsCarriedRaw: bigint;
  principalRaw: bigint;
}

/** A decode either succeeded or says WHY it did not. Never a zeroed struct. */
export type Decoded<T> = { ok: true; value: T } | { ok: false; reason: string };

/* ─────────────────────────── decoding ─────────────────────────── */

const rdU64 = (v: DataView, o: number) => v.getBigUint64(o, true);
const rdI64 = (v: DataView, o: number) => v.getBigInt64(o, true);
const rdU128 = (v: DataView, o: number) => v.getBigUint64(o, true) + (v.getBigUint64(o + 8, true) << 64n);
const rdKey = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32)).toBase58();

function rdBool(d: Uint8Array, o: number): boolean | null {
  const b = d[o];
  return b === 0 ? false : b === 1 ? true : null;
}

function sameDiscriminator(d: Uint8Array, want: Uint8Array): boolean {
  if (d.length < 8) return false;
  for (let i = 0; i < 8; i++) if (d[i] !== want[i]) return false;
  return true;
}

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);

export function decodeLadderPool(
  address: string, data: Uint8Array | null | undefined,
): Decoded<LadderPoolView> {
  if (!data) return { ok: false, reason: 'missing' };
  if (data.length !== POOL_SIZE) return { ok: false, reason: `bad-length ${data.length}` };
  if (!sameDiscriminator(data, ACCOUNT_DISCRIMINATOR.Pool)) {
    return { ok: false, reason: 'wrong-discriminator' };
  }
  const degraded = rdBool(data, POOL_L.degraded);
  // A byte that is neither 0 nor 1 is not `true`. It is a malformed account.
  if (degraded === null) return { ok: false, reason: 'malformed' };
  const v = view(data);
  return {
    ok: true,
    value: {
      address,
      bump: data[POOL_L.bump]!,
      nonce: data[POOL_L.nonce]!,
      mint: rdKey(data, POOL_L.mint),
      tokenProgram: rdKey(data, POOL_L.tokenProgram),
      decimals: data[POOL_L.decimals]!,
      authority: rdKey(data, POOL_L.authority),
      pendingAuthority: rdKey(data, POOL_L.pendingAuthority),
      stakeVault: rdKey(data, POOL_L.stakeVault),
      rewardVault: rdKey(data, POOL_L.rewardVault),
      minStakeRaw: rdU64(v, POOL_L.minStake),
      depositCapRaw: rdU64(v, POOL_L.depositCap),
      pendingCapRaw: rdU64(v, POOL_L.pendingCap),
      pendingCapTs: rdI64(v, POOL_L.pendingCapTs),
      maxWalletPrincipalRaw: rdU64(v, POOL_L.maxWalletPrincipal),
      totalPrincipalRaw: rdU64(v, POOL_L.totalPrincipal),
      totalWeighted: rdU128(v, POOL_L.totalWeighted),
      rewardRate: rdU128(v, POOL_L.rewardRate),
      periodFinish: rdI64(v, POOL_L.periodFinish),
      lastUpdateTime: rdI64(v, POOL_L.lastUpdateTime),
      rewardPerWeightStored: rdU128(v, POOL_L.rewardPerWeightStored),
      rpwResidueRaw: rdU128(v, POOL_L.rpwResidue),
      rewardsEmitted: rdU128(v, POOL_L.rewardsEmitted),
      rewardsPaid: rdU128(v, POOL_L.rewardsPaid),
      rewardFundedCumulative: rdU128(v, POOL_L.rewardFundedCumulative),
      penaltyCollectedCumulative: rdU128(v, POOL_L.penaltyCollectedCumulative),
      orphanedPenaltyRaw: rdU64(v, POOL_L.orphanedPenalty),
      degraded,
    },
  };
}

export function decodeLadderPosition(
  address: string, data: Uint8Array | null | undefined,
): Decoded<LadderPositionView> {
  if (!data) return { ok: false, reason: 'missing' };
  if (data.length !== POSITION_SIZE) return { ok: false, reason: `bad-length ${data.length}` };
  if (!sameDiscriminator(data, ACCOUNT_DISCRIMINATOR.Position)) {
    return { ok: false, reason: 'wrong-discriminator' };
  }
  const v = view(data);
  return {
    ok: true,
    value: {
      address,
      pool: rdKey(data, POSITION_L.pool),
      owner: rdKey(data, POSITION_L.owner),
      nonce: v.getUint32(POSITION_L.nonce, true),
      amountRaw: rdU64(v, POSITION_L.amount),
      weight: rdU128(v, POSITION_L.weight),
      lockEnd: rdI64(v, POSITION_L.lockEnd),
      rewardPerWeightPaid: rdU128(v, POSITION_L.rewardPerWeightPaid),
      rewardsOwed: rdU128(v, POSITION_L.rewardsOwed),
    },
  };
}

export function decodeLadderUserStats(
  address: string, data: Uint8Array | null | undefined,
): Decoded<LadderUserStatsView> {
  if (!data) return { ok: false, reason: 'missing' };
  if (data.length !== USER_STATS_SIZE) return { ok: false, reason: `bad-length ${data.length}` };
  if (!sameDiscriminator(data, ACCOUNT_DISCRIMINATOR.UserStats)) {
    return { ok: false, reason: 'wrong-discriminator' };
  }
  const v = view(data);
  return {
    ok: true,
    value: {
      address,
      nextNonce: v.getUint32(USER_L.nextNonce, true),
      openPositions: data[USER_L.openPositions]!,
      rewardsCarriedRaw: rdU128(v, USER_L.rewardsCarried),
      principalRaw: rdU64(v, USER_L.principal),
    },
  };
}

/* ─────────────────────────── the ladder, and the doors ─────────────────────────── */

/**
 * Boost in bps for a lock length — the program's own formula, integer-floored the
 * same way. Verified on chain: 500 tokens at 7 days produced weight 200 000 000
 * (0.40x, the FLOOR) and at 30 days 228 450 000 (0.4569x).
 */
export function boostBpsForLock(lockSecs: number): number {
  if (lockSecs <= MIN_LOCK_SECS) return MIN_BOOST_BPS;
  if (lockSecs >= MAX_LOCK_SECS) return MAX_BOOST_BPS;
  const span = MAX_LOCK_SECS - MIN_LOCK_SECS;
  return MIN_BOOST_BPS + Math.floor(((MAX_BOOST_BPS - MIN_BOOST_BPS) * (lockSecs - MIN_LOCK_SECS)) / span);
}

/** The weight a stake would carry. `amount * boost_bps / 10_000`, floored. */
export function weightForStake(amountRaw: bigint, lockSecs: number): bigint {
  return (amountRaw * BigInt(boostBpsForLock(lockSecs))) / BigInt(BPS);
}

/**
 * `penalty_for(amount, lock_end, now)` — veYFI's early-exit penalty, exactly as `math.rs`
 * computes it: `min(time_left / 4 years, 75%)` of principal, floored TWICE in veYFI's order
 * (the ratio at 1e18, then the amount). Zero once the lock has ended.
 */
export function penaltyFor(amountRaw: bigint, lockEnd: bigint, nowSecs: bigint): bigint {
  const left = lockEnd - nowSecs;
  if (left <= 0n) return 0n;
  const max = BigInt(MAX_LOCK_SECS);
  const timeLeft = left < max ? left : max;
  const r = (timeLeft * PENALTY_SCALE) / max;
  const ratio = r < MAX_PENALTY_RATIO ? r : MAX_PENALTY_RATIO;
  return (amountRaw * ratio) / PENALTY_SCALE;
}

/**
 * A penalty as a share of principal, for display: floored to hundredths of a percent and
 * printed without trailing zeros ("75%", "25%", "0.47%"). Never rounds UP, so a card never
 * shows a price above the one the program charges.
 */
/**
 * `extend_lock`, decided LOCALLY by the program's own rules (math.rs `extended_lock`,
 * plus lib.rs's degraded check first), so a rung the program would refuse is never
 * offered. The new lock counts from `nowSecs` and is priced like a fresh stake on that
 * rung. Returns null when the program would refuse it.
 *
 * `raises` is the card's own, stricter filter: the program also accepts an EQUAL
 * weight (a re-lock at the four-year top), but that only lengthens the lock for
 * nothing, so the card does not offer it.
 */
export function quoteExtend(
  position: Pick<LadderPositionView, 'amountRaw' | 'lockEnd' | 'weight'>,
  pool: Pick<LadderPoolView, 'degraded'>,
  lockSecs: number,
  nowSecs: number,
): { lockEnd: bigint; weight: bigint; boostBps: number; raises: boolean } | null {
  if (pool.degraded) return null;
  if (lockSecs < MIN_LOCK_SECS || lockSecs > MAX_LOCK_SECS) return null;
  const now = BigInt(Math.floor(nowSecs));
  if (now >= position.lockEnd) return null;
  const lockEnd = now + BigInt(Math.trunc(lockSecs));
  if (lockEnd <= position.lockEnd) return null;
  const weight = weightForStake(position.amountRaw, lockSecs);
  if (weight < position.weight) return null;
  return { lockEnd, weight, boostBps: boostBpsForLock(lockSecs), raises: weight > position.weight };
}

/**
 * `add_to_position`, decided LOCALLY by the program's own rules (math.rs `added_to_lock`,
 * lib.rs's degraded check first, then `stake`'s money rules on the added amount). The
 * added tokens are priced on the time LEFT to this lock, as a fresh stake ending on the
 * same day; the old tokens and the end do not move. `boostBps` is the added tokens' rung.
 *
 * `reason` is one sentence when the program would refuse, empty when it would not. The
 * time left is read at `nowSecs`, so a lock that crosses the 7-day line while the card
 * sits open is refused on chain (6032) rather than here: nothing moves either way.
 */
export function quoteAdd(
  position: Pick<LadderPositionView, 'amountRaw' | 'lockEnd' | 'weight'>,
  pool: Pick<LadderPoolView, 'minStakeRaw' | 'depositCapRaw' | 'maxWalletPrincipalRaw' | 'totalPrincipalRaw' | 'degraded'>,
  amountRaw: bigint,
  walletPrincipalRaw: bigint,
  nowSecs: number,
): { amountRaw: bigint; weight: bigint; addedWeight: bigint; boostBps: number; reason: string } {
  const now = BigInt(Math.floor(nowSecs));
  const left = position.lockEnd - now;
  const leftSecs = left > 0n ? Number(left) : 0;
  const addedWeight = amountRaw > 0n && left > 0n ? weightForStake(amountRaw, leftSecs) : 0n;
  const out = (reason: string) => ({
    amountRaw: position.amountRaw + (amountRaw > 0n ? amountRaw : 0n),
    weight: position.weight + addedWeight,
    addedWeight,
    boostBps: boostBpsForLock(leftSecs),
    reason,
  });
  if (pool.degraded) return out('This pool has been declared degraded and takes no new tokens.');
  if (amountRaw <= 0n) return out('Enter an amount.');
  if (left <= 0n) return out('This lock has ended. Withdraw it (no penalty), then stake again.');
  if (left < BigInt(MIN_LOCK_SECS)) return out('Fewer than 7 days are left on this lock. Extend it first.');
  if (amountRaw < pool.minStakeRaw) return out('This is below this pool’s minimum stake.');
  if (pool.totalPrincipalRaw + amountRaw > pool.depositCapRaw) return out('This would take the pool past its deposit cap.');
  if (walletPrincipalRaw + amountRaw > pool.maxWalletPrincipalRaw) {
    return out('This would take you past the per-wallet limit for this pool.');
  }
  return out('');
}

type MergeSide = Pick<LadderPositionView, 'nonce' | 'amountRaw' | 'lockEnd' | 'weight'>;

/**
 * `merge_positions`, once per `from`, into `keep`, decided LOCALLY (math.rs `merged_locks`,
 * lib.rs's degraded and same-position checks first). The result ends at the LATEST of the
 * ends and carries the SUM of the weights: nothing is re-priced, so the wallet's share of
 * the rewards does not move. Returns null when the program would refuse any one of them.
 *
 * `penaltyNowRaw` is what leaving the combined lock right now would cost, against
 * `penaltyApartRaw`, the locks left separately: combining moves the earlier locks' tokens
 * to the later end, so leaving early can only cost the same or more. The card shows both
 * before Confirm.
 */
export function quoteMerge(
  keep: MergeSide,
  froms: readonly MergeSide[],
  pool: Pick<LadderPoolView, 'degraded'>,
  nowSecs: number,
): { lockEnd: bigint; amountRaw: bigint; weight: bigint; penaltyNowRaw: bigint; penaltyApartRaw: bigint } | null {
  if (pool.degraded || froms.length === 0) return null;
  const now = BigInt(Math.floor(nowSecs));
  const seen = new Set([keep.nonce]);
  let { lockEnd, amountRaw, weight } = keep;
  if (now >= lockEnd) return null;
  let penaltyApartRaw = penaltyFor(keep.amountRaw, keep.lockEnd, now);
  for (const f of froms) {
    if (seen.has(f.nonce) || now >= f.lockEnd) return null;
    seen.add(f.nonce);
    if (f.lockEnd > lockEnd) lockEnd = f.lockEnd;
    amountRaw += f.amountRaw;
    weight += f.weight;
    penaltyApartRaw += penaltyFor(f.amountRaw, f.lockEnd, now);
  }
  return { lockEnd, amountRaw, weight, penaltyNowRaw: penaltyFor(amountRaw, lockEnd, now), penaltyApartRaw };
}

/**
 * "Same time locks" (owner, 2026-11-29). The program combines any two running locks; the
 * card offers only locks ON THE SAME RUNG (their boost, which the stake fixed, within
 * `COMBINE_BOOST_TOLERANCE_BPS`) that END CLOSE TOGETHER: within `combineWindowSecs` of
 * the later one. So a week-long lock is never offered into a three-month one, and an old
 * four-year lock is never re-locked for years more for nothing. The price (the dearer
 * early exit) is on screen before Confirm. A longer lock and a shorter one become "same
 * time" by extending the shorter one first.
 */
export const COMBINE_MIN_WINDOW_SECS = 7 * 86_400;
export const COMBINE_BOOST_TOLERANCE_BPS = 100;

/** How far apart two same-rung locks may end: a week, or a tenth of the later one's time left. */
export function combineWindowSecs(laterLockEnd: bigint, nowSecs: number): number {
  const left = Number(laterLockEnd) - Math.floor(nowSecs);
  return Math.max(COMBINE_MIN_WINDOW_SECS, Math.floor(left / 10));
}

/**
 * The most combines one transaction carries: each one past the first names one more
 * position and adds a few dozen bytes, as a claim does (`LADDER_CLAIMS_PER_TX`).
 */
export const LADDER_MERGES_PER_TX = 6;

/**
 * Which locks the card offers to combine, as `keeper nonce -> the nonces that would join
 * it`. A running lock joins a later-ending one on the same rung that ends within
 * `combineWindowSecs` of it (on a tie, the lower nonce keeps); only a lock with no such
 * partner keeps. Each lock is offered at most once, to the latest keeper first, and at most
 * `LADDER_MERGES_PER_TX` join a keeper in one go, the closest-ending first. Ended locks are
 * never offered: they withdraw free.
 */
export function combinePlan(
  positions: readonly Pick<LadderPositionView, 'nonce' | 'lockEnd' | 'amountRaw' | 'weight'>[],
  nowSecs: number,
): Map<number, number[]> {
  const now = BigInt(Math.floor(nowSecs));
  const running = positions.filter((p) => now < p.lockEnd && p.amountRaw > 0n);
  type P = (typeof running)[number];
  const boost = (p: P) => Number((p.weight * BigInt(BPS)) / p.amountRaw);
  // `a` would join `b`: same rung, b ends at or after a and close to it, b outranks a on a tie.
  const joins = (a: P, b: P) =>
    a.nonce !== b.nonce
    && Math.abs(boost(a) - boost(b)) <= COMBINE_BOOST_TOLERANCE_BPS
    && b.lockEnd >= a.lockEnd
    && Number(b.lockEnd - a.lockEnd) <= combineWindowSecs(b.lockEnd, nowSecs)
    && (b.lockEnd > a.lockEnd || b.nonce < a.nonce);
  const keepers = running
    .filter((k) => !running.some((q) => joins(k, q)))
    .sort((x, y) => (y.lockEnd > x.lockEnd ? 1 : y.lockEnd < x.lockEnd ? -1 : x.nonce - y.nonce));
  const offered = new Set<number>();
  const plan = new Map<number, number[]>();
  for (const k of keepers) {
    const froms = running
      .filter((o) => !offered.has(o.nonce) && joins(o, k))
      .sort((x, y) => (y.lockEnd > x.lockEnd ? 1 : y.lockEnd < x.lockEnd ? -1 : x.nonce - y.nonce))
      .slice(0, LADDER_MERGES_PER_TX)
      .map((o) => o.nonce);
    for (const n of froms) offered.add(n);
    if (froms.length) plan.set(k.nonce, froms);
  }
  return plan;
}

export function penaltyPct(penaltyRaw: bigint, amountRaw: bigint): string {
  if (amountRaw <= 0n) return '0%';
  const hundredths = (penaltyRaw * 10_000n) / amountRaw;
  const whole = hundredths / 100n;
  const frac = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

/**
 * A wallet's share of the pool's WEIGHT, for display: floored to tenths of a percent,
 * in [0, 100]. `null` when it cannot be stated honestly.
 *
 * This is a FACT the chain fixes (rewards are split by weight: `earned` in math.rs), not
 * a yield. The per-day and APR figures are `perDayAtTodaysRate` and `aprLabel` below,
 * which say they are a projection; this one stays a present fact.
 *
 * - Floored, like `penaltyPct`, but for the opposite reason: a share must never read
 *   LARGER than it is. 70.89% prints 70.8%.
 * - `null` for an unread wallet or pool, for a PARTIAL position list (`truncated` — the
 *   sum would understate a real share) and for a pool with no weight at all (there is
 *   no denominator; that is neither 0% nor 100%).
 * - `null`, NOT a clamped 100%, when the wallet's weight exceeds the pool total: the two
 *   separate reads disagree, and a clamp would flatter the reader.
 * - A real, non-zero share that floors to 0.0 reads "<0.1%", never "0%".
 */
export function sharePct(
  { mineWeight, totalWeighted, truncated }:
  { mineWeight: bigint | null; totalWeighted: bigint | null; truncated: boolean },
): { pct: number; label: string } | null {
  if (mineWeight === null || totalWeighted === null || truncated) return null;
  if (totalWeighted <= 0n || mineWeight < 0n) return null;
  // The wallet and pool reads land separately: a wallet weight above the pool total means
  // they DISAGREE (e.g. a fresh stake against a stale total). Clamping would print up to
  // 100% — better than the truth — so the display refuses. (earnedNow's clamp is different:
  // it mirrors the program's accrual, lib.rs `position.weight.min(pool.total_weighted)`.)
  if (mineWeight > totalWeighted) return null;
  const mine = mineWeight;
  const tenths = (mine * 1_000n) / totalWeighted;
  const pct = Number(tenths) / 10;
  if (tenths === 0n && mine > 0n) return { pct: 0, label: '<0.1%' };
  const whole = tenths / 10n;
  const t = tenths % 10n;
  return { pct, label: t === 0n ? `${whole}%` : `${whole}.${t}%` };
}

export type ExitDoor = 'matured' | 'early' | 'hatch';

export interface ExitQuote {
  door: ExitDoor;
  /** What the program will actually retain. NOT always zero for the hatch. */
  penaltyRaw: bigint;
  /** Principal the wallet receives. */
  receivesRaw: bigint;
  /** True when this door will be REFUSED on chain right now. */
  refused: boolean;
  reason: string;
}

/**
 * What each door costs THIS position, right now.
 *
 * The two normal doors partition time — `withdraw_matured` demands `now >= lock_end`
 * and `early_exit` demands `now <`, so exactly one is open and the other reverts. The
 * hatch is always open, and is the one whose price surprises people: it charges the
 * SAME penalty while locked, and is free only after maturity or once the pool is
 * `degraded`. `early_exit` at the same price also pays the rewards out, so in a
 * healthy pool it strictly dominates the hatch; the hatch is for when the reward
 * ledger is what is blocking you.
 *
 * A DEGRADED pool zeroes BOTH early doors (lib.rs `early_exit`, audit M-3), not just
 * the hatch. Pricing the early door at the full penalty there would tell a staker to
 * give up principal the program no longer takes.
 */
export function quoteExit(
  position: Pick<LadderPositionView, 'amountRaw' | 'lockEnd'>,
  pool: Pick<LadderPoolView, 'degraded'>,
  nowSecs: number,
): ExitQuote[] {
  const now = BigInt(Math.floor(nowSecs));
  const matured = now >= position.lockEnd;
  const locked = !matured;
  const full = position.amountRaw;
  const pen = penaltyFor(full, position.lockEnd, now);
  const pct = penaltyPct(pen, full);
  const schedule = `the time left over four years, capped at ${MAX_EARLY_EXIT_PENALTY_BPS / 100}%`;
  const earlyPenalty = pool.degraded ? 0n : pen;
  const hatchPenalty = locked && !pool.degraded ? pen : 0n;
  return [
    {
      door: 'matured',
      penaltyRaw: 0n,
      receivesRaw: full,
      refused: locked,
      reason: locked ? 'still locked: the program refuses this door until the lock ends' : 'free',
    },
    {
      door: 'early',
      penaltyRaw: earlyPenalty,
      receivesRaw: full - earlyPenalty,
      refused: matured,
      reason: matured
        ? 'already matured: the program sends you to the free door instead'
        : earlyPenalty > 0n
          ? `${pct} retained (${schedule}); your accrued rewards are paid out`
          : 'free while the pool is degraded; your accrued rewards are paid out',
    },
    {
      door: 'hatch',
      penaltyRaw: hatchPenalty,
      receivesRaw: full - hatchPenalty,
      refused: false,
      reason: hatchPenalty > 0n
        ? `${pct} retained (${schedule}). The hatch is NOT free while locked; rewards are deferred, not lost`
        : pool.degraded
          ? 'free while the pool is degraded; rewards are deferred, not lost'
          : 'free after maturity; rewards are deferred, not lost',
    },
  ];
}

/* ─────────────────────────── deposit gates ─────────────────────────── */

export interface DepositVerdict {
  allowed: boolean;
  /** Empty when allowed. One sentence, in the user's terms, when not. */
  reason: string;
}

/**
 * Would this stake be accepted? Checked LOCALLY so a refusal explains itself
 * instead of arriving as an on-chain constraint failure.
 *
 * `walletPrincipalRaw` is the wallet's CURRENT principal in this pool — the cap is
 * on the total, not on the single deposit.
 */
export function checkDeposit(
  pool: Pick<LadderPoolView, 'minStakeRaw' | 'depositCapRaw' | 'maxWalletPrincipalRaw' | 'totalPrincipalRaw' | 'degraded'>,
  amountRaw: bigint,
  walletPrincipalRaw: bigint,
  lockSecs: number,
  openPositions: number,
): DepositVerdict {
  // FIRST, as lib.rs `stake` checks it first (PoolDegraded). Unread, a degraded pool
  // left the Lock button live under a banner saying the pool takes no new stakes.
  if (pool.degraded) return { allowed: false, reason: 'This pool has been declared degraded and accepts no new stakes.' };
  if (amountRaw <= 0n) return { allowed: false, reason: 'Enter an amount.' };
  if (amountRaw < pool.minStakeRaw) {
    return { allowed: false, reason: `This is below this pool’s minimum stake, and the deployed program has no instruction to change it.` };
  }
  if (lockSecs < MIN_LOCK_SECS) return { allowed: false, reason: 'The shortest lock this pool allows is 7 days.' };
  if (lockSecs > MAX_LOCK_SECS) return { allowed: false, reason: 'The longest lock this pool allows is 4 years.' };
  if (openPositions >= MAX_POSITIONS) {
    return { allowed: false, reason: `You already have ${MAX_POSITIONS} open positions here, which is the per-wallet limit.` };
  }
  if (pool.totalPrincipalRaw + amountRaw > pool.depositCapRaw) {
    return { allowed: false, reason: 'This would take the pool past its deposit cap.' };
  }
  if (walletPrincipalRaw + amountRaw > pool.maxWalletPrincipalRaw) {
    return { allowed: false, reason: 'This would take you past the per-wallet limit for this pool.' };
  }
  return { allowed: true, reason: '' };
}

/**
 * Seconds left in the current reward WINDOW (`period_finish - now`, floored at 0), or
 * null when no rate has ever been set. It never reads the reward vault: it says how
 * long the scheduled rate runs, not how much the vault holds.
 */
export function rewardRunwaySecs(
  pool: Pick<LadderPoolView, 'rewardRate' | 'periodFinish'>, nowSecs: number,
): number | null {
  if (pool.rewardRate <= 0n) return null;
  const left = Number(pool.periodFinish) - Math.floor(nowSecs);
  return left > 0 ? left : 0;
}

/**
 * Everything early exits have forfeited to this pool, ALL TIME, not what it holds now:
 * `penalty_collected_cumulative` (early-exit penalties, moved to the reward vault in the
 * same instruction, plus hatch penalties once swept; a counter that rewards paid out later
 * never lower) and `orphaned_penalty` (hatch penalties still in the stake vault, waiting
 * for the permissionless `sweep_orphaned_penalty`). A sweep moves an amount from the
 * second to the first, so the sum does not change across it and nothing is counted twice.
 * Neither is principal, and the program has no instruction that sends either one anywhere
 * but rewards (lib.rs "Where the penalty goes").
 */
export function keptFromEarlyExits(
  pool: Pick<LadderPoolView, 'penaltyCollectedCumulative' | 'orphanedPenaltyRaw'>,
): bigint {
  return pool.penaltyCollectedCumulative + pool.orphanedPenaltyRaw;
}

/* ─────────────────── what a position has actually earned ─────────────────── */

/**
 * The accumulator's scale. `math.rs:84` — 1e12, derived rather than inherited from
 * the Solidity's 1e18, and the bound analysis in that file's header depends on it.
 */
export const PRECISION = 1_000_000_000_000n;

/**
 * The divisor floor (invariant I-11): the weight of the smallest admissible stake at
 * the smallest boost. Below it the accumulator does not advance at all, and the
 * interval is BURNED rather than banked — so a client that ignores this floor
 * over-reports what a nearly-empty pool has paid.
 */
export function minWeightFloor(minStakeRaw: bigint): bigint {
  return (minStakeRaw * BigInt(MIN_BOOST_BPS)) / BigInt(BPS);
}

/** `last_time_applicable` — rewards stop accruing at `period_finish`, not at `now`. */
export function lastTimeApplicable(nowSecs: number, periodFinish: bigint): bigint {
  const now = BigInt(Math.floor(nowSecs));
  return now < periodFinish ? now : periodFinish;
}

/**
 * The accumulator as it stands RIGHT NOW, not as it was last checkpointed.
 *
 * `reward_per_weight_stored` only moves when somebody interacts with the pool, so a
 * position nobody has touched for a month still reads `rewards_owed = 0` on chain.
 * Rendering that stored value as "rewards" shows a real staker a zero that is simply
 * out of date — the venue's most-repeated defect, in its most expensive form.
 *
 * This is `reward_per_weight_with_residue` (math.rs:204) transcribed exactly,
 * residue included, so the figure it produces is the one the program will compute on
 * the next interaction rather than an approximation of it.
 */
export function rewardPerWeightNow(
  pool: Pick<
    LadderPoolView,
    'rewardPerWeightStored' | 'rpwResidueRaw' | 'lastUpdateTime' | 'periodFinish'
    | 'rewardRate' | 'totalWeighted' | 'minStakeRaw'
  >,
  nowSecs: number,
): bigint {
  const floor = minWeightFloor(pool.minStakeRaw);
  if (pool.totalWeighted === 0n || pool.totalWeighted < floor) return pool.rewardPerWeightStored;
  const dtRaw = lastTimeApplicable(nowSecs, pool.periodFinish) - pool.lastUpdateTime;
  const dt = dtRaw > 0n ? dtRaw : 0n;
  const num = pool.rpwResidueRaw + dt * pool.rewardRate * PRECISION;
  return pool.rewardPerWeightStored + num / pool.totalWeighted;
}

/**
 * What this position would be paid if it claimed now.
 *
 * `earned` (math.rs) against a LIVE accumulator. The weight is clamped to
 * `total_weighted` exactly as `accrue_position_inner` clamps it, so a desynchronised
 * ledger produces the same figure here as it would on chain rather than a larger one
 * the program would then refuse to pay.
 */
export function earnedNow(
  position: Pick<LadderPositionView, 'weight' | 'rewardPerWeightPaid' | 'rewardsOwed'>,
  pool: Parameters<typeof rewardPerWeightNow>[0],
  nowSecs: number,
): bigint {
  const rpw = rewardPerWeightNow(pool, nowSecs);
  const weight = position.weight < pool.totalWeighted ? position.weight : pool.totalWeighted;
  const delta = rpw > position.rewardPerWeightPaid ? rpw - position.rewardPerWeightPaid : 0n;
  return (weight * delta) / PRECISION + position.rewardsOwed;
}

/* ─────────────────── what a weight earns per day, at today's rate ─────────────────── */

const DAY_SECS = 86_400n;

/**
 * What `weight` earns in a day if today's rate and today's pool weight held:
 * `reward_rate × 86,400 × weight / total_weighted`, floored — `earned` (math.rs) over
 * one day. Weight is stake × lock boost, so the same stake earns more on a longer lock.
 *
 * A PROJECTION, so it is shown only beside its basis ("at today's rate"): a staker
 * joining shrinks it, one leaving grows it, and the stream stops at `period_finish`
 * unless it is refilled. `null` where there is no stream to project — no window ever
 * scheduled, or it has ended — and where the accumulator does not move (a pool below its
 * weight floor, I-11). `null`, never a clamp, when the weight exceeds the total: the two
 * reads disagree, and a clamp would flatter the reader (as in `sharePct`).
 */
export function perDayAtTodaysRate(
  weight: bigint,
  totalWeighted: bigint,
  pool: Pick<LadderPoolView, 'rewardRate' | 'periodFinish' | 'minStakeRaw'>,
  nowSecs: number,
): bigint | null {
  const runway = rewardRunwaySecs(pool, nowSecs);
  if (runway === null || runway <= 0) return null;
  if (totalWeighted <= 0n || totalWeighted < minWeightFloor(pool.minStakeRaw)) return null;
  if (weight < 0n || weight > totalWeighted) return null;
  return (pool.rewardRate * DAY_SECS * weight) / totalWeighted;
}

/**
 * A daily figure as a yearly rate on the principal that earns it: `perDay × 365 /
 * principal`. Stake and reward are the SAME mint here, so no price enters it.
 *
 * Floored, like `sharePct`: a yield must never read larger than it is. One decimal
 * under 100%, whole percent from there. A real yield that floors to 0.0 reads "<0.1%".
 * `null` with no principal to divide by.
 */
export function aprLabel(perDayRaw: bigint, principalRaw: bigint): string | null {
  if (principalRaw <= 0n || perDayRaw < 0n) return null;
  const tenths = (perDayRaw * 365n * 1_000n) / principalRaw;
  if (tenths === 0n) return perDayRaw > 0n ? '<0.1%' : '0%';
  if (tenths >= 1_000n) return `${Number(tenths / 10n).toLocaleString()}%`;
  const t = tenths % 10n;
  return t === 0n ? `${tenths / 10n}%` : `${tenths / 10n}.${t}%`;
}
