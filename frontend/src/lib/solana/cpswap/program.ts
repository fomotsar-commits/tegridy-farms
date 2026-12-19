import { PublicKey } from '@solana/web3.js';
import type { PriceReference, TierRule } from './fairPrice';

/**
 * cp-swap program identity, PDAs, account layouts and discriminators.
 *
 * The 2026-08 fork (`SPENT_PROGRAM_ID`) was deployed to mainnet 2026-08-08 and
 * CLOSED on 2026-08-13; its ProgramData account is deleted, which makes the id
 * permanently SPENT — Solana never lets a closed upgradeable program id hold a
 * program again. That constant is a RECORD of where the venue ran, never a deploy
 * target. The restart's id is `REGISTERED_PROGRAM_ID` (declared in source
 * 2026-09-26), and from website release 2 — deployed only after that program is
 * on mainnet — `LIVE_PROGRAM_ID` defaults to it.
 *
 * The same trap the bonding-curve client documents applies here and is the
 * reason `probeDeployment` in read.ts reads ProgramData and not the program
 * account: **a closed program still reads as executable.** `solana program
 * close` deletes ProgramData and leaves the 36-byte stub with
 * `executable: true`, so a naive `getAccountInfo(PROGRAM_ID)` reports
 * "deployed" for a spent id.
 *
 * WHAT THIS PROGRAM IS: a fork of raydium-cp-swap @ 78f254e1023751e7…
 * CI's `diff-guard` holds every other file of the package to upstream's hash
 * and sha256-hashes the reviewed delta against a pinned value: about 260
 * lines across `lib.rs`, `create_support_mint_associated.rs` and `Cargo.toml`,
 * all of it authority constants, the program's own name and contact text,
 * comments and ONE added instruction, `create_lp_metadata` (it names a pool's
 * lp token; this site sends it with every pool it opens, and it adds no account type). So
 * every layout, seed and discriminator below is Raydium's, and a resync that
 * changes any of them fails `program.test.ts` before it can misdecode an
 * account.
 *
 * There is NO committed IDL (`solana/tegridy-amm/.gitignore` ignores `target/`),
 * so the layouts here are encoded BY HAND from the program source and pinned by
 * test against the program's own `LEN` constants.
 *
 * There is no React here and there must not be.
 */

/* ─────────────────────────────── identity ───────────────────────────────── */

/**
 * ⛔ SPENT. Where the fork ran between 2026-08-08 and the close of its
 * ProgramData `6TnZb1GTHhPAYsrbtwfELkqQrXyqCfv7V6s27RJKXHAF` on 2026-08-13.
 * Registered in frontend/scripts/addresses.json with the closure evidence.
 */
export const SPENT_PROGRAM_ID = new PublicKey('3ZvZXEBr21Kz7JeWFCeKv8Hyy8AzHqCSXNjif8QHPM9y');

/**
 * The fork's committed non-devnet `declare_id!` for the restart, a fresh keypair
 * chosen by owner ruling 2026-09-25, and the default of `LIVE_PROGRAM_ID` from
 * website release 2 on.
 */
export const REGISTERED_PROGRAM_ID = new PublicKey('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');

/**
 * The program id this client talks to: `REGISTERED_PROGRAM_ID`, unless
 * `VITE_SOLANA_CPSWAP_PROGRAM` names another one (a local validator or devnet run).
 *
 * Never `SPENT_PROGRAM_ID`: a default that points at a spent id is how a surface
 * ends up quoting against a program that cannot execute, so the spent id is refused
 * even when someone pastes it back in, and an unparsable value means no program.
 * This names an id only; every read below still asks the chain whether a program is
 * there. In a production build the curve write layer also refuses to run if this
 * names any id other than `REGISTERED_PROGRAM_ID` (curve write/config.ts).
 */
