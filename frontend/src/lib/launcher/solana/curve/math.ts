// Bonding-curve math for `tegridy-launch` — a line-by-line port of the program's
// own `curve.rs`.
//
// WHY THIS FILE IS THE MOST DANGEROUS ONE IN THE CLIENT
//
// Any difference between what this quotes and what the program executes takes
// money from a user: they approve a transaction believing one number and the
// chain settles a different one. So this is not "close enough" arithmetic — it is
// a transcription, and it is proven to be one:
//
//   • `curveVectors.fixture.ts` holds 5,265 input/output rows produced by
//     COMPILING AND RUNNING the real `curve.rs` on the host (see that file's
//     header for the exact recipe). `math.test.ts` replays every row through the
//     functions below and asserts an exact match, error variants included.
//   • The literal assertions from `curve.rs`'s own `#[cfg(test)] mod tests` are
//     hand-ported into `math.test.ts` as well, so the two suites pin the same
//     numbers.
//
// ⚠ AND "proven" IS ONLY AS WIDE AS THE SAMPLE. The first fixture drew the two
// config-time functions from a window that could not reach `u128::MAX`, so their
// overflow branch was never compared — and the port was wrong there for exactly
// that reason. When a function gains a new intermediate, widen the generator
// before trusting the green.
//
// Hard rules, all inherited from curve.rs:
//   • `bigint` everywhere, never `number`. `virtual_token_reserves` is
//     1_073_000_000_000_000 in the program's own tests and products of that with
//     lamports leave float precision immediately.
//   • Rounding is asymmetric ON PURPOSE (curve.rs:19-29): tokens out on a buy
//     round DOWN, lamports out on a sell round DOWN, fees round UP. Every
//     decision favours the curve so an order cannot be sliced to grind value out.
//     Flipping one produces a quote the program will refuse or beat.
//   • Rust computes in `u128` intermediates but returns `u64`, and it FAILS
//     (`u64::try_from`) rather than wrapping. `bigint` has no such ceiling, so
//     every return is range-checked here explicitly. The fixture contains rows
//     that only that check gets right (`lamportsUntilTarget` overflows u64 for a
//     large target at a high fee).
//
// This module imports NOTHING — same doctrine as `dbc.ts`: the layer everything
// else trusts carries zero runtime weight.

/** Basis-points denominator. curve.rs:32. */
export const BPS_DENOMINATOR = 10_000n;

/**
 * What a buy pays the instant its coin is created: half of it. `OPENING_FEE_START_BPS`,
 * curve.rs. The fee falls from this to the coin's trade fee over the first minute.
 */
export const OPENING_FEE_START_BPS = 5_000n;

/** How long the opening fee lasts, in seconds of the chain's clock. curve.rs. */
export const OPENING_FEE_WINDOW_SECS = 60n;

/**
 * Most any fee rate the curve math accepts: the opening fee's start. `MAX_FEE_BPS`,
 * curve.rs. A launch's own trade fee has a lower ceiling, set at config time
 * (`MAX_TRADE_FEE_BPS` in config.ts).
 */
export const MAX_FEE_BPS = OPENING_FEE_START_BPS;

/** How far a launch may list from its final curve price, in bps (±5%). curve.rs:49. */
export const PRICE_CONTINUITY_BAND_BPS = 500n;

/**
 * Most of a launch's supply the protocol may hold back as its platform reserve
 * (10%). `MAX_PLATFORM_RESERVE_BPS` in curve.rs, the same cap the EVM launcher
 * uses (`MAX_RESERVE_BPS`).
 */
export const MAX_PLATFORM_RESERVE_BPS = 1_000n;

/** Largest value the program can hold in a `u64` field. */
export const U64_MAX = 2n ** 64n - 1n;

/** The range of a Rust `i64`: the chain clock and `BondingCurve::created_at`. */
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/**
 * Largest value a Rust `u128` INTERMEDIATE can hold.
 *
 * `bigint` has no ceiling and Rust's `u128` does, so every `checked_mul` on a u128
 * intermediate in curve.rs is a branch this file has to emulate explicitly — the
 * program returns `Overflow` there and unbounded arithmetic returns a confident
 * number instead. Most of curve.rs is safe by construction (a product of two `u64`s
 * is at most `(2^64−1)^2 < u128::MAX`), so this only matters where an intermediate
 * is itself wider than a `u64`: `graduationPriceRatioBps` and `continuityTarget`,
 * both of which form `Vs·(Vt+S)` where `Vt+S` can reach 2^65.
 *
 * This was a real bug, not a hypothetical: those two were the only functions whose
 * fixture rows were sampled from a window too narrow to reach the ceiling, and the
 * port was wrong in exactly the gap. See curveVectors.fixture.ts's header.
 */
