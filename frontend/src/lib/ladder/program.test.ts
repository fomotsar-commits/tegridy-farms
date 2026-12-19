// @vitest-environment node
//
// NODE, not the project's jsdom default. Under jsdom,
// `PublicKey.findProgramAddressSync` fails every bump and throws "Unable to find a
// viable program address nonce" — a message that names nothing about the
// environment and reads like a bad seed. Same choice `curve/ix.test.ts` makes.
//
// ── WHAT THESE PINS ARE ANCHORED TO ─────────────────────────────────────────
// Not to this module's own arithmetic. Two independent witnesses:
//
//  1. THE BUILT IDL. Discriminators and account sizes were compared field by field
//     against `anchor build`'s output (workflow run 34303749601): 0 mismatches.
//     They are transcribed here as literals, because recomputing sha256 on both
//     sides agrees with itself and proves nothing.
//
//  2. THE LIVE CHAIN. On 2026-09-09 the program was deployed to devnet
//     (`HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK`) and driven end to end. The
//     weights, the penalty and the account sizes below are what it ACTUALLY
//     produced, read back off real accounts — not what this file computes.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PublicKey } from '@solana/web3.js';
import {
  IX_DISCRIMINATOR, ACCOUNT_DISCRIMINATOR,
  POOL_SIZE, POSITION_SIZE, USER_STATS_SIZE,
  poolPda, stakeVaultPda, rewardVaultPda, userStatsPda, positionPda,
  decodeLadderPool, decodeLadderPosition, decodeLadderUserStats,
  boostBpsForLock, weightForStake, penaltyFor, quoteExit, quoteExtend, checkDeposit,
  quoteAdd, quoteMerge, combinePlan, combineWindowSecs, COMBINE_MIN_WINDOW_SECS, COMBINE_BOOST_TOLERANCE_BPS,
  LADDER_MERGES_PER_TX,
  MIN_LOCK_SECS, MAX_LOCK_SECS, MIN_BOOST_BPS, MAX_BOOST_BPS, MAX_POSITIONS,
  MAX_EARLY_EXIT_PENALTY_BPS, PENALTY_SCALE, MAX_PENALTY_RATIO, penaltyPct,
  PRECISION, minWeightFloor, lastTimeApplicable, rewardPerWeightNow, earnedNow,
  REWARDS_DURATION_SECS, perDayAtTodaysRate, aprLabel,
  MAINNET_LADDER_PROGRAM_ID, resolveLadderProgramId,
} from './program';
import { BUNGALOWS, LADDER_MAINNET_PROGRAM, ROOM_LADDER_POOLS, VENUE_LADDER_POOLS } from '../bungalows';

const MATH_RS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../solana/tegridy-amm/programs/bayla-ladder/src/math.rs',
);

// The real devnet deployment.
const PROGRAM = new PublicKey('HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK');
const MINT = new PublicKey('8opsYTPSp2AckjmAc2vx49kohs8CFtNcyR2sNURfrfoL');
const OWNER = new PublicKey('Gut9toQMqtrFL5ERLsAThmtq6e1Hq9BGtWPcjNqziHrj');
const b = (u: Uint8Array) => Array.from(u);

describe('discriminators — transcribed from the built IDL', () => {
  it('instructions', () => {
    expect(b(IX_DISCRIMINATOR.initializePool)).toEqual([95, 180, 10, 172, 84, 174, 232, 40]);
    expect(b(IX_DISCRIMINATOR.stake)).toEqual([206, 176, 202, 18, 200, 209, 179, 108]);
    expect(b(IX_DISCRIMINATOR.claim)).toEqual([62, 198, 214, 193, 213, 159, 108, 210]);
    expect(b(IX_DISCRIMINATOR.withdrawMatured)).toEqual([250, 148, 159, 141, 164, 95, 1, 80]);
    expect(b(IX_DISCRIMINATOR.earlyExit)).toEqual([57, 50, 147, 224, 231, 173, 36, 75]);
    expect(b(IX_DISCRIMINATOR.emergencyWithdraw)).toEqual([239, 45, 203, 64, 150, 73, 218, 92]);
    expect(b(IX_DISCRIMINATOR.claimCarried)).toEqual([173, 173, 45, 126, 170, 32, 215, 248]);
    expect(b(IX_DISCRIMINATOR.notifyReward)).toEqual([252, 51, 75, 132, 223, 48, 177, 213]);
    expect(b(IX_DISCRIMINATOR.extendLock)).toEqual([68, 151, 140, 144, 139, 122, 118, 170]);
    expect(b(IX_DISCRIMINATOR.addToPosition)).toEqual([72, 12, 8, 117, 219, 61, 161, 105]);
    expect(b(IX_DISCRIMINATOR.mergePositions)).toEqual([115, 76, 72, 172, 120, 248, 70, 208]);
  });
  it('accounts', () => {
    expect(b(ACCOUNT_DISCRIMINATOR.Pool)).toEqual([241, 154, 109, 4, 17, 177, 109, 188]);
    expect(b(ACCOUNT_DISCRIMINATOR.Position)).toEqual([170, 188, 143, 228, 122, 64, 247, 208]);
    expect(b(ACCOUNT_DISCRIMINATOR.UserStats)).toEqual([176, 223, 136, 27, 122, 79, 32, 227]);
  });
  it('account sizes are the ones the program pins', () => {
    expect(POOL_SIZE).toBe(508);
    expect(POSITION_SIZE).toBe(205);
    expect(USER_STATS_SIZE).toBe(126);
  });
});

