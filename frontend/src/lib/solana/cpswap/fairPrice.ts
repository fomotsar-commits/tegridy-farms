import { PublicKey } from '@solana/web3.js';
import { FEE_RATE_DENOMINATOR } from './math';

/**
 * The pool program's fair price rule (cp-swap states/fair_price.rs, 2026-12-16), ported from
 * the Jupiter SDK's mirror of it (solana/tegridy-amm/jupiter-sdk/src/fair_price.rs), which
 * fair-price-sim proves equal to the program to the unit. fairPriceVectors.test.ts holds this
 * file to the SDK's own answers (tests/fixtures/fair_price_vectors.json).
 *
 * A tier may switch the rule on (its padding words 0 to 3) and a pool may name an outside
 * pool as its price reference (its padding words 2 to 18). Where both hold, a swap (in mode 1
 * one by anyone but the tier's keeper, in mode 2 every one; this site's user is never the
 * keeper, the price robot may be: `signerOf`):
 *
 * 1. pays out at most `amount_in × reserve_out / reserve_in × (1 + band)`, at the
 *    reference's reserves of the two coins, rounded down; the rest stays in the pool;
 * 2. counts its token-1 flow (what a buy of token 1 takes out, what a sale puts in) into
 *    the pool's window, and is refused (6023 FairPriceLimit) when the window's flow would
 *    pass `factor × outside fee × min(reference token-1 reserve, depth ceiling)`. Windows
 *    are `window_slots` long and start at a slot divisible by it.
 *
 * The swap then hands the reference's pool, its vault of our token 0 and of token 1 after its
 * own 13 accounts, read only. Every amount is a BigInt with the program's u64/u128 bounds.
 */

export const FAIR_PRICE_OFF = 0n;
export const FAIR_PRICE_ON_KEEPER_FREE = 1n;
export const FAIR_PRICE_ON_FOR_ALL = 2n;

/** The outside venues a reference can be on, as the program numbers them. */
export const VENUE_PUMPSWAP = 1n;
export const VENUE_RAYDIUM_AMM_V4 = 2n;
// 3 is no venue: Raydium CPMM was one in the program's first draft, taken out (owner ruling
// 2026-10-13, solana/guards/key-guard.mjs); a pool naming it is refused (6022), as here.

/** Each venue's program owns its reference pools. Read only, never paid. */
export const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const RAYDIUM_AMM_V4_PROGRAM = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

/** PumpSwap's `Pool` account: sha256("account:Pool")[..8]. */
export const PUMPSWAP_POOL_DISCRIMINATOR = Uint8Array.from([241, 154, 109, 4, 17, 177, 109, 188]);
/** Raydium AMM v4's `AmmInfo` account length. */
export const RAYDIUM_AMM_V4_LEN = 752;

const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const FEE_SQUARED = FEE_RATE_DENOMINATOR * FEE_RATE_DENOMINATOR;

/** A pool's price reference (its padding words 2 to 16). Keys are base58. */
export interface PriceReference {
  venue: bigint;
  pool: string;
  vault0: string;
  vault1: string;
  /** The outside pool's fee, millionths. */
  outsideFeeRate: bigint;
  /** The most reference depth (token 1's base units) the limit counts. */
  depthCeiling: bigint;
}

/** A tier's rule settings (its padding words 0 to 3). */
export interface TierRule {
  mode: bigint;
  /** Millionths better than the reference's price a swap may get. */
  band: bigint;
  /** The limit's factor, millionths. */
  factor: bigint;
  windowSlots: bigint;
}

/** Why the program refuses a swap under the rule: 6021, 6022, 6023 on this build. */
export type RuleRefusal = 'reference-missing' | 'reference-unreadable' | 'limit';

/* ───────────────────────────────── maths ───────────────────────────────── */

/**
 * The most a swap may pay out for `amountIn` (fair_price.rs `fair_max_out`):
 * floor(amountIn × reserveOut × (1 + band) / reserveIn), u64::MAX when it does not fit.
 */
export function fairMaxOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, band: bigint): bigint {
  // The reader refuses an empty side, so a reserve of 0 never reaches here (the program would divide by it).
  if (reserveIn <= 0n) throw new RangeError('fairMaxOut: no reference reserve of the input coin');
  const q = (amountIn * reserveOut * (FEE_RATE_DENOMINATOR + band)) / (reserveIn * FEE_RATE_DENOMINATOR);
  return q > U64_MAX ? U64_MAX : q;
}