export const U128_MAX = 2n ** 128n - 1n;

/**
 * The failures `curve.rs`'s pricing functions can return, by name. `CurveError`,
 * curve.rs:51-63.
 *
 * Two variants are left out on purpose. `ShareTooHigh` has no port here, and
 * `ReserveTooHigh` comes only from {@link curveSupply}, a config-time function with
 * its own result type. Keeping it out of this union keeps it out of every trade
 * quote, which can never return it.
 */
export type CurveErrorCode = 'Overflow' | 'InsufficientLiquidity' | 'ZeroAmount' | 'FeeTooHigh';

/**
 * The port of Rust's `Result<T, CurveError>`.
 *
 * Deliberately NOT exceptions: a quote failing is an ordinary, expected outcome
 * (a dust trade, a fully-funded curve, a size the curve cannot fill) and the UI
 * has to render each one differently. An exception invites `catch {}` and a
 * catch-all is how a real failure becomes a clean-looking zero.
 */
export type CurveResult<T> = { ok: true; value: T } | { ok: false; error: CurveErrorCode };

function err<T>(error: CurveErrorCode): CurveResult<T> {
  return { ok: false, error };
}
function ok<T>(value: T): CurveResult<T> {
  return { ok: true, value };
}

/** True when `v` is something the program could actually hold in a `u64`. */
export function isU64(v: bigint): boolean {
  return v >= 0n && v <= U64_MAX;
}

function isI64(v: bigint): boolean {
  return v >= I64_MIN && v <= I64_MAX;
}

/**
 * Reject an input the program could never have received.
 *
 * Rust's types make this unrepresentable; TypeScript's do not, and a UI derives
 * `maxLamportsIn` from a text field. A value outside `u64` is classified as
 * `Overflow` because that is what the equivalent conversion does on the Rust side
 * — never silently clamped, which would quote a trade the user did not ask for.
 */
function guardU64(...vs: readonly bigint[]): CurveErrorCode | null {
  for (const v of vs) if (!isU64(v)) return 'Overflow';
  return null;
}

/** `u64::try_from` — the program fails rather than wrapping. */
function toU64(v: bigint): CurveResult<bigint> {
  return isU64(v) ? ok(v) : err<bigint>('Overflow');
}

/**
 * `u128::checked_mul` — `Overflow` rather than an unbounded product.
 *
 * Written to be called at exactly the points curve.rs calls `checked_mul` on a
 * u128, in the same order, so the error a caller sees is the error the program
 * would have returned. Never "tidy" a call away because the inputs look small: the
 * whole class of bug is that the SAMPLED inputs looked small.
 */
function mulU128(a: bigint, b: bigint): CurveResult<bigint> {
  const p = a * b;
  return p > U128_MAX ? err<bigint>('Overflow') : ok(p);
}

/** `u128::checked_add`, for the same reason. */
function addU128(a: bigint, b: bigint): CurveResult<bigint> {
  const s = a + b;
  return s > U128_MAX ? err<bigint>('Overflow') : ok(s);
}

/** Ceiling division for non-negative bigints. */
function divCeil(num: bigint, den: bigint): bigint {
  return (num + den - 1n) / den;
}

/**
 * Fee, rounded UP so the protocol never loses a lamport to truncation. `fee_up`,
 * curve.rs:91-106.
 *
 * Up is the correct direction: rounding down would let a trader split one order
 * into many sub-fee-sized orders and pay nothing at all.
 */
export function feeUp(amount: bigint, feeBps: bigint): CurveResult<bigint> {
  const bad = guardU64(amount, feeBps);
  if (bad) return err(bad);
  if (feeBps > MAX_FEE_BPS) return err('FeeTooHigh');
  if (feeBps === 0n) return ok(0n);
  return toU64(divCeil(amount * feeBps, BPS_DENOMINATOR));
}