export const LIVE_PROGRAM_ID: PublicKey | null = (() => {
  const raw = (import.meta.env?.VITE_SOLANA_CPSWAP_PROGRAM as string | undefined)?.trim();
  if (!raw) return REGISTERED_PROGRAM_ID;
  try {
    const pk = new PublicKey(raw);
    // Refuse the spent id even if someone pastes it back in.
    return pk.equals(SPENT_PROGRAM_ID) ? null : pk;
  } catch {
    return null;
  }
})();

/** True once the venue has an id to talk to at all. Not proof it is deployed. */
export function hasProgramId(): boolean {
  return LIVE_PROGRAM_ID !== null;
}

/**
 * The AmmConfig index this venue's pools use. Config 0 is the conventional
 * "standard" config on Raydium's own deployment and there is no reason to
 * differ; a second index is a deliberate act (a different fee tier).
 */
export const DEFAULT_AMM_CONFIG_INDEX = 0;

/* ──────────────────────────────── seeds ─────────────────────────────────── */

const enc = new TextEncoder();
export const AMM_CONFIG_SEED = enc.encode('amm_config');
export const AUTH_SEED = enc.encode('vault_and_lp_mint_auth_seed');
export const POOL_SEED = enc.encode('pool');
export const POOL_LP_MINT_SEED = enc.encode('pool_lp_mint');
export const POOL_VAULT_SEED = enc.encode('pool_vault');
export const OBSERVATION_SEED = enc.encode('observation');

/* ───────────────────────────────── PDAs ─────────────────────────────────── */

function derive(programId: PublicKey, seeds: Uint8Array[]): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

/** `[AMM_CONFIG_SEED, index.to_be_bytes()]` — note BIG-endian u16. */
export function deriveAmmConfig(programId: PublicKey, index: number): PublicKey {
  const be = new Uint8Array(2);
  new DataView(be.buffer).setUint16(0, index, false);
  return derive(programId, [AMM_CONFIG_SEED, be]);
}

/**
 * The public fee tier: the one AmmConfig this site opens pools on. Tier 0 is the
 * launch tier (graduations); this site never opens a pool there. Mainnet:
 * `CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy`.
 */
export const PUBLIC_TIER_INDEX = 1;

/**
 * The public fee tier's address, DERIVED from `PUBLIC_TIER_INDEX`, never read and never
 * passed in, so a lying read cannot point an opening at the launch tier.
 */
export function publicTierConfig(programId: PublicKey): PublicKey {
  return deriveAmmConfig(programId, PUBLIC_TIER_INDEX);
}

/** `[AUTH_SEED]` — the vault + LP-mint authority, one per program. */
export function deriveAuthority(programId: PublicKey): PublicKey {
  return derive(programId, [AUTH_SEED]);
}

/**
 * `[POOL_SEED, amm_config, token_0_mint, token_1_mint]`.
 *
 * ORDER IS NOT YOURS TO CHOOSE: `initialize` carries
 * `constraint = token_0_mint.key() < token_1_mint.key()`, so the mints must be
 * sorted by their raw bytes. `sortMints` below is the only correct way to
 * produce them, and every caller must use it — a pool derived from unsorted
 * mints is simply a different, non-existent address.
 */
export function derivePool(
  programId: PublicKey,
  ammConfig: PublicKey,
  token0Mint: PublicKey,
  token1Mint: PublicKey,
): PublicKey {
  return derive(programId, [POOL_SEED, ammConfig.toBytes(), token0Mint.toBytes(), token1Mint.toBytes()]);
}

export function deriveLpMint(programId: PublicKey, pool: PublicKey): PublicKey {
  return derive(programId, [POOL_LP_MINT_SEED, pool.toBytes()]);
}

export function deriveVault(programId: PublicKey, pool: PublicKey, mint: PublicKey): PublicKey {
  return derive(programId, [POOL_VAULT_SEED, pool.toBytes(), mint.toBytes()]);
}

export function deriveObservation(programId: PublicKey, pool: PublicKey): PublicKey {
  return derive(programId, [OBSERVATION_SEED, pool.toBytes()]);
}

/**
 * The program's mint ordering — a raw byte comparison, matching Rust's
 * `Pubkey` `Ord`. Returns which side the caller's mint landed on so a quote
 * can pick the right vault without re-deriving.
 */