/**
 * The least a swap paying out `amountOut` must take in (fair_price.rs `fair_min_in`):
 * ceil(amountOut × reserveIn / (reserveOut × (1 + band))), null when it does not fit a u64.
 */
export function fairMinIn(amountOut: bigint, reserveIn: bigint, reserveOut: bigint, band: bigint): bigint | null {
  if (reserveOut <= 0n) throw new RangeError('fairMinIn: no reference reserve of the output coin');
  const n = amountOut * reserveIn * FEE_RATE_DENOMINATOR;
  const d = reserveOut * (FEE_RATE_DENOMINATOR + band);
  const q = (n + d - 1n) / d;
  return q > U64_MAX ? null : q;
}

const sat128 = (v: bigint) => (v > U128_MAX ? U128_MAX : v);

/** Whether a window's `flow` of token 1 is within its limit (fair_price.rs `within_limit`), u128 saturating as there. */
export function withinLimit(flow: bigint, referenceReserve1: bigint, depthCeiling: bigint, outsideFeeRate: bigint, factor: bigint): boolean {
  const depth = referenceReserve1 < depthCeiling ? referenceReserve1 : depthCeiling;
  const allowed = sat128(sat128(depth * outsideFeeRate) * factor);
  return sat128(flow * FEE_SQUARED) <= allowed;
}

/**
 * The flow a window allows (fair_price.rs `window_limit`): factor × outside fee ×
 * min(reserve, ceiling) over 10^12, rounded down, cast to u64 as there.
 */
export function windowLimit(referenceReserve1: bigint, depthCeiling: bigint, outsideFeeRate: bigint, factor: bigint): bigint {
  const depth = referenceReserve1 < depthCeiling ? referenceReserve1 : depthCeiling;
  return BigInt.asUintN(64, (depth * outsideFeeRate * factor) / FEE_SQUARED);
}

/**
 * The window after a swap moving `flow` of token 1 at `slot` (fair_price.rs `next_window`):
 * its first slot and the flow counted in it. A slot past the counted window (or before it)
 * opens the window the slot is in, at a slot divisible by `windowSlots`.
 */
export function nextWindow(start: bigint, used: bigint, slot: bigint, windowSlots: bigint, flow: bigint): { start: bigint; used: bigint } {
  const end = start + windowSlots > U64_MAX ? U64_MAX : start + windowSlots;
  if (slot >= end || slot < start) {
    return { start: windowSlots === 0n ? slot : slot - (slot % windowSlots), used: flow };
  }
  return { start, used: used + flow };
}

/* ──────────────────────────────── readers ──────────────────────────────── */

/** An account as the reader takes it: its owner program (base58) and its bytes. Null: no account. */
export interface ReferenceAccount {
  owner: string;
  data: Uint8Array;
}

function u64At(d: Uint8Array, at: number): bigint {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(at, true);
}

function i128At(d: Uint8Array, at: number): bigint {
  return BigInt.asIntN(128, (u64At(d, at + 8) << 64n) | u64At(d, at));
}

function keyAt(d: Uint8Array, at: number): string {
  return new PublicKey(d.subarray(at, at + 32)).toBase58();
}

