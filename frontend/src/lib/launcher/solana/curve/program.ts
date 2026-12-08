// `tegridy-launch` program identity, PDAs, account layouts and error codes.
//
// `PROGRAM_ID` and `CP_SWAP_PROGRAM_ID` below are the RESTART pair (owner ruling
// 2026-09-25), flipped here for website release 2, which the owner deploys only after
// both programs exist on mainnet at these ids, the two Squads vault steps have
// executed and control has been handed to the vault (MAINNET_GO_LIVE.md §3-§8). The
// release's precheck.mjs reads all of that from mainnet before the deploy command is
// run; nothing in this file can prove it by itself.
//
// The 2026-08 pair (`SPENT_PROGRAM_ID`, `SPENT_CP_SWAP_PROGRAM_ID`) was deployed
// 2026-08-08 and CLOSED on 2026-08-13; their ProgramData accounts return null with 0
// lamports (docs/SOLANA_PROGRAM_FINDINGS_2026_08_15.md). A closed upgradeable program
// id is permanently SPENT, so those two are a record of where the rail ran, never a
// deploy target, and the write layer refuses them (write/config.ts).
//
// scripts/verify-addresses.mjs check 5b matches every literal here against the
// registry, so each of these ids must stay registered in scripts/addresses.json.
//
// A CLOSED PROGRAM STILL READS AS EXECUTABLE. `solana program close` deletes the
// ProgramData account and leaves the 36-byte program stub executable-flagged, so
// `getAccountInfo(PROGRAM_ID)` alone cannot tell a live program from a spent one. The
// write gate (write/config.ts `readWriteGate`) follows the ProgramData account.
//
// There is NO committed IDL: `solana/tegridy-amm/.gitignore` ignores `target/`,
// and both on-chain test suites load the IDL from `../target/idl/…` at runtime,
// which only exists after `anchor build` — a build the Windows dev box cannot do
// (lib.rs:68-74). So the layouts here are encoded BY HAND from the program source
// and pinned by tests. Do not make this module depend on an IDL artifact.
//
// `Anchor.toml` also sets `[features] seeds = false`, so even a generated IDL
// would carry no PDA seed metadata and Anchor's JS client could not auto-derive
// anything. Every address is derived client-side, here.

import { PublicKey } from '@solana/web3.js';

// ── identity ─────────────────────────────────────────────────────────────────

/**
 * The `tegridy-launch` program every derivation, reader and page defaults to: the
 * restart id `64WBTe…` (the crate's committed `declare_id!` since 2026-09-26). Equal
 * to `REGISTERED_PROGRAM_ID`; kept as its own literal because verify-addresses check
 * 5b reads `PROGRAM_ID` by name.
 */
export const PROGRAM_ID = new PublicKey('64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2');

/**
 * ⛔ SPENT. The address `tegridy-launch` ran at between its 2026-08-08 deploy (slot
 * 438055726) and the close of its ProgramData `6vV7DqMyGwpM18rf2Lkefa1U9YfKquZjvwA61ch3FsnS`
 * on 2026-08-13. Nothing can ever be deployed here again. Registered as
 * `tegridy-launch-program` in frontend/scripts/addresses.json, which carries the
 * closure evidence.
 */
export const SPENT_PROGRAM_ID = new PublicKey('CpFnacrACftonjeQ4hJBkja3PkrwvFSRFzBEk9oKhzED');

/**
 * The old throwaway the crate compiled against until 2026-09-26, when its
 * `declare_id!` became `REGISTERED_PROGRAM_ID` below. It corresponds to no key anybody
 * holds. Kept so the predicate below has something to compare against, and so an
 * operator who still passes it is told what it is.
 */
export const PLACEHOLDER_PROGRAM_ID = new PublicKey('8YVjjc5ibXQRewh7xtUQMTVR9rrBJjBj4kBMLpbr3kV8');

/**
 * The restart's mainnet id for `tegridy-launch`: the program's committed `declare_id!`
 * since 2026-09-26, a fresh keypair chosen by owner ruling 2026-09-25. `PROGRAM_ID`
 * equals it from website release 2 on. The write layer's production gate requires the
 * two to be equal (write/config.ts `curveWriteConfig`).
 */
export const REGISTERED_PROGRAM_ID = new PublicKey('64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2');

/**
 * The restart's cp-swap fork id: the fork's committed non-devnet `declare_id!`, and
 * `cp_swap::ID`, the graduation venue `tegridy-launch` pins at compile time.
 * `CP_SWAP_PROGRAM_ID` equals it from website release 2 on.
 */
export const REGISTERED_CP_SWAP_PROGRAM_ID = new PublicKey('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');

/**
 * The Squads v4 multisig that holds the platform treasury (registered as
 * `squads-multisig` in frontend/scripts/addresses.json). It can never sign or hold
 * tokens itself; its vault below does both.
 */
