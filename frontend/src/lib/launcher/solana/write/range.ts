// Range positions in the venue's own range program (solana/tegridy-clmm): opening one with
// its Token-2022 NFT (in a pool, or in a new pool opened in the same transaction), taking
// some or all of its liquidity out (none collects its fees), and closing it. Each builder makes ONE fresh read of everything it touches, pins the pool and
// position from that read (`rangePins`), builds with the site's own builders
// (solana/clmm/ix.ts), and goes through `buildAndSimulate`: decoded back and checked
// against the shapes this site builds (intent.ts rebuilds every range instruction from the
// pins and refuses any difference), test-run twice, and held to balance bounds.
// Nothing here signs or sends.

import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import { formatTokenAmount } from '../curve/format';
import { isWithdrawOnly, outsideSideOf, quoteCoin, readPair, withdrawOnlyRefusal, type QuoteCoin } from '../../../solana/lp/quotes';
import { pairingCoinOf, samePairingCoin } from '../../../solana/lp/outsideCoin';
import { EXACT_EXTENSIONS, EXTENSION, classifyToken, decodeMintAccount, extensionPlain, freezeWarning } from '../../../solana/lp/tokenSafety';
import { metadataPda } from './metaplex';
import type { RawAccount } from '../../../solana/lp/accounts';
import type { OutsidePrice } from '../../../solana/lp/outsidePrice';
import { CLOCK_SYSVAR, chainTimeOf, tokenVault } from '../../../solana/lp/poolFinder';
import { tokenAccountSize } from '../../../solana/lp/tokenAccountSize';
import { marketGap, rangePriceCheck, type RangePriceCheck } from '../../../solana/clmm/priceCheck';
import {
  CREATE_POOL_FEE_LAMPORTS,
  CREATE_POOL_FEE_RECEIVER,
  closePositionIx,
  createPoolIx,
  decreaseLiquidityV2Ix,
  openPositionWithToken22NftIx,
  positionNftAccount,
} from '../../../solana/clmm/ix';
import {
  MAX_SQRT_PRICE_X64,
  MIN_SQRT_PRICE_X64,
  calculateLatestTokenFees,
  getDeltaAmountsSigned,
  getFeeGrowthInside,
  getTickAtSqrtPrice,
  usableTickBounds,
  ClmmMathError,
} from '../../../solana/clmm/math';
import {
  BITMAP_EXTENSION_LEN,
  FEE_ON_FROM_INPUT,
  OBSERVATION_STATE_LEN,
  POOL_STATE_LEN,
  POOL_STATUS_BIT,
  decodeAmmConfig,
  decodePersonalPosition,
  decodePoolState,
  decodeTickArray,
  deriveAmmConfig,
  deriveBitmapExtension,
  deriveObservation,
  derivePersonalPosition,
  derivePool,
  deriveTickArray,
  deriveVault,
  poolAllows,
  sortMints,
  type AmmConfigView,
  type PersonalPositionView,
  type PoolStateView,
} from '../../../solana/clmm/program';
import { getArrayStartIndex } from '../../../solana/clmm/bitmap';
import {
  depositFrom,
  holdsNow,
  lessTolerance,
  pairOf,
  planFromCeiling,
  priceAtSqrt,
  priceNumber,
  rangePrices,
  sqrtAtPrice,
  withTolerance,
  type DepositPlan,
  type Pair,
  type Price,
  type TickRange,
} from '../../../solana/clmm/rangeMath';
import { formatSolPrice } from '../../../solana/lp/format';
import { poolFeeCeiling } from '../../../solana/clmm/feeText';
import { positionRewardsAt, type RewardOwed } from '../../../solana/clmm/rewards';
import { MAX_OWN_PRIORITY_LAMPORTS } from './budget';
import { LP_COPY, accountCheck, coinAccount, rentOf, toRaw, type AccountWant } from './liquidity';
import { bodySteps, buildAndSimulate, notRead, notSent } from './prepare';
import type {
  CurveWriteConfig,
  Expectation,
  IntentStep,
  Prepared,
  RangeIntent,
  RangeLine,
  RangePins,
  RangePoolLine,
  RangePositionPins,
  RangeRewardPaid,
  TxSummary,
  WatchList,
  WriteRpc,
  TxVersion,
} from './types';
import { closeWsolIxs, openWsolIx, syncCredit, wrapIxs, wsolPlanFrom, type WsolPlan } from './wsol';

export const RANGE_COPY = {
  notDeployed: 'The range-pool program is not on this network yet, so nothing was built.',
  readFailed: 'We could not read the range pool just now, so nothing was built. Try again in a moment.',
  notAPool: 'This address is not a range pool of this venue.',
  notOurPair: LP_COPY.notAPairingCoin,
  poolChanged: (what: string) => `This range pool no longer matches what the page read (${what}). Read it again.`,
  tokenNot: (why: string) => `This site does not build for this token in a range pool: ${why}.`,
  addingPaused: 'Opening positions in this pool is switched off by the team’s vault right now.',
  withdrawalsOff:
    'Withdrawals are switched off on this pool by the team’s vault, so money put in now could not be taken out until the vault switches them back on. Nothing was built.',
  vaultFrozen: 'A coin’s issuer has frozen this pool’s own account for that coin, so nothing can move in or out of the pool, for anyone. Nothing was built.',
  cannotSize: (why: string) => `This site could not work out the deposit for an account that holds one of this pool’s coins (${why}), so nothing was built.`,
  priceOff: (pct: string, side: 'above' | 'below', loss: string | null) =>
    `This pool’s price is ${pct} ${side} the market price (Jupiter’s). Anyone can open a range pool at any price. ` +
    (loss === null
      ? 'What a move back to the market price would cost you at these amounts could not be worked out.'
      : `At these amounts, a move back to the market price would take up to about ${loss} of what you put in. That is an estimate.`),
  noMarket: 'Jupiter has no route for this pair, so this pool’s price could not be checked against a market price. Anyone can open a range pool at any price.',
  priceUnread: (why: string) =>
    `The market price could not be read just now (${why}), so this pool’s price was not checked against it. Anyone can open a range pool at any price.`,
  removingPaused: 'Taking liquidity out of this pool is switched off by the team’s vault right now.',
  collectingPaused: 'Collecting fees from this pool is switched off by the team’s vault right now.',
  rewardsPaused: 'Collecting rewards from this pool is switched off by the team’s vault right now.',
  earnedWaitsOnRemoval:
    'Taking liquidity out of this pool is switched off by the team’s vault right now. What this position earned since its last change stays owed to it until that is switched back on.',
  paysRecordOnly:
    'Taking liquidity out of this pool is switched off by the team’s vault right now, so this pays only what the position’s record held at its last change. What it earned since stays owed to it.',
  closeRewardShort:
    'The pool holds less of a reward than this position is owed, and the program closes a position only once every reward owed is paid. Take out 100% and keep it open instead: that pays what the pool holds of that reward, and the rest stays owed to it.',
  badRange: 'That range is not one a position may use in this pool.',
  buysNothing: 'That amount buys nothing in this range: a range above the price takes the token only, and one below it takes the pairing coin only.',
  noTokenAccount: (address: string) => LP_COPY.noTokenAccount(address),
  noCoinAccount: (symbol: string, address: string) => LP_COPY.noCoinAccount(symbol, address),
  short: (need: string, have: string) => LP_COPY.overBalance(need, have),
  notAPosition: 'This address is not a range position of this venue.',
  notYourNft: 'This site takes a position out only when its NFT is in your wallet’s own account for it, and this one’s is not, so nothing was built.',
  nothingToTake: 'There is nothing in this position to take out, and no fees or rewards to collect.',
  badPercent: 'Choose how much to take out: from 0% (fees only) to 100%.',
  badTolerance: 'The price tolerance must be from 0% to 50%.',
  poolTaken: (at: string | null) =>
    `Someone has opened this pool already${at ? `, at ${at}` : ''}, so nothing was built. Read the pools again to put coins into it instead.`,
  poolAccountsTaken: 'Something already sits at one of this pool’s own addresses, so opening it would fail. Nothing was built.',
  noTier: 'The range fee tier is not on this network yet, so no pool can be opened. Nothing was built.',
  startOutside: 'That opening price is outside what a range pool can hold.',
  createNoMarket: 'This token has no market price, so a pool for it would be its launch. The venue does not open launches this way. Nothing was built.',
  createPriceUnread: (why: string) =>
    `The market price could not be read just now (${why}), so your opening price could not be checked against it. Nothing was built. Try again in a moment.`,
  feeNotCharged:
    'the test run does not show the team’s vault receiving exactly the 0.5 SOL opening fee, so the range program on this network may not charge it yet',
  createPriceOff: (pct: string, side: 'above' | 'below') =>
    `Your opening price is ${pct} ${side} the market price (Jupiter’s). The first trader could buy from your deposit at it, so nothing was built. Use the market price.`,
} as const;

/** The largest a position's Token-2022 NFT mint gets: its name, symbol and link included (469 bytes for ours). */
const NFT_MINT_SIZE_BOUND = 512;
const PERSONAL_POSITION_SIZE = 281;
const NFT_ACCOUNT_SIZE = 170;
const TICK_ARRAY_SIZE_BYTES = 10_240;
const MAX_TOLERANCE_BPS = 5_000;
const BPF_LOADERS = new Set(['BPFLoaderUpgradeab1e11111111111111111111111', 'BPFLoader2111111111111111111111111111111111']);