export function sortMints(a: PublicKey, b: PublicKey): { token0: PublicKey; token1: PublicKey; flipped: boolean } {
  const ab = a.toBytes();
  const bb = b.toBytes();
  for (let i = 0; i < 32; i++) {
    const x = ab[i]!;
    const y = bb[i]!;
    if (x !== y) {
      return x < y
        ? { token0: a, token1: b, flipped: false }
        : { token0: b, token1: a, flipped: true };
    }
  }
  return { token0: a, token1: b, flipped: false };
}

/* ─────────────────────────── discriminators ─────────────────────────────── */

// Anchor: first 8 bytes of sha256("global:<snake_case_name>") for instructions
// and sha256("account:<StructName>") for accounts. Computed once and pinned by
// program.test.ts, which recomputes them — so a rename upstream fails here.
export const IX_INITIALIZE = Uint8Array.from([175, 175, 109, 31, 13, 152, 155, 237]);
export const IX_DEPOSIT = Uint8Array.from([242, 35, 198, 137, 82, 225, 242, 182]);
export const IX_WITHDRAW = Uint8Array.from([183, 18, 70, 156, 148, 109, 161, 34]);
export const IX_SWAP_BASE_INPUT = Uint8Array.from([143, 190, 90, 218, 196, 30, 51, 222]);
export const IX_SWAP_BASE_OUTPUT = Uint8Array.from([55, 217, 98, 86, 163, 74, 180, 173]);
/**
 * The fork's one added instruction, `create_lp_metadata` (lib.rs): gives a pool's share
 * token its Metaplex name record. No arguments: the words and the link are fixed in the
 * program, so the caller chooses nothing and only pays. Live from the build 1e55bcdc on;
 * the build that came back by the roll-back of 2026-10-24 does not have it.
 */
export const IX_CREATE_LP_METADATA = Uint8Array.from([148, 193, 160, 116, 87, 25, 123, 103]);
/** The name record's editor, compiled into the program (`admin::ID`): the Squads vault. */
export const LP_NAME_EDITOR = new PublicKey('GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd');
/** A share token's name record as the program writes it: Metaplex MetadataV1, 607 bytes. */
export const LP_NAME_RECORD_LEN = 607;
/** What Metaplex takes for creating a record, on top of its rent; it stays in the record for Metaplex to collect. */
export const METAPLEX_CREATE_FEE_LAMPORTS = 10_000_000n;

export const ACCOUNT_POOL_STATE = Uint8Array.from([247, 237, 227, 245, 215, 195, 222, 70]);
export const ACCOUNT_AMM_CONFIG = Uint8Array.from([218, 244, 33, 104, 203, 203, 43, 111]);

/* ──────────────────────────────── layouts ───────────────────────────────── */

/**
 * `AmmConfig` — `#[account]`, i.e. Borsh, 8-byte discriminator then fields in
 * declaration order with no padding. Offsets pinned against the program's own
 * `AmmConfig::LEN`.
 */
export const AMM_CONFIG_OFFSETS = {
  bump: 8,
  disableCreatePool: 9,
  index: 10,
  tradeFeeRate: 12,
  protocolFeeRate: 20,
  fundFeeRate: 28,
  createPoolFee: 36,
  protocolOwner: 44,
  fundOwner: 76,
  creatorFeeRate: 108,
  /**
   * The tier's keeper (config.rs `keeper`, after the swap guard's u64 at 116): the one payer the
   * tier charges no fee and lets past the guard, and the one mode 1 of the fair price rule leaves
   * free. The all-zero key, which every tier starts with, is nobody.
   */
  keeper: 124,
} as const;
export const AMM_CONFIG_LEN = 236;

/**
 * `PoolState` — `#[account(zero_copy(unsafe))] #[repr(C, packed)]`, so fields
 * are sequential with NO alignment padding. That `packed` is load-bearing: with
 * plain `repr(C)` every u64 after the five u8s would be padded to an 8-byte
 * boundary and half these offsets would be wrong.
 */