describe('PDAs — checked against the addresses the live pool actually has', () => {
  // These four came off the devnet pool created 2026-09-09. If a seed or its order
  // ever changes, the derivation stops matching a pool that demonstrably exists.
  const POOL = '2RJNUuj3y8CDibhCehvRoufAvkBG9idpKrryYosvZxi4';
  const STAKE_VAULT = '4LxQa62VsQKPh4ig2cXDPQZDtvewWKsRC3KYMkLZronM';
  const REWARD_VAULT = '92WyYwAHDQMNMVQxxe214SrDcxJsZmzRtHDHXNx7ojL6';

  it('the pool PDA reproduces the live pool address', () => {
    expect(poolPda(PROGRAM, MINT, 0).toBase58()).toBe(POOL);
  });
  it('both vault PDAs reproduce the live vaults', () => {
    const pool = new PublicKey(POOL);
    expect(stakeVaultPda(PROGRAM, pool).toBase58()).toBe(STAKE_VAULT);
    expect(rewardVaultPda(PROGRAM, pool).toBase58()).toBe(REWARD_VAULT);
    // Separate vaults ARE invariant I-12: a reward can never be paid out of principal.
    expect(STAKE_VAULT).not.toBe(REWARD_VAULT);
  });
  it('the pool nonce is a u8 — 256 is REFUSED, not wrapped to 0', () => {
    // The on-chain seed is a single byte, so an unguarded 256 would silently
    // address pool 0 — a different pool, and the one most likely to exist.
    expect(() => poolPda(PROGRAM, MINT, 256)).toThrow(/u8/);
    expect(() => poolPda(PROGRAM, MINT, -1)).toThrow();
    expect(poolPda(PROGRAM, MINT, 255).toBase58()).not.toBe(poolPda(PROGRAM, MINT, 0).toBase58());
  });
  it('a position is keyed on a u32 nonce, so #0 and #1 differ', () => {
    const pool = new PublicKey(POOL);
    expect(positionPda(PROGRAM, pool, OWNER, 0).toBase58())
      .not.toBe(positionPda(PROGRAM, pool, OWNER, 1).toBase58());
  });
  it('user stats are per (pool, owner)', () => {
    const pool = new PublicKey(POOL);
    expect(userStatsPda(PROGRAM, pool, OWNER).toBase58()).toHaveLength(44);
  });

  // Owner, 2026-10-31: the other Solana rooms stake exactly like BAYLA, each on a pool of the
  // mainnet program. Their pools are hardcoded in bungalows.ts; the seeds are proven on BAYLA's.
  it("each room's ladder pool is its own mint's nonce-0 pool, the seeds that give BAYLA its live pool", () => {
    const registry = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/addresses.json'), 'utf-8')) as {
      solana: { id: string; address: string }[];
    };
    const at = (id: string) => registry.solana.find((e) => e.id === id)!.address;
    const mainnet = new PublicKey(LADDER_MAINNET_PROGRAM);
    const poolOf = (mint: string) => poolPda(mainnet, new PublicKey(mint), 0).toBase58();
    expect(LADDER_MAINNET_PROGRAM).toBe(at('bayla-ladder-program'));
    expect(poolOf(BUNGALOWS.find((r) => r.id === 'bayla')!.address!), 'the seeds, proven on the live pool').toBe(at('bayla-ladder-pool'));
    expect(Object.keys(ROOM_LADDER_POOLS)).toEqual(['bobo', 'soy', 'brainlet', 'rizz']);
    for (const [id, pool] of Object.entries(ROOM_LADDER_POOLS)) {
      const room = BUNGALOWS.find((r) => r.id === id)!;
      expect(room.chain, id).toBe('solana');
      expect(pool, id).toBe(poolOf(room.address!));
      expect(pool, `${id} in the registry`).toBe(at(`ladder-pool-${id}`));
      expect(stakeVaultPda(mainnet, new PublicKey(pool)).toBase58(), `${id} stake vault`).toBe(at(`ladder-stake-vault-${id}`));
      expect(rewardVaultPda(mainnet, new PublicKey(pool)).toBase58(), `${id} reward vault`).toBe(at(`ladder-reward-vault-${id}`));
    }
  });

  // Owner, 2026-12-17: btrumpet stakes "same like bayla", on a venue pool (Call to Arms), not a room.
  it("the venue's own pool is btrumpet's nonce-0 pool on the same program, and no island room", () => {
    const registry = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/addresses.json'), 'utf-8')) as {
      solana: { id: string; address: string }[];
    };
    const at = (id: string) => registry.solana.find((e) => e.id === id)!.address;
    const mainnet = new PublicKey(LADDER_MAINNET_PROGRAM);
    const BTRUMPET = '5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump';
    expect(Object.keys(VENUE_LADDER_POOLS)).toEqual(['call-to-arms', 'big-brain']);
    const pool = VENUE_LADDER_POOLS['call-to-arms'];
    expect(pool).toBe(poolPda(mainnet, new PublicKey(BTRUMPET), 0).toBase58());
    expect(pool, 'in the registry').toBe(at('ladder-pool-btrumpet'));
    expect(stakeVaultPda(mainnet, new PublicKey(pool)).toBase58(), 'stake vault').toBe(at('ladder-stake-vault-btrumpet'));
    expect(rewardVaultPda(mainnet, new PublicKey(pool)).toBase58(), 'reward vault').toBe(at('ladder-reward-vault-btrumpet'));
    expect(BUNGALOWS.some((b) => b.id === 'call-to-arms' || b.address === BTRUMPET), 'not an island room').toBe(false);

    // Owner, 2026-12-18: "a call to arms for bigbrain as well". A classic SPL coin, on the same program.
    const BIG_BRAIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
    const big = VENUE_LADDER_POOLS['big-brain'];
    expect(big).toBe(poolPda(mainnet, new PublicKey(BIG_BRAIN), 0).toBase58());
    expect(big, 'in the registry').toBe(at('ladder-pool-bigbrain'));
    expect(stakeVaultPda(mainnet, new PublicKey(big)).toBase58(), 'stake vault').toBe(at('ladder-stake-vault-bigbrain'));
    expect(rewardVaultPda(mainnet, new PublicKey(big)).toBase58(), 'reward vault').toBe(at('ladder-reward-vault-bigbrain'));
    expect(BUNGALOWS.some((b) => b.id === 'big-brain' || b.address === BIG_BRAIN), 'not an island room').toBe(false);
  });
});

describe('the ladder — pinned to weights the chain produced', () => {
  // 500 tokens at 6 decimals = 500_000_000 raw. Both of these were READ BACK off
  // real positions on devnet, not computed here first.
  const FIVE_HUNDRED = 500_000_000n;

  it('a 7-day lock gets the 0.40x FLOOR, and produced weight 200,000,000', () => {
    expect(boostBpsForLock(7 * 86_400)).toBe(MIN_BOOST_BPS);
    expect(weightForStake(FIVE_HUNDRED, 7 * 86_400)).toBe(200_000_000n);
  });

  it('a 30-day lock produced weight 228,450,000 (0.4569x)', () => {
    expect(weightForStake(FIVE_HUNDRED, 30 * 86_400)).toBe(228_450_000n);
  });

  it('the ends are the ends, and nothing exceeds them', () => {
    expect(boostBpsForLock(MIN_LOCK_SECS)).toBe(MIN_BOOST_BPS);
    expect(boostBpsForLock(MAX_LOCK_SECS)).toBe(MAX_BOOST_BPS);
    expect(boostBpsForLock(0)).toBe(MIN_BOOST_BPS);              // below the floor clamps
    expect(boostBpsForLock(MAX_LOCK_SECS * 10)).toBe(MAX_BOOST_BPS);
  });

  it('is monotonic — a longer lock never earns less weight', () => {
    let prev = -1;
    for (const d of [7, 14, 30, 90, 180, 365, 730, 1460]) {
      const bps = boostBpsForLock(d * 86_400);
      expect(bps).toBeGreaterThanOrEqual(prev);
      prev = bps;
    }
  });

  it('the 90-day rung is 0.6056x, NOT 4.00x — the top needs the full four years', () => {
    // Worth pinning: a UI that advertises the 4.00x beside a 90-day ceiling is
    // quoting a rung nobody can select. That bug has already shipped once here.
    expect(boostBpsForLock(90 * 86_400)).toBe(6056);
  });
});