export const PLATFORM_TREASURY_MULTISIG = new PublicKey('EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK');

/**
 * The platform treasury: vault 0 of {@link PLATFORM_TREASURY_MULTISIG} (registered as
 * `squads-vault`), and the `fee_recipient` the mainnet config is set to. It receives
 * the 3.69% platform reserve of every launch inside `create_launch`.
 *
 * The program does NOT check that `global.fee_recipient` is a multisig; it pays
 * whatever key the config holds. So this constant is what lets a page say "a
 * multisig": only when the live config names THIS key (see `describeTreasury`).
 * treasury.test.ts re-derives it from the multisig, so a typo here fails a test.
 */
export const PLATFORM_TREASURY_VAULT = new PublicKey('GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd');

/**
 * The cp-swap fork a launch graduates into, and the default of every cp-swap PDA
 * helper and the migrate/swap builders: the restart id `EKS4C6x…`. Equal to
 * `REGISTERED_CP_SWAP_PROGRAM_ID`; kept as its own literal for check 5b.
 */
export const CP_SWAP_PROGRAM_ID = new PublicKey('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');

/**
 * ⛔ SPENT. The cp-swap fork a launch was to graduate into, deployed 2026-08-08 and
 * closed 2026-08-13 alongside `SPENT_PROGRAM_ID` (ProgramData
 * `6TnZb1GTHhPAYsrbtwfELkqQrXyqCfv7V6s27RJKXHAF`, absent). Not a deploy target: the
 * id is used up.
 */
export const SPENT_CP_SWAP_PROGRAM_ID = new PublicKey('3ZvZXEBr21Kz7JeWFCeKv8Hyy8AzHqCSXNjif8QHPM9y');

/**
 * True for the old throwaway (`PLACEHOLDER_PROGRAM_ID`).
 *
 * ⚠️ This compares against `PLACEHOLDER_PROGRAM_ID`, not `PROGRAM_ID`. It used to be
 * `id.equals(PROGRAM_ID)`, which was self-referential: called with its default
 * argument it could only ever return `true`, and once a distinct id was set it would
 * have reported the real one as a placeholder. Harmless while the two were the same
 * value; wrong the moment they diverged.
 *
 * A `false` here says only "not the throwaway". It says nothing about whether a
 * program exists at the id, and `getAccountInfo` cannot close that gap either — the
 * stub of a closed program stays executable-flagged, which is why both spent ids above
 * still read as programs. Only the ProgramData account settles it.
 */
export function isPlaceholderProgramId(id: PublicKey = PROGRAM_ID): boolean {
  return id.equals(PLACEHOLDER_PROGRAM_ID);
}

/** Well-known addresses the instruction builders need. */
export const SYSTEM_PROGRAM_ID = new PublicKey('11111111111111111111111111111111');
export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const SYSVAR_RENT_PUBKEY = new PublicKey('SysvarRent111111111111111111111111111111111');
export const WSOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');

/**
 * The all-zero pubkey. It is a legitimate VALUE in two places — `global.cp_swap_program` /
 * `global.amm_config` before the venue is configured (lib.rs:184-187), and
 * `curve.pool` before migration (state.rs:159-163) — so it must render as
 * "not set yet", never as an address and never as an error.
 */
export const DEFAULT_PUBKEY = SYSTEM_PROGRAM_ID;

/**
 * Token-2022 is NOT supported for a LAUNCH mint. Every token account in the program
 * is the legacy program's (lib.rs:1311, 1455, 1498), so a Token-2022 mint fails
 * account validation and a create-launch UI must reject one up front. The create
 * transaction still calls Token-2022 itself, outside the program, for the $BAYLA
 * plant (write/plant.ts): $BAYLA is a Token-2022 mint.
 */
export const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');

// ── PDA seeds (state.rs:4-21, 69) ────────────────────────────────────────────

/**
 * ASCII seed → bytes. Every seed in the program is plain ASCII with no null
 * terminator (state.rs:4-21, 69).
 */
const seed = (s: string): Uint8Array => Uint8Array.from(s, (ch) => ch.charCodeAt(0));

export const GLOBAL_SEED = seed('global');
export const CURVE_SEED = seed('curve');
export const VAULT_SEED = seed('vault');
export const MIGRATION_AUTH_SEED = seed('migauth');
/**
 * The pool seed — OURS, deliberately not cp-swap's canonical
 * `["pool", amm_config, mint0, mint1]`.
 *
 * That is a security property, not a preference (state.rs:50-69): cp-swap's
 * `initialize` is permissionless, so the canonical address can be OCCUPIED by
 * anyone for the price of one transaction, permanently preventing a launch from
 * graduating. A client that derives the canonical address points users at an
 * address a stranger may own.
 */