/**
 * A buy's fee rate at chain time `now` on a coin created at `createdAt`.
 * `opening_fee_bps`, curve.rs.
 *
 * 50% at the coin's creation, falling in a straight line to `baseFeeBps` at 60 s, and
 * `baseFeeBps` from then on. Each step rounds UP, toward the house, like `feeUp`. A
 * clock that reads before the creation counts as the creation itself. Rust takes the
 * difference in i128, so no pair of i64 readings overflows it. A reading outside i64
 * is one the program could never receive and is classified `Overflow`, as
 * {@link guardU64} does. Sells never use this: they pay the trade fee at every moment.
 */
export function openingFeeBps(baseFeeBps: bigint, createdAt: bigint, now: bigint): CurveResult<bigint> {
  if (!isU64(baseFeeBps) || !isI64(createdAt) || !isI64(now)) return err('Overflow');
  if (baseFeeBps > MAX_FEE_BPS) return err('FeeTooHigh');
  const elapsed = now - createdAt;
  if (elapsed >= OPENING_FEE_WINDOW_SECS) return ok(baseFeeBps);
  const left = OPENING_FEE_WINDOW_SECS - (elapsed < 0n ? 0n : elapsed);
  return ok(baseFeeBps + divCeil((OPENING_FEE_START_BPS - baseFeeBps) * left, OPENING_FEE_WINDOW_SECS));
}

/** `BuyQuote`, curve.rs:66-74. All lamport/token amounts are raw base units. */
export interface BuyQuote {
  /** Fee skimmed off the incoming lamports, before the curve sees them. */
  feeLamports: bigint;
  /** Lamports that actually move along the curve (`lamportsIn - fee`). */
  lamportsToCurve: bigint;
  /** Tokens the trader receives. */
  tokensOut: bigint;
}

/**
 * Quote a buy: lamports in, tokens out. `quote_buy`, curve.rs:112-161.
 *
 * `solReserves` / `tokenReserves` are the EFFECTIVE (virtual + real) reserves —
 * see {@link effectiveReserves}. Callers on a live curve should use
 * {@link quoteBuyOnCurve}, which additionally applies the graduation cap and the
 * real-reserve check that live in `buy` rather than here.
 */
export function quoteBuy(
  solReserves: bigint,
  tokenReserves: bigint,
  lamportsIn: bigint,
  feeBps: bigint,
): CurveResult<BuyQuote> {
  const bad = guardU64(solReserves, tokenReserves, lamportsIn, feeBps);
  if (bad) return err(bad);

  if (lamportsIn === 0n) return err('ZeroAmount');
  if (solReserves === 0n || tokenReserves === 0n) return err('InsufficientLiquidity');

  const fee = feeUp(lamportsIn, feeBps);
  if (!fee.ok) return err(fee.error);
  const lamportsToCurve = lamportsIn - fee.value;
  // A trade so small the fee eats all of it would mint zero tokens while still
  // charging — reject rather than silently take the fee for nothing.
  if (lamportsToCurve === 0n) return err('ZeroAmount');

  // out = (y * dx) / (x + dx) — algebraically y - k/(x+dx), written this way to
  // keep intermediates small. Truncating division rounds DOWN = favours the curve.
  const tokensOutWide = (tokenReserves * lamportsToCurve) / (solReserves + lamportsToCurve);
  const tokensOut = toU64(tokensOutWide);
  if (!tokensOut.ok) return err(tokensOut.error);

  if (tokensOut.value === 0n) return err('ZeroAmount');
  // Cannot hand out the entire reserve — that would leave k undefined.
  if (tokensOut.value >= tokenReserves) return err('InsufficientLiquidity');

  return ok({ feeLamports: fee.value, lamportsToCurve, tokensOut: tokensOut.value });
}

/** `SellQuote`, curve.rs:77-85. */
export interface SellQuote {
  /** Gross lamports the curve gives up, before fee. */
  grossLamports: bigint;
  /** Fee skimmed from the proceeds. */
  feeLamports: bigint;
  /** Lamports the trader actually receives (`gross - fee`). */
  lamportsOut: bigint;
}

/**
 * Quote a sell: tokens in, lamports out. `quote_sell`, curve.rs:231-282.
 *
 * The fee is charged AFTER the liquidity checks, unlike {@link quoteBuy}, so an
 * over-large sell on a curve with an illegal fee reports `InsufficientLiquidity`,
 * not `FeeTooHigh`. The fixture pins that order.
 */