describe('the penalty — the veYFI schedule, read from the program and checked against it', () => {
  const DAY = 86_400n;
  const YEAR = 365n * DAY;
  const NOW = 1_800_000_000n;
  const pen = (amount: bigint, left: bigint) => penaltyFor(amount, NOW + left, NOW);

  it('uses the cap and scale math.rs declares — read from the source, not remembered', () => {
    // Three copies of this schedule exist: math.rs, this module and the operator CLI.
    // A copy that lags the program quotes a staker the wrong price for their own
    // principal, and nothing on chain would say so until they paid it. NOT a
    // conditional skip: a missing math.rs fails here rather than passing quietly.
    expect(existsSync(MATH_RS), `math.rs not found at ${MATH_RS}`).toBe(true);
    const src = readFileSync(MATH_RS, 'utf8');
    const cap = /pub const MAX_EARLY_EXIT_PENALTY_BPS: u64 = ([\d_]+);/.exec(src);
    expect(cap, 'MAX_EARLY_EXIT_PENALTY_BPS not found in math.rs — re-anchor this test').not.toBeNull();
    expect(MAX_EARLY_EXIT_PENALTY_BPS).toBe(Number(cap![1]!.replace(/_/g, '')));
    const scale = /pub const PENALTY_SCALE: u128 = ([\d_]+);/.exec(src);
    expect(scale, 'PENALTY_SCALE not found in math.rs — re-anchor this test').not.toBeNull();
    expect(PENALTY_SCALE).toBe(BigInt(scale![1]!.replace(/_/g, '')));
    // And the flat constant is gone, so no copy can keep charging a flat rate.
    expect(src).not.toMatch(/pub const EARLY_EXIT_PENALTY_BPS/);
  });

  it('uses the emission window math.rs declares, and that window is the maximum lock', () => {
    // Owner decision 2026-09-20: 90 days became four years. A frontend that computes a
    // different window than the program is the failure this repo keeps recording, so
    // read the program's value out of its source instead of trusting this copy.
    // math.rs writes both constants as a product (`4 * 365 * 86_400`), not a single
    // literal, so parse the product strictly: digits, underscores, `*` and spaces only.
    expect(existsSync(MATH_RS), `math.rs not found at ${MATH_RS}`).toBe(true);
    const src = readFileSync(MATH_RS, 'utf8');
    const product = (name: string): number => {
      const m = new RegExp(`pub const ${name}: i64 = ([\\d_ *]+);`).exec(src);
      expect(m, `${name} not found in math.rs as an integer product — re-anchor this test`).not.toBeNull();
      return m![1]!.split('*').reduce((acc, f) => acc * Number(f.trim().replace(/_/g, '')), 1);
    };
    expect(REWARDS_DURATION_SECS).toBe(product('REWARDS_DURATION_SECS'));
    expect(MAX_LOCK_SECS).toBe(product('MAX_LOCK_SECS'));
    // The point of the change, not an accident of it: one window per top-rung lock.
    expect(REWARDS_DURATION_SECS).toBe(MAX_LOCK_SECS);
    expect(REWARDS_DURATION_SECS).toBe(126_144_000);
  });

  it('charges min(time left / 4 years, 75%), floored twice — the cases math.rs pins', () => {
    expect(MAX_PENALTY_RATIO).toBe((PENALTY_SCALE * 3n) / 4n);
    // the cap: three years or more left
    expect(pen(1_000_000_000_000n, 3n * YEAR)).toBe(750_000_000_000n);
    expect(pen(1_000_000_000_000n, 4n * YEAR)).toBe(750_000_000_000n);
    expect(pen(1_000_000_000_000n, 10n * YEAR)).toBe(750_000_000_000n);
    // below it, time left over four years
    expect(pen(1_000_000_000_000n, 2n * YEAR)).toBe(500_000_000_000n);
    expect(pen(1_000_000_000_000n, YEAR)).toBe(250_000_000_000n);
    expect(pen(1_000_000_000_000n, DAY)).toBe(684_931_506n);
    expect(pen(1_460n, DAY)).toBe(0n);                 // the two floors, in veYFI's order
    // nothing at or after lock_end
    expect(pen(1_000_000_000_000n, 0n)).toBe(0n);
    expect(pen(1_000_000_000_000n, -DAY)).toBe(0n);
    // floors at the cap, never the whole principal
    expect(pen(3n, 4n * YEAR)).toBe(2n);
    expect(pen(1n, 4n * YEAR)).toBe(0n);
    const U64_MAX = 18_446_744_073_709_551_615n;
    expect(pen(U64_MAX, 4n * YEAR)).toBe(13_835_058_055_282_163_711n);
  });

  it('prints the share without ever rounding it up', () => {
    expect(penaltyPct(750_000_000_000n, 1_000_000_000_000n)).toBe('75%');
    expect(penaltyPct(250_000_000n, 1_000_000_000n)).toBe('25%');
    expect(penaltyPct(2_397_260n, 500_000_000n)).toBe('0.47%');   // 0.479452% floors
    expect(penaltyPct(684_931_506n, 1_000_000_000_000n)).toBe('0.06%');
    expect(penaltyPct(0n, 500_000_000n)).toBe('0%');
    expect(penaltyPct(1n, 0n)).toBe('0%');
  });

  it('HISTORY: the devnet Withdrawn event was the superseded flat-25% build', () => {
    // The live `Withdrawn` event first pinned here (devnet, 2026-09-09) decoded to
    // amount=375, penalty=125 on a 500-token position — the flat 25% build. Under veYFI's
    // schedule that 7-day position, exited at once, would forfeit under half a percent.
    expect(pen(500_000_000n, 7n * DAY)).toBe(2_397_260n);
    // ...and 125 is exactly what one year left costs now.
    expect(pen(500_000_000n, YEAR)).toBe(125_000_000n);
  });
});

describe('quoteExit — the doors, and what each ACTUALLY costs', () => {
  const NOW = 1_800_000_000;
  // Four years left: over three, so the schedule is at its 75% cap.
  const locked = { amountRaw: 500_000_000n, lockEnd: BigInt(NOW + 4 * 365 * 86_400) };
  const lockedOneYear = { amountRaw: 500_000_000n, lockEnd: BigInt(NOW + 365 * 86_400) };
  const lockedOneWeek = { amountRaw: 500_000_000n, lockEnd: BigInt(NOW + 7 * 86_400) };
  const matured = { amountRaw: 500_000_000n, lockEnd: BigInt(NOW - 86_400) };
  const healthy = { degraded: false };
  const degraded = { degraded: true };
  const door = (qs: ReturnType<typeof quoteExit>, d: string) => qs.find((q) => q.door === d)!;

  it('WHILE LOCKED (four years left) the hatch costs the SAME capped 75% as an early exit', () => {
    // The defect this whole module exists to not repeat: the CLI and the runbook
    // both said the hatch was free, and the penalty is invisible in a simulation.
    const q = quoteExit(locked, healthy, NOW);
    expect(door(q, 'hatch').penaltyRaw).toBe(375_000_000n);
    expect(door(q, 'hatch').penaltyRaw).toBe(door(q, 'early').penaltyRaw);
    expect(door(q, 'hatch').receivesRaw).toBe(125_000_000n);
    expect(door(q, 'hatch').reason).toMatch(/NOT free while locked/);
    // The percentage in the sentence is the constant's, not a literal that can lag it.
    expect(door(q, 'hatch').reason).toMatch(/^75% retained/);
    expect(door(q, 'early').reason).toMatch(/^75% retained/);
  });

  // The card prints the hatch's reason as is, and venue copy carries no em dash.
  it('no door is explained with an em dash, in any state', () => {
    let n = 0;
    for (const pos of [locked, lockedOneYear, lockedOneWeek, matured]) {
      for (const pool of [healthy, degraded]) {
        for (const q of quoteExit(pos, pool, NOW)) {
          expect(q.reason, `${q.door}: ${q.reason}`).not.toContain('—');
          n += 1;
        }
      }
    }
    expect(n).toBe(24);
  });

  it('the two normal doors PARTITION time — exactly one is open', () => {
    for (const [pos, open] of [[locked, 'early'], [matured, 'matured']] as const) {
      const q = quoteExit(pos, healthy, NOW);
      const openDoors = q.filter((x) => x.door !== 'hatch' && !x.refused).map((x) => x.door);
      expect(openDoors).toEqual([open]);
    }
  });

  it('the hatch is NEVER refused — that is its whole purpose', () => {
    for (const pos of [locked, matured]) {
      for (const pool of [healthy, degraded]) {
        expect(door(quoteExit(pos, pool, NOW), 'hatch').refused).toBe(false);
      }
    }
  });

  it('after maturity the hatch is free', () => {
    expect(door(quoteExit(matured, healthy, NOW), 'hatch').penaltyRaw).toBe(0n);
  });

  it('a DEGRADED pool makes the hatch free even while locked', () => {
    // audit M-3: the doors were made to agree so neither dominates the other.
    expect(door(quoteExit(locked, degraded, NOW), 'hatch').penaltyRaw).toBe(0n);
  });

  it('a DEGRADED pool makes the EARLY door free too — the program zeroes both', () => {
    // lib.rs `early_exit`: `if pool.degraded { 0 } else { penalty_for(..) }`. This
    // quote used to price the early door at the full penalty regardless, so a locked
    // staker in a degraded pool was told the door that also PAYS their rewards would
    // cost 375 of their 500, when it costs nothing.
    const q = quoteExit(locked, degraded, NOW);
    expect(door(q, 'early').penaltyRaw).toBe(0n);
    expect(door(q, 'early').receivesRaw).toBe(500_000_000n);
    expect(door(q, 'early').refused).toBe(false);
    expect(door(q, 'early').reason).toMatch(/free while the pool is degraded/);
  });

  it('the matured door is free, and the early door is refused (and would charge nothing)', () => {
    const q = quoteExit(matured, healthy, NOW);
    expect(door(q, 'matured').penaltyRaw).toBe(0n);
    expect(door(q, 'matured').receivesRaw).toBe(500_000_000n);
    expect(door(q, 'early').refused).toBe(true);
    expect(door(q, 'early').penaltyRaw).toBe(0n);
  });

  it('the price FALLS as the lock runs down: one year left is 25%, one week under half a percent', () => {
    const year = quoteExit(lockedOneYear, healthy, NOW);
    expect(door(year, 'early').penaltyRaw).toBe(125_000_000n);
    expect(door(year, 'hatch').penaltyRaw).toBe(125_000_000n);
    expect(door(year, 'early').reason).toMatch(/^25% retained/);
    const week = quoteExit(lockedOneWeek, healthy, NOW);
    expect(door(week, 'early').penaltyRaw).toBe(2_397_260n);
    expect(door(week, 'hatch').penaltyRaw).toBe(door(week, 'early').penaltyRaw);
    expect(door(week, 'hatch').reason).toMatch(/^0\.47% retained/);
    expect(door(week, 'hatch').reason).toMatch(/time left over four years, capped at 75%/);
  });
});