export const POOL_STATE_OFFSETS = {
  ammConfig: 8,
  poolCreator: 40,
  token0Vault: 72,
  token1Vault: 104,
  lpMint: 136,
  token0Mint: 168,
  token1Mint: 200,
  token0Program: 232,
  token1Program: 264,
  observationKey: 296,
  authBump: 328,
  status: 329,
  lpMintDecimals: 330,
  mint0Decimals: 331,
  mint1Decimals: 332,
  lpSupply: 333,
  protocolFeesToken0: 341,
  protocolFeesToken1: 349,
  fundFeesToken0: 357,
  fundFeesToken1: 365,
  openTime: 373,
  recentEpoch: 381,
  creatorFeeOn: 389,
  enableCreatorFee: 390,
  creatorFeesToken0: 397,
  creatorFeesToken1: 405,
} as const;
export const POOL_STATE_LEN = 637;

/**
 * The fair price rule's words (cp-swap states/fair_price.rs, 2026-12-16), in the two
 * `padding` arrays of u64s: the tier's words 0 to 3, the pool's words 2 to 18 (its words 0
 * and 1 are the price record). Every tier and pool on mainnet holds zeros there: rule off.
 */
export const AMM_CONFIG_PADDING_OFFSET = 156;
export const POOL_STATE_PADDING_OFFSET = 413;
export const FAIR_PRICE_WORDS = {
  tierMode: 0, tierBand: 1, tierFactor: 2, tierWindowSlots: 3,
  poolVenue: 2, poolReferencePool: 3, poolReferenceVault0: 7, poolReferenceVault1: 11,
  poolOutsideFee: 15, poolDepthCeiling: 16, poolWindowStart: 17, poolWindowFlow: 18,
} as const;

/**
 * Pool status bits — `PoolStatusBitIndex`. A set bit DISABLES the action, and
 * `swap_base_input` refuses outright when bit 2 is set, so a quote against a
 * swap-disabled pool is a quote the program will reject.
 */
export const POOL_STATUS_DISABLE_DEPOSIT = 1;
export const POOL_STATUS_DISABLE_WITHDRAW = 2;
export const POOL_STATUS_DISABLE_SWAP = 4;

/** Creator-fee collect mode — `creator_fee_on`. */
export const CREATOR_FEE_ON_BOTH = 0;
export const CREATOR_FEE_ON_TOKEN_0 = 1;
export const CREATOR_FEE_ON_TOKEN_1 = 2;

/* ──────────────────────────────── decoders ──────────────────────────────── */

function u8At(d: Uint8Array, o: number): number {
  return d[o]!;
}
function u16At(d: Uint8Array, o: number): number {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getUint16(o, true);
}
function u64At(d: Uint8Array, o: number): bigint {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
}
function pkAt(d: Uint8Array, o: number): string {
  return new PublicKey(d.subarray(o, o + 32)).toBase58();
}

function discriminatorMatches(d: Uint8Array, want: Uint8Array): boolean {
  if (d.length < 8) return false;
  for (let i = 0; i < 8; i++) if (d[i] !== want[i]) return false;
  return true;
}

export interface AmmConfigView {
  address: string;
  index: number;
  disableCreatePool: boolean;
  tradeFeeRate: bigint;
  protocolFeeRate: bigint;
  fundFeeRate: bigint;
  createPoolFee: bigint;
  creatorFeeRate: bigint;
  protocolOwner: string;
  fundOwner: string;
  /** The tier's fair price rule (padding words 0 to 3). Present only while its mode is on (not 0). */
  fairPrice?: TierRule;
  /**
   * The tier's keeper (AMM_CONFIG_OFFSETS.keeper), base58. Present only when the tier names one:
   * absent (or null on a view built elsewhere) for the all-zero key, which is nobody.
   */
  keeper?: string | null;
}