export const tokenAmountOf = (acc: RawAccount | null): bigint =>
  acc && acc.data.length >= 72 ? new DataView(acc.data.buffer, acc.data.byteOffset, acc.data.byteLength).getBigUint64(64, true) : 0n;

/** Everything one builder reads, in one call so it is one slot. */
interface Fresh {
  program: RawAccount | null;
  pool: RawAccount | null;
  config: RawAccount | null;
  mint0: RawAccount | null;
  mint1: RawAccount | null;
  extra: (RawAccount | null)[];
}

export async function readFresh(rpc: WriteRpc, programId: PublicKey, pool: PublicKey, configHint: PublicKey | null, mints: [PublicKey, PublicKey] | null, extra: PublicKey[]): Promise<Fresh | null> {
  const keys = [programId, pool, ...(configHint ? [configHint] : []), ...(mints ?? []), ...extra];
  try {
    const raw = toRaw(keys, await rpc.getMultipleAccountsInfo(keys, 'confirmed'));
    let i = 2;
    const config = configHint ? raw[i++]! : null;
    const mint0 = mints ? raw[i++]! : null;
    const mint1 = mints ? raw[i++]! : null;
    return { program: raw[0]!, pool: raw[1]!, config, mint0, mint1, extra: raw.slice(i) };
  } catch {
    return null;
  }
}

export const deployed = (a: RawAccount | null) => a !== null && BPF_LOADERS.has(a.owner);

/** The pool as decoded, after the checks every range builder makes of it. A string says why not. */
export function decodePool(programId: PublicKey, address: PublicKey, a: RawAccount | null): PoolStateView | string {
  if (!a || a.owner !== programId.toBase58()) return RANGE_COPY.notAPool;
  const pool = decodePoolState(address.toBase58(), a.data);
  if (!pool) return RANGE_COPY.notAPool;
  return pool;
}

/**
 * A pool of two coins off the list, for a builder: the page's coin (`shown`) built again from
 * its own mint and name record (`name`), both read now. It must still price this pool
 * (`outsideSideOf`, by both mints' programs as read) and be the very coin the page showed
 * (`samePairingCoin`). A string says why not.
 */
export function outsideCoinNow(
  pool: Pick<PoolStateView, 'tokenMint0' | 'tokenMint1'>,
  mint0: RawAccount | null,
  mint1: RawAccount | null,
  shown: QuoteCoin | undefined,
  name: RawAccount | null | undefined,
): QuoteCoin | string {
  if (!shown?.outside || name === undefined) return RANGE_COPY.notOurPair;
  if (!mint0 || !mint1) return RANGE_COPY.poolChanged('a mint');
  const side = outsideSideOf({ mint: pool.tokenMint0, program: mint0.owner }, { mint: pool.tokenMint1, program: mint1.owner });
  if (!side || side.quoteMint !== shown.mint) return RANGE_COPY.notOurPair;
  const fresh = pairingCoinOf(classifyToken(shown.mint, side.quoteMint === pool.tokenMint0 ? mint0 : mint1, name));
  if (!fresh.ok) return fresh.reason;
  return samePairingCoin(shown, fresh.coin) ? fresh.coin : LP_COPY.coinChanged(shown.symbol, 'what its mint says now differs from what this page showed');
}

/**
 * The page's coin off the list and its name record as one builder read them: `shown` from the
 * page, `name` from the read (undefined when it was not read: then such a pool is refused).
 */
export interface OutsideRead {
  shown?: QuoteCoin;
  name?: RawAccount | null;
}

/** The name record a builder reads for a pool of two coins off the list: none for any other pool. */
export function outsideNameKeys(pool: Pick<PoolStateView, 'tokenMint0' | 'tokenMint1'>, shown: QuoteCoin | undefined): PublicKey[] {
  if (readPair(pool.tokenMint0, pool.tokenMint1) || !shown?.outside) return [];
  return shown.mint === pool.tokenMint0 || shown.mint === pool.tokenMint1 ? [metadataPda(new PublicKey(shown.mint))] : [];
}

/**
 * The pins for one pool, from one fresh read: each vault and the price record equal both
 * the pool's own field and the derivation from its address, the tier is the pool's own and
 * decodes, each mint is owned by the token program the pool's vault uses, the pairing coin
 * is one of the site's own, or the page's coin off the list read again (`outsideCoinNow`), on
 * the side and program it says, and no mint has an extension that changes what a transfer
 * moves. `withRewards` false (an opening or a swap): the pool's rewards are not pinned.
 */
export function rangePins(
  programId: PublicKey,
  pool: PoolStateView,
  config: RawAccount | null,
  mint0: RawAccount | null,
  mint1: RawAccount | null,
  rewardVaults: (RawAccount | null)[],
  withRewards = true,
  outside: OutsideRead = {},
): { pins: RangePins; pair: Pair; tier: AmmConfigView; tokenDecimals: number } | string {
  const addr = new PublicKey(pool.address);
  const m0 = new PublicKey(pool.tokenMint0);
  const m1 = new PublicKey(pool.tokenMint1);
  if (pool.tokenVault0 !== deriveVault(programId, addr, m0).toBase58() || pool.tokenVault1 !== deriveVault(programId, addr, m1).toBase58()) {
    return RANGE_COPY.poolChanged('the accounts that hold its coins');
  }
  if (pool.observationKey !== deriveObservation(programId, addr).toBase58()) return RANGE_COPY.poolChanged('its price record');
  if (!config || config.owner !== programId.toBase58()) return RANGE_COPY.poolChanged('its fee tier');
  const tier = decodeAmmConfig(pool.ammConfig, config.data);
  if (!tier || tier.tickSpacing !== pool.tickSpacing) return RANGE_COPY.poolChanged('its fee tier');
  const listed = pairOf(pool);
  if (!listed && !outside.shown?.outside) return RANGE_COPY.notOurPair;
  const programs: PublicKey[] = [];
  for (const [mint, decimals] of [[mint0, pool.mintDecimals0], [mint1, pool.mintDecimals1]] as const) {
    if (!mint || (mint.owner !== TOKEN_PROGRAM_ID.toBase58() && mint.owner !== TOKEN_2022_PROGRAM_ID.toBase58())) return RANGE_COPY.poolChanged('a mint');
    const d = decodeMintAccount(mint.owner, mint.data);
    if (!d.ok) return RANGE_COPY.tokenNot(d.reason);
    if (d.value.decimals !== decimals) return RANGE_COPY.poolChanged('a mint’s decimals');
    // The range pools' maths moves exact amounts: no transfer fee (EXACT_EXTENSIONS).
    const outside = d.value.extensions.find((e) => !EXACT_EXTENSIONS.has(e));
    if (outside !== undefined) return RANGE_COPY.tokenNot(`it uses ${extensionPlain(outside)}`);
    programs.push(new PublicKey(mint.owner));
  }
  let pair = listed;
  if (!pair) {
    const coin = outsideCoinNow(pool, mint0, mint1, outside.shown, outside.name);
    if (typeof coin === 'string') return coin;
    pair = pairOf(pool, coin);
    if (!pair) return RANGE_COPY.notOurPair;
  }
  const quoteIsToken0 = !pair.tokenIsToken0;
  const quoteProgram = quoteIsToken0 ? programs[0]! : programs[1]!;
  if (quoteProgram.toBase58() !== pair.quote.program || (quoteIsToken0 ? pool.mintDecimals0 : pool.mintDecimals1) !== pair.quote.decimals) {
    return LP_COPY.coinChanged(pair.quote.symbol, 'its program or decimals');
  }
  const rewards: RangePins['rewards'] = [];
  if (withRewards && poolAllows(pool, POOL_STATUS_BIT.collectReward)) {
    const live = pool.rewardInfos.filter((r) => r.initialized);
    for (let i = 0; i < live.length; i++) {
      const vault = rewardVaults[i];
      const r = live[i]!;
      if (!vault || (vault.owner !== TOKEN_PROGRAM_ID.toBase58() && vault.owner !== TOKEN_2022_PROGRAM_ID.toBase58()) || vault.data.length < 72) {
        return RANGE_COPY.poolChanged('a reward account');
      }
      if (new PublicKey(vault.data.subarray(0, 32)).toBase58() !== r.tokenMint) return RANGE_COPY.poolChanged('a reward account');
      rewards.push({ vault: new PublicKey(r.tokenVault), mint: new PublicKey(r.tokenMint), program: new PublicKey(vault.owner) });
    }
  }
  return {
    pins: {
      program: programId,
      address: addr,
      ammConfig: new PublicKey(pool.ammConfig),
      observation: new PublicKey(pool.observationKey),
      tickSpacing: pool.tickSpacing,
      token0Mint: m0,
      token1Mint: m1,
      token0Program: programs[0]!,
      token1Program: programs[1]!,
      vault0: new PublicKey(pool.tokenVault0),
      vault1: new PublicKey(pool.tokenVault1),
      tokenMint: new PublicKey(pair.tokenMint),
      tokenProgram: pair.tokenIsToken0 ? programs[0]! : programs[1]!,
      quote: pair.quote,
      quoteIsToken0,
      rewards,
      status: pool.status,
    },
    pair,
    tier,
    tokenDecimals: pair.tokenDecimals,
  };
}

export function poolLine(pins: RangePins, pair: Pair, tier: AmmConfigView, pool: PoolStateView): RangePoolLine {
  return {
    pool: pins.address,
    feeCeiling: poolFeeCeiling(pool, tier.tradeFeeRate),
    tokenMint: pins.tokenMint,
    tokenDecimals: pair.tokenDecimals,
    quote: pair.quote,
    tokenIsToken0: pair.tokenIsToken0,
    tradeFeeRate: tier.tradeFeeRate,
    venueShareRate: tier.protocolFeeRate + tier.fundFeeRate,
    protocolFeeRate: tier.protocolFeeRate,
    fundFeeRate: tier.fundFeeRate,
    owner: tier.owner,
    fundOwner: tier.fundOwner,
  };
}