// The same cases as math.rs's `extended_lock` tests, so the card never offers a rung the
// program refuses, and never hides one it takes.
describe('quoteExtend — the program’s extend_lock rules, decided before signing', () => {
  const DAY = 86_400;
  const YEAR = 365 * DAY;
  const AMT = 1_000_000_000_000n;
  const staked = 1_800_000_000;
  const now = staked + 28 * DAY;
  // A one-year position, 28 days in: the request that started this.
  const oneYear = { amountRaw: AMT, lockEnd: BigInt(staked + YEAR), weight: weightForStake(AMT, YEAR) };
  const healthy = { degraded: false };

  it('a one-year lock moves to four years at the four-year price, counted from now', () => {
    const q = quoteExtend(oneYear, healthy, MAX_LOCK_SECS, now)!;
    expect(q.lockEnd).toBe(BigInt(now + MAX_LOCK_SECS));
    expect(q.weight).toBe(4_000_000_000_000n);
    expect(q.boostBps).toBe(MAX_BOOST_BPS);
    expect(q.raises).toBe(true);
  });

  it('refuses what the program refuses: off the ladder, ended, not later, boost down, degraded', () => {
    expect(quoteExtend(oneYear, healthy, MAX_LOCK_SECS + 1, now)).toBeNull();
    expect(quoteExtend(oneYear, healthy, MIN_LOCK_SECS - 1, now)).toBeNull();
    expect(quoteExtend(oneYear, healthy, MAX_LOCK_SECS, Number(oneYear.lockEnd))).toBeNull();
    expect(quoteExtend(oneYear, healthy, 30 * DAY, now)).toBeNull();
    expect(quoteExtend(oneYear, { degraded: true }, MAX_LOCK_SECS, now)).toBeNull();
    // A four-year position 1,000 days in: 500 days ends later but carries ~1.6x.
    const fourYear = { amountRaw: AMT, lockEnd: BigInt(MAX_LOCK_SECS), weight: weightForStake(AMT, MAX_LOCK_SECS) };
    expect(quoteExtend(fourYear, healthy, 500 * DAY, 1_000 * DAY)).toBeNull();
    // POSITIVE CONTROLS: one second before the end is still extendable; equal weight is
    // accepted by the program, and only marked as not raising.
    expect(quoteExtend(oneYear, healthy, MAX_LOCK_SECS, Number(oneYear.lockEnd) - 1)).not.toBeNull();
    const top = quoteExtend(fourYear, healthy, MAX_LOCK_SECS, 1_000 * DAY)!;
    expect(top.weight).toBe(fourYear.weight);
    expect(top.raises).toBe(false);
  });

  it('a rung that raises the boost always ends later than the lock it replaces', () => {
    for (const secs of [30 * DAY, 90 * DAY, 180 * DAY, YEAR, 2 * YEAR, MAX_LOCK_SECS]) {
      for (const at of [staked, now, Number(oneYear.lockEnd) - 1]) {
        const q = quoteExtend(oneYear, healthy, secs, at);
        if (q?.raises) expect(q.lockEnd > oneYear.lockEnd).toBe(true);
      }
    }
  });

  it('extending to four years and leaving at once costs the 75% cap', () => {
    const q = quoteExtend(oneYear, healthy, MAX_LOCK_SECS, now)!;
    expect(penaltyFor(AMT, q.lockEnd, BigInt(now))).toBe(AMT * 3n / 4n);
  });

  it('decides the boundaries exactly as math.rs `extended_lock` does', () => {
    const src = readFileSync(MATH_RS, 'utf8');
    const start = src.indexOf('pub fn extended_lock');
    expect(start).toBeGreaterThan(0);
    const fn = src.slice(start, src.indexOf('\n}\n', start));
    expect(fn).toContain('if lock_secs < MIN_LOCK_SECS');
    expect(fn).toContain('if lock_secs > MAX_LOCK_SECS');
    expect(fn).toContain('if now >= lock_end');
    expect(fn).toContain('if new_end <= lock_end');
    expect(fn).toContain('if new_weight < weight');
  });
});

// The same cases as math.rs's `added_to_lock` tests.
describe('quoteAdd — the program’s add_to_position rules, decided before signing', () => {
  const DAY = 86_400;
  const YEAR = 365 * DAY;
  const AMT = 1_000_000_000_000n;
  const lockEnd = 1_900_000_000;
  const fourYear = { amountRaw: AMT, lockEnd: BigInt(lockEnd), weight: weightForStake(AMT, MAX_LOCK_SECS) };
  const pool = {
    minStakeRaw: 100_000_000n,
    depositCapRaw: 10n ** 18n,
    maxWalletPrincipalRaw: 10n ** 16n,
    totalPrincipalRaw: AMT,
    degraded: false,
  };

  it('a week before the end, new tokens take the one-week price, not the four-year one', () => {
    const q = quoteAdd(fourYear, pool, AMT, AMT, lockEnd - 7 * DAY);
    expect(q.reason).toBe('');
    expect(q.addedWeight).toBe(AMT * 4n / 10n);
    expect(q.boostBps).toBe(MIN_BOOST_BPS);
    expect(q.weight).toBe(fourYear.weight + AMT * 4n / 10n);
    expect(q.amountRaw).toBe(2n * AMT);
  });

  it('prices the added tokens as a fresh stake ending on the same day', () => {
    for (const left of [MAX_LOCK_SECS, 3 * YEAR + 100 * DAY, 249 * DAY, 8 * DAY]) {
      const q = quoteAdd(fourYear, pool, 7_777_777_777n, AMT, lockEnd - left);
      expect(q.addedWeight).toBe(weightForStake(7_777_777_777n, left));
      expect(q.boostBps).toBe(boostBpsForLock(left));
    }
  });

  it('refuses what the program refuses, in the program’s order', () => {
    const at = lockEnd - 30 * DAY;
    expect(quoteAdd(fourYear, { ...pool, degraded: true }, AMT, AMT, at).reason).toMatch(/degraded/);
    expect(quoteAdd(fourYear, pool, 0n, AMT, at).reason).toMatch(/amount/);
    expect(quoteAdd(fourYear, pool, AMT, AMT, lockEnd).reason).toMatch(/ended/);
    expect(quoteAdd(fourYear, pool, AMT, AMT, lockEnd - MIN_LOCK_SECS + 1).reason).toMatch(/7 days/);
    expect(quoteAdd(fourYear, pool, 99_999_999n, AMT, at).reason).toMatch(/minimum/);
    expect(quoteAdd(fourYear, { ...pool, depositCapRaw: AMT + 1n }, AMT, AMT, at).reason).toMatch(/deposit cap/);
    expect(quoteAdd(fourYear, { ...pool, maxWalletPrincipalRaw: 2n * AMT - 1n }, AMT, AMT, at).reason).toMatch(/per-wallet/);
    // POSITIVE CONTROLS: exactly seven days left, exactly the minimum, exactly the caps.
    expect(quoteAdd(fourYear, pool, AMT, AMT, lockEnd - MIN_LOCK_SECS).reason).toBe('');
    expect(quoteAdd(fourYear, pool, 100_000_000n, AMT, at).reason).toBe('');
    expect(quoteAdd(fourYear, { ...pool, depositCapRaw: 2n * AMT, maxWalletPrincipalRaw: 2n * AMT }, AMT, AMT, at).reason).toBe('');
  });

  it('decides the boundaries exactly as math.rs `added_to_lock` does', () => {
    const src = readFileSync(MATH_RS, 'utf8');
    const start = src.indexOf('pub fn added_to_lock');
    expect(start).toBeGreaterThan(0);
    const fn = src.slice(start, src.indexOf('\n}\n', start));
    expect(fn).toContain('if now >= lock_end');
    expect(fn).toContain('if left < MIN_LOCK_SECS');
    expect(fn).toContain('weight_for(received, left)');
  });
});