export function quoteSell(
  solReserves: bigint,
  tokenReserves: bigint,
  tokensIn: bigint,
  feeBps: bigint,
): CurveResult<SellQuote> {
  const bad = guardU64(solReserves, tokenReserves, tokensIn, feeBps);
  if (bad) return err(bad);

  if (tokensIn === 0n) return err('ZeroAmount');
  if (solReserves === 0n || tokenReserves === 0n) return err('InsufficientLiquidity');

  // out = (x * dy) / (y + dy) — the mirror of the buy branch, rounds DOWN.
  const grossWide = (solReserves * tokensIn) / (tokenReserves + tokensIn);
  const gross = toU64(grossWide);
  if (!gross.ok) return err(gross.error);

  if (gross.value === 0n) return err('ZeroAmount');
  if (gross.value >= solReserves) return err('InsufficientLiquidity');

  const fee = feeUp(gross.value, feeBps);
  if (!fee.ok) return err(fee.error);
  const lamportsOut = gross.value - fee.value;
  // A sell the fee eats whole would pay nothing and still take the tokens. The
  // program refuses it, as quoteBuy refuses its mirror (curve.rs:273-275).
  if (lamportsOut === 0n) return err('ZeroAmount');

  return ok({ grossLamports: gross.value, feeLamports: fee.value, lamportsOut });
}

/**
 * The largest `lamportsIn` that moves real SOL reserves exactly to
 * `targetRealSol` and no further. `lamports_until_target`, curve.rs:216-240.
 *
 * `null` means the curve has ALREADY reached the target — Rust's `None`. In
 * `buy` that is the `AwaitingMigration` branch (lib.rs:476-479), which is NOT
 * the same thing as graduated and must never render as such.
 *
 * The returned value is grossed UP for the fee: it is what a buyer must SEND,
 * not what lands on the curve.
 *
 * ⚠ The fee ceiling here is `BPS_DENOMINATOR`, not `MAX_FEE_BPS` — curve.rs:230
 * only guards the division. A curve with `feeBps` in (5000, 10000) passes this
 * and then fails inside `quoteBuy`. Pinned by the fixture; do not "tidy" it.
 */
export function lamportsUntilTarget(
  realSolReserves: bigint,
  targetRealSol: bigint,
  feeBps: bigint,
): CurveResult<bigint | null> {
  const bad = guardU64(realSolReserves, targetRealSol, feeBps);
  if (bad) return err(bad);

  if (realSolReserves >= targetRealSol) return ok(null);
  const remainingToCurve = targetRealSol - realSolReserves;

  if (feeBps >= BPS_DENOMINATOR) return err('FeeTooHigh');
  // `remainingToCurve` is post-fee. Gross it back up so the caller charges the
  // fee on the full amount: gross = ceil(net * BPS / (BPS - fee_bps)).
  const gross = divCeil(remainingToCurve * BPS_DENOMINATOR, BPS_DENOMINATOR - feeBps);
  const capped = toU64(gross);
  return capped.ok ? ok(capped.value) : err(capped.error);
}

/**
 * The most real SOL a curve can EVER accumulate, given its opening parameters.
 * `max_reachable_real_sol` in curve.rs.
 *
 * A conservative estimate, NOT a bound: every buy rounds tokens out down, so a run
 * of small buys can carry real SOL past it by rounding dust (curve.rs's doc comment
 * has a worked case). Use it only on the strict side of `required < ceiling`, never
 * as a display cap or a solvency bound. A graduation target above it produces a
 * launch that can never graduate.
 */
export function maxReachableRealSol(
  virtualSol: bigint,
  virtualToken: bigint,
  tokenSupply: bigint,
): CurveResult<bigint> {
  const bad = guardU64(virtualSol, virtualToken, tokenSupply);
  if (bad) return err(bad);
  if (virtualSol === 0n || virtualToken === 0n || tokenSupply === 0n) return err('ZeroAmount');
  // Rounds DOWN: used as a ceiling to compare a target against, so understating
  // it keeps the check conservative.
  return toU64((virtualSol * tokenSupply) / virtualToken);
}