function rangeLine(pair: Pair, pool: PoolStateView, r: TickRange): RangeLine {
  const { min, max } = rangePrices(pair, r);
  return { tickLower: r.tickLower, tickUpper: r.tickUpper, minPrice: priceNumber(min), maxPrice: priceNumber(max), holds: holdsNow(pair, pool, r) };
}

/** The two sides, as the token and the coin, from the pool's 0/1. */
const sides = <T>(pair: Pair, v0: T, v1: T): { token: T; quote: T } => (pair.tokenIsToken0 ? { token: v0, quote: v1 } : { token: v1, quote: v0 });

const toleranceProblem = (bps: number) => (!Number.isInteger(bps) || bps < 0 || bps > MAX_TOLERANCE_BPS ? RANGE_COPY.badTolerance : null);

/** The signer's account for one side, and the question `accountCheck` asks of it. */
export function sideAccount(owner: PublicKey, pins: RangePins, which: 'token' | 'quote', use: AccountWant['use']): { address: PublicKey; want: AccountWant } {
  if (which === 'quote') {
    const q: QuoteCoin = pins.quote;
    return { address: associatedTokenAddress(new PublicKey(q.mint), owner, new PublicKey(q.program)), want: coinAccount(owner, q, use) };
  }
  return {
    address: associatedTokenAddress(pins.tokenMint, owner, pins.tokenProgram),
    want: { owner, mint: pins.tokenMint, program: pins.tokenProgram, use, what: 'token' },
  };
}

const openAta = (owner: PublicKey, address: PublicKey, mint: PublicKey, program: PublicKey) =>
  createAssociatedTokenAccountIdempotentInstruction(owner, address, owner, mint, program);

// ── opening ──────────────────────────────────────────────────────────────────

/**
 * A coin whose holder can freeze accounts, on either side, in the LP deposit's words
 * (tokenSafety.ts freezeWarning); a pairing coin with its own risk line (USDC: Circle) is
 * said from it on the review instead, once. A mint that does not decode is refused, never
 * passed as one that cannot be frozen.
 */
export function freezeLines(pair: Pick<Pair, 'tokenMint' | 'quote'>, tokenMint: RawAccount | null, coinMint: RawAccount | null): string[] | { refuse: string } {
  const sides: [string, string, RawAccount | null][] = [[quoteCoin(pair.tokenMint)?.symbol ?? 'The token', pair.tokenMint, tokenMint]];
  if (!pair.quote.native && !pair.quote.risk) sides.push([pair.quote.symbol, pair.quote.mint, coinMint]);
  const lines: string[] = [];
  for (const [name, mint, raw] of sides) {
    const d = raw ? decodeMintAccount(raw.owner, raw.data) : null;
    if (!d || !d.ok) return { refuse: RANGE_COPY.tokenNot(d ? d.reason : 'its mint was not read') };
    if (d.value.freezeAuthority) lines.push(`${name}: ${freezeWarning(mint, d.value.freezeAuthority).text}`);
  }
  return lines;
}

export interface RangeOpenArgs {
  owner: PublicKey;
  /** The format the connected wallet signs (txVersion.ts); legacy when unset. */
  txVersion?: TxVersion;
  pool: PublicKey;
  tickLower: number;
  tickUpper: number;
  /** The coin the amount is of: the most the opening takes of that coin. */
  side: 'token' | 'coin';
  amount: bigint;
  /** How far either coin's amount may rise if the price moves before this lands. */
  toleranceBps: number;
  /**
   * For a pool of two coins off the list: its pairing coin as the page showed it (outsideCoin.ts).
   * Read again with the pool and refused unless identical (`outsideCoinNow`). Ignored otherwise.
   */
  shownCoin?: QuoteCoin;
}

/** The outside market price, asked fresh at Review (the LP deposit's reader, outsidePrice.ts). */
export interface RangeOpenReads {
  outsidePrice(mint: string, decimals: number, opts?: { fresh?: boolean }): Promise<OutsidePrice>;
}

/** The token's and (unless it is SOL) the coin's outside price, asked fresh; a reader that throws reads as unread. */
async function askOutside(reads: RangeOpenReads, pair: Pair): Promise<[OutsidePrice, OutsidePrice | null]> {
  const ask = async (mint: string, decimals: number): Promise<OutsidePrice> => {
    try {
      return await reads.outsidePrice(mint, decimals, { fresh: true });
    } catch (e) {
      return { kind: 'unread', detail: e instanceof Error ? e.message : String(e) };
    }
  };
  return Promise.all([ask(pair.tokenMint, pair.tokenDecimals), pair.quote.native ? null : ask(pair.quote.mint, pair.quote.decimals)]);
}

/** Two usable ticks of this spacing, lower first, or false. */
const usableRange = (spacing: number, lower: number, upper: number) => {
  const b = usableTickBounds(spacing);
  return lower < upper && lower >= b.min && upper <= b.max && lower % spacing === 0 && upper % spacing === 0;
};

export async function prepareRangeOpen(rpc: WriteRpc, cfg: CurveWriteConfig, programId: PublicKey, reads: RangeOpenReads, a: RangeOpenArgs): Promise<Prepared> {
  const bad = toleranceProblem(a.toleranceBps);
  if (bad) return notSent('build', bad);
  if (a.amount <= 0n) return notSent('build', 'Enter an amount above zero.');

  // 1. One read of the pool, its tier and mints, the two bands and the pool's vaults.
  const first = await readFresh(rpc, programId, a.pool, null, null, []);
  if (!first) return notSent('build', RANGE_COPY.readFailed);
  if (!deployed(first.program)) return notSent('build', RANGE_COPY.notDeployed);
  const peek = decodePool(programId, a.pool, first.pool);
  if (typeof peek === 'string') return notSent('build', peek);
  if (!usableRange(peek.tickSpacing, a.tickLower, a.tickUpper)) return notSent('build', RANGE_COPY.badRange);
  const pairPeek = pairOf(peek, a.shownCoin);
  if (!pairPeek) return notSent('build', RANGE_COPY.notOurPair);
  // A pool priced in a delisted coin is withdraw-only (quotes.ts): no new position. Taking out still builds.
  if (isWithdrawOnly(pairPeek.quote)) return notSent('build', withdrawOnlyRefusal(pairPeek.quote));
  const startLower = getArrayStartIndex(a.tickLower, peek.tickSpacing);
  const startUpper = getArrayStartIndex(a.tickUpper, peek.tickSpacing);
  const bands = [...new Set([startLower, startUpper])].map((s) => deriveTickArray(programId, a.pool, s));
  // The bands, then the pool's two vaults (a frozen vault takes nothing in or out), then a coin
  // off the list's name record, so the coin is built again from this one read.
  const nameKeys = outsideNameKeys(peek, a.shownCoin);
  const extraKeys = [...bands, new PublicKey(peek.tokenVault0), new PublicKey(peek.tokenVault1), ...nameKeys];
  const fresh = await readFresh(rpc, programId, a.pool, new PublicKey(peek.ammConfig), [new PublicKey(peek.tokenMint0), new PublicKey(peek.tokenMint1)], extraKeys);
  if (!fresh) return notSent('build', RANGE_COPY.readFailed);
  if (!deployed(fresh.program)) return notSent('build', RANGE_COPY.notDeployed);
  const pool = decodePool(programId, a.pool, fresh.pool);
  if (typeof pool === 'string') return notSent('build', pool);
  const name = nameKeys.length ? (fresh.extra[bands.length + 2] ?? null) : undefined;
  // A pool that pays a reward opens like any other: the program updates rewards from the pool alone.
  const pinned = rangePins(programId, pool, fresh.config, fresh.mint0, fresh.mint1, [], false, { shown: a.shownCoin, name });
  if (typeof pinned === 'string') return notSent('build', pinned);
  const { pins, pair, tier } = pinned;
  if (!poolAllows(pool, POOL_STATUS_BIT.openPositionOrIncreaseLiquidity)) return notSent('build', RANGE_COPY.addingPaused);
  // Money put in while withdrawals are off could not come back out (the LP deposit refuses the same).
  if (!poolAllows(pool, POOL_STATUS_BIT.decreaseLiquidity)) return notSent('build', RANGE_COPY.withdrawalsOff);
  const vaults = fresh.extra.slice(bands.length);
  const v0 = tokenVault(vaults[0] ?? null, pins.token0Program.toBase58());
  const v1 = tokenVault(vaults[1] ?? null, pins.token1Program.toBase58());
  if (!v0 || !v1) return notSent('build', RANGE_COPY.poolChanged('the accounts that hold its coins'));
  if (v0.frozen || v1.frozen) return notSent('build', RANGE_COPY.vaultFrozen);

  const range: TickRange = { tickLower: a.tickLower, tickUpper: a.tickUpper };
  return openingTx(rpc, cfg, programId, a, {
    kind: 'range-open',
    pins,
    pair,
    tier,
    pool,
    mint0: fresh.mint0,
    mint1: fresh.mint1,
    newBands: fresh.extra.slice(0, bands.length).filter((b) => b === null || b.owner !== programId.toBase58()).length,
    toleranceBps: a.toleranceBps,
    // 2b. The pool's price against the outside market, asked fresh: anyone can open a range
    // pool at any price, and a deposit at a price off the market is arbitraged back.
    price: async (plan) => {
      const [outside, coinOutside] = await askOutside(reads, pair);
      const check = rangePriceCheck({ pair, sqrtPriceX64: pool.sqrtPriceX64, range, liquidity: plan.liquidity, amount0: plan.amount0, amount1: plan.amount1, outside, coinOutside });
      const warnings: string[] = [];
      if (check.state === 'disagrees') {
        const pct = `${Number((Math.abs(check.diff) * 100).toFixed(1))}%`;
        const loss = check.lossQuote === null ? null : `${formatTokenAmount(check.lossQuote, pair.quote.decimals, 6, { up: true }).text} ${pair.quote.symbol}`;
        warnings.push(RANGE_COPY.priceOff(pct, check.diff > 0 ? 'above' : 'below', loss));
      } else if (check.state === 'no-market') warnings.push(RANGE_COPY.noMarket);
      else if (check.state === 'unread') warnings.push(RANGE_COPY.priceUnread(check.detail));
      return { check, warnings };
    },
    create: null,
  });
}