describe('quoteMerge — the program’s merge_positions rules, decided before signing', () => {
  const DAY = 86_400;
  const AMT = 1_000_000_000_000n;
  const now = 1_800_000_000;
  const lock = (nonce: number, amt: bigint, endIn: number, rung = MAX_LOCK_SECS) =>
    ({ nonce, amountRaw: amt, lockEnd: BigInt(now + endIn), weight: weightForStake(amt, rung) });
  const healthy = { degraded: false };

  it('the later end, the summed amount and weight; leaving costs the same or more', () => {
    const keep = lock(0, AMT, 3 * 365 * DAY);
    const a = lock(1, 2n * AMT, 3 * 365 * DAY - 40 * DAY);
    const c = lock(2, AMT, 200 * DAY, 365 * DAY);
    const q = quoteMerge(keep, [a, c], healthy, now)!;
    expect(q.lockEnd).toBe(keep.lockEnd);
    expect(q.amountRaw).toBe(4n * AMT);
    expect(q.weight).toBe(keep.weight + a.weight + c.weight);
    expect(q.penaltyNowRaw >= q.penaltyApartRaw).toBe(true);
    expect(q.penaltyApartRaw).toBe(
      penaltyFor(AMT, keep.lockEnd, BigInt(now)) + penaltyFor(2n * AMT, a.lockEnd, BigInt(now))
      + penaltyFor(AMT, c.lockEnd, BigInt(now)),
    );
    // the kept lock need not be the later one: the end is the latest of all
    expect(quoteMerge(c, [keep], healthy, now)!.lockEnd).toBe(keep.lockEnd);
  });

  it('refuses what the program refuses: degraded, itself, a lock named twice, an ended lock, nothing', () => {
    const keep = lock(0, AMT, 100 * DAY);
    const other = lock(1, AMT, 90 * DAY);
    expect(quoteMerge(keep, [other], { degraded: true }, now)).toBeNull();
    expect(quoteMerge(keep, [keep], healthy, now)).toBeNull();
    expect(quoteMerge(keep, [other, other], healthy, now)).toBeNull();
    expect(quoteMerge(keep, [lock(2, AMT, 0)], healthy, now)).toBeNull();
    expect(quoteMerge(lock(3, AMT, 0), [other], healthy, now)).toBeNull();
    expect(quoteMerge(keep, [], healthy, now)).toBeNull();
    expect(quoteMerge(keep, [other, lock(2, AMT, 1)], healthy, now)).not.toBeNull();
  });
});