/** Integer square root by Newton's method. `isqrt_u128`, curve.rs:284-301. */
export function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  // Seed with n/2 + 1, NOT (n+1)/2 — see curve.rs:288-293 for why.
  let x = n / 2n + 1n;
  let y = (x + n / x) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/**
 * Ratio of the pool's opening price to the curve's final price, in bps.
 * `graduation_price_ratio_bps`, curve.rs:322-366.
 *
 * `10_000` means a launch lists at exactly the price its last curve buyer paid.
 * The curve prices on `virtual + real`, but the pool is seeded with REAL reserves
 * only, so those coincide for exactly one target and the token gaps the instant
 * it lists otherwise. This repo's original parameters listed at ~14% of the final
 * curve price — a ~7x drop with nothing stolen (curve.rs:307-318).
 */
export function graduationPriceRatioBps(
  virtualSol: bigint,
  virtualToken: bigint,
  tokenSupply: bigint,
  graduationTarget: bigint,
  migrationReserve: bigint,
): CurveResult<bigint> {
  const bad = guardU64(virtualSol, virtualToken, tokenSupply, graduationTarget, migrationReserve);
  if (bad) return err(bad);
  if (
    virtualSol === 0n ||
    virtualToken === 0n ||
    tokenSupply === 0n ||
    graduationTarget === 0n
  ) {
    return err('ZeroAmount');
  }

  // k is fixed by the opening book: k = Vs · (Vt + S).
  // `Vt + S` reaches 2^65, so `Vs · (Vt + S)` can pass `u128::MAX` and curve.rs
  // returns Overflow there (curve.rs:339-341). Emulated, not assumed away.
  const vtPlusS = addU128(virtualToken, tokenSupply);
  if (!vtPlusS.ok) return err(vtPlusS.error);
  const k = mulU128(virtualSol, vtPlusS.value);
  if (!k.ok) return err(k.error);
  // State at migration: the curve has taken in target AND reserve.
  const x = virtualSol + graduationTarget + migrationReserve;
  const y = k.value / x;
  // Unsold tokens — everything the pool receives. Rust uses `checked_sub` here,
  // so an underflow is InsufficientLiquidity, not a negative number.
  if (y < virtualToken) return err('InsufficientLiquidity');
  const remaining = y - virtualToken;
  if (remaining === 0n) return err('InsufficientLiquidity');

  // pool/curve = [T / remaining] / [x / y] = T·y / (remaining·x)
  // `y` is a u128, so both products are checked (curve.rs:359-364).
  const ty = mulU128(graduationTarget, y);
  if (!ty.ok) return err(ty.error);
  const num = mulU128(ty.value, BPS_DENOMINATOR);
  if (!num.ok) return err(num.error);
  const den = mulU128(remaining, x);
  if (!den.ok) return err(den.error);
  return toU64(num.value / den.value);
}

/**
 * The graduation target that lists a launch at exactly its final curve price.
 * `continuity_target`, curve.rs:376-404.
 *
 * `T = sqrt( Vs·(Vt+S)·(Vs+R) / Vt ) − Vs − R`. Advisory —
 * {@link graduationPriceRatioBps} is the authoritative check. Operators need this
 * because a ±5% price tolerance is only about ±0.7% in `T`.
 */
export function continuityTarget(
  virtualSol: bigint,
  virtualToken: bigint,
  tokenSupply: bigint,
  migrationReserve: bigint,
): CurveResult<bigint> {
  const bad = guardU64(virtualSol, virtualToken, tokenSupply, migrationReserve);
  if (bad) return err(bad);
  if (virtualSol === 0n || virtualToken === 0n || tokenSupply === 0n) return err('ZeroAmount');

  // Divide before the second multiply so large books do not overflow — and
  // because the truncation is part of the result the program produces. The FIRST
  // multiply is still checked: `Vs · (Vt + S)` precedes the division and can pass
  // `u128::MAX` on its own (curve.rs:391-394).
  const vtPlusS = addU128(virtualToken, tokenSupply);
  if (!vtPlusS.ok) return err(vtPlusS.error);
  const product = mulU128(virtualSol, vtPlusS.value);
  if (!product.ok) return err(product.error);
  const scaled = product.value / virtualToken;
  const inner = mulU128(scaled, virtualSol + migrationReserve);
  if (!inner.ok) return err(inner.error);
  const x = isqrt(inner.value);
  // Rust chains two `checked_sub`s; either underflowing is InsufficientLiquidity.
  if (x < virtualSol) return err('InsufficientLiquidity');
  const afterVs = x - virtualSol;
  if (afterVs < migrationReserve) return err('InsufficientLiquidity');
  return toU64(afterVs - migrationReserve);
}