export interface RangeCreateArgs {
  owner: PublicKey;
  /** The format the connected wallet signs (txVersion.ts); legacy when unset. */
  txVersion?: TxVersion;
  tokenMint: PublicKey;
  /** One of the site's own pairing coins (quotes.ts), or `shownCoin`'s mint. */
  coinMint: PublicKey;
  /**
   * A coin off the list as the page showed it (outsideCoin.ts): required when `coinMint` is not
   * listed. Read again and refused unless identical and the pool's pairing coin (`outsideCoinNow`).
   */
  shownCoin?: QuoteCoin;
  /** The price the pool opens at: whole coin per whole token. */
  startPrice: Price;
  tickLower: number;
  tickUpper: number;
  side: 'token' | 'coin';
  /**
   * Exactly what the first position takes of that coin. The pool opens at the start price in
   * the same transaction, so nothing can move it in between and no tolerance is needed.
   */
  amount: bigint;
}

/** Nothing was ever made at this address: the chain's own "none", as `read.ts` reads it. */
const absent = (a: RawAccount | null) => a === null || (a.owner === SystemProgram.programId.toBase58() && a.data.length === 0);

/**
 * A new pool on the 1% tier (fee tier 0, the only one this site offers) and its first
 * position, in ONE transaction: an empty pool's price can be moved by anyone for free, so it
 * never exists here without coins in it. The opening price must agree with the market's,
 * asked fresh; a price off it, a token with no market price (a launch by another name) and a
 * price that could not be read are refused, never warned. The program charges the 0.5 SOL fee
 * to the vault inside `create_pool`; the checker rebuilds that step and refuses any other.
 */
export async function prepareRangeCreate(rpc: WriteRpc, cfg: CurveWriteConfig, programId: PublicKey, reads: RangeOpenReads, a: RangeCreateArgs): Promise<Prepared> {
  if (a.amount <= 0n) return notSent('build', 'Enter an amount above zero.');
  // A listed coin is looked up here; one off the list is the page's, read again with the pool.
  const shown = a.shownCoin?.outside && a.shownCoin.mint === a.coinMint.toBase58() ? a.shownCoin : undefined;
  const coin = quoteCoin(a.coinMint.toBase58()) ?? shown;
  if (!coin || a.tokenMint.equals(a.coinMint)) return notSent('build', RANGE_COPY.notOurPair);
  if (isWithdrawOnly(coin)) return notSent('build', withdrawOnlyRefusal(coin));
  const ammConfig = deriveAmmConfig(programId, 0);
  const { token0, token1 } = sortMints(a.tokenMint, a.coinMint);
  const poolKey = derivePool(programId, ammConfig, token0, token1);
  const poolOwn = [deriveVault(programId, poolKey, token0), deriveVault(programId, poolKey, token1), deriveObservation(programId, poolKey), deriveBitmapExtension(programId, poolKey)];
  const nameKeys = outsideNameKeys({ tokenMint0: token0.toBase58(), tokenMint1: token1.toBase58() }, shown);

  // 1. One read: the program, the pool's address and its own accounts' (all empty), tier 0, both
  // mints, and a coin off the list's name record.
  const fresh = await readFresh(rpc, programId, poolKey, ammConfig, [token0, token1], [...poolOwn, ...nameKeys]);
  if (!fresh) return notSent('build', RANGE_COPY.readFailed);
  if (!deployed(fresh.program)) return notSent('build', RANGE_COPY.notDeployed);
  if (!absent(fresh.pool)) {
    const there = decodePool(programId, poolKey, fresh.pool);
    const pr = typeof there === 'string' ? null : pairOf(there, shown);
    const at = pr && typeof there !== 'string' ? `${formatSolPrice(priceNumber(priceAtSqrt(pr, there.sqrtPriceX64)))} ${pr.quote.symbol} per token` : null;
    return notSent('build', RANGE_COPY.poolTaken(at));
  }
  if (!fresh.extra.slice(0, poolOwn.length).every(absent)) return notSent('build', RANGE_COPY.poolAccountsTaken);
  const name = nameKeys.length ? (fresh.extra[poolOwn.length] ?? null) : undefined;
  const tierPeek = fresh.config && fresh.config.owner === programId.toBase58() ? decodeAmmConfig(ammConfig.toBase58(), fresh.config.data) : null;
  if (!tierPeek || tierPeek.index !== 0) return notSent('build', RANGE_COPY.noTier);
  const decimals: number[] = [];
  for (const m of [fresh.mint0, fresh.mint1]) {
    const d = m ? decodeMintAccount(m.owner, m.data) : null;
    if (!d || !d.ok) return notSent('build', RANGE_COPY.tokenNot(d ? d.reason : 'its mint was not read'));
    decimals.push(d.value.decimals);
  }
  const shape = { tokenMint0: token0.toBase58(), tokenMint1: token1.toBase58(), mintDecimals0: decimals[0]!, mintDecimals1: decimals[1]!, tickSpacing: tierPeek.tickSpacing };
  const pairPeek = pairOf(shape, shown);
  if (!pairPeek || pairPeek.quote.mint !== coin.mint || pairPeek.tokenMint !== a.tokenMint.toBase58()) return notSent('build', RANGE_COPY.notOurPair);
  const sqrtPriceX64 = a.startPrice.num > 0n && a.startPrice.den > 0n ? sqrtAtPrice(pairPeek, a.startPrice) : 0n;
  if (sqrtPriceX64 < MIN_SQRT_PRICE_X64 || sqrtPriceX64 >= MAX_SQRT_PRICE_X64) return notSent('build', RANGE_COPY.startOutside);
  if (!usableRange(tierPeek.tickSpacing, a.tickLower, a.tickUpper)) return notSent('build', RANGE_COPY.badRange);

  // The pool as `create_pool` will make it, the first step of this transaction.
  const pool: PoolStateView = {
    ...shape,
    address: poolKey.toBase58(),
    ammConfig: ammConfig.toBase58(),
    owner: a.owner.toBase58(),
    tokenVault0: poolOwn[0]!.toBase58(),
    tokenVault1: poolOwn[1]!.toBase58(),
    observationKey: poolOwn[2]!.toBase58(),
    liquidity: 0n,
    sqrtPriceX64,
    tickCurrent: getTickAtSqrtPrice(sqrtPriceX64),
    feeGrowthGlobal0X64: 0n,
    feeGrowthGlobal1X64: 0n,
    protocolFeesToken0: 0n,
    protocolFeesToken1: 0n,
    fundFeesToken0: 0n,
    fundFeesToken1: 0n,
    status: 0,
    feeOn: FEE_ON_FROM_INPUT,
    seedIndex: 0,
    rewardInfos: [],
    tickArrayBitmap: [],
    openTime: 0n,
    recentEpoch: 0n,
    dynamicFeeInfo: null,
  };
  const pinned = rangePins(programId, pool, fresh.config, fresh.mint0, fresh.mint1, [], false, { shown, name });
  if (typeof pinned === 'string') return notSent('build', pinned);
  const { pins, pair, tier } = pinned;

  // 2. The opening price against the market's, asked fresh.
  const [outside, coinOutside] = await askOutside(reads, pair);
  const gap = marketGap(pair, sqrtPriceX64, outside, coinOutside);
  if (gap.state === 'no-market') return notSent('build', RANGE_COPY.createNoMarket);
  if (gap.state === 'unread') return notRead('build', RANGE_COPY.createPriceUnread(gap.detail));
  if (gap.state === 'disagrees') return notSent('build', RANGE_COPY.createPriceOff(`${Number((Math.abs(gap.diff) * 100).toFixed(1))}%`, gap.diff > 0 ? 'above' : 'below'));
  const check: RangePriceCheck = { state: 'agrees', pool: gap.pool, reference: gap.reference, diff: gap.diff };

  // 3. What the pool's own accounts keep for good: the pool, its price record, its far-band
  // map (the program's `space`, Anchor's 8 bytes in), and its two vaults, each sized by its mint.
  const vaultSizes = [fresh.mint0, fresh.mint1].map((m) => (m ? tokenAccountSize(m) : 'its mint was not read'));
  const unsized = vaultSizes.find((s): s is string => typeof s === 'string');
  if (unsized !== undefined) return notSent('build', RANGE_COPY.cannotSize(unsized));
  let poolRent = 0n;
  try {
    for (const n of [POOL_STATE_LEN, OBSERVATION_STATE_LEN, BITMAP_EXTENSION_LEN, ...(vaultSizes as number[])]) poolRent += rentOf(await rpc.getMinimumBalanceForRentExemption(n));
  } catch {
    return notSent('build', RANGE_COPY.readFailed);
  }

  return openingTx(rpc, cfg, programId, a, {
    kind: 'range-create',
    pins,
    pair,
    tier,
    pool,
    mint0: fresh.mint0,
    mint1: fresh.mint1,
    // A new pool has no bands yet: each end's band is made by this opening.
    newBands: new Set([getArrayStartIndex(a.tickLower, pool.tickSpacing), getArrayStartIndex(a.tickUpper, pool.tickSpacing)]).size,
    toleranceBps: 0,
    price: async () => ({ check, warnings: [] }),
    create: {
      ix: createPoolIx({ programId, poolCreator: a.owner, ammConfig, mint0: token0, mint1: token1, tokenProgram0: pins.token0Program, tokenProgram1: pins.token1Program, sqrtPriceX64 }),
      sqrtPriceX64,
      fee: CREATE_POOL_FEE_LAMPORTS,
      rent: poolRent,
    },
  });
}