describe('combinePlan — same-rung locks that end close together, each offered once, on the latest', () => {
  const DAY = 86_400;
  const now = 1_800_000_000;
  const AMT = 1_000_000_000n;
  const at = (nonce: number, endIn: number, rung = MAX_LOCK_SECS) =>
    ({ nonce, lockEnd: BigInt(now + endIn), amountRaw: AMT, weight: weightForStake(AMT, rung) });

  it('the wallet that asked: 19 locks on five rungs become five', () => {
    // The BAYLA wallet at 19 of 20 positions, read from chain 2026-11-29 (days left, by rung).
    const w = [
      ...[5, 6, 6, 7, 7, 7, 7, 7, 7].map((d, i) => at(i, d * DAY, 7 * DAY)),
      at(9, 28 * DAY, 30 * DAY), at(10, 29 * DAY, 30 * DAY),
      ...[88, 88, 89, 89, 90].map((d, i) => at(11 + i, d * DAY, 90 * DAY)),
      at(16, 178 * DAY, 180 * DAY), at(17, 179 * DAY, 180 * DAY),
      at(18, 1_426 * DAY),
    ];
    const plan = combinePlan(w, now);
    // Seven-day locks: the latest (lowest nonce on the tie) keeps; six join on this approval.
    expect(plan.get(3)).toEqual([4, 5, 6, 7, 8, 1]);
    expect(plan.get(10)).toEqual([9]);
    expect(plan.get(15)).toEqual([13, 14, 11, 12]);
    expect(plan.get(17)).toEqual([16]);
    expect(plan.size).toBe(4);
    // The two seven-day locks left over wait for the next approval; none is offered to another rung.
    for (const froms of plan.values()) for (const n of froms) expect(n === 2 || n === 0).toBe(false);
  });

  it('never across rungs, however close the ends', () => {
    expect(combinePlan([at(0, 30 * DAY, 30 * DAY), at(1, 29 * DAY, 7 * DAY)], now).size).toBe(0);
    expect(COMBINE_BOOST_TOLERANCE_BPS).toBe(100);
  });

  it('close means a week, or a tenth of the later lock’s time left', () => {
    expect(combineWindowSecs(BigInt(now + 30 * DAY), now)).toBe(COMBINE_MIN_WINDOW_SECS);
    expect(combineWindowSecs(BigInt(now + 1_000 * DAY), now)).toBe(100 * DAY);
    // A week apart joins; a second more does not.
    expect([...combinePlan([at(0, 30 * DAY, 30 * DAY), at(1, 23 * DAY, 30 * DAY)], now)]).toEqual([[0, [1]]]);
    expect(combinePlan([at(0, 30 * DAY + 1, 30 * DAY), at(1, 23 * DAY, 30 * DAY)], now).size).toBe(0);
    // Two four-year locks a month apart join; one staked two years earlier does not.
    expect([...combinePlan([at(0, 1_400 * DAY), at(1, 1_370 * DAY)], now)]).toEqual([[0, [1]]]);
    expect(combinePlan([at(0, 1_400 * DAY), at(1, 700 * DAY)], now).size).toBe(0);
  });

  it('on a tie the lower nonce keeps, and nothing is offered twice', () => {
    const plan = combinePlan([at(5, 50 * DAY), at(2, 50 * DAY), at(7, 50 * DAY)], now);
    expect([...plan.entries()]).toEqual([[2, [5, 7]]]);
  });

  it('a lock within tolerance of two keepers that do not match each other is offered to one', () => {
    // Boosts 0.99x and 1.01x are 0.02x apart (two keepers); 1.00x is within 0.01x of both.
    const w = (nonce: number, endIn: number, bps: bigint) =>
      ({ nonce, lockEnd: BigInt(now + endIn), amountRaw: AMT, weight: (AMT * bps) / 10_000n });
    const plan = combinePlan([w(0, 105 * DAY, 9_900n), w(1, 106 * DAY, 10_100n), w(2, 100 * DAY, 10_000n)], now);
    expect([...plan.entries()]).toEqual([[1, [2]]]);
  });

  it('ended locks are never offered, either side', () => {
    expect(combinePlan([at(0, 30 * DAY), at(1, 0), at(2, -5 * DAY)], now).size).toBe(0);
  });

  it('a keeper takes at most one transaction’s worth, the closest-ending first', () => {
    const many = Array.from({ length: 10 }, (_, i) => at(i + 1, 1_000 * DAY - i * DAY));
    const plan = combinePlan([at(0, 1_000 * DAY + 1), ...many], now);
    expect(plan.get(0)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(plan.get(0)!.length).toBe(LADDER_MERGES_PER_TX);
  });
});

describe('checkDeposit — refuse locally, with a reason', () => {
  const pool = {
    minStakeRaw: 100_000_000n,        // 100 tokens, immutable
    depositCapRaw: 1_000_000_000_000n,
    maxWalletPrincipalRaw: 100_000_000_000n,
    totalPrincipalRaw: 0n,
    degraded: false,
  };
  const ok = (amt: bigint, wallet = 0n, lock = 7 * 86_400, open = 0) =>
    checkDeposit(pool, amt, wallet, lock, open);

  it('accepts a sane stake', () => expect(ok(500_000_000n).allowed).toBe(true));
  it('refuses a DEGRADED pool before any other gate, as lib.rs `stake` does', () => {
    // `stake` checks `!pool.degraded` first (PoolDegraded, 6026), before `amount > 0`.
    // A deposit that clears every other gate must still be refused here, and the
    // reason must be the degraded one even when the amount is also wrong.
    const degraded = { ...pool, degraded: true };
    const v = checkDeposit(degraded, 500_000_000n, 0n, 7 * 86_400, 0);
    expect(v.allowed).toBe(false);
    expect(v.reason).toMatch(/degraded/);
    expect(checkDeposit(degraded, 0n, 0n, 7 * 86_400, 0).reason).toMatch(/degraded/);
  });
  it('refuses below the minimum, without promising the minimum can never change', () => {
    // The program is upgradeable, so "cannot be lowered" was a promise nobody can make.
    const v = ok(1n);
    expect(v.allowed).toBe(false);
    expect(v.reason).toMatch(/minimum/i);
    expect(v.reason).toMatch(/deployed program/);
    expect(v.reason).not.toMatch(/cannot be lowered/i);
  });
  it('refuses zero and negative', () => {
    expect(ok(0n).allowed).toBe(false);
    expect(ok(-5n).allowed).toBe(false);
  });
  it('refuses locks outside the program bounds', () => {
    expect(ok(500_000_000n, 0n, 86_400).allowed).toBe(false);
    expect(ok(500_000_000n, 0n, MAX_LOCK_SECS + 1).allowed).toBe(false);
  });
  it('refuses past the POOL cap', () => {
    const v = checkDeposit({ ...pool, totalPrincipalRaw: pool.depositCapRaw }, 500_000_000n, 0n, 7 * 86_400, 0);
    expect(v.allowed).toBe(false);
    expect(v.reason).toMatch(/deposit cap/i);
  });
  it('refuses past the PER-WALLET cap, counting existing principal', () => {
    const v = ok(500_000_000n, pool.maxWalletPrincipalRaw);
    expect(v.allowed).toBe(false);
    expect(v.reason).toMatch(/per-wallet/i);
  });
  it('refuses a 21st position', () => {
    expect(ok(500_000_000n, 0n, 7 * 86_400, MAX_POSITIONS).allowed).toBe(false);
  });
});

describe('decoders refuse rather than invent', () => {
  const buf = (disc: Uint8Array, size: number) => {
    const d = new Uint8Array(size);
    d.set(disc, 0);
    return d;
  };
  it('a missing account is a REASON, never a zeroed struct', () => {
    expect(decodeLadderPool('X', null)).toMatchObject({ ok: false });
    expect(decodeLadderPosition('X', undefined)).toMatchObject({ ok: false });
    expect(decodeLadderUserStats('X', null)).toMatchObject({ ok: false });
  });
  it('a wrong length is refused', () => {
    expect(decodeLadderPool('X', buf(ACCOUNT_DISCRIMINATOR.Pool, 507)))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/bad-length/) });
  });
  it('another account TYPE is refused on its discriminator', () => {
    expect(decodeLadderPool('X', buf(ACCOUNT_DISCRIMINATOR.Position, POOL_SIZE)))
      .toMatchObject({ ok: false, reason: 'wrong-discriminator' });
  });
  it('a `degraded` byte that is neither 0 nor 1 is malformed, not `true`', () => {
    const d = buf(ACCOUNT_DISCRIMINATOR.Pool, POOL_SIZE);
    d[387] = 7;
    expect(decodeLadderPool('X', d)).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('reads every field back from its OWN offset, at its own width', () => {
    // Distinct value per field, written at offsets transcribed from state.rs.
    const d = new Uint8Array(POOL_SIZE);
    d.set(ACCOUNT_DISCRIMINATOR.Pool, 0);
    const v = new DataView(d.buffer);
    const k = (byte: number) => new Uint8Array(32).fill(byte);
    d[8] = 254; d[9] = 3;
    d.set(k(0x11), 10); d.set(k(0x22), 42); d[74] = 6;
    d.set(k(0x33), 75); d.set(k(0x44), 107); d.set(k(0x55), 139); d.set(k(0x66), 171);
    v.setBigUint64(203, 100_000_000n, true);
    v.setBigUint64(211, 999_000_000n, true);
    v.setBigInt64(227, -7n, true);                       // i64, not u64
    v.setBigUint64(235, 42_000_000n, true);
    v.setBigUint64(243, 777n, true);
    v.setBigUint64(251, 5n, true); v.setBigUint64(259, 1n << 6n, true);   // u128 > 64 bits
    v.setBigInt64(283, 1_700_000_000n, true);
    v.setBigUint64(379, 31_337n, true);
    d[387] = 1;

    const r = decodeLadderPool('POOL', d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.bump).toBe(254);
    expect(r.value.nonce).toBe(3);
    expect(r.value.decimals).toBe(6);
    expect(r.value.minStakeRaw).toBe(100_000_000n);
    expect(r.value.depositCapRaw).toBe(999_000_000n);
    expect(r.value.pendingCapTs).toBe(-7n);              // signed, and negative
    expect(r.value.maxWalletPrincipalRaw).toBe(42_000_000n);
    expect(r.value.totalPrincipalRaw).toBe(777n);
    expect(r.value.totalWeighted).toBe(5n + (1n << 70n)); // full u128 width
    expect(r.value.periodFinish).toBe(1_700_000_000n);
    expect(r.value.orphanedPenaltyRaw).toBe(31_337n);
    expect(r.value.degraded).toBe(true);
    expect(r.value.mint).toBe(new PublicKey(k(0x11)).toBase58());
    expect(r.value.stakeVault).toBe(new PublicKey(k(0x55)).toBase58());
  });
});

/* ─────────────── what a position has actually earned ─────────────── */