/** The pool's fair price reference and its window (padding words 2 to 18), when it names one. */
export interface PoolFairPrice {
  reference: PriceReference;
  /** The window's first slot and the token-1 flow counted in it. */
  windowStart: bigint;
  windowFlow: bigint;
}

function paddingWord(d: Uint8Array, padding: number, word: number): bigint {
  return u64At(d, padding + word * 8);
}

/** The tier's rule, or null while its mode is 0 (fair_price.rs `fair_price_mode`). */
function tierRuleAt(d: Uint8Array): TierRule | null {
  const w = FAIR_PRICE_WORDS;
  const at = (word: number) => paddingWord(d, AMM_CONFIG_PADDING_OFFSET, word);
  const mode = at(w.tierMode);
  if (mode === 0n) return null;
  return { mode, band: at(w.tierBand), factor: at(w.tierFactor), windowSlots: at(w.tierWindowSlots) };
}

/** The pool's reference, or null when its venue word is 0 (fair_price.rs `price_reference`). */
function poolFairPriceAt(d: Uint8Array): PoolFairPrice | null {
  const w = FAIR_PRICE_WORDS;
  const at = (word: number) => paddingWord(d, POOL_STATE_PADDING_OFFSET, word);
  const key = (word: number) => pkAt(d, POOL_STATE_PADDING_OFFSET + word * 8);
  const venue = at(w.poolVenue);
  if (venue === 0n) return null;
  return {
    reference: {
      venue,
      pool: key(w.poolReferencePool),
      vault0: key(w.poolReferenceVault0),
      vault1: key(w.poolReferenceVault1),
      outsideFeeRate: at(w.poolOutsideFee),
      depthCeiling: at(w.poolDepthCeiling),
    },
    windowStart: at(w.poolWindowStart),
    windowFlow: at(w.poolWindowFlow),
  };
}

/** Decode an AmmConfig, or null if the bytes are not one. Never throws. */
export function decodeAmmConfig(address: string, data: Uint8Array): AmmConfigView | null {
  try {
    if (data.length < AMM_CONFIG_LEN) return null;
    if (!discriminatorMatches(data, ACCOUNT_AMM_CONFIG)) return null;
    const o = AMM_CONFIG_OFFSETS;
    // Only a tier with the rule on carries the key, so every other tier decodes as before.
    const fairPrice = tierRuleAt(data);
    // Likewise only a tier naming a keeper (config.rs `is_keeper`: the all-zero key is nobody).
    const keeperBytes = data.subarray(o.keeper, o.keeper + 32);
    const keeper = keeperBytes.some((b) => b !== 0) ? pkAt(data, o.keeper) : null;
    return {
      address,
      index: u16At(data, o.index),
      disableCreatePool: u8At(data, o.disableCreatePool) !== 0,
      tradeFeeRate: u64At(data, o.tradeFeeRate),
      protocolFeeRate: u64At(data, o.protocolFeeRate),
      fundFeeRate: u64At(data, o.fundFeeRate),
      createPoolFee: u64At(data, o.createPoolFee),
      creatorFeeRate: u64At(data, o.creatorFeeRate),
      protocolOwner: pkAt(data, o.protocolOwner),
      fundOwner: pkAt(data, o.fundOwner),
      ...(fairPrice ? { fairPrice } : {}),
      ...(keeper ? { keeper } : {}),
    };
  } catch {
    return null;
  }
}

export interface PoolStateView {
  address: string;
  ammConfig: string;
  poolCreator: string;
  token0Vault: string;
  token1Vault: string;
  lpMint: string;
  token0Mint: string;
  token1Mint: string;
  token0Program: string;
  token1Program: string;
  observationKey: string;
  status: number;
  lpMintDecimals: number;
  mint0Decimals: number;
  mint1Decimals: number;
  lpSupply: bigint;
  protocolFeesToken0: bigint;
  protocolFeesToken1: bigint;
  fundFeesToken0: bigint;
  fundFeesToken1: bigint;
  creatorFeesToken0: bigint;
  creatorFeesToken1: bigint;
  openTime: bigint;
  creatorFeeOn: number;
  enableCreatorFee: boolean;
  /** The fair price rule's reference and window. Present only when the pool names a reference. */
  fairPrice?: PoolFairPrice;
}