/** What an opening in a pool, or in a new pool, is built from once the pool is pinned. */
interface Opening {
  kind: 'range-open' | 'range-create';
  pins: RangePins;
  pair: Pair;
  tier: AmmConfigView;
  /** The pool as read, or as its first step will create it. */
  pool: PoolStateView;
  mint0: RawAccount | null;
  mint1: RawAccount | null;
  /** The opening's price bands nobody has used yet: each keeps a deposit that never comes back. */
  newBands: number;
  toleranceBps: number;
  /** The price check and the words it puts on the review, from the plan. */
  price: (plan: DepositPlan) => Promise<{ check: RangePriceCheck; warnings: string[] }>;
  /** A new pool only: the step that opens it, its price, the program's fee and what its accounts keep. */
  create: { ix: TransactionInstruction; sqrtPriceX64: bigint; fee: bigint; rent: bigint } | null;
}

async function openingTx(
  rpc: WriteRpc,
  cfg: CurveWriteConfig,
  programId: PublicKey,
  a: Pick<RangeOpenArgs, 'owner' | 'txVersion' | 'tickLower' | 'tickUpper' | 'side' | 'amount'>,
  o: Opening,
): Promise<Prepared> {
  const { pins, pair, tier, pool } = o;
  const quote = pair.quote;
  // The signer's two accounts, read now that the token's program is known. An account this
  // opens is sized by its own mint: 170 bytes for a Token-2022 coin such as BAYLA, not 165.
  const tokenSide = sideAccount(a.owner, pins, 'token', 'source');
  const coinSide = sideAccount(a.owner, pins, 'quote', 'source');
  const tokenMintRaw = pair.tokenIsToken0 ? o.mint0 : o.mint1;
  const coinMintRaw = pair.tokenIsToken0 ? o.mint1 : o.mint0;
  const tokenSize = tokenMintRaw ? tokenAccountSize(tokenMintRaw) : 'its mint was not read';
  const coinSize = quote.native ? 165 : coinMintRaw ? tokenAccountSize(coinMintRaw) : 'its mint was not read';
  if (typeof tokenSize === 'string') return notSent('build', RANGE_COPY.cannotSize(tokenSize));
  if (typeof coinSize === 'string') return notSent('build', RANGE_COPY.cannotSize(coinSize));
  let accounts: (RawAccount | null)[];
  let rents: { position: bigint; nftMint: bigint; nftAccount: bigint; band: bigint; tokenAccount: bigint; coinAccount: bigint };
  try {
    accounts = toRaw([tokenSide.address, coinSide.address, a.owner], await rpc.getMultipleAccountsInfo([tokenSide.address, coinSide.address, a.owner], 'confirmed'));
    const [position, nftMint, nftAccount, band, tokenAccount, coinAccount] = await Promise.all(
      [PERSONAL_POSITION_SIZE, NFT_MINT_SIZE_BOUND, NFT_ACCOUNT_SIZE, TICK_ARRAY_SIZE_BYTES, tokenSize, coinSize].map((n) => rpc.getMinimumBalanceForRentExemption(n)),
    );
    rents = { position: rentOf(position), nftMint: rentOf(nftMint), nftAccount: rentOf(nftAccount), band: rentOf(band), tokenAccount: rentOf(tokenAccount), coinAccount: rentOf(coinAccount) };
  } catch {
    return notSent('build', RANGE_COPY.readFailed);
  }
  const [tokenAcc, coinAcc] = accounts as [RawAccount | null, RawAccount | null, RawAccount | null];

  // 2. A FIXED liquidity with a ceiling on BOTH coins: a price move either way raises one
  // side past its ceiling and the program refuses it. (Liquidity 0 with a base side checks
  // only that coin, so a sandwich passed.) The plan is made from the typed amount less the
  // tolerance, so the typed amount stays the most it takes of that coin.
  const range: TickRange = { tickLower: a.tickLower, tickUpper: a.tickUpper };
  const planAmount = planFromCeiling(a.amount, o.toleranceBps);
  const plan = depositFrom(pair, pool, range, a.side, planAmount);
  if (!plan) return notSent('build', RANGE_COPY.buysNothing);
  const typed0 = (a.side === 'token') === pair.tokenIsToken0;
  const ceil = (amount: bigint, typed: boolean) => {
    const m = withTolerance(amount, o.toleranceBps);
    return typed && m > a.amount ? a.amount : m;
  };
  const max0 = ceil(plan.amount0, typed0);
  const max1 = ceil(plan.amount1, !typed0);
  const max = sides(pair, max0, max1);
  const quoted = sides(pair, plan.amount0, plan.amount1);

  const { check, warnings } = await o.price(plan);
  const freezes = freezeLines(pair, tokenMintRaw ?? null, coinMintRaw ?? null);
  if (!Array.isArray(freezes)) return notSent('build', freezes.refuse);
  warnings.push(...freezes);
  // The accounts' notices are the review's own lines, apart from the price warnings (as a deposit's are).
  const notices: string[] = [];

  // 3. The accounts the coins come from. SOL is wrapped from the wallet itself.
  const tokenCheck = accountCheck(tokenAcc, tokenSide.want);
  if (tokenCheck.refuse) return notSent('build', tokenCheck.refuse);
  notices.push(...tokenCheck.notices);
  if (max.token > 0n) {
    if (!tokenAcc) return notSent('build', RANGE_COPY.noTokenAccount(tokenSide.address.toBase58()));
    const have = tokenAmountOf(tokenAcc);
    if (have < max.token) {
      const t = (v: bigint) => `${formatTokenAmount(v, pair.tokenDecimals, pair.tokenDecimals).text} tokens`;
      return notSent('build', RANGE_COPY.short(t(max.token), t(have)));
    }
  }
  let plan2: WsolPlan | null = null;
  if (quote.native) {
    const made = wsolPlanFrom(a.owner, coinAcc);
    if (typeof made === 'string') return notSent('build', made);
    plan2 = made;
  } else {
    const coinCheck = accountCheck(coinAcc, coinSide.want);
    if (coinCheck.refuse) return notSent('build', coinCheck.refuse);
    notices.push(...coinCheck.notices);
    if (max.quote > 0n) {
      if (!coinAcc) return notSent('build', RANGE_COPY.noCoinAccount(quote.symbol, coinSide.address.toBase58()));
      const have = tokenAmountOf(coinAcc);
      if (have < max.quote) {
        const c = (v: bigint) => `${formatTokenAmount(v, quote.decimals, quote.decimals).text} ${quote.symbol}`;
        return notSent('build', RANGE_COPY.short(c(max.quote), c(have)));
      }
    }
  }

  // 4. The body. Both coin accounts must exist for the program, so a missing one with
  // nothing to give is opened (the wrapped-SOL account is closed again at the end). A new
  // pool is created just before its first position goes in.
  const nft = Keypair.generate();
  const opens: PublicKey[] = [];
  const body: TransactionInstruction[] = [];
  if (!tokenAcc) {
    body.push(openAta(a.owner, tokenSide.address, pins.tokenMint, pins.tokenProgram));
    opens.push(tokenSide.address);
  }
  if (plan2) {
    body.push(openWsolIx(a.owner));
    opens.push(plan2.ata);
    if (max.quote > 0n) body.push(...wrapIxs(a.owner, max.quote));
  } else if (!coinAcc) {
    body.push(openAta(a.owner, coinSide.address, new PublicKey(quote.mint), new PublicKey(quote.program)));
    opens.push(coinSide.address);
  }
  if (o.create) body.push(o.create.ix);
  const own0 = associatedTokenAddress(pins.token0Mint, a.owner, pins.token0Program);
  const own1 = associatedTokenAddress(pins.token1Mint, a.owner, pins.token1Program);
  body.push(
    openPositionWithToken22NftIx({
      programId,
      payer: a.owner,
      owner: a.owner,
      positionNftMint: nft.publicKey,
      pool,
      tokenAccount0: own0,
      tokenAccount1: own1,
      tickLower: a.tickLower,
      tickUpper: a.tickUpper,
      liquidity: plan.liquidity,
      amount0Max: max0,
      amount1Max: max1,
      baseFlag: null,
    }),
  );
  if (plan2) body.push(...closeWsolIxs(plan2, a.owner));

  const bandRent = BigInt(o.newBands) * rents.band;
  const positionRent = rents.position + rents.nftMint + rents.nftAccount;
  const poolRent = o.create?.rent ?? 0n;
  const createFee = o.create?.fee ?? 0n;
  // What the accounts this opens keep as deposits, each sized by its own mint.
  const openedRent = (pre: { tokens: Map<string, { exists: boolean }> }) =>
    opens
      .filter((k) => !(pre.tokens.get(k.toBase58())?.exists ?? false) && !(plan2 && k.equals(plan2.ata) && plan2.closeAfter))
      .reduce((sum, k) => sum + (k.equals(tokenSide.address) ? rents.tokenAccount : rents.coinAccount), 0n);

  const tokenAccounts: WatchList['tokenAccounts'] = [{ account: tokenSide.address, mint: pins.tokenMint, role: 'token', decimals: pair.tokenDecimals }];
  if (plan2) tokenAccounts.push({ account: plan2.ata, mint: WSOL_MINT, role: 'wsol', decimals: 9 });
  else tokenAccounts.push({ account: coinSide.address, mint: new PublicKey(quote.mint), role: 'quote', decimals: quote.decimals });

  const intent: RangeIntent = {
    kind: o.kind,
    signer: a.owner,
    cfg,
    maxPriorityLamports: MAX_OWN_PRIORITY_LAMPORTS,
    pins,
    position: null,
    nftMint: nft.publicKey,
    openLiquidity: plan.liquidity,
    ...(o.create ? { create: { sqrtPriceX64: o.create.sqrtPriceX64 } } : {}),
  };
  return buildAndSimulate(rpc, {
    kind: o.kind,
    version: a.txVersion,
    body,
    extraSigners: [nft],
    intent,
    // A new pool's fee goes to the vault inside the program: the test run must show it arrive.
    watch: { signer: a.owner, tokenAccounts, ...(o.create ? { solAccounts: [CREATE_POOL_FEE_RECEIVER] } : {}) },
    expect: (pre, r): Expectation => {
      // A new pool's fee and its accounts' deposits leave the wallet too, and nothing more.
      const fixed = positionRent + bandRent + openedRent(pre) + poolRent + createFee;
      const solIn = o.create ? { solIn: [{ account: CREATE_POOL_FEE_RECEIVER, min: createFee, max: createFee, refuse: RANGE_COPY.feeNotCharged }] } : {};
      const tokenRow = { account: tokenSide.address, mint: pins.tokenMint, minDelta: -max.token, maxDelta: 2n ** 64n };
      if (!plan2) {
        return {
          maxSolOut: fixed,
          tokens: [tokenRow, { account: coinSide.address, mint: new PublicKey(quote.mint), minDelta: -max.quote, maxDelta: 2n ** 64n }],
          ...solIn,
        };
      }
      // SOL wrapped in and not used: closed, it comes back as SOL; kept, it stays wrapped.
      const kept = plan2.closeAfter ? 0n : syncCredit(pre.tokens.get(plan2.ata.toBase58()), r.tokenAccount);
      return {
        maxSolOut: max.quote + fixed,
        tokens: [tokenRow, { account: plan2.ata, mint: WSOL_MINT, minDelta: kept, maxDelta: plan2.closeAfter ? 0n : kept + max.quote }],
        ...solIn,
      };
    },
    newAccountRent: (pre) => positionRent + bandRent + poolRent + openedRent(pre),
    summarize: (steps): TxSummary | string => {
      const problem = stepsProblem(steps, {
        own: (s) => s.kind === 'range-open' && s.tickLower === a.tickLower && s.tickUpper === a.tickUpper && s.max0 === max0 && s.max1 === max1 && s.liquidity === plan.liquidity,
        wraps: plan2 && max.quote > 0n ? max.quote : null,
        opens,
        closes: plan2?.closeAfter ?? false,
      });
      if (problem) return problem;
      const common = { nftMint: nft.publicKey, max, unwrapsWsol: plan2?.closeAfter ?? false, notices, warnings, price: check, poolLine: poolLine(pins, pair, tier, pool), range: rangeLine(pair, pool, range) };
      if (!o.create) return { kind: 'range-open', ...common, quoted, rentLamports: positionRent + bandRent };
      const made = bodySteps(steps).filter((s) => s.kind === 'range-create-pool');
      const step = made[0];
      if (made.length !== 1 || step?.kind !== 'range-create-pool' || step.sqrtPriceX64 !== o.create.sqrtPriceX64 || !step.pool.equals(pins.address)) {
        return 'The pool opening in the transaction does not match what was worked out.';
      }
      return {
        kind: 'range-create',
        ...common,
        startPrice: priceNumber(priceAtSqrt(pair, step.sqrtPriceX64)),
        createFee,
        feeReceiver: CREATE_POOL_FEE_RECEIVER,
        neverBack: poolRent + bandRent,
        backOnClose: positionRent,
      };
    },
  });
}