describe('the reward accumulator', () => {
  // A pool whose stored accumulator is at `rewardPerWeightStored` and which emits at
  // `rewardRate`. Every field the live half reads is overridable, so each test can
  // isolate one term.
  const pool = (o: Partial<{
    rewardPerWeightStored: bigint; rpwResidueRaw: bigint; lastUpdateTime: bigint;
    periodFinish: bigint; rewardRate: bigint; totalWeighted: bigint; minStakeRaw: bigint;
  }> = {}) => ({
    rewardPerWeightStored: 0n,
    rpwResidueRaw: 0n,
    lastUpdateTime: 1_000n,
    periodFinish: 1_000_000n,
    rewardRate: 0n,
    totalWeighted: 4_000_000_000_000n,
    minStakeRaw: 0n,
    ...o,
  });

  it('the layout arithmetic closes on the pinned account size', () => {
    // rpw_residue sits at 388 ONLY if `degraded` is one byte at 387 and the two u128
    // residues plus the 88-byte reserve fill the account exactly. An independent
    // check on the offset rather than a restatement of it: if 388 is wrong, this sum
    // misses 508.
    expect(388 + 16 + 16 + 88).toBe(POOL_SIZE);
  });

  it("reads the accumulator fields from their own offsets, not a neighbour's", () => {
    // MUTATION-CHECKED: reward_per_weight_stored (299) sits immediately before
    // rewards_emitted (315), and both are u128 — so a one-slot slip decodes cleanly
    // and silently reports the wrong quantity. Distinct values on each side.
    const d = new Uint8Array(POOL_SIZE);
    d.set(ACCOUNT_DISCRIMINATOR.Pool, 0);
    const v = new DataView(d.buffer);
    v.setBigUint64(299, 111n, true);          // reward_per_weight_stored
    v.setBigUint64(315, 222n, true);          // rewards_emitted
    v.setBigUint64(331, 333n, true);          // rewards_paid
    v.setBigUint64(388, 444n, true);          // rpw_residue
    const r = decodeLadderPool('POOL', d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.rewardPerWeightStored).toBe(111n);
    expect(r.value.rewardsEmitted).toBe(222n);
    expect(r.value.rewardsPaid).toBe(333n);
    expect(r.value.rpwResidueRaw).toBe(444n);
  });

  it("reads a position's paid mark from ITS own offset", () => {
    const d = new Uint8Array(POSITION_SIZE);
    d.set(ACCOUNT_DISCRIMINATOR.Position, 0);
    const v = new DataView(d.buffer);
    v.setBigUint64(109, 987n, true);          // reward_per_weight_paid
    v.setBigUint64(125, 654n, true);          // rewards_owed
    const r = decodeLadderPosition('POS', d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.rewardPerWeightPaid).toBe(987n);
    expect(r.value.rewardsOwed).toBe(654n);
  });

  it("matches the program's own `earned` fixtures, value for value", () => {
    // Transcribed from math.rs's Rust unit tests, which is the point: agreeing with
    // my own re-derivation would prove nothing. `rewardRate: 0` freezes the
    // accumulator so these exercise `earned` alone.
    expect(earnedNow(
      { weight: 4_000_000_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 5n },
      pool({ rewardPerWeightStored: 500_000_000_000n }),
      2_000,
    )).toBe(2_000_000_000_005n);

    // no delta -> just what was owed
    expect(earnedNow(
      { weight: 4_000_000_000_000n, rewardPerWeightPaid: 9n, rewardsOwed: 42n },
      pool({ rewardPerWeightStored: 9n }),
      2_000,
    )).toBe(42n);
  });

  it("PRECISION is the program's 1e12, not the Solidity's 1e18", () => {
    expect(PRECISION).toBe(10n ** 12n);
  });

  it('a position nobody has touched has earned MORE than it has banked', () => {
    // ⚠️ THE REASON THIS MATH EXISTS. `reward_per_weight_stored` only moves when
    // somebody interacts with the pool, so a real staked position reads
    // `rewards_owed = 0` on chain for as long as nobody pokes it. A card that
    // renders that stored value tells a staker who has been earning for a month
    // that they have earned nothing — a zero no read of THEIR position produced.
    const p = { weight: 1_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const live = pool({ rewardRate: 1_000_000n, lastUpdateTime: 1_000n, totalWeighted: 1_000_000n });
    expect(p.rewardsOwed).toBe(0n);                        // what the chain stores
    expect(earnedNow(p, live, 2_000)).toBeGreaterThan(0n); // what it has earned
  });

  it('stops accruing at period_finish, not at now', () => {
    // MUTATION-CHECKED: using `now` instead of `last_time_applicable` keeps paying
    // out of a window that has closed, which over-reports every position in a pool
    // whose rewards have run dry.
    const p = { weight: 1_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const finished = pool({
      rewardRate: 1_000_000n, lastUpdateTime: 1_000n, periodFinish: 2_000n,
      totalWeighted: 1_000_000n,
    });
    const atFinish = earnedNow(p, finished, 2_000);
    const longAfter = earnedNow(p, finished, 9_999_999);
    expect(atFinish).toBeGreaterThan(0n);
    expect(longAfter).toBe(atFinish);
  });

  it('carries the residue the program carries', () => {
    // MUTATION-CHECKED (audit M-2): dropping `rpw_residue` from the numerator
    // silently discards up to a full division remainder per checkpoint — the same
    // loss that destroyed 7.4% of a plausible window before it was banked on chain.
    const p = { weight: 1_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const base = { rewardRate: 1n, lastUpdateTime: 1_000n, totalWeighted: 999_983n };
    const without = earnedNow(p, pool({ ...base, rpwResidueRaw: 0n }), 1_001);
    const withResidue = earnedNow(p, pool({ ...base, rpwResidueRaw: 999_982n }), 1_001);
    expect(withResidue).toBeGreaterThan(without);
  });

  it('does not advance below the I-11 weight floor — the interval is burned', () => {
    // MUTATION-CHECKED: dropping the floor check reports rewards a pool this small
    // never actually emits, because the on-chain accumulator does not move at all.
    const p = { weight: 100n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const tiny = pool({ rewardRate: 1_000_000n, totalWeighted: 100n, minStakeRaw: 1_000_000n });
    expect(minWeightFloor(1_000_000n)).toBe(400_000n);   // 1e6 * 4000bps / 1e4
    expect(tiny.totalWeighted).toBeLessThan(minWeightFloor(tiny.minStakeRaw));
    expect(earnedNow(p, tiny, 9_999)).toBe(0n);
  });

  it('an empty pool does not divide by zero', () => {
    const p = { weight: 0n, rewardPerWeightPaid: 0n, rewardsOwed: 7n };
    expect(earnedNow(p, pool({ totalWeighted: 0n, rewardRate: 5n }), 9_999)).toBe(7n);
  });

  it('clamps weight to the ledger exactly as the program does', () => {
    // `accrue_position_inner` uses min(weight, total_weighted). Reporting the
    // inflated figure would quote a payout the program then refuses to make.
    const desynced = { weight: 5_000n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const p = pool({ rewardPerWeightStored: PRECISION, totalWeighted: 100n, minStakeRaw: 0n });
    expect(earnedNow(desynced, p, 1_000)).toBe(100n);   // not 5_000n
  });

  it('a backwards clock accrues nothing, rather than a negative', () => {
    const p = { weight: 1_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 11n };
    const behind = pool({ rewardRate: 1_000_000n, lastUpdateTime: 5_000n, totalWeighted: 1_000_000n });
    expect(earnedNow(p, behind, 1_000)).toBe(11n);
  });

  it('lastTimeApplicable is a clamp, both ways', () => {
    expect(lastTimeApplicable(5, 10n)).toBe(5n);
    expect(lastTimeApplicable(50, 10n)).toBe(10n);
  });

  it('never reports a payout below what the chain has already banked', () => {
    // `rewards_owed` is money the program has already committed to this position.
    // Whatever the live half computes, the total can only be additive.
    const p = { weight: 1n, rewardPerWeightPaid: 10n ** 30n, rewardsOwed: 12_345n };
    expect(earnedNow(p, pool({ rewardPerWeightStored: 1n }), 2_000)).toBe(12_345n);
  });

  it('rewardPerWeightNow leaves a frozen pool exactly where it was', () => {
    const frozen = pool({ rewardPerWeightStored: 777n, rewardRate: 0n });
    expect(rewardPerWeightNow(frozen, 9_999_999)).toBe(777n);
  });
});

describe('the accumulator is monotonic, whatever the clock says', () => {
  // MUTATION-FOUND (A5), and the reason this is its own block rather than one more
  // assertion inside `earnedNow`'s: removing the `dt` clamp left every earlier test
  // GREEN. `earnedNow` clamps its own delta to zero, so a negative accumulator is
  // completely invisible from there — the "backwards clock accrues nothing" test
  // passed against code that computed a negative reward-per-weight and then hid it.
  //
  // On chain `reward_per_weight_stored` is a u128 and cannot go backwards. A client
  // that returns a smaller one has produced a number no chain state could hold, and
  // `rewardPerWeightNow` is exported — the next caller gets no second defence.
  it('a clock behind the last checkpoint leaves the accumulator exactly where it was', () => {
    const behind = {
      rewardPerWeightStored: 500n,
      rpwResidueRaw: 0n,
      lastUpdateTime: 5_000n,
      periodFinish: 1_000_000n,
      rewardRate: 1_000_000n,
      totalWeighted: 1_000_000n,
      minStakeRaw: 0n,
    };
    expect(rewardPerWeightNow(behind, 1_000)).toBe(500n);
    expect(rewardPerWeightNow(behind, 1_000)).toBeGreaterThanOrEqual(behind.rewardPerWeightStored);
  });
});

// SECURITY REGRESSION — the program every stake is signed to.
//
// Each stake signs with the staker's BAYLA account writable, so the program id IS
// who can move that BAYLA. It used to come from VITE_BAYLA_LADDER_PROGRAM alone: one
// wrong value on the hosting dashboard pointed every stake at another program. A
// production build now accepts only the committed id; the env var stays the switch.
describe('the program id a build will use', () => {
  const OTHER = 'HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK'; // a real program, just not ours on mainnet

  it('a production build switched on with the committed id uses it', () => {
    expect(resolveLadderProgramId(MAINNET_LADDER_PROGRAM_ID, false)).toBe(MAINNET_LADDER_PROGRAM_ID);
    expect(resolveLadderProgramId(`  ${MAINNET_LADDER_PROGRAM_ID}
`, false)).toBe(MAINNET_LADDER_PROGRAM_ID);
  });

  it('a production build given any other id leaves the ladder OFF, never pointed elsewhere', () => {
    expect(resolveLadderProgramId(OTHER, false)).toBe('');
    expect(resolveLadderProgramId('not-a-key', false)).toBe('');
  });

  it('an unset switch is off in every build', () => {
    expect(resolveLadderProgramId(undefined, false)).toBe('');
    expect(resolveLadderProgramId('', true)).toBe('');
  });

  it('a dev server or the e2e build may point at a devnet deployment', () => {
    expect(resolveLadderProgramId(OTHER, true)).toBe(OTHER);
  });

  it('the committed id is the registered mainnet deployment', () => {
    const registry = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/addresses.json'), 'utf8'));
    const text = JSON.stringify(registry);
    expect(text).toContain(MAINNET_LADDER_PROGRAM_ID);
    expect(MAINNET_LADDER_PROGRAM_ID).toBe(LADDER_MAINNET_PROGRAM); // the rooms read the same id (bungalows.ts)
    expect(new PublicKey(MAINNET_LADDER_PROGRAM_ID).toBase58()).toBe(MAINNET_LADDER_PROGRAM_ID);
  });
});

// WIRING — the id the app actually uses goes through that rule. A production build is
// imitated the way the launcher's own tests do it: DEV off, so env overrides are not
// honoured (launcher/solana/curveWriteFlag.ts curveWriteEnvOverridesAllowed).
describe('LADDER_PROGRAM_ID in a production build', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
  const load = async (raw: string) => {
    vi.resetModules();
    vi.stubEnv('DEV', false);
    vi.stubEnv('MODE', 'production');
    vi.stubEnv('VITE_BAYLA_LADDER_PROGRAM', raw);
    return import('./program');
  };

  it('is the committed id when the switch names it', async () => {
    const m = await load(MAINNET_LADDER_PROGRAM_ID);
    expect(m.LADDER_PROGRAM_ID).toBe(MAINNET_LADDER_PROGRAM_ID);
    expect(m.isLadderConfigured()).toBe(true);
  });

  it('is off, not pointed elsewhere, when the switch names any other program', async () => {
    const m = await load('HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK');
    expect(m.LADDER_PROGRAM_ID).toBe('');
    expect(m.isLadderConfigured()).toBe(false);
    expect(() => m.ladderProgramId()).toThrow(/not configured/);
  });
});

/* ────────── what a weight earns per day, at today's rate ────────── */

describe('perDayAtTodaysRate — your weight’s cut of the pool’s day', () => {
  // The live BAYLA ladder after the 2026-09-24 reload: 262,484 raw a second, which
  // the chain read back as 22,678.62 BAYLA a day (6 decimals).
  const live = { rewardRate: 262_484n, periodFinish: 2_000_000_000n, minStakeRaw: 100_000_000n };
  const NOW_S = 1_800_000_000;

  it('is rate × a day × weight / total, floored', () => {
    // A quarter of the weight gets a quarter of the day: 22,678,617,600 / 4.
    expect(perDayAtTodaysRate(1_000_000_000n, 4_000_000_000n, live, NOW_S)).toBe(5_669_654_400n);
  });

  it('agrees with the accumulator over one real day', () => {
    // The independent witness: `earnedNow` is math.rs's `earned` transcribed, so a day
    // of it is what the program would pay. The projection must not out-run it.
    const pool = {
      ...live, rewardPerWeightStored: 0n, rpwResidueRaw: 0n,
      lastUpdateTime: BigInt(NOW_S), totalWeighted: 14_000_000_000_000n,
    };
    const position = { weight: 2_000_000_000_000n, rewardPerWeightPaid: 0n, rewardsOwed: 0n };
    const aDay = earnedNow(position, pool, NOW_S + 86_400) - earnedNow(position, pool, NOW_S);
    const projected = perDayAtTodaysRate(position.weight, pool.totalWeighted, pool, NOW_S)!;
    expect(projected).toBeLessThanOrEqual(aDay + 1n);
    expect(aDay - projected).toBeLessThanOrEqual(1n);
  });

  it('a longer lock earns more on the same stake — the boost is the multiplier', () => {
    // 500 BAYLA at 4.00× vs 500 BAYLA at 0.40×: ten times the weight, ten times the day.
    const total = 2_200_000_000n;
    const fourYears = perDayAtTodaysRate(weightForStake(500_000_000n, Number(MAX_LOCK_SECS)), total, live, NOW_S)!;
    const sevenDays = perDayAtTodaysRate(weightForStake(500_000_000n, Number(MIN_LOCK_SECS)), total, live, NOW_S)!;
    expect(fourYears / sevenDays).toBe(10n);
  });

  it('is null where there is no stream to project', () => {
    const w = 1_000_000_000n;
    const t = 4_000_000_000n;
    expect(perDayAtTodaysRate(w, t, { ...live, rewardRate: 0n }, NOW_S)).toBeNull();           // never scheduled
    expect(perDayAtTodaysRate(w, t, { ...live, periodFinish: BigInt(NOW_S) }, NOW_S)).toBeNull(); // ended
    expect(perDayAtTodaysRate(w, 0n, live, NOW_S)).toBeNull();                                  // no weight at all
    expect(perDayAtTodaysRate(1n, 39_999_999n, live, NOW_S)).toBeNull();                        // below the I-11 floor
  });

  it('is null, never clamped, when your weight exceeds the total', () => {
    // The reads disagree; a clamp would print the whole pool's day as yours.
    expect(perDayAtTodaysRate(4_000_000_001n, 4_000_000_000n, live, NOW_S)).toBeNull();
    expect(perDayAtTodaysRate(4_000_000_000n, 4_000_000_000n, live, NOW_S)).toBe(262_484n * 86_400n);
  });
});

describe('aprLabel — a day as a yearly rate on the stake behind it', () => {
  it('is perDay × 365 / principal, FLOORED', () => {
    // 1 a day on 365 → exactly 100%; 0.9999 a day → 99.9%, where rounding says 100%.
    expect(aprLabel(1_000_000n, 365_000_000n)).toBe('100%');
    expect(aprLabel(999_900n, 365_000_000n)).toBe('99.9%');
    expect(aprLabel(500_000n, 365_000_000n)).toBe('50%');
  });

  it('drops the decimal from 100% up, and groups big ones', () => {
    expect(aprLabel(2_369_999n, 365_000_000n)).toBe('236%');
    expect(aprLabel(1_000_000_000n, 365_000_000n)).toBe((100_000).toLocaleString() + '%');
  });

  it('a real yield that floors to nothing reads "<0.1%", never "0%"', () => {
    expect(aprLabel(1n, 365_000_000n)).toBe('<0.1%');
    expect(aprLabel(0n, 365_000_000n)).toBe('0%');
  });

  it('is null with no principal to divide by', () => {
    expect(aprLabel(1_000n, 0n)).toBeNull();
  });
});