/**
 * Split a launch's supply into the part the curve sells and the platform reserve.
 * `curve_supply`, curve.rs.
 *
 * The reserve rounds DOWN, exactly as the EVM launcher's carve does, so the curve
 * never gets fewer tokens than the exact share would leave it.
 *
 * Every config-time check must be run against `curveTokens`, not the whole supply:
 * the reserve is paid to the platform treasury when the launch is created, is never
 * sold on the curve and never goes into the pool, so to the pricing math it does not
 * exist.
 */
export function curveSupply(
  totalSupply: bigint,
  reserveBps: bigint,
):
  | { ok: true; value: { curveTokens: bigint; reserveTokens: bigint } }
  | { ok: false; error: 'Overflow' | 'ReserveTooHigh' } {
  if (!isU64(totalSupply) || !isU64(reserveBps)) return { ok: false, error: 'Overflow' };
  if (reserveBps > MAX_PLATFORM_RESERVE_BPS) return { ok: false, error: 'ReserveTooHigh' };
  const reserveTokens = (totalSupply * reserveBps) / BPS_DENOMINATOR;
  return { ok: true, value: { curveTokens: totalSupply - reserveTokens, reserveTokens } };
}

// ── the parts of `buy` / `sell` that live in lib.rs, not curve.rs ────────────

/**
 * The curve fields the quote engine needs. A subset of `BondingCurve`
 * (state.rs:123-166) so callers can quote from a decoded account or from
 * hypothetical numbers without inventing the rest.
 *
 * ⚠ `tradeFeeBps` MUST come from the CURVE, never from `GlobalConfig`. Every
 * launch snapshots its own terms at creation (lib.rs:430-432) precisely so
 * governance cannot rewrite a live launch's economics. Quoting from the global
 * disagrees with the program silently — no revert, the user just receives a
 * different number than the one they were shown.
 */
export interface CurveTerms {
  virtualSolReserves: bigint;
  virtualTokenReserves: bigint;
  realSolReserves: bigint;
  realTokenReserves: bigint;
  tradeFeeBps: bigint;
  graduationTargetLamports: bigint;
  migrationReserveLamports: bigint;
  /**
   * The chain clock's unix time when the coin was created (`BondingCurve::created_at`):
   * a buy's opening fee runs from it. `null` for terms with no opening fee to model,
   * and then a buy pays `tradeFeeBps`.
   */
  createdAt: bigint | null;
}

/** Effective (virtual + real) reserves — what the pricing function sees. state.rs:168-183. */
export function effectiveReserves(c: CurveTerms): CurveResult<{ sol: bigint; tokens: bigint }> {
  const sol = c.virtualSolReserves + c.realSolReserves;
  const tokens = c.virtualTokenReserves + c.realTokenReserves;
  if (!isU64(sol) || !isU64(tokens)) return err('Overflow');
  return ok({ sol, tokens });
}

/**
 * The ceiling buys are capped against: `graduation_target + migration_reserve`.
 *
 * NOT the target alone. Capping at the target made the migration reserve
 * unraisable and was caught by the CI rehearsal (lib.rs:459-469, state.rs:143-147).
 * This is also the correct denominator for a progress bar — using the target
 * alone shows 100% while buys still succeed.
 */
export function raiseCeiling(c: CurveTerms): CurveResult<bigint> {
  const v = c.graduationTargetLamports + c.migrationReserveLamports;
  return isU64(v) ? ok(v) : err('Overflow');
}

/**
 * The failures `buy`/`sell` can return that are NOT in `curve.rs`. Names match
 * `LaunchError` (errors.rs:5-48); {@link LAUNCH_ERROR_CODES} maps them to the
 * numbers Anchor emits.
 */
export type LaunchQuoteErrorCode =
  | CurveErrorCode
  | 'AlreadyComplete'
  | 'AwaitingMigration'
  | 'SlippageExceeded'
  | 'InsufficientRentExemptBalance'
  /**
   * The one name the program never returns: a buy on a coin with a creation time,
   * quoted without the chain's clock. Its fee is unknown, so there is no quote.
   */
  | 'ClockUnknown';