// ── taking out, collecting, closing ──────────────────────────────────────────

export interface RangeRemoveArgs {
  owner: PublicKey;
  /** The format the connected wallet signs (txVersion.ts); legacy when unset. */
  txVersion?: TxVersion;
  /** The position's record (PersonalPositionState) address. */
  position: PublicKey;
  /** 0 to 100: the share of its liquidity taken out. 0 collects its fees only. */
  percent: number;
  toleranceBps: number;
  /** For a pool of two coins off the list: its pairing coin as the page read it (`RangeOpenArgs.shownCoin`). */
  shownCoin?: QuoteCoin;
}

export function prepareRangeRemove(rpc: WriteRpc, cfg: CurveWriteConfig, programId: PublicKey, a: RangeRemoveArgs): Promise<Prepared> {
  return prepareDecrease(rpc, cfg, programId, 'range-remove', a);
}

/** Everything out, fees and rewards included, then the NFT burned and the record closed. */
export function prepareRangeClose(rpc: WriteRpc, cfg: CurveWriteConfig, programId: PublicKey, a: Omit<RangeRemoveArgs, 'percent'>): Promise<Prepared> {
  return prepareDecrease(rpc, cfg, programId, 'range-close', { ...a, percent: 100 });
}

async function prepareDecrease(rpc: WriteRpc, cfg: CurveWriteConfig, programId: PublicKey, kind: 'range-remove' | 'range-close', a: RangeRemoveArgs): Promise<Prepared> {
  const bad = toleranceProblem(a.toleranceBps);
  if (bad) return notSent('build', bad);
  if (!Number.isInteger(a.percent) || a.percent < 0 || a.percent > 100) return notSent('build', RANGE_COPY.badPercent);

  // 1. The position, then its pool with everything else in one read.
  let posAccount: RawAccount | null;
  try {
    posAccount = toRaw([a.position], await rpc.getMultipleAccountsInfo([a.position], 'confirmed'))[0] ?? null;
  } catch {
    return notSent('build', RANGE_COPY.readFailed);
  }
  if (!posAccount || posAccount.owner !== programId.toBase58()) return notSent('build', RANGE_COPY.notAPosition);
  const peekPos = decodePersonalPosition(a.position.toBase58(), posAccount.data);
  if (!peekPos || !derivePersonalPosition(programId, new PublicKey(peekPos.nftMint)).equals(a.position)) return notSent('build', RANGE_COPY.notAPosition);
  const poolKey = new PublicKey(peekPos.poolId);
  const first = await readFresh(rpc, programId, poolKey, null, null, []);
  if (!first) return notSent('build', RANGE_COPY.readFailed);
  const peekPool = decodePool(programId, poolKey, first.pool);
  if (typeof peekPool === 'string') return notSent('build', peekPool);
  const nftMint = new PublicKey(peekPos.nftMint);
  const nftAccount = positionNftAccount(a.owner, nftMint);
  const liveRewards = peekPool.rewardInfos.filter((r) => r.initialized);
  const bandKeys = [...new Set([getArrayStartIndex(peekPos.tickLowerIndex, peekPool.tickSpacing), getArrayStartIndex(peekPos.tickUpperIndex, peekPool.tickSpacing)])].map((s) =>
    deriveTickArray(programId, poolKey, s),
  );
  const nameKeys = outsideNameKeys(peekPool, a.shownCoin);
  const extra = [a.position, nftAccount, a.owner, ...liveRewards.map((r) => new PublicKey(r.tokenVault)), ...bandKeys, new PublicKey(CLOCK_SYSVAR), ...nameKeys];
  const fresh = await readFresh(rpc, programId, poolKey, new PublicKey(peekPool.ammConfig), [new PublicKey(peekPool.tokenMint0), new PublicKey(peekPool.tokenMint1)], extra);
  if (!fresh) return notSent('build', RANGE_COPY.readFailed);
  if (!deployed(fresh.program)) return notSent('build', RANGE_COPY.notDeployed);
  const pool = decodePool(programId, poolKey, fresh.pool);
  if (typeof pool === 'string') return notSent('build', pool);
  const [posRaw, nftRaw] = fresh.extra as [RawAccount | null, RawAccount | null];
  const rewardRaw = fresh.extra.slice(3, 3 + liveRewards.length);
  const bandRaw = fresh.extra.slice(3 + liveRewards.length, 3 + liveRewards.length + bandKeys.length);
  const now = chainTimeOf(fresh.extra[3 + liveRewards.length + bandKeys.length] ?? null);
  if (!posRaw || posRaw.owner !== programId.toBase58()) return notSent('build', RANGE_COPY.notAPosition);
  const position = decodePersonalPosition(a.position.toBase58(), posRaw.data) as PersonalPositionView | null;
  if (!position || position.poolId !== pool.address || position.nftMint !== nftMint.toBase58()) return notSent('build', RANGE_COPY.notAPosition);
  // The NFT: one, in the signer's own Token-2022 account for it.
  if (!nftRaw || nftRaw.owner !== TOKEN_2022_PROGRAM_ID.toBase58() || nftRaw.data.length < 72) return notSent('build', RANGE_COPY.notYourNft);
  if (
    new PublicKey(nftRaw.data.subarray(0, 32)).toBase58() !== nftMint.toBase58() ||
    !new PublicKey(nftRaw.data.subarray(32, 64)).equals(a.owner) ||
    tokenAmountOf(nftRaw) !== 1n
  ) {
    return notSent('build', RANGE_COPY.notYourNft);
  }
  const name = nameKeys.length ? (fresh.extra[4 + liveRewards.length + bandKeys.length] ?? null) : undefined;
  const pinned = rangePins(programId, pool, fresh.config, fresh.mint0, fresh.mint1, rewardRaw, true, { shown: a.shownCoin, name });
  if (typeof pinned === 'string') return notSent('build', pinned);
  const { pins, pair, tier } = pinned;

  // 2. How much, and the floors.
  const liquidity = kind === 'range-close' ? position.liquidity : (position.liquidity * BigInt(a.percent)) / 100n;
  if (liquidity > 0n && !poolAllows(pool, POOL_STATUS_BIT.decreaseLiquidity)) return notSent('build', RANGE_COPY.removingPaused);
  if (kind === 'range-close' && liquidity === 0n && !poolAllows(pool, POOL_STATUS_BIT.collectFee)) return notSent('build', RANGE_COPY.collectingPaused);
  let amounts: [bigint, bigint];
  try {
    amounts = liquidity > 0n ? getDeltaAmountsSigned(pool.tickCurrent, pool.sqrtPriceX64, position.tickLowerIndex, position.tickUpperIndex, -liquidity) : [0n, 0n];
  } catch (e) {
    if (e instanceof ClmmMathError) return notSent('build', RANGE_COPY.readFailed);
    throw e;
  }
  const min0 = liquidity > 0n ? lessTolerance(amounts[0], a.toleranceBps) : 0n;
  const min1 = liquidity > 0n ? lessTolerance(amounts[1], a.toleranceBps) : 0n;
  // What the take-out pays, as the program works it out: fees and rewards are brought up to
  // date only while removal is on (decrease_liquidity.rs); otherwise the record's own figures.
  const bands = bandRaw.map((b) => (b && b.owner === programId.toBase58() ? decodeTickArray('', b.data) : null));
  const accrues = poolAllows(pool, POOL_STATUS_BIT.decreaseLiquidity);
  const owedFees = feesNow(pool, position, bands);
  const owedRewards = rewardsNow(pool, position, bands, now);
  const fees: [bigint, bigint] | null = accrues ? owedFees : [position.tokenFeesOwed0, position.tokenFeesOwed1];
  const rewards = accrues ? owedRewards : positionRewardsAt(pool, { ...position, liquidity: 0n }, null, null, null);
  const rewardsOwed = rewards ? rewards.map((r) => r.owed) : null;
  const known0 = (v: bigint[] | null) => v !== null && v.every((x) => x === 0n);
  // Closing needs every reward owed collected first, and a pool whose rewards cannot be collected now cannot do that.
  if (kind === 'range-close' && pins.rewards.length === 0 && (rewardsOwed ?? position.rewardInfos.map((r) => r.rewardAmountOwed)).some((x) => x > 0n)) {
    return notSent('build', RANGE_COPY.rewardsPaused);
  }
  // Nor can a reward's vault that holds less than is owed: it pays what it holds and the rest stays owed (close_position.rs).
  if (kind === 'range-close' && pins.rewards.some((pin, i) => (rewards?.find((r) => r.mint === pin.mint.toBase58())?.owed ?? 0n) > tokenAmountOf(rewardRaw[i] ?? null))) {
    return notSent('build', RANGE_COPY.closeRewardShort);
  }
  // A collect of nothing still costs a network fee: refused when what it would pay is known to be zero, for the reason it is.
  if (kind === 'range-remove' && liquidity === 0n) {
    const feesPaid = poolAllows(pool, POOL_STATUS_BIT.collectFee) ? fees : [0n, 0n];
    const rewardsPaid = pins.rewards.length > 0 ? rewardsOwed : [];
    const earned = !(known0(owedFees) && known0(owedRewards && owedRewards.map((r) => r.owed)));
    if (known0(feesPaid) && known0(rewardsPaid)) {
      return notSent(
        'build',
        !known0(fees) ? RANGE_COPY.collectingPaused : !known0(rewardsOwed) ? RANGE_COPY.rewardsPaused : !accrues && earned ? RANGE_COPY.earnedWaitsOnRemoval : RANGE_COPY.nothingToTake,
      );
    }
  }

  // 3. Where it goes: the signer's own accounts, opened if missing.
  const tokenSide = sideAccount(a.owner, pins, 'token', 'destination');
  const coinSide = sideAccount(a.owner, pins, 'quote', 'destination');
  let accounts: (RawAccount | null)[];
  const rewardRecipients = pins.rewards.map((r) => associatedTokenAddress(r.mint, a.owner, r.program));
  try {
    const keys = [tokenSide.address, coinSide.address, ...rewardRecipients, ...pins.rewards.map((r) => r.mint)];
    accounts = toRaw(keys, await rpc.getMultipleAccountsInfo(keys, 'confirmed'));
  } catch {
    return notSent('build', RANGE_COPY.readFailed);
  }
  const [tokenAcc, coinAcc] = accounts as [RawAccount | null, RawAccount | null];
  const rewardMintRaw = accounts.slice(2 + rewardRecipients.length);
  const notices: string[] = [];
  if (!accrues && position.liquidity > 0n) notices.push(RANGE_COPY.paysRecordOnly);
  if (!poolAllows(pool, POOL_STATUS_BIT.collectFee) && fees && !known0(fees)) notices.push(`${RANGE_COPY.collectingPaused} Its fees stay owed to it.`);
  if (pins.rewards.length === 0 && !known0(rewardsOwed) && rewardsOwed !== null) notices.push(`${RANGE_COPY.rewardsPaused} Its rewards stay owed to it.`);
  // Each reward pays what is owed, or what its vault holds if that is less (decrease_liquidity.rs
  // collect_rewards), less any fee its own coin takes on the way out.
  let rewardsPays: RangeRewardPaid[] | null = [];
  for (const [i, pin] of pins.rewards.entries()) {
    const owed = rewards?.find((r) => r.mint === pin.mint.toBase58())?.owed;
    if (owed === undefined) {
      rewardsPays = null;
      break;
    }
    const held = tokenAmountOf(rewardRaw[i] ?? null);
    const m = rewardMintRaw[i];
    const d = m ? decodeMintAccount(m.owner, m.data) : null;
    const feeOnTransfer = d?.ok ? d.value.extensions.includes(EXTENSION.TransferFeeConfig) : null;
    rewardsPays.push({ mint: pin.mint, owed, amount: owed < held ? owed : held, decimals: d?.ok ? d.value.decimals : null, feeOnTransfer });
  }
  const tokenCheck = accountCheck(tokenAcc, tokenSide.want);
  if (tokenCheck.refuse) return notSent('build', tokenCheck.refuse);
  notices.push(...tokenCheck.notices);
  let wsol: WsolPlan | null = null;
  if (pins.quote.native) {
    const made = wsolPlanFrom(a.owner, coinAcc);
    if (typeof made === 'string') return notSent('build', made);
    wsol = made;
  } else {
    const coinCheck = accountCheck(coinAcc, coinSide.want);
    if (coinCheck.refuse) return notSent('build', coinCheck.refuse);
    notices.push(...coinCheck.notices);
  }
  const body: TransactionInstruction[] = [];
  const opens: PublicKey[] = [];
  if (!tokenAcc) {
    body.push(openAta(a.owner, tokenSide.address, pins.tokenMint, pins.tokenProgram));
    opens.push(tokenSide.address);
  }
  if (wsol) {
    body.push(openWsolIx(a.owner));
    opens.push(wsol.ata);
  } else if (!coinAcc) {
    body.push(openAta(a.owner, coinSide.address, new PublicKey(pins.quote.mint), new PublicKey(pins.quote.program)));
    opens.push(coinSide.address);
  }
  pins.rewards.forEach((r, i) => {
    // A reward in one of the pool's own coins lands in the account opened for that coin above.
    if (accounts[2 + i] || opens.some((k) => k.equals(rewardRecipients[i]!))) return;
    body.push(openAta(a.owner, rewardRecipients[i]!, r.mint, r.program));
    opens.push(rewardRecipients[i]!);
  });
  // What each account this opens keeps as a deposit, sized by its own mint (170 bytes for a
  // Token-2022 coin such as BAYLA, not 165).
  const mintOf = (k: PublicKey): RawAccount | null | 'wsol' => {
    if (wsol && k.equals(wsol.ata)) return 'wsol';
    if (k.equals(tokenSide.address)) return (pair.tokenIsToken0 ? fresh.mint0 : fresh.mint1) ?? null;
    if (k.equals(coinSide.address)) return (pair.tokenIsToken0 ? fresh.mint1 : fresh.mint0) ?? null;
    return rewardMintRaw[rewardRecipients.findIndex((x) => x.equals(k))] ?? null;
  };
  const openRents = new Map<string, bigint>();
  for (const k of opens) {
    const m = mintOf(k);
    const size = m === 'wsol' ? 165 : m ? tokenAccountSize(m) : 'its mint was not read';
    if (typeof size === 'string') return notSent('build', RANGE_COPY.cannotSize(size));
    try {
      openRents.set(k.toBase58(), rentOf(await rpc.getMinimumBalanceForRentExemption(size)));
    } catch {
      return notSent('build', RANGE_COPY.readFailed);
    }
  }
  const own0 = associatedTokenAddress(pins.token0Mint, a.owner, pins.token0Program);
  const own1 = associatedTokenAddress(pins.token1Mint, a.owner, pins.token1Program);
  const positionPins: RangePositionPins = { address: a.position, nftMint, tickLower: position.tickLowerIndex, tickUpper: position.tickUpperIndex, liquidity: position.liquidity };
  body.push(
    decreaseLiquidityV2Ix({
      programId,
      nftOwner: a.owner,
      position,
      pool: { ...pool, status: 0, rewardInfos: pins.rewards.map((r) => ({ ...liveRewards.find((x) => x.tokenMint === r.mint.toBase58())! })) },
      recipientTokenAccount0: own0,
      recipientTokenAccount1: own1,
      liquidity,
      amount0Min: min0,
      amount1Min: min1,
      rewards: pins.rewards.map((r, i) => ({ vault: r.vault, recipient: rewardRecipients[i]!, mint: r.mint })),
    }),
  );
  if (kind === 'range-close') body.push(closePositionIx({ programId, nftOwner: a.owner, nftMint }));
  if (wsol) body.push(...closeWsolIxs(wsol, a.owner));

  const min = sides(pair, min0, min1);
  const quoted = sides(pair, amounts[0], amounts[1]);
  const feesSides = fees ? sides(pair, fees[0], fees[1]) : null;
  const tokenAccounts: WatchList['tokenAccounts'] = [{ account: tokenSide.address, mint: pins.tokenMint, role: 'token', decimals: pair.tokenDecimals }];
  if (wsol) tokenAccounts.push({ account: wsol.ata, mint: WSOL_MINT, role: 'wsol', decimals: 9 });
  else tokenAccounts.push({ account: coinSide.address, mint: new PublicKey(pins.quote.mint), role: 'quote', decimals: pins.quote.decimals });
  // Each reward's own account too, so the test run says what each reward pays (a reward in one
  // of the pool's coins lands in an account watched already).
  pins.rewards.forEach((r, i) => {
    const account = rewardRecipients[i]!;
    if (tokenAccounts.some((t) => t.account.equals(account))) return;
    const m = rewardMintRaw[i];
    const d = m ? decodeMintAccount(m.owner, m.data) : null;
    tokenAccounts.push({ account, mint: r.mint, ...(d?.ok ? { decimals: d.value.decimals } : {}) });
  });
  const openedRent = (pre: { tokens: Map<string, { exists: boolean }> }) =>
    opens
      .filter((k) => !(pre.tokens.get(k.toBase58())?.exists ?? false) && !(wsol && k.equals(wsol.ata) && wsol.closeAfter))
      .reduce((sum, k) => sum + (openRents.get(k.toBase58()) ?? 0n), 0n);

  const intent: RangeIntent = { kind, signer: a.owner, cfg, maxPriorityLamports: MAX_OWN_PRIORITY_LAMPORTS, pins, position: positionPins, nftMint: null };
  return buildAndSimulate(rpc, {
    kind,
    version: a.txVersion,
    body,
    extraSigners: [],
    intent,
    watch: { signer: a.owner, tokenAccounts },
    expect: (pre): Expectation => {
      const tokenRow = { account: tokenSide.address, mint: pins.tokenMint, minDelta: min.token, maxDelta: 2n ** 64n };
      // A reward account of its own only ever gains.
      const rewardRows = tokenAccounts.slice(2).map((t) => ({ account: t.account, mint: t.mint, minDelta: 0n, maxDelta: 2n ** 64n }));
      const rent = openedRent(pre);
      if (!wsol) return { maxSolOut: rent, tokens: [tokenRow, { account: coinSide.address, mint: new PublicKey(pins.quote.mint), minDelta: min.quote, maxDelta: 2n ** 64n }, ...rewardRows] };
      // SOL out of the position: closed, it arrives as plain SOL, less the deposits of accounts
      // this opens (a reward's, say), so the bound may sit below zero; kept, as wrapped SOL.
      return wsol.closeAfter
        ? { maxSolOut: rent, minSolIn: min.quote - rent, tokens: [tokenRow, { account: wsol.ata, mint: WSOL_MINT, minDelta: 0n, maxDelta: 0n }, ...rewardRows] }
        : { maxSolOut: rent, tokens: [tokenRow, { account: wsol.ata, mint: WSOL_MINT, minDelta: min.quote, maxDelta: 2n ** 64n }, ...rewardRows] };
    },
    newAccountRent: (pre) => openedRent(pre),
    summarize: (steps): TxSummary | string => {
      const problem = stepsProblem(steps, {
        own: (s) => s.kind === 'range-decrease' && s.liquidity === liquidity && s.min0 === min0 && s.min1 === min1 && s.position.equals(a.position),
        alsoClose: kind === 'range-close',
        wraps: null,
        opens,
        closes: wsol?.closeAfter ?? false,
      });
      if (problem) return problem;
      const range: TickRange = { tickLower: position.tickLowerIndex, tickUpper: position.tickUpperIndex };
      return {
        kind,
        position: a.position,
        percent: kind === 'range-close' ? 100 : a.percent,
        liquidity,
        min,
        quoted,
        fees: feesSides,
        rewards: rewardsPays,
        unwrapsWsol: wsol?.closeAfter ?? false,
        notices,
        poolLine: poolLine(pins, pair, tier, pool),
        range: rangeLine(pair, pool, range),
      };
    },
  });
}