function startsWith(d: Uint8Array, prefix: Uint8Array): boolean {
  if (d.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (d[i] !== prefix[i]) return false;
  return true;
}

/** fair_price.rs `token_amount`: a token account of either token program holding `mint`. */
function tokenAmount(a: ReferenceAccount | null, mint: string): bigint | null {
  if (!a || (a.owner !== TOKEN_PROGRAM && a.owner !== TOKEN_2022_PROGRAM)) return null;
  if (a.data.length < 165 || keyAt(a.data, 0) !== mint) return null;
  return u64At(a.data, 64);
}

/**
 * The reference's reserves of our token 0 and token 1 (fair_price.rs `read_reference_reserves`),
 * from its pool and its vaults of our two coins; null where the program refuses with 6022
 * (not its venue's pool, not naming those vaults, a vault not holding our coin, a side empty).
 * - PumpSwap: the base vault; the quote vault plus the pool's signed quote adjustment (i128 at 245).
 * - Raydium AMM v4: each vault less the profit the pool still owes on it (need_take_pnl, 192 and 200).
 */
export function referenceReserves(
  reference: PriceReference,
  pool: ReferenceAccount | null,
  vault0: ReferenceAccount | null,
  vault1: ReferenceAccount | null,
  token0Mint: string,
  token1Mint: string,
): { reserve0: bigint; reserve1: bigint } | null {
  const amount0 = tokenAmount(vault0, token0Mint);
  const amount1 = tokenAmount(vault1, token1Mint);
  if (amount0 === null || amount1 === null || !pool) return null;
  const d = pool.data;
  // Whether the venue pool's own (first, second) vaults are our (vault0, vault1), the other way round, or not ours.
  const order = (first: string, second: string): boolean | null =>
    first === reference.vault0 && second === reference.vault1 ? true : first === reference.vault1 && second === reference.vault0 ? false : null;
  const less = (amount: bigint, owed: bigint) => (amount >= owed ? amount - owed : null);
  let reserve0: bigint | null;
  let reserve1: bigint | null;
  if (reference.venue === VENUE_PUMPSWAP) {
    if (pool.owner !== PUMPSWAP_PROGRAM || d.length < 211 || !startsWith(d, PUMPSWAP_POOL_DISCRIMINATOR)) return null;
    // Pool: base vault 139, quote vault 171; the quote adjustment, an i128 at 245 on newer pools.
    const adjustment = d.length >= 261 ? i128At(d, 245) : 0n;
    const quote = (amount: bigint) => {
      const q = amount + adjustment;
      return q < 0n || q > U64_MAX ? null : q;
    };
    const o = order(keyAt(d, 139), keyAt(d, 171));
    if (o === null) return null;
    [reserve0, reserve1] = o ? [amount0, quote(amount1)] : [quote(amount0), amount1];
  } else if (reference.venue === VENUE_RAYDIUM_AMM_V4) {
    if (pool.owner !== RAYDIUM_AMM_V4_PROGRAM || d.length !== RAYDIUM_AMM_V4_LEN) return null;
    // AmmInfo: need_take_pnl coin 192, pc 200; coin vault 336, pc vault 368.
    const [pnlCoin, pnlPc] = [u64At(d, 192), u64At(d, 200)];
    const o = order(keyAt(d, 336), keyAt(d, 368));
    if (o === null) return null;
    const [owed0, owed1] = o ? [pnlCoin, pnlPc] : [pnlPc, pnlCoin];
    [reserve0, reserve1] = [less(amount0, owed0), less(amount1, owed1)];
  } else {
    return null;
  }
  if (reserve0 === null || reserve1 === null || reserve0 === 0n || reserve1 === 0n) return null;
  return { reserve0, reserve1 };
}

/* ─────────────────────────────── the rule ──────────────────────────────── */

/** The rule as it stands for a quote: the tier's settings, the pool's reference and window, the reference's reserves as read. */
export interface FairPrice {
  tier: TierRule;
  reference: PriceReference;
  windowStart: bigint;
  windowFlow: bigint;
  reserve0: bigint;
  reserve1: bigint;
}

/**
 * Both rules on an ExactIn swap the curve pays `outputAmount` for (the SDK's `apply_exact_in`):
 * what the swap pays out, or the limit's refusal. `amountIn` is what the pool counts in
 * (after the input coin's own transfer fee). `slot` is the cluster's.
 */
export function applyExactIn(
  rule: FairPrice,
  inputIsToken0: boolean,
  amountIn: bigint,
  outputAmount: bigint,
  slot: bigint,
): { kind: 'ok'; out: bigint } | { kind: 'limit' } {
  const [reserveIn, reserveOut] = inputIsToken0 ? [rule.reserve0, rule.reserve1] : [rule.reserve1, rule.reserve0];
  const most = fairMaxOut(amountIn, reserveIn, reserveOut, rule.tier.band);
  const out = outputAmount < most ? outputAmount : most;
  // Token 1's flow: what a buy of token 1 takes out, what a sale of it puts in.
  const flow = inputIsToken0 ? out : amountIn;
  const { used } = nextWindow(rule.windowStart, rule.windowFlow, slot, rule.tier.windowSlots, flow);
  if (!withinLimit(used, rule.reserve1, rule.reference.depthCeiling, rule.reference.outsideFeeRate, rule.tier.factor)) return { kind: 'limit' };
  return { kind: 'ok', out };
}

/** The token-1 flow the pool's window can still take at `slot` (the SDK's `room`). */
export function roomAt(rule: FairPrice, slot: bigint): bigint {
  const { used } = nextWindow(rule.windowStart, rule.windowFlow, slot, rule.tier.windowSlots, 0n);
  const limit = windowLimit(rule.reserve1, rule.reference.depthCeiling, rule.reference.outsideFeeRate, rule.tier.factor);
  const counted = used > U64_MAX ? U64_MAX : used;
  return limit > counted ? limit - counted : 0n;
}

/* ─────────────────────── the rule as the site meets it ─────────────────────── */

/**
 * The pool's reference as a reader found it with the pool: its reserves (`ok`), refused as
 * the program would refuse it (6022, `unreadable`), or not answered by the network (`unread`).
 * `slot` is the cluster's, from the Clock read alongside; null when that went unread.
 */
export type ReferenceRead =
  | { kind: 'ok'; reserve0: bigint; reserve1: bigint; slot: bigint | null }
  | { kind: 'unreadable'; slot: bigint | null }
  | { kind: 'unread'; detail: string };

/** The reference's three accounts as read, into a `ReferenceRead` for a pool naming `reference`. */
export function referenceReadOf(
  pool: { token0Mint: string; token1Mint: string },
  reference: PriceReference,
  accounts: { pool: ReferenceAccount | null; vault0: ReferenceAccount | null; vault1: ReferenceAccount | null },
  slot: bigint | null,
): ReferenceRead {
  const r = referenceReserves(reference, accounts.pool, accounts.vault0, accounts.vault1, pool.token0Mint, pool.token1Mint);
  return r ? { kind: 'ok', ...r, slot } : { kind: 'unreadable', slot };
}

/** The slot from the Clock sysvar's bytes (slot u64 at 0), or null when they are not the clock's. */
export function clockSlotOf(a: ReferenceAccount | null): bigint | null {
  if (!a || a.owner !== 'Sysvar1111111111111111111111111111111111111' || a.data.length < 40) return null;
  return u64At(a.data, 0);
}

/**
 * Whether the rule applies to a swap on this pool (fair_price.rs `fair_price_for`): the tier's
 * mode on, the pool naming a reference, and the signer not a keeper the tier leaves free.
 * The site's own user is never the tier's keeper; the price robot may be (`signerOf`).
 */
export function ruleApplies(
  tier: TierRule | undefined,
  pool: { fairPrice?: { reference: PriceReference } },
  signer: 'user' | 'keeper' = 'user',
): boolean {
  if (!tier || tier.mode === FAIR_PRICE_OFF || !pool.fairPrice) return false;
  return !(tier.mode === FAIR_PRICE_ON_KEEPER_FREE && signer === 'keeper');
}

/**
 * Who signs a swap, as the rule sees it (config.rs `is_keeper`): the tier's keeper when the tier
 * names one (`AmmConfigView.keeper`; the all-zero key is nobody) and `payer` (base58) is that key,
 * anyone else otherwise. Left without a payer, the signer is anyone: the site's user.
 */
export function signerOf(tier: { keeper?: string | null }, payer?: string | null): 'user' | 'keeper' {
  return tier.keeper && payer && tier.keeper === payer ? 'keeper' : 'user';
}

/**
 * The three accounts a swap hands after its own 13 when the rule applies to its signer, read
 * only: the reference's pool, then its vaults of token 0 and token 1. In mode 1 the tier's
 * keeper hands none (the program never reads them); in mode 2 it hands them as anyone does.
 */
export function fairPriceAccounts(
  tier: TierRule | undefined,
  pool: { fairPrice?: { reference: PriceReference } },
  signer: 'user' | 'keeper' = 'user',
): { pool: PublicKey; vault0: PublicKey; vault1: PublicKey } | undefined {
  if (!ruleApplies(tier, pool, signer) || !pool.fairPrice) return undefined;
  const r = pool.fairPrice.reference;
  return { pool: new PublicKey(r.pool), vault0: new PublicKey(r.vault0), vault1: new PublicKey(r.vault1) };
}

/** What the site says when the rule refuses or cannot price a swap. The first line is the program's own message (6023). */
export const FAIR_PRICE_COPY = {
  limit: "This pool's swap limit for this moment is used up: trade less, or a moment later.",
  room: (amount: string) => `Up to ${amount} more can trade through it in this moment.`,
  noRoom: 'It has no room left in this moment.',
  unread: 'This pool prices its swaps against an outside pool that could not be read just now. Try again in a moment.',
  unreadable: "This pool's price reference cannot be read, so the pool program refuses its swaps for now.",
} as const;

/** The limit's sentence, and the room left when the caller can name it in token 1's units. */
export function fairPriceLimitText(room: bigint, roomText: string | null): string {
  if (room <= 0n) return `${FAIR_PRICE_COPY.limit} ${FAIR_PRICE_COPY.noRoom}`;
  return roomText ? `${FAIR_PRICE_COPY.limit} ${FAIR_PRICE_COPY.room(roomText)}` : FAIR_PRICE_COPY.limit;
}