/**
 * The fee rate a buy pays on these terms at chain time `now`: the opening fee when
 * the terms carry a creation time, the trade fee when they do not. What `buy`
 * computes before anything else it prices.
 */
export function buyFeeBps(
  c: CurveTerms,
  now: bigint | null,
): { ok: true; value: bigint } | { ok: false; error: LaunchQuoteErrorCode } {
  if (c.createdAt === null) return ok(c.tradeFeeBps);
  if (now === null) return { ok: false, error: 'ClockUnknown' };
  return openingFeeBps(c.tradeFeeBps, c.createdAt, now);
}

/** A buy quote as the PROGRAM will execute it, cap included. */
export interface CurveBuyQuote extends BuyQuote {
  /**
   * What the wallet is ACTUALLY debited — `min(maxLamportsIn, lamportsUntilTarget)`.
   *
   * `max_lamports_in` is a CEILING, not a spend: a buy that would carry the curve
   * past `target + reserve` is capped there and the remainder is never taken
   * (lib.rs:466-480). There is no refund transfer — the money never leaves the
   * wallet. A UI that shows the user "you will spend `maxLamportsIn`" is wrong on
   * the last buy of every launch.
   */
  lamportsIn: bigint;
  /** True when the cap bit, i.e. `lamportsIn < maxLamportsIn`. Worth saying out loud. */
  capped: boolean;
  /** The fee rate this buy was priced at: the opening fee in a coin's first minute. */
  feeBps: bigint;
}

/**
 * Quote a buy against a live curve, in the exact order `buy` evaluates it
 * (lib.rs:452-495).
 *
 * `complete` and `paused` are NOT checked here — they are account state, not
 * math; see `phase.ts`. Everything else is: the graduation cap, the zero check,
 * the curve math, the slippage floor, and the real-reserve check.
 *
 * @param at.now the chain clock's unix time (the Clock sysvar), read with the curve.
 *   The fee only falls with time, so a buy landing after the read pays at most what
 *   this quotes. `null` when it could not be read: a coin with a creation time then
 *   has no quote (`ClockUnknown`).
 * @param at.minTokensOut the slippage floor sent as the instruction's second arg.
 *   Defaults to 0 so a display-only quote needs no tolerance — but a user surface
 *   must pass a real one (lib.rs:491).
 */
export function quoteBuyOnCurve(
  c: CurveTerms,
  maxLamportsIn: bigint,
  at: { now: bigint | null; minTokensOut?: bigint },
): { ok: true; value: CurveBuyQuote } | { ok: false; error: LaunchQuoteErrorCode } {
  const minTokensOut = at.minTokensOut ?? 0n;
  // `max_lamports_in` is a u64 arg. A value outside that range is not a small
  // trade, it is an unsendable one — classify it as Overflow rather than letting
  // `min()` pick it and report ZeroAmount.
  if (!isU64(maxLamportsIn) || !isU64(minTokensOut)) return { ok: false, error: 'Overflow' };

  // The opening fee comes first in `buy`, before the cap it sizes.
  const fee = buyFeeBps(c, at.now);
  if (!fee.ok) return fee;
  const feeBps = fee.value;

  const ceiling = raiseCeiling(c);
  if (!ceiling.ok) return ceiling;

  const limit = lamportsUntilTarget(c.realSolReserves, ceiling.value, feeBps);
  if (!limit.ok) return limit;
  // `None` — fully funded and waiting on migration. NOT graduated (lib.rs:476-479).
  if (limit.value === null) return { ok: false, error: 'AwaitingMigration' };

  const lamportsIn = maxLamportsIn < limit.value ? maxLamportsIn : limit.value;
  if (lamportsIn === 0n) return { ok: false, error: 'ZeroAmount' };

  const eff = effectiveReserves(c);
  if (!eff.ok) return eff;

  const q = quoteBuy(eff.value.sol, eff.value.tokens, lamportsIn, feeBps);
  if (!q.ok) return q;

  if (q.value.tokensOut < minTokensOut) return { ok: false, error: 'SlippageExceeded' };
  // Two distinct reserve checks against two different quantities: curve.rs:152
  // compares against EFFECTIVE tokens, lib.rs:492 against REAL ones. Keep both.
  if (q.value.tokensOut > c.realTokenReserves) {
    return { ok: false, error: 'InsufficientLiquidity' };
  }

  return { ok: true, value: { ...q.value, lamportsIn, capped: lamportsIn < maxLamportsIn, feeBps } };
}