type BandView = ReturnType<typeof decodeTickArray>;

/** The tick `t` from the bands read, or null when its band did not read. */
function tickIn(pool: PoolStateView, bands: (BandView | null)[], t: number) {
  const band = bands.find((b) => b && b.startTickIndex === getArrayStartIndex(t, pool.tickSpacing));
  const tick = band?.ticks[(t - band.startTickIndex) / pool.tickSpacing];
  return tick && tick.tick === t ? tick : null;
}

/** Each running reward and what the position is owed of it at the chain's time `now` (rewards.ts); null when that could not be worked out. */
function rewardsNow(pool: PoolStateView, p: PersonalPositionView, bands: (BandView | null)[], now: bigint | null): RewardOwed[] | null {
  return positionRewardsAt(pool, p, tickIn(pool, bands, p.tickLowerIndex), tickIn(pool, bands, p.tickUpperIndex), now);
}

/** A position's fees owed now: as of its last update, plus what built up since. Null when its bands did not read. */
function feesNow(pool: PoolStateView, p: PersonalPositionView, bands: (BandView | null)[]): [bigint, bigint] | null {
  if (p.liquidity === 0n) return [p.tokenFeesOwed0, p.tokenFeesOwed1];
  const lower = tickIn(pool, bands, p.tickLowerIndex);
  const upper = tickIn(pool, bands, p.tickUpperIndex);
  if (!lower || !upper) return null;
  try {
    const [g0, g1] = getFeeGrowthInside(lower, upper, pool.tickCurrent, pool.feeGrowthGlobal0X64, pool.feeGrowthGlobal1X64);
    return [
      calculateLatestTokenFees(p.tokenFeesOwed0, p.feeGrowthInside0LastX64, g0, p.liquidity),
      calculateLatestTokenFees(p.tokenFeesOwed1, p.feeGrowthInside1LastX64, g1, p.liquidity),
    ];
  } catch (e) {
    if (e instanceof ClmmMathError) return null;
    throw e;
  }
}