export const LAUNCH_POOL_SEED = seed('launchpool');

/** cp-swap's own seeds — pool.rs:6-8, oracle.rs:8, lib.rs:70. */
export const CP_AUTH_SEED = seed('vault_and_lp_mint_auth_seed');
export const CP_POOL_LP_MINT_SEED = seed('pool_lp_mint');
export const CP_POOL_VAULT_SEED = seed('pool_vault');
export const CP_OBSERVATION_SEED = seed('observation');
export const CP_AMM_CONFIG_SEED = seed('amm_config');
/** cp-swap `states/permission.rs:3`. Keyed by the account that PAYS the pool creation. */
export const CP_PERMISSION_SEED = seed('permission');

/**
 * ⚠ TESTING NOTE, not a runtime one. `findProgramAddressSync` hashes with
 * `@noble/hashes`, whose `Uint8Array` guard is realm-sensitive — under vitest's
 * jsdom environment web3.js's Node-realm `Buffer` fails `instanceof Uint8Array`,
 * every bump attempt throws, and the whole thing surfaces as "Unable to find a
 * viable program address nonce", which reads like a seed bug and is not one. Real
 * browsers use the `buffer` polyfill, which IS a subclass of the page's own
 * `Uint8Array`, so this is a jsdom artifact only. Test files that derive PDAs run
 * under `// @vitest-environment node`, matching `dbcClient.test.ts`.
 */