/**
 * Quote a sell against a live curve, in the exact order `sell` evaluates it
 * (lib.rs:565-587).
 *
 * `sell` is deliberately NOT gated on `paused` (lib.rs:563-564) — a pause stops
 * new money entering and must never trap holders. Nor does it pay the opening fee:
 * a sell pays the coin's trade fee at every moment.
 *
 * @param curveAccountLamports the curve PDA's ACTUAL lamport balance and
 *   `rentExemptLamports` its rent floor. Supply both to include the program's
 *   rent check (lib.rs:605-614); omit them and that check is skipped, which is
 *   honest for a display-only quote but wrong for a "max sell" control. Note the
 *   check reads the ACCOUNT BALANCE, not `realSolReserves` — the PDA also holds
 *   rent and any donated lamports.
 */
export function quoteSellOnCurve(
  c: CurveTerms,
  tokensIn: bigint,
  minLamportsOut = 0n,
  rent?: { curveAccountLamports: bigint; rentExemptLamports: bigint },
): { ok: true; value: SellQuote } | { ok: false; error: LaunchQuoteErrorCode } {
  if (!isU64(tokensIn) || !isU64(minLamportsOut)) return { ok: false, error: 'Overflow' };
  if (tokensIn === 0n) return { ok: false, error: 'ZeroAmount' };

  const eff = effectiveReserves(c);
  if (!eff.ok) return eff;

  const q = quoteSell(eff.value.sol, eff.value.tokens, tokensIn, c.tradeFeeBps);
  if (!q.ok) return q;

  if (q.value.lamportsOut < minLamportsOut) return { ok: false, error: 'SlippageExceeded' };
  // The curve may only ever pay out REAL lamports; the virtual leg is pricing
  // fiction and is never redeemable (lib.rs:582-587).
  if (q.value.grossLamports > c.realSolReserves) {
    return { ok: false, error: 'InsufficientLiquidity' };
  }
  if (rent) {
    // lib.rs:605-614 does `balance.checked_sub(gross).ok_or(Overflow)? >= floor`, so a
    // balance BELOW gross is an Overflow, not a rent shortfall. bigint has no underflow,
    // so subtracting first sends the negative into the rent comparison and reports the
    // wrong error. Unreachable on-chain today (the InsufficientLiquidity check above
    // fires first for any curve whose account holds its own reserves), but the UI must
    // not invent a diagnosis the program would never give.
    if (rent.curveAccountLamports < q.value.grossLamports) {
      return { ok: false, error: 'Overflow' };
    }
    if (rent.curveAccountLamports - q.value.grossLamports < rent.rentExemptLamports) {
      return { ok: false, error: 'InsufficientRentExemptBalance' };
    }
  }

  return q;
}

// ── slippage ─────────────────────────────────────────────────────────────────

/**
 * The floor to send as `min_tokens_out` / `min_lamports_out`, from a quote and a
 * tolerance in bps.
 *
 * Rounded DOWN, so the floor is never above what the quote promised — rounding up
 * would produce an instruction that reverts with `SlippageExceeded` (6007) against
 * the very quote it was derived from.
 *
 * A user surface must never send 0 here. A quote is computed from an account
 * snapshot and is stale on arrival; 0 accepts any fill at all, which is the whole
 * sandwich.
 *
 * `null` — not a `CurveResult` — on an amount outside `u64` or a tolerance of 100%
 * or more. This is NOT one of curve.rs's functions and has no `CurveError` to
 * borrow; `CurveErrorCode` is pinned to the Rust enum and must not grow a variant
 * the program cannot return. "Accept anything" is not a tolerance, so it has no
 * answer rather than a permissive one.
 */
export function applySlippage(amount: bigint, toleranceBps: bigint): bigint | null {
  if (!isU64(amount)) return null;
  if (toleranceBps < 0n || toleranceBps >= BPS_DENOMINATOR) return null;
  return (amount * (BPS_DENOMINATOR - toleranceBps)) / BPS_DENOMINATOR;
}