/**
 * The decoded steps must be exactly the plan. `own` matches the one range step; `alsoClose`:
 * the closing too; `wraps`: lamports wrapped, null for none; `opens`: every account opened;
 * `closes`: the wrapped-SOL account is closed. A string says what differs.
 */
export function stepsProblem(
  steps: IntentStep[],
  want: { own: (s: IntentStep) => boolean; alsoClose?: boolean; wraps: bigint | null; opens: PublicKey[]; closes: boolean },
): string | null {
  const body = bodySteps(steps);
  const range = body.filter((s) => s.kind === 'range-open' || s.kind === 'range-decrease');
  if (range.length !== 1 || !want.own(range[0]!)) return 'The range-position step in the transaction does not match what was worked out.';
  if (body.filter((s) => s.kind === 'range-close').length !== (want.alsoClose ? 1 : 0)) return 'The transaction closes a position when it should not, or does not when it should.';
  const wraps = body.filter((x) => x.kind === 'wrap-sol');
  const syncs = body.filter((x) => x.kind === 'sync-wsol').length;
  if (want.wraps === null) {
    if (wraps.length !== 0 || syncs !== 0) return 'The transaction wraps SOL when nothing needs wrapping.';
  } else if (wraps.length !== 1 || wraps[0]?.kind !== 'wrap-sol' || wraps[0].lamports !== want.wraps || syncs !== 1) {
    return 'The SOL wrapped does not match what the position takes.';
  }
  const creates = body.filter((x) => x.kind === 'create-token-account');
  const opens = (k: PublicKey) => creates.filter((x) => x.kind === 'create-token-account' && x.address.equals(k)).length === 1;
  if (creates.length !== want.opens.length || !want.opens.every(opens)) return 'The transaction opens accounts other than the ones this needs.';
  if (body.filter((x) => x.kind === 'close-wsol').length !== (want.closes ? 1 : 0)) {
    return 'The transaction closes your wrapped-SOL account when it should not, or keeps it when it should close it.';
  }
  return null;
}