const pda = (seeds: Uint8Array[], programId: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync(seeds, programId)[0];

/** `["global"]` on tegridy-launch. Singleton protocol config. */
export function globalPda(programId: PublicKey = PROGRAM_ID): PublicKey {
  return pda([GLOBAL_SEED], programId);
}

/** `["curve", mint]` on tegridy-launch. */
export function curvePda(mint: PublicKey, programId: PublicKey = PROGRAM_ID): PublicKey {
  return pda([CURVE_SEED, mint.toBytes()], programId);
}

/** `["vault", mint]` on tegridy-launch — the curve's token account. */
export function curveVaultPda(mint: PublicKey, programId: PublicKey = PROGRAM_ID): PublicKey {
  return pda([VAULT_SEED, mint.toBytes()], programId);
}

/**
 * `["migauth"]` on tegridy-launch — the data-less rent-payer/signer for migration.
 *
 * ONE PER PROGRAM, with no mint in the seeds (state.rs `MIGRATION_AUTH_SEED`, and the
 * `MigrateToAmm` seeds). cp-swap keys its permission account by this address, and a
 * cp-swap admin must create that account by hand, so a per-launch authority would
 * need a per-launch admin ceremony before anything could graduate.
 *
 * This used to derive `["migauth", mint]`. That address is not the one the program
 * checks, so every client-built `migrate_to_amm` would have failed its seeds
 * constraint, and the permission address derived from it was wrong too.
 */
export function migrationAuthorityPda(programId: PublicKey = PROGRAM_ID): PublicKey {
  return pda([MIGRATION_AUTH_SEED], programId);
}

/**
 * `["launchpool", mint]` — on **tegridy-launch**, NOT on cp-swap.
 *
 * See {@link LAUNCH_POOL_SEED}. Every cp-swap-side account below hangs off
 * whatever `pool_state` cp-swap is handed, so getting this wrong poisons all of
 * them at once.
 */
export function poolStatePda(mint: PublicKey, programId: PublicKey = PROGRAM_ID): PublicKey {
  return pda([LAUNCH_POOL_SEED, mint.toBytes()], programId);
}

/** `["vault_and_lp_mint_auth_seed"]` on cp-swap. */
export function cpAmmAuthorityPda(cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID): PublicKey {
  return pda([CP_AUTH_SEED], cpSwapProgram);
}

/** `["pool_lp_mint", pool_state]` on cp-swap. */
export function cpLpMintPda(poolState: PublicKey, cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID): PublicKey {
  return pda([CP_POOL_LP_MINT_SEED, poolState.toBytes()], cpSwapProgram);
}

/** `["pool_vault", pool_state, mint]` on cp-swap. */
export function cpPoolVaultPda(
  poolState: PublicKey,
  mint: PublicKey,
  cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID,
): PublicKey {
  return pda([CP_POOL_VAULT_SEED, poolState.toBytes(), mint.toBytes()], cpSwapProgram);
}

/** `["observation", pool_state]` on cp-swap. */
export function cpObservationPda(
  poolState: PublicKey,
  cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID,
): PublicKey {
  return pda([CP_OBSERVATION_SEED, poolState.toBytes()], cpSwapProgram);
}

/**
 * `["permission", authority]` on cp-swap.
 *
 * `initialize_with_permission` derives it from its own `payer`
 * (`initialize_with_permission.rs:154-161`), and `create_permission_pda` — an
 * admin-only instruction pinned to cp-swap's compile-time `admin::ID` — is the
 * only thing that can create one. So the account must EXIST for the authority
 * that fronts the pool rent, and no client can conjure it.
 */
export function cpPermissionPda(
  authority: PublicKey,
  cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID,
): PublicKey {
  return pda([CP_PERMISSION_SEED, authority.toBytes()], cpSwapProgram);
}

/** `["amm_config", be_u16(index)]` on cp-swap — note BIG-endian. */
export function cpAmmConfigPda(index: number, cpSwapProgram: PublicKey = CP_SWAP_PROGRAM_ID): PublicKey {
  if (!Number.isInteger(index) || index < 0 || index > 0xffff) {
    throw new RangeError(`amm_config index must be a u16, got ${index}`);
  }
  const be = Uint8Array.from([(index >> 8) & 0xff, index & 0xff]);
  return pda([CP_AMM_CONFIG_SEED, be], cpSwapProgram);
}

/**
 * Sort a mint pair the way cp-swap requires: `token_0_mint < token_1_mint` by RAW
 * PUBKEY BYTES (lib.rs:950-958, MIGRATE_DESIGN.md:88-92).
 *
 * Getting it backwards is a hard revert, and it is easy to get backwards because
 * base58 order is NOT byte order.
 */
export function sortMints(a: PublicKey, b: PublicKey): readonly [PublicKey, PublicKey] {
  const x = a.toBytes();
  const y = b.toBytes();
  for (let i = 0; i < 32; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    if (xi !== yi) return xi < yi ? [a, b] : [b, a];
  }
  return [a, b];
}

// ── Anchor discriminators ────────────────────────────────────────────────────

/**
 * `sha256("global:<snake_name>")[0..8]` for instructions,
 * `sha256("account:<Struct>")[0..8]` for accounts,
 * `sha256("event:<Event>")[0..8]` for events — Anchor's DEFAULT derivation.
 *
 * Computed offline and pinned as literals so this module needs no hash at
 * runtime; `program.test.ts` recomputes them from the names with WebCrypto and
 * fails if any drifts.
 *
 * ⚠ Anchor ≥0.30 embeds explicit discriminators in the IDL, so a future
 * `#[instruction(discriminator = …)]` override would silently diverge from these.
 * Re-verify against `target/idl/tegridy_launch.json` the first time a build exists.
 */
export const IX_DISCRIMINATOR = {
  initializeGlobal: Uint8Array.from([47, 225, 15, 112, 86, 51, 190, 231]),
  updateGlobal: Uint8Array.from([90, 152, 240, 21, 199, 38, 72, 20]),
  createLaunch: Uint8Array.from([239, 223, 255, 134, 39, 121, 127, 62]),
  buy: Uint8Array.from([102, 6, 61, 18, 1, 218, 235, 234]),
  sell: Uint8Array.from([51, 230, 133, 164, 1, 127, 131, 173]),
  migrateToAmm: Uint8Array.from([207, 82, 192, 145, 254, 207, 145, 223]),
} as const;

/**
 * cp-swap instructions. A SEPARATE program, so a separate table — Anchor namespaces
 * discriminators per program only by accident (both use `sha256("global:<name>")`),
 * and mixing them in one object invites sending a cp-swap instruction to
 * tegridy-launch, which would find no handler and fail obscurely.
 *
 * Derived with the routine that reproduces every `IX_DISCRIMINATOR` entry above
 * byte-for-byte.
 */
export const CP_SWAP_IX_DISCRIMINATOR = {
  createAmmConfig: Uint8Array.from([137, 52, 237, 212, 215, 117, 108, 104]),
  updateAmmConfig: Uint8Array.from([49, 60, 174, 136, 154, 28, 116, 200]),
} as const;

export const ACCOUNT_DISCRIMINATOR = {
  GlobalConfig: Uint8Array.from([149, 8, 156, 202, 160, 252, 176, 217]),
  BondingCurve: Uint8Array.from([23, 183, 248, 55, 96, 216, 172, 96]),
} as const;

export const EVENT_DISCRIMINATOR = {
  LaunchCreated: Uint8Array.from([59, 38, 190, 230, 33, 34, 89, 20]),
  Traded: Uint8Array.from([225, 202, 73, 175, 147, 43, 160, 150]),
  Graduated: Uint8Array.from([51, 241, 66, 50, 140, 245, 156, 192]),
} as const;

// ── errors (errors.rs:5-48) ──────────────────────────────────────────────────

/**
 * Anchor numbers `#[error_code]` variants from 6000 in DECLARATION order. A
 * simulated or failed transaction reports the number; this is how a UI turns it
 * back into something a person can act on.
 */
export const LAUNCH_ERROR_CODES = {
  6000: 'Overflow',
  6001: 'InsufficientLiquidity',
  6002: 'ZeroAmount',
  6003: 'FeeTooHigh',
  6004: 'Paused',
  6005: 'AlreadyComplete',
  6006: 'NotReadyToGraduate',
  6007: 'SlippageExceeded',
  6008: 'Unauthorized',
  6009: 'InvalidParameter',
  6010: 'InsufficientRentExemptBalance',
  6011: 'MintHasFreezeAuthority',
  6012: 'NotDeployAuthority',
  6013: 'GraduationTargetUnreachable',
  6014: 'GraduationPriceGap',
  6015: 'AmmNotConfigured',
  6016: 'AmmMismatch',
  6017: 'MigrationReserveTooLow',
  6018: 'LpNotBurned',
  6019: 'AwaitingMigration',
  6020: 'CreatorMismatch',
  6021: 'MigrationPermissionMissing',
  // 6022 and 6023 are RETIRED: nothing returns them since the platform reserve
  // moved to create_launch. They keep their slots so 6024 keeps its number.
  6022: 'PlatformReserveLocked',
  6023: 'PlatformReserveAlreadyReleased',
  6024: 'CpSwapProgramNotPinned',
} as const;

export type LaunchErrorName = (typeof LAUNCH_ERROR_CODES)[keyof typeof LAUNCH_ERROR_CODES];

/**
 * Resolve an Anchor error number to its name, or `null` when it is not one of
 * ours (an SPL/system error, a compute exhaustion, an unknown).
 *
 * `null` is the honest answer there. Do not fall back to a generic in-house
 * message — mislabelling somebody else's failure as ours sends the user to the
 * wrong fix.
 */
export function launchErrorName(code: number): LaunchErrorName | null {
  return (LAUNCH_ERROR_CODES as Record<number, LaunchErrorName | undefined>)[code] ?? null;
}

/**
 * Two states that MUST NOT render the same.
 *
 * An earlier program version returned `AlreadyComplete` for the fully-funded
 * case, telling callers a curve had moved to an AMM pool when it had not
 * (lib.rs:476-479). `AwaitingMigration` exists solely to keep them apart.
 */
export const AWAITING_MIGRATION_CODE = 6019;
export const ALREADY_COMPLETE_CODE = 6005;

// ── account layouts ──────────────────────────────────────────────────────────
//
// Anchor accounts are `8-byte discriminator || borsh fields in declaration
// order`. Both structs here are fixed-width, so they decode by byte offset with
// a DataView and no borsh library. Every `u64` is little-endian and MUST be read
// as `bigint`: `token_total_supply` in the program's own tests is
// 1_000_000_000_000_000, far past `Number.MAX_SAFE_INTEGER`.

/**
 * ═══ THIS CLIENT TARGETS THE POST-REMOVAL PROGRAM ═══════════════════════════
 *
 * Everything below describes `tegridy-launch` AFTER segmented ("Meteora-shaped")
 * curve mode was taken out, on branch `claude/solana-segmented-removal`. The Rust
 * under `solana/` on the branch this file sits on STILL HAS segmented mode, so the
 * two disagree, deliberately. That is recorded here rather than left for someone to
 * discover: a reader who diffs this module against the neighbouring `state.rs` will
 * find a mismatch that is a bug in neither.
 *
 * What the removal changes, and what this module encodes:
 *   • `BondingCurve` loses `mode`, both sqrt prices, `segment_count` and the fixed
 *     `[Segment; 16]` array — 716 bytes down to 170.
 *   • `set_curve_segments`, `CurveMode` and `CurveSegment` cease to exist.
 *   • `create_launch` takes no instruction argument (the `mode: u8` is gone).
 *   • `MigrateToAmm` gains a `creator` account and drives cp-swap's
 *     `initialize_with_permission`, which needs a `permission` PDA.
 *
 * {@link UNVERIFIED} is the half of that which was NOT supplied by the verified
 * layout table and had to be derived. It is exported so a surface can say so, and
 * pinned by `program.test.ts` so the list cannot quietly shrink to nothing.
 */
export const POST_REMOVAL_PROGRAM = {
  branch: 'claude/solana-segmented-removal',
  /**
   * VERIFIED against the branch's `state.rs` / `lib.rs` on 2026-08-18. Three of
   * these were previously derived by analogy, and two of the three were WRONG —
   * which is the argument for reading the struct rather than reasoning about it:
   *
   *   GlobalConfig = 194   derivation held; the segmented tail is gone.
   *   creator @ 8          derived as "straight after `curve`" (6) by analogy with
   *                        `Trade::creator`. It is declared after `wsol_mint`, and
   *                        it is NOT `mut`.
   *   permission @ 15      derived as "last in the cp-swap block" (23) by analogy
   *                        with cp-swap's own `InitializeWithPermission`. The
   *                        program declares it between `amm_config` and
   *                        `amm_authority`. Mirroring the CPI callee instead of
   *                        this program's own context shifted eight accounts.
   *
   * Either positional slip fails as a constraint error naming an account the
   * caller never touched, which is why they are recorded rather than quietly fixed.
   */
  VERIFIED_AGAINST_BRANCH: '2026-08-18',
  /**
   * Still derived. Positional and offset decisions fail as confusing reverts
   * rather than obvious errors, so anything not read off the Rust is named here
   * instead of being presented as settled.
   */
  UNVERIFIED: [
    // `initialize_with_permission.rs` seeds it from cp-swap's `payer`, and the
    // migration authority is what fronts the pool rent today. The seed itself was
    // read; that the authority is the right payer to key it by is the inference.
    'the permission PDA is keyed by `migration_authority`',
  ],
} as const;

/**
 * `GlobalConfig` byte offsets, post-removal. The decoder reads THROUGH this table
 * rather than repeating the numbers, so the table and the decode cannot drift.
 */
export const GLOBAL_CONFIG_LAYOUT = {
  authority: 8,
  feeRecipient: 40,
  tradeFeeBps: 72,
  creatorFeeShareBps: 80,
  initialVirtualSol: 88,
  initialVirtualToken: 96,
  tokenTotalSupply: 104,
  graduationTargetLamports: 112,
  migrationReserveLamports: 120,
  cpSwapProgram: 128,
  ammConfig: 160,
  paused: 192,
  bump: 193,
  /** Appended after `bump`, so every offset above it is unchanged. */
  platformReserveBps: 194,
  size: 202,
} as const;

/**
 * `8 + InitSpace(194)`.
 *
 * 194 until `platform_reserve_bps` was appended after `bump`. The mainnet `global` —
 * now stranded under a closed program, its rent unrecoverable — is 723 bytes because
 * it was written by the PRE-removal program, and its first 194 bytes are
 * byte-identical to this layout up to `bump`. `program.test.ts` decodes exactly that
 * prefix of a captured mainnet account, which is the only real-bytes evidence
 * available for any of these offsets.
 *
 * ⚠ A 723-byte account therefore reads `bad-length`, correctly: the removal cannot
 * be applied to a deployed program in place, and both program ids were recorded
 * CLOSED on mainnet 2026-08-13, so a post-removal build means new ids and a
 * freshly-allocated `global`. The same length check means this client and the
 * program with the new field must ship together: each rejects the other's accounts.
 */
export const GLOBAL_CONFIG_SIZE = GLOBAL_CONFIG_LAYOUT.size;

/**
 * `BondingCurve` byte offsets, post-removal — the verified layout, transcribed
 * whole. Same single-source rule as {@link GLOBAL_CONFIG_LAYOUT}.
 */
export const BONDING_CURVE_LAYOUT = {
  mint: 8,
  creator: 40,
  virtualSolReserves: 72,
  virtualTokenReserves: 80,
  realSolReserves: 88,
  realTokenReserves: 96,
  tradeFeeBps: 104,
  creatorFeeShareBps: 112,
  graduationTargetLamports: 120,
  migrationReserveLamports: 128,
  complete: 136,
  pool: 137,
  bump: 169,
  /** Appended after `bump`, so every offset above it is unchanged. */
  platformReserveTokens: 170,
  platformReserveReleased: 178,
  /** Appended last for the opening fee (an i64), so every offset above it is unchanged. */
  createdAt: 179,
  size: 187,
} as const;

/**
 * `8 + InitSpace(179)`. 170 until the two platform-reserve fields were appended, 179
 * until the opening fee's creation time was. A 179-byte curve reads `bad-length`, as
 * a 723-byte global does: this client and the program with the new field ship
 * together, and no curve has ever been created on mainnet.
 *
 * NOT pinned against a captured account: `getProgramAccounts` on the launch program
 * returns EMPTY — no curve has ever been created — so there are no real bytes to
 * hold it against, and there will be none until a post-removal build is deployed.
 * `program.test.ts` re-sums it from the field widths instead.
 *
 * This is also the number the curve PDA's rent floor is computed from. When it was
 * wrong before, it was wrong in the PERMISSIVE direction — the half that does not
 * fail closed, because a "max sell" measured against too small a floor is too
 * generous and reverts on chain.
 */
export const BONDING_CURVE_SIZE = BONDING_CURVE_LAYOUT.size;

/** `GlobalConfig`, state.rs:77-120. Describes FUTURE launches only — see {@link BondingCurve}. */
export interface GlobalConfig {
  /** Admin. Mainnet: the Squads multisig, threshold >= 2 (state.rs:80). */
  authority: PublicKey;
  feeRecipient: PublicKey;
  tradeFeeBps: bigint;
  /**
   * Share OF THE TRADE FEE paid to the token's creator, in bps. The SECOND field of
   * the struct — it was missing from this interface, so every field below it decoded
   * from the wrong offset (`initialVirtualSol` returned the creator share, and so on
   * down). Borsh is positional, so a missing field is a silent shift, not an error.
   */
  creatorFeeShareBps: bigint;
  initialVirtualSol: bigint;
  initialVirtualToken: bigint;
  /** Raw base units — divide by the MINT's decimals, which are not stored here. */
  tokenTotalSupply: bigint;
  /** EXCLUDES the migration reserve (state.rs:91-93). */
  graduationTargetLamports: bigint;
  migrationReserveLamports: bigint;
  /** May legitimately be all-zero: the venue is configured after deploy (lib.rs:184-187). */
  cpSwapProgram: PublicKey;
  /** May legitimately be all-zero, same reason. */
  ammConfig: PublicKey;
  /** Blocks buys and graduation. Sells stay open (state.rs:116-118). */
  paused: boolean;
  bump: number;
  /**
   * Share of each NEW launch's supply paid to the platform treasury when the
   * launch is created, in bps of `tokenTotalSupply`. Capped at 1000 (10%). A live
   * launch keeps the amount it was created with — see
   * {@link BondingCurve.platformReserveTokens}.
   */
  platformReserveBps: bigint;
}

/** `BondingCurve`, state.rs:123-166. One per launched token. */
export interface BondingCurve {
  mint: PublicKey;
  creator: PublicKey;
  virtualSolReserves: bigint;
  virtualTokenReserves: bigint;
  /** The progress number. NOT the PDA's lamport balance — see `read.ts`. */
  realSolReserves: bigint;
  realTokenReserves: bigint;
  /**
   * Snapshotted at creation (lib.rs:430-432). QUOTE WITH THIS, never with
   * `GlobalConfig.tradeFeeBps` — a fee change must not rewrite a live launch's
   * terms, and a quote taken from the global disagrees with the program silently.
   */
  tradeFeeBps: bigint;
  /**
   * The creator's share OF THE TRADE FEE, in bps of the fee, snapshotted at
   * creation. Sits between `trade_fee_bps` and `graduation_target_lamports` in the
   * Rust struct; its absence here shifted every field below it by one slot, exactly
   * as it did in `GlobalConfig`.
   */
  creatorFeeShareBps: bigint;
  /** Snapshotted, same reason. */
  graduationTargetLamports: bigint;
  /** Snapshotted, same reason. Buys are capped at target + THIS. */
  migrationReserveLamports: bigint;
  /** Terminal. Only `migrate_to_amm` writes it, in the same instruction that moves the liquidity. */
  complete: boolean;
  /** The cp-swap pool. All-zero until migration (state.rs:159-163). */
  pool: PublicKey;
  bump: number;
  /**
   * The platform reserve, in raw token units, fixed at creation. `create_launch`
   * sends these tokens to the platform treasury (the token account of
   * `global.fee_recipient`) in the same instruction that opens the curve. They
   * are never in `realTokenReserves` or the curve's vault: the curve never sells
   * them and migration never puts them in the pool.
   *
   * So tokens sold = total supply − this − `realTokenReserves`. Leaving this out
   * counts the reserve as sold.
   */
  platformReserveTokens: bigint;
  /** True from creation: `create_launch` pays the reserve and sets it. Kept so the
   *  account layout does not move. */
  platformReserveReleased: boolean;
  /**
   * The chain clock's unix time at `create_launch`. A buy's opening fee runs from it:
   * 50% at this second, falling to `tradeFeeBps` 60 s later (`openingFeeBps`). Sells
   * never pay it.
   */
  createdAt: bigint;
}

/** Why a decode returned nothing. Each renders differently; none of them is "zero". */
export type DecodeFailure =
  /** Account does not exist on chain. For a curve that means PRE-LAUNCH, not "0 raised". */
  | 'missing'
  /** Right length, wrong discriminator — the address holds some OTHER account. */
  | 'wrong-discriminator'
  /** Data is the wrong length for this layout. Layout drift, or not our account at all. */
  | 'bad-length'
  /** Right size and discriminator, but a field holds a value the program cannot write. */
  | 'malformed';

export type Decoded<T> = { ok: true; value: T } | { ok: false; reason: DecodeFailure };

function readU64(v: DataView, offset: number): bigint {
  return v.getBigUint64(offset, true); // little-endian
}

function readPubkey(bytes: Uint8Array, offset: number): PublicKey {
  return new PublicKey(bytes.subarray(offset, offset + 32));
}

/**
 * A borsh `bool` is one byte that the program only ever writes as 0 or 1.
 * Anything else means this is not the account we think it is, so it is surfaced
 * rather than coerced — `!!byte` would turn corrupt data into a confident `true`.
 */
function readBool(bytes: Uint8Array, offset: number): boolean | null {
  const b = bytes[offset];
  return b === 0 ? false : b === 1 ? true : null;
}

function checkDiscriminator(bytes: Uint8Array, want: Uint8Array): boolean {
  for (let i = 0; i < 8; i++) if (bytes[i] !== want[i]) return false;
  return true;
}

/** Decode a `GlobalConfig` account. Returns a REASON on failure, never a zeroed struct. */
export function decodeGlobalConfig(data: Uint8Array | null | undefined): Decoded<GlobalConfig> {
  if (!data) return { ok: false, reason: 'missing' };
  if (data.length !== GLOBAL_CONFIG_SIZE) return { ok: false, reason: 'bad-length' };
  if (!checkDiscriminator(data, ACCOUNT_DISCRIMINATOR.GlobalConfig)) {
    return { ok: false, reason: 'wrong-discriminator' };
  }
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const G = GLOBAL_CONFIG_LAYOUT;
  const paused = readBool(data, G.paused);
  if (paused === null) return { ok: false, reason: 'malformed' };
  const platformReserveBps = readU64(v, G.platformReserveBps);
  return {
    ok: true,
    value: {
      authority: readPubkey(data, G.authority),
      feeRecipient: readPubkey(data, G.feeRecipient),
      tradeFeeBps: readU64(v, G.tradeFeeBps),
      creatorFeeShareBps: readU64(v, G.creatorFeeShareBps),
      initialVirtualSol: readU64(v, G.initialVirtualSol),
      initialVirtualToken: readU64(v, G.initialVirtualToken),
      tokenTotalSupply: readU64(v, G.tokenTotalSupply),
      graduationTargetLamports: readU64(v, G.graduationTargetLamports),
      migrationReserveLamports: readU64(v, G.migrationReserveLamports),
      cpSwapProgram: readPubkey(data, G.cpSwapProgram),
      ammConfig: readPubkey(data, G.ammConfig),
      paused,
      bump: data[G.bump]!,
      platformReserveBps,
    },
  };
}

/** Decode a `BondingCurve` account. Returns a REASON on failure, never a zeroed struct. */
export function decodeBondingCurve(data: Uint8Array | null | undefined): Decoded<BondingCurve> {
  if (!data) return { ok: false, reason: 'missing' };
  if (data.length !== BONDING_CURVE_SIZE) return { ok: false, reason: 'bad-length' };
  if (!checkDiscriminator(data, ACCOUNT_DISCRIMINATOR.BondingCurve)) {
    return { ok: false, reason: 'wrong-discriminator' };
  }
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const C = BONDING_CURVE_LAYOUT;
  const complete = readBool(data, C.complete);
  if (complete === null) return { ok: false, reason: 'malformed' };
  const platformReserveReleased = readBool(data, C.platformReserveReleased);
  if (platformReserveReleased === null) return { ok: false, reason: 'malformed' };
  return {
    ok: true,
    value: {
      mint: readPubkey(data, C.mint),
      creator: readPubkey(data, C.creator),
      virtualSolReserves: readU64(v, C.virtualSolReserves),
      virtualTokenReserves: readU64(v, C.virtualTokenReserves),
      realSolReserves: readU64(v, C.realSolReserves),
      realTokenReserves: readU64(v, C.realTokenReserves),
      tradeFeeBps: readU64(v, C.tradeFeeBps),
      creatorFeeShareBps: readU64(v, C.creatorFeeShareBps),
      graduationTargetLamports: readU64(v, C.graduationTargetLamports),
      migrationReserveLamports: readU64(v, C.migrationReserveLamports),
      complete,
      pool: readPubkey(data, C.pool),
      bump: data[C.bump]!,
      platformReserveTokens: readU64(v, C.platformReserveTokens),
      platformReserveReleased,
      createdAt: v.getBigInt64(C.createdAt, true),
    },
  };
}

/** True for the all-zero pubkey — an unset value, not an address to display. */
export function isDefaultPubkey(k: PublicKey): boolean {
  return k.equals(DEFAULT_PUBKEY);
}

/**
 * Has the graduation venue been configured yet?
 *
 * Both zero is a REAL, EXPECTED state — the AmmConfig is created by a cp-swap
 * admin action after deploy (lib.rs:184-187). Render it as "graduation venue not
 * configured yet", never as an address of zeros and never as a read error.
 * `migrate_to_amm` returns `AmmNotConfigured` (6015) while this is false.
 */
export function isAmmConfigured(g: GlobalConfig): boolean {
  return !isDefaultPubkey(g.cpSwapProgram) && !isDefaultPubkey(g.ammConfig);
}