/** Decode a PoolState, or null if the bytes are not one. Never throws. */
export function decodePoolState(address: string, data: Uint8Array): PoolStateView | null {
  try {
    if (data.length < POOL_STATE_LEN) return null;
    if (!discriminatorMatches(data, ACCOUNT_POOL_STATE)) return null;
    const o = POOL_STATE_OFFSETS;
    // Only a pool naming a reference carries the key, so every other pool decodes as before.
    const fairPrice = poolFairPriceAt(data);
    return {
      address,
      ammConfig: pkAt(data, o.ammConfig),
      poolCreator: pkAt(data, o.poolCreator),
      token0Vault: pkAt(data, o.token0Vault),
      token1Vault: pkAt(data, o.token1Vault),
      lpMint: pkAt(data, o.lpMint),
      token0Mint: pkAt(data, o.token0Mint),
      token1Mint: pkAt(data, o.token1Mint),
      token0Program: pkAt(data, o.token0Program),
      token1Program: pkAt(data, o.token1Program),
      observationKey: pkAt(data, o.observationKey),
      status: u8At(data, o.status),
      lpMintDecimals: u8At(data, o.lpMintDecimals),
      mint0Decimals: u8At(data, o.mint0Decimals),
      mint1Decimals: u8At(data, o.mint1Decimals),
      lpSupply: u64At(data, o.lpSupply),
      protocolFeesToken0: u64At(data, o.protocolFeesToken0),
      protocolFeesToken1: u64At(data, o.protocolFeesToken1),
      fundFeesToken0: u64At(data, o.fundFeesToken0),
      fundFeesToken1: u64At(data, o.fundFeesToken1),
      creatorFeesToken0: u64At(data, o.creatorFeesToken0),
      creatorFeesToken1: u64At(data, o.creatorFeesToken1),
      openTime: u64At(data, o.openTime),
      creatorFeeOn: u8At(data, o.creatorFeeOn),
      enableCreatorFee: u8At(data, o.enableCreatorFee) !== 0,
      ...(fairPrice ? { fairPrice } : {}),
    };
  } catch {
    return null;
  }
}

/** Whether the program would accept a swap against this pool right now. */
export function swapEnabled(pool: Pick<PoolStateView, 'status'>): boolean {
  return (pool.status & POOL_STATUS_DISABLE_SWAP) === 0;
}
export function depositEnabled(pool: Pick<PoolStateView, 'status'>): boolean {
  return (pool.status & POOL_STATUS_DISABLE_DEPOSIT) === 0;
}
export function withdrawEnabled(pool: Pick<PoolStateView, 'status'>): boolean {
  return (pool.status & POOL_STATUS_DISABLE_WITHDRAW) === 0;
}

/**
 * `pool_state.is_creator_fee_on_input(trade_direction)` — which side of the
 * trade the creator's cut is taken from. The two modes are NOT symmetric in
 * the fee maths (see math.ts `swapBaseInput`), so getting this backwards
 * misquotes every trade on a pool that charges a creator fee.
 *
 * mode 0 (both):        whatever the input token is → always true.
 * mode 1 (token_0 only): true when the trader is PAYING token_0.
 * mode 2 (token_1 only): true when the trader is PAYING token_1.
 *
 * Anything else is `InvalidFeeModel` in the program, so it is `null` here —
 * a pool this client cannot price is one it must refuse to price, not one it
 * guesses a default for.
 */
export function isCreatorFeeOnInput(creatorFeeOn: number, inputIsToken0: boolean): boolean | null {
  if (creatorFeeOn === CREATOR_FEE_ON_BOTH) return true;
  if (creatorFeeOn === CREATOR_FEE_ON_TOKEN_0) return inputIsToken0;
  if (creatorFeeOn === CREATOR_FEE_ON_TOKEN_1) return !inputIsToken0;
  return null;
}
