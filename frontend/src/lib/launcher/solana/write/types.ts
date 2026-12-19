// The contract between the write layer and the page that drives it.
//
// Everything a page needs to offer a launch, a trade, a graduation, a pool
// swap or a liquidity change passes through these types, and every one of them keeps
// three answers apart that this repo has collapsed before:
//
//   - we READ it and the answer is no,
//   - we READ it and the answer is yes,
//   - we COULD NOT READ it.
//
// And for a transaction, the four answers a person must never confuse:
//
//   - confirmed: it landed and did what the review said;
//   - reverted: it landed and the program refused it (nothing moved but the fee);
//   - expired: it can no longer land, so trying again is safe;
//   - unknown: it was sent and we could not find out. NEVER shown as "failed",
//     because a person told "failed" presses the button again and pays twice.
//
// There is no React here and there must not be.

import type { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import type { GlobalConfig } from '../curve/program';
import type { CurveBuyQuote, SellQuote } from '../curve/math';
import type { AmmConfigView } from '../../../solana/cpswap/program';
import type { OwnPoolQuote } from '../../../solana/cpswap/read';
import type { PriceCheck } from '../../../solana/lp/poolHealth';
import type { QuoteCoin } from '../../../solana/lp/quotes';
import type { SafetyReason } from '../../../solana/lp/tokenSafety';
import type { RangePriceCheck } from '../../../solana/clmm/priceCheck';
import type { SwapCountHint } from '../../../solana/landedCounts';

export type SolanaCluster = 'mainnet' | 'devnet' | 'localnet';

/** A cluster as the Wallet Standard names it: what a wallet is told it signs a version 1 message on. */
export type SolanaChain = `solana:${SolanaCluster}`;

/** The transaction format a wallet signs: SIMD-0385 version 1, or the legacy message. */
export type TxVersion = 'legacy' | 1;

/**
 * A version 1 message's config (SIMD-0385): what the two ComputeBudget instructions say
 * in a legacy transaction, plus the loaded-data limit it must carry (unset means 0).
 * `priorityFeeLamports` is the whole fee in lamports, never a price per unit.
 */
export interface TxConfig {
  computeUnitLimit: number;
  loadedAccountsDataSizeLimit: number;
  priorityFeeLamports: bigint;
}

/** What the wallet signs, in the format it advertised (lib/solana/v1Signer.ts). */
export type PreparedWire =
  /** Fee payer = the wallet, blockhash and compute budget set; the adapter signs it as an object. */
  | { version: 'legacy'; tx: Transaction }
  /** The exact bytes the wallet signs and the config they carry. No ComputeBudget instruction. */
  | { version: 1; bytes: Uint8Array; config: TxConfig };

/** Which programs the write path talks to, and on which cluster. */
export interface CurveWriteConfig {
  programId: PublicKey;
  cpSwapProgram: PublicKey;
  cluster: SolanaCluster;
}

/** Why the write path is configured but closed. Each renders its own sentence. */
export type GateBlock =
  | 'wrong-cluster'
  | 'launch-program-missing'
  | 'cpswap-program-missing'
  | 'protocol-not-initialized'
  | 'venue-mismatch'
  | 'venue-not-configured'
  | 'unreadable';

/**
 * The two cp-swap prerequisites a graduation needs that are NOT in `global`.
 * `null` = could not read, which is not the same as "missing".
 */
export interface GraduationReadiness {
  /** cp-swap's permission PDA for the launch program's migration authority. */
  permission: boolean | null;
  /** cp-swap's hard-coded create-pool-fee WSOL account. */
  createPoolFeeReceiver: boolean | null;
}

export type WriteGate =
  /** No write configuration at all: today's read-only page. */
  | { kind: 'off' }
  | { kind: 'blocked'; reason: GateBlock; detail: string }
  | {
      kind: 'open';
      cfg: CurveWriteConfig;
      global: GlobalConfig;
      ammConfig: AmmConfigView;
      ammConfigAddress: PublicKey;
      /** `global.paused`. Create, buy and graduate stop; sell and pool swaps do not. */
      paused: boolean;
      graduation: GraduationReadiness;
    };

export type OpenGate = Extract<WriteGate, { kind: 'open' }>;

/**
 * Whether adding or removing liquidity may be offered. Read from the cluster and the
 * pool program only: never the launch program, `global` or a fee tier, so nothing
 * about the launch program can close the way out of a pool (spec D2).
 */
export type LpGate =
  /** LP's own switch is off, or there is no write configuration. */
  | { kind: 'off' }
  | { kind: 'blocked'; reason: GateBlock; detail: string }
  /** `mode` 'withdraw-only': removing works, adding is paused. */
  | { kind: 'open'; cfg: CurveWriteConfig; mode: 'on' | 'withdraw-only' };

export type LpOpenGate = Extract<LpGate, { kind: 'open' }>;

/**
 * Whether the swap page may trade in one of our pools. The same two reads as `LpGate`
 * (the cluster and the pool program) and nothing else: no switch of LP's or the launch
 * program's decides it.
 */
export type SwapGate = { kind: 'off' } | { kind: 'blocked'; reason: GateBlock; detail: string } | { kind: 'open'; cfg: CurveWriteConfig };

export type SwapOpenGate = Extract<SwapGate, { kind: 'open' }>;

/** The public fee tier's terms a person is shown before opening a pool, and that prepare re-checks. */
export type TierTerms = Pick<AmmConfigView, 'createPoolFee' | 'tradeFeeRate' | 'protocolFeeRate' | 'fundFeeRate' | 'creatorFeeRate'>;

/**
 * The public fee tier (tier 1), as read for opening a pool. Separate from `LpGate`:
 * nothing here can close or open adding and removing liquidity (spec N3).
 */
export type TierState =
  | { kind: 'ready'; address: PublicKey; config: AmmConfigView }
  /** No account there: the vault has not created the tier yet. */
  | { kind: 'not-open'; address: PublicKey }
  /** The tier's `disable_create_pool` is on. */
  | { kind: 'switched-off'; address: PublicKey; config: AmmConfigView }
  /** Its fee to open is above this site's ceiling. */
  | { kind: 'fee-too-high'; address: PublicKey; config: AmmConfigView; limit: bigint }
  /** Something is there, but not the pool program's tier 1 (wrong owner, undecodable, another index). */
  | { kind: 'not-a-tier'; address: PublicKey; detail: string }
  | { kind: 'unread'; address: PublicKey; detail: string };

/** The pool program's fee account for openings: it must be a native wrapped-SOL account, or every opening fails. */
export type FeeAccountState =
  | { kind: 'ready' }
  | { kind: 'missing' }
  | { kind: 'not-wsol'; detail: string }
  | { kind: 'unread'; detail: string };

export interface CreateFacts {
  tier: TierState;
  feeAccount: FeeAccountState;
}

export interface ActionAvailability {
  create: boolean;
  buy: boolean;
  sell: boolean;
  migrate: boolean;
  poolSwap: boolean;
}

/**
 * Adding and removing liquidity in one of our cp-swap pools, and opening a new one.
 * `lp-restart`: adding to an almost empty pool at the market price (restart.ts): a
 * top-up, the deposit and a check-back withdrawal in one transaction.
 */
export type LpKind = 'lp-deposit' | 'lp-withdraw' | 'lp-create' | 'lp-restart';

/**
 * The venue's range program (solana/tegridy-clmm): opening a position with its Token-2022
 * NFT, taking some or all of its liquidity out (or none: that is how its fees are
 * collected), taking everything out and closing it, `range-create`: opening a new pool and
 * its first position in one transaction, and `range-swap`: the swap page's swap in one of
 * its pools.
 */
export type RangeKind = 'range-open' | 'range-remove' | 'range-close' | 'range-create' | 'range-swap';

/**
 * `pool-buy` / `pool-sell`: a graduated launch's own pool, from its launch page.
 * `venue-swap`: any pool of ours for the pair, found by address, from the swap page.
 * `split-swap`: one order cut between a pool of ours and the aggregator, in one transaction.
 */
export type TxKind = 'create' | 'buy' | 'sell' | 'migrate' | 'pool-buy' | 'pool-sell' | 'venue-swap' | 'split-swap' | LpKind | RangeKind;

/**
 * What a watched token account is, so the review can name it and print it in its
 * own mint's decimals. `treasury` is the platform treasury's account (create: the
 * reserve arriving); `workshop` is the island Workshop's $BAYLA account (create: the
 * plant's half); the rest are the signer's own. No role = the signer's token.
 * `quote` is the signer's account for a pool's pairing coin when that coin is not SOL
 * (USDC, BAYLA); SOL's is `wsol`.
 */
export type TokenRole = 'treasury' | 'workshop' | 'lp' | 'wsol' | 'quote' | 'token';

/**
 * One instruction of the FINAL transaction, decoded back out of its bytes.
 *
 * The review screen is built from these, not from the values the builder was
 * handed, so what a person reads is what the transaction actually encodes. If an
 * instruction cannot be decoded into one of these shapes the transaction is
 * refused before any wallet sees it (see `intent.ts`).
 */
export type IntentStep =
  | { kind: 'compute-limit'; units: number }
  | { kind: 'compute-price'; microLamports: bigint }
  | { kind: 'create-mint-account'; mint: PublicKey; lamports: bigint }
  | { kind: 'init-mint'; mint: PublicKey; decimals: number }
  | { kind: 'create-metadata'; mint: PublicKey; name: string; symbol: string; uri: string }
  | {
      kind: 'create-launch';
      mint: PublicKey;
      /** Receives the platform reserve inside the instruction: `global.fee_recipient`, read from chain. */
      feeRecipient: PublicKey;
      /** Its token account for this mint, where the reserve lands (created by the creator if missing). */
      treasuryToken: PublicKey;
    }
  | { kind: 'create-token-account'; owner: PublicKey; mint: PublicKey; address: PublicKey }
  | {
      kind: 'curve-buy';
      mint: PublicKey;
      maxLamportsIn: bigint;
      minTokensOut: bigint;
      creator: PublicKey;
      feeRecipient: PublicKey;
    }
  | {
      kind: 'curve-sell';
      mint: PublicKey;
      tokensIn: bigint;
      minLamportsOut: bigint;
      creator: PublicKey;
      feeRecipient: PublicKey;
    }
  | { kind: 'migrate'; mint: PublicKey; pool: PublicKey; creator: PublicKey; feeRecipient: PublicKey }
  | { kind: 'wrap-sol'; lamports: bigint }
  | { kind: 'sync-wsol' }
  | {
      kind: 'pool-swap';
      pool: PublicKey;
      inputMint: PublicKey;
      outputMint: PublicKey;
      amountIn: bigint;
      minimumAmountOut: bigint;
    }
  | { kind: 'close-wsol' }
  /** The plant, half 1: $BAYLA burned from the signer's own $BAYLA account (create only). */
  | { kind: 'plant-burn'; account: PublicKey; mint: PublicKey; amount: bigint }
  /** The plant, half 2: $BAYLA sent from that account to the island's Workshop (create only). */
  | { kind: 'plant-transfer'; from: PublicKey; to: PublicKey; mint: PublicKey; amount: bigint }
  /** cp-swap `deposit`: exactly `lpAmount` pool shares, at most `max0` / `max1` of each side. */
  | { kind: 'pool-deposit'; pool: PublicKey; lpAmount: bigint; max0: bigint; max1: bigint }
  /** cp-swap `withdraw`: `lpAmount` pool shares out of `lpAccount`, at least `min0` / `min1` back. */
  | { kind: 'pool-withdraw'; pool: PublicKey; lpAccount: PublicKey; lpAmount: bigint; min0: bigint; min1: bigint }
  /**
   * A restart's top-up (restart.ts): `amount` of `mint` from the signer's own account for it
   * straight into `vault`, that coin's vault in `pool`. Only a restart holds one.
   */
  | { kind: 'pool-topup'; pool: PublicKey; mint: PublicKey; vault: PublicKey; amount: bigint }
  /**
   * cp-swap `initialize`: open `pool` on fee tier `ammConfig` (always tier 1) with exactly
   * `init0` / `init1`. Its open time is always 0 (the decoder refuses any other), so it is
   * not carried.
   */
  | { kind: 'pool-create'; pool: PublicKey; ammConfig: PublicKey; init0: bigint; init1: bigint }
  /** cp-swap `create_lp_metadata` after an opening: `lpMint`, the share token of `pool`, gets its name record. */
  | { kind: 'pool-name'; pool: PublicKey; lpMint: PublicKey }
  /**
   * Range program `open_position_with_token22_nft`, decoded: `liquidity` in `pool` between
   * the two ticks, its NFT `nftMint`, at most `max0` / `max1` taken. No base side: the
   * program refuses the opening when either coin would pass its maximum.
   */
  | { kind: 'range-open'; pool: PublicKey; nftMint: PublicKey; tickLower: number; tickUpper: number; liquidity: bigint; max0: bigint; max1: bigint }
  /** Range program `create_pool`: `pool` opened on fee tier `ammConfig` at `sqrtPriceX64`, its 0.5 SOL fee paid to the vault. Open time is always 0. */
  | { kind: 'range-create-pool'; pool: PublicKey; ammConfig: PublicKey; sqrtPriceX64: bigint }
  /** Range program `decrease_liquidity_v2`: `liquidity` out of `position` (0 = fees only), at least `min0` / `min1` back, plus its fees. */
  | { kind: 'range-decrease'; pool: PublicKey; position: PublicKey; liquidity: bigint; min0: bigint; min1: bigint }
  /** Range program `close_position`: the NFT burned, the record closed, their deposits back to the owner. */
  | { kind: 'range-close'; position: PublicKey; nftMint: PublicKey }
  /** A swap in a range pool: exact in, no price limit, the floor on what comes out. */
  | { kind: 'range-swap'; pool: PublicKey; inputMint: PublicKey; outputMint: PublicKey; amountIn: bigint; minimumAmountOut: bigint }
  /**
   * The aggregator's leg of a split: its one swap, read from its own bytes. `minimumAmountOut`
   * is the floor its program enforces: quotedOut less its slippage.
   */
  | { kind: 'aggregator-swap'; inputMint: PublicKey; outputMint: PublicKey; amountIn: bigint; quotedOut: bigint; slippageBps: number; feeBps: number; minimumAmountOut: bigint };

export type TxSummary =
  | {
      kind: 'create';
      mint: PublicKey;
      creator: PublicKey;
      name: string;
      symbol: string;
      uri: string;
      decimals: 6;
      /**
       * The creator's own first buy, in the same transaction. `minTokensOut` equals
       * the quote EXACTLY: nothing can trade between `create_launch` and this buy,
       * so there is no slippage to allow for.
       */
      openingBuy: { maxLamportsIn: bigint; minTokensOut: bigint; quote: CurveBuyQuote } | null;
      /**
       * The platform reserve `create_launch` pays to the treasury in this same
       * transaction. `amount` is computed from the settings read just now, and the
       * test run must show exactly that many tokens arriving in `treasuryToken`.
       */
      platformReserve: {
        amount: bigint;
        bps: bigint;
        /** `global.fee_recipient`, read from chain. Called a multisig only when it is the known vault. */
        recipient: PublicKey;
        treasuryToken: PublicKey;
      } | null;
      /**
       * Rent the creator pays for the treasury's token account, in lamports, read from
       * the cluster (never a constant). `0n` when that account already exists.
       */
      treasuryAccountRent: bigint;
      /**
       * The plant this same transaction pays (island ruling 2), read back out of its
       * bytes: `burned` is destroyed and `toWorkshop` reaches `workshopAccount`, both
       * from `from`, the creator's own $BAYLA account. Amounts in $BAYLA base units.
       */
      plant: {
        total: bigint;
        burned: bigint;
        toWorkshop: bigint;
        from: PublicKey;
        workshopAccount: PublicKey;
        mint: PublicKey;
        decimals: 6;
      };
    }
  | {
      kind: 'buy';
      mint: PublicKey;
      /** What the signed instruction lets the program take: the most this buy can cost. */
      maxLamportsIn: bigint;
      /** The amount the person typed. Above `maxLamportsIn` only when the buy fills the curve. */
      requestedLamports: bigint;
      minTokensOut: bigint;
      quote: CurveBuyQuote;
      /** The buy reaches the curve's ceiling, so `maxLamportsIn` is capped at what the curve can take, below `requestedLamports`. */
      fillsCurve: boolean;
      /** `null` when it could not be computed; never shown as 0. */
      priceImpactBps: bigint | null;
      /** How the fee inside `quote.feeLamports` is meant to split. Either leg can be folded or waived on chain (see `feeSplit`). */
      feeSplit: FeeSplitView;
    }
  | {
      kind: 'sell';
      mint: PublicKey;
      tokensIn: bigint;
      minLamportsOut: bigint;
      quote: SellQuote;
      /** `null` when it could not be computed; never shown as 0. */
      priceImpactBps: bigint | null;
      feeSplit: FeeSplitView;
    }
  | { kind: 'migrate'; mint: PublicKey; pool: PublicKey }
  | {
      kind: 'pool-buy' | 'pool-sell';
      mint: PublicKey;
      pool: PublicKey;
      amountIn: bigint;
      minimumAmountOut: bigint;
      quote: OwnPoolQuote;
      /** True when the transaction closes the wrapped-SOL account, so SOL comes back as plain SOL. */
      unwrapsWsol: boolean;
    }
  | VenueSwapSummary
  | SplitSwapSummary
  | LpDepositSummary
  | LpWithdrawSummary
  | LpCreateSummary
  | RangeSummary
  | RangeCreateSummary
  | RangeSwapSummary;

/** A range pool and its fee tier, as the review names them. From the builder's own fresh read. */
export interface RangePoolLine {
  pool: PublicKey;
  /** The pool's highest fee per million (a dynamic fee's top), or null when its fee is the tier's alone. */
  feeCeiling: number | null;
  tokenMint: PublicKey;
  tokenDecimals: number;
  quote: QuoteCoin;
  tokenIsToken0: boolean;
  /** Per million of each swap, and per million OF THAT FEE to the venue's accounts (protocol plus fund). */
  tradeFeeRate: number;
  venueShareRate: number;
  /** The tier's two parts of that share, per million of the fee, and the wallets that collect them. */
  protocolFeeRate: number;
  fundFeeRate: number;
  owner: string;
  fundOwner: string;
}

/** The range, in the pool's ticks and as prices (whole coin per whole token), lowest first. */
export interface RangeLine {
  tickLower: number;
  tickUpper: number;
  minPrice: number;
  maxPrice: number;
  /** What the range holds at the price now: it earns only while it holds both. */
  holds: 'both' | 'token-only' | 'coin-only';
}

/** One reward a take-out pays, as the program pays it (decrease_liquidity.rs collect_rewards). */
export interface RangeRewardPaid {
  mint: PublicKey;
  /** Owed at the chain's clock. */
  owed: bigint;
  /** What leaves the reward's vault: what is owed, or what the vault holds if that is less. */
  amount: bigint;
  decimals: number | null;
  /** True when the coin takes its own fee out of each transfer, so less than `amount` arrives; null when its mint did not read. */
  feeOnTransfer: boolean | null;
}

export type RangeSummary =
  | ({
      kind: 'range-open';
      nftMint: PublicKey;
      /** Decoded from the bytes, in token and coin base units. */
      max: { token: bigint; quote: bigint };
      /** What the fresh read says the program will take now. */
      quoted: { token: bigint; quote: bigint };
      /** The deposits this opening pays (the position, its NFT, any new price band); shown, never a fee. */
      rentLamports: bigint;
      unwrapsWsol: boolean;
      /** About the signer's own accounts: the review's own lines. */
      notices: string[];
      /** The price check's words, said first on the review (a price off the market, no market, a read that failed). */
      warnings: string[];
      /** The pool's price against the outside one, read fresh (clmm/priceCheck.ts): a run past 3% shows the review again. */
      price: RangePriceCheck;
    } & { poolLine: RangePoolLine; range: RangeLine })
  | ({
      kind: 'range-remove' | 'range-close';
      position: PublicKey;
      /** The share of the position's liquidity taken out: 0 collects fees only. */
      percent: number;
      liquidity: bigint;
      /** Decoded from the bytes. */
      min: { token: bigint; quote: bigint };
      /** What the fresh read says comes back now, before fees. */
      quoted: { token: bigint; quote: bigint };
      /** Fees owed now, from the fresh read; null when they could not be worked out. */
      fees: { token: bigint; quote: bigint } | null;
      /** Each reward this pays. Empty when it pays none; null when that could not be worked out. */
      rewards: RangeRewardPaid[] | null;
      unwrapsWsol: boolean;
      notices: string[];
    } & { poolLine: RangePoolLine; range: RangeLine });

/** A new range pool and its first position, opened in one transaction. */
export type RangeCreateSummary = {
  kind: 'range-create';
  nftMint: PublicKey;
  /** Decoded from the bytes: the pool opens at this price, so the first position takes exactly these. */
  max: { token: bigint; quote: bigint };
  /** The opening price, coin per whole token, from the sqrt price in the bytes. */
  startPrice: number;
  /** The program's fee to open a pool, and the wallet it pays. */
  createFee: bigint;
  feeReceiver: PublicKey;
  /** Deposits that never come back: the pool, its two vaults, price record and far-band map, and its new price bands. */
  neverBack: bigint;
  /** Deposits that come back when the position is closed: its record, its NFT and the NFT's account. */
  backOnClose: bigint;
  unwrapsWsol: boolean;
  notices: string[];
  /** A freezable coin's lines. A price off the market, no market and a read that failed are refused, never warned. */
  warnings: string[];
  /** The opening price against the outside one, read fresh: built only when it agrees. */
  price: RangePriceCheck;
} & { poolLine: RangePoolLine; range: RangeLine };

/**
 * A swap in one of our range pools, as the review shows it. The amounts are decoded from
 * the prepared transaction's bytes; `quotedOut` is from the fresh read it was built on.
 */
export interface RangeSwapSummary {
  kind: 'range-swap';
  poolLine: RangePoolLine;
  /** True when the coin is paid in and the token comes out; false the other way round. */
  paysCoin: boolean;
  amountIn: bigint;
  minimumAmountOut: bigint;
  quotedOut: bigint;
  /** The price bands the swap may walk through, from the fresh quote. */
  bandsCrossed: number;
  /** The pool's `fee_on` for this direction: the fee comes out of what is paid in, or out of what comes out. */
  feeOnInput: boolean;
  /** What the aggregator was seen to pay for the same trade: the swap was held to it. */
  aggregator: AggregatorSeen;
  unwrapsWsol: boolean;
  wsolHeldBefore: bigint;
  notices: string[];
}

/**
 * What the aggregator answered for the trade a swap in our own pool was compared with.
 * Four answers a review must not blur: it quoted (`out` in the output's base units, `now`,
 * or `earlier` when the figure on screen stood in), it has no route, it could not be
 * asked at all, and `refused`: it quoted `out`, more than our pool, but the transaction this
 * site would send for that quote failed its own test run, so it was never a route to take.
 * `earlier`: that test run was an earlier press's, and this one could not check it again.
 * `why`: the cause that test run gave, as a sentence for the trader (jupiterFeeRetry.ts).
 */
export type AggregatorSeen =
  | { kind: 'quoted'; out: bigint; when: 'now' | 'earlier' }
  | { kind: 'no-route' }
  | { kind: 'unreachable' }
  | { kind: 'refused'; out: bigint; earlier?: true; why?: string }
  /** Its test run could not run on our side, press after press: it was not sent, and holds the pool to nothing. */
  | { kind: 'unchecked'; out: bigint };

/**
 * A swap in one of our pools, as the review shows it. The amounts are decoded from the
 * prepared transaction's bytes; the quote is from the fresh read it was built on.
 */
export interface VenueSwapSummary {
  kind: 'venue-swap';
  pool: PublicKey;
  origin: PoolPins['origin'];
  /** The pool's own fee tier, read while preparing. Never null: prepare refuses without it. */
  config: AmmConfigView;
  tokenMint: PublicKey;
  tokenDecimals: number;
  /** The pool's pairing coin. The other side of the trade is the token. */
  coin: QuoteCoin;
  /** True when the coin is paid in and the token comes out; false the other way round. */
  paysCoin: boolean;
  amountIn: bigint;
  minimumAmountOut: bigint;
  quoted: OwnPoolQuote;
  /** What the aggregator was seen to pay for the same trade: the swap was held to it. */
  aggregator: AggregatorSeen;
  /** The token's own transfer fee on this swap (`quoted.transferFees`, on the token's side); null or absent when it takes none. */
  transferFee?: TokenTransferFee | null;
  /** True when the wrapped-SOL account is closed at the end. Always false when the coin is not SOL. */
  unwrapsWsol: boolean;
  wsolHeldBefore: bigint;
  notices: string[];
}

/**
 * One order cut between a pool of ours and the aggregator, as the review shows it. Each
 * leg's amounts are decoded from the prepared bytes; `ownOnly` and `aggregatorOnly` are
 * what each venue quoted for the WHOLE order just before it was built: the split was held
 * to pay more than both, and than `rangeOnly` (our best range pool, as the form showed it).
 */
export interface SplitSwapSummary {
  kind: 'split-swap';
  own: Omit<VenueSwapSummary, 'kind' | 'aggregator' | 'unwrapsWsol' | 'wsolHeldBefore' | 'notices'>;
  aggregator: {
    label: string;
    amountIn: bigint;
    quotedOut: bigint;
    minimumAmountOut: bigint;
    /** The venue's fee on this leg, in basis points (0 when none is taken). */
    feeBps: number;
    /** The venues the aggregator routes this leg through, as it names them. */
    via: string[];
  };
  /** What each venue quoted for the whole order, just before this was built. */
  ownOnly: bigint;
  aggregatorOnly: bigint;
  /** Our best range pool's quote for the whole order, as the form showed it; 0n when none quoted. */
  rangeOnly: bigint;
  unwrapsWsol: boolean;
  wsolHeldBefore: bigint;
  notices: string[];
}

/**
 * A token's own transfer fee on one transaction (lp/transferFee.ts), from the builder's
 * fresh read: its rate at the network's epoch, and what it keeps back of the token's side
 * here, at the amounts the review shows. The token keeps it for its fee collector; neither
 * the pool nor the venue sees it.
 */
export interface TokenTransferFee {
  rate: string;
  kept: bigint;
}

/**
 * A price more than 3% from what it was checked against, from the builder's fresh reads.
 * `diff` is the fraction above (positive) or below (negative) that reference. `lossQuote`
 * is what arbitrage is ESTIMATED to take at the amounts going in, in the pairing coin's
 * base units, rounded up: an upper bound, for display only. Null = it could not be worked
 * out, which is said as such and never shown as 0.
 */
export interface PriceGap {
  diff: number;
  lossQuote: bigint | null;
}

/**
 * Adding liquidity, as the review shows it. Every amount comes from the prepared
 * transaction: `max` is decoded from its bytes, `quoted` is the cost worked out from
 * the fresh read it was built on.
 */
export interface LpDepositSummary {
  kind: 'lp-deposit';
  pool: PublicKey;
  origin: PoolPins['origin'];
  /** The pool's fee tier as read while preparing; `null` = not read (display only). */
  config: AmmConfigView | null;
  /**
   * The pool's own creator-fee switch (cp-swap `enable_creator_fee`), from the same fresh
   * read: whether a trade on it pays the tier's creator fee on top of the trade fee.
   */
  enableCreatorFee: boolean;
  tokenMint: PublicKey;
  tokenDecimals: number;
  /** The coin the token is paired with. Every `quote` amount below is in ITS base units. */
  quote: QuoteCoin;
  quoteIsToken0: boolean;
  lpAmount: bigint;
  lpDecimals: number;
  /** What leaves the wallet at the fresh snapshot: the ceiling cost, plus the token's transfer fee on top. */
  quoted: { quote: bigint; token: bigint };
  /** Decoded from the bytes. */
  max: { quote: bigint; token: bigint };
  /** The token's transfer fee inside `quoted.token`; null or absent when it takes none. */
  transferFee?: TokenTransferFee | null;
  /** The other side's maximum was lowered to what the wallet holds. */
  limitedByBalance: 'none' | 'quote' | 'token';
  /** Display only. */
  sharePct: { before: number; after: number };
  /**
   * The fresh price check. A deposit is built when it agrees, and also when it disagrees
   * or has nothing to be compared with (`no-market`): those two are said in `warnings`.
   */
  price: PriceCheck;
  tokenWarnings: SafetyReason[];
  /**
   * What the review must say before this is signed: plain sentences, any amount already
   * in the pool's own coin. From the builder's own fresh reads, never from what the form
   * showed. Always there; empty when there is nothing to warn of.
   */
  warnings: string[];
  /** Set when the pool's price is off what it was checked against; null when it is not. */
  priceGap: PriceGap | null;
  /**
   * True when the wrapped-SOL account is closed at the end, so unused SOL comes back as
   * plain SOL. Always false for a pool paired with another coin: nothing is wrapped.
   */
  unwrapsWsol: boolean;
  wsolHeldBefore: bigint;
  notices: string[];
  /** Set on a restart of an almost empty pool (restart.ts); absent on an ordinary deposit. */
  restart?: LpRestartFacts;
}

/**
 * What a restart adds to the deposit's review. Amounts by side, in each side's own base
 * units. `topUp` and the check-back's `checkLp` / `checkMin` are decoded from the bytes.
 */
export interface LpRestartFacts {
  /** The market price the pool is set to: whole pairing coins per whole token. */
  perToken: number;
  /** When the shared list read that price; absent for a fresh read. */
  readAtMs?: number;
  /** What leaves the wallet for the top-up. It stays in the pool for good. */
  topUp: { quote: bigint; token: bigint };
  /** What the top-up is worth at that price, in the pairing coin's base units. Display only. */
  costQuote: bigint;
  /** The check-back: these shares come straight back out, paying at least `checkMin`. */
  checkLp: bigint;
  checkMin: { quote: bigint; token: bigint };
  /** What the check-back pays at the fresh read. Display only. */
  checkOut: { quote: bigint; token: bigint };
  /** The shares the wallet keeps: the deposit's less the check-back's. */
  keep: bigint;
}

/** Removing liquidity, as the review shows it. `min` is decoded from the bytes. */
export interface LpWithdrawSummary {
  kind: 'lp-withdraw';
  pool: PublicKey;
  origin: PoolPins['origin'];
  config: AmmConfigView | null;
  tokenMint: PublicKey;
  tokenDecimals: number;
  /** The coin the token is paired with. Every `quote` amount below is in ITS base units. */
  quote: QuoteCoin;
  quoteIsToken0: boolean;
  lpAccount: PublicKey;
  lpAmount: bigint;
  lpDecimals: number;
  heldBefore: bigint;
  /** Every pool share the account held. */
  all: boolean;
  keep: bigint;
  /** What reaches the wallet at the fresh snapshot: the floor payout, less the token's transfer fee. */
  quoted: { quote: bigint; token: bigint };
  min: { quote: bigint; token: bigint };
  /** What the token's transfer fee keeps back of its payout; null or absent when it takes none. */
  transferFee?: TokenTransferFee | null;
  tokenAccount: PublicKey;
  /** What opening the token account costs; `0n` when it exists. */
  tokenAccountRent: bigint;
  /**
   * A pool paired with a coin that is not SOL pays that coin into the signer's own
   * account for it: the account, and what opening it costs (`0n` when it exists).
   * Null for a SOL pool, whose SOL comes back through the wrapped-SOL account.
   */
  quoteAccount: { address: PublicKey; rent: bigint } | null;
  unwrapsWsol: boolean;
  /** A claim (Claim fees): the shares given back are the position's fee growth alone. */
  claim?: true;
  notices: string[];
}

/**
 * Opening a new pool on the public fee tier, as the review shows it. Every amount comes
 * from the prepared transaction: `put` is decoded from its bytes, the rents and the fee
 * were read while preparing.
 */
export interface LpCreateSummary {
  kind: 'lp-create';
  pool: PublicKey;
  /** `standard`: the pool's standard address for tier 1. `other`: a fresh key made in this browser. */
  origin: 'standard' | 'other';
  /** Tier 1 as read while preparing. Never null: prepare refuses without it. */
  config: AmmConfigView;
  tokenMint: PublicKey;
  tokenDecimals: number;
  /** The coin the token is paired with. Every `quote` amount below is in ITS base units. */
  quote: QuoteCoin;
  quoteIsToken0: boolean;
  /** Decoded from the bytes: exactly what leaves the wallet. */
  put: { quote: bigint; token: bigint };
  /** What the token's transfer fee keeps back of `put.token`, so the pool holds the rest; null or absent when it takes none. */
  transferFee?: TokenTransferFee | null;
  /** isqrt of what reaches the two vaults, the pool's whole share count; `lpAmount` = supply − 100. */
  supply: bigint;
  lpAmount: bigint;
  lpDecimals: 9;
  /** What the 100 locked shares are worth at the opening amounts (display). */
  locked: { quote: bigint; token: bigint };
  createFee: bigint;
  feeReceiver: PublicKey;
  /** Read while preparing: the pool's own accounts (never returned), the opener's pool-share account (refundable). */
  rents: { neverRefunded: bigint; lpAccount: bigint };
  /**
   * The new share token's name record, made in the same transaction: its deposit (read
   * while preparing) stays in the record for good, and Metaplex keeps its fee for making
   * a record. Both are paid by the opener; the team gets neither.
   */
  nameRecord: { rent: bigint; metaplexFee: bigint };
  /**
   * The fresh opening check, against 'outside'. An opening is built when it agrees, and
   * also when it disagrees or has nothing to be compared with (`no-market`): those two
   * are said in `warnings`.
   */
  price: PriceCheck;
  tokenWarnings: SafetyReason[];
  /**
   * What the review must say before this is signed: plain sentences, any amount already
   * in the pool's own coin. From the builder's own fresh reads, never from what the form
   * showed. Always there; empty when there is nothing to warn of.
   */
  warnings: string[];
  /** Set when the opening price is off the market price; null when it is not. */
  priceGap: PriceGap | null;
  unwrapsWsol: boolean;
  wsolHeldBefore: bigint;
  notices: string[];
}

/**
 * The trade fee's SCHEDULED split. The program pays the creator's share to the
 * creator and the rest to the fee recipient, EXCEPT that a leg which would leave
 * its receiver below rent is folded (creator into platform) or waived (platform,
 * never charged to the trader). So `creator` is the most the creator can receive,
 * but `platform` is NOT a ceiling: with the creator leg folded, the platform can
 * receive all of `total`. The trader never pays more than `total`.
 */
export interface FeeSplitView {
  total: bigint;
  creator: bigint;
  platform: bigint;
}

/**
 * What the simulation of the FINAL transaction says happens to the signer's own
 * balances. Shown on the review screen and checked against the summary: if these
 * disagree with what the screen says, the action is blocked.
 */
export interface SimulatedEffect {
  /** Change in the signer's SOL balance, in lamports (negative = leaves the wallet). */
  signerLamportsDelta: bigint;
  /**
   * Change in each watched token account, with the watch entry's `role` and
   * `decimals` copied across. Without `role` it is the signer's own token;
   * `role: 'treasury'` is the platform treasury's (create: the reserve arriving), and
   * `role: 'workshop'` the island Workshop's $BAYLA account (create: the plant's half).
   */
  tokenDeltas: Array<{ mint: PublicKey; account: PublicKey; delta: bigint; role?: TokenRole; decimals?: number }>;
  /** Change in each watched wallet's SOL (`WatchList.solAccounts`), in lamports. */
  solDeltas?: Array<{ account: PublicKey; delta: bigint }>;
  /**
   * The SOL each `WatchList.mayOpen` account holds after the run, when it held none before:
   * the deposit a step opening it took. 0 for one still unopened, or one that already existed.
   * `size`: its data, in bytes, for its rent. `notOpened`: SOL reached it, but it is not an
   * account opened for the signer (prepare.ts notOpenedFor), and why: refused, never a deposit.
   */
  opened?: Array<{ account: PublicKey; deposit: bigint; size?: number; notOpened?: string }>;
}

export interface PreparedTx {
  kind: TxKind;
  /** Who signs and pays: the connected wallet. */
  payer: PublicKey;
  wire: PreparedWire;
  /**
   * `create`: the fresh mint keypair. `lp-create` on a one-off address: the new pool's
   * keypair. Memory only. Everything else: none.
   */
  extraSigners: Keypair[];
  blockhash: string;
  lastValidBlockHeight: number;
  /** Serialized size in bytes (Solana's limit: 1,232 legacy, 4,096 version 1). */
  sizeBytes: number;
  simulation: { unitsConsumed: number; logs: string[] };
  fees: {
    /** 5,000 lamports per signature. */
    baseLamports: bigint;
    priorityLamports: bigint;
    /** False when the recent-fee read failed and the priority price was set to 0. Say so on screen. */
    priorityFeeRead: boolean;
    /** Rent for accounts this transaction creates that we know the size of. Most comes back only if they are closed. */
    newAccountRentLamports: bigint;
  };
  /** The final transaction's instructions, decoded back out of its bytes. */
  steps: IntentStep[];
  simulated: SimulatedEffect;
  summary: TxSummary;
  /** Internal: what `submitPrepared` re-checks if the wallet hands back a different message. Do not render. */
  check: PreparedCheck;
}

/** Opaque to the page. Carried so the post-signature check reuses the pre-signature rules. */
export interface PreparedCheck {
  intent: IntentContext;
  expect: Expectation;
  /** Instructions after the two compute-budget ones, exactly as built. */
  body: Array<{ programId: string; keys: Array<[string, boolean, boolean]>; data: string }>;
  /** Signer + token accounts whose post-simulation state is compared with the summary. */
  watch: WatchList;
  /** Their balances before, read while preparing. */
  pre: PreState;
}

/** What was on chain before the transaction, for the accounts the check watches. */
export interface PreState {
  signerLamports: bigint;
  tokens: Map<string, PreToken>;
  /** Each watched wallet's SOL before (`WatchList.solAccounts`, then `WatchList.mayOpen`). */
  sol?: Map<string, bigint>;
}

/**
 * One watched token account before the transaction. `lamports` and `nativeReserve`
 * matter for wrapped SOL: a sync turns every lamport above the reserve and the
 * balance into balance, so the check needs both to know what a sync may add
 * (`syncCredit` in wsol.ts). `nativeReserve` is null for an account that is not native.
 * `exists: false` with `lamports` above 0 is an address that only holds SOL someone sent
 * it (`opened` in wsol.ts): no account yet, so no balance, but whoever opens an account
 * there pays only what is missing from its deposit (the opening's SOL row counts this).
 */
export interface PreToken {
  exists: boolean;
  amount: bigint;
  lamports: bigint;
  nativeReserve: bigint | null;
}

/**
 * What `intent.ts` needs to judge a transaction for one signer: a launch-program
 * transaction (`CurveIntent`), or adding or removing liquidity (`PoolIntent`).
 */
export type IntentContext = CurveIntent | PoolIntent | SwapIntent | RangeIntent;

/**
 * A range pool, as checked while preparing (write/range.ts `rangePins`): the pool, its
 * tier, vaults, mints and their programs read in one fresh read, every one also derived or
 * cross-checked, and the pairing coin looked up in the site's own list.
 */
export interface RangePins {
  program: PublicKey;
  address: PublicKey;
  ammConfig: PublicKey;
  observation: PublicKey;
  tickSpacing: number;
  token0Mint: PublicKey;
  token1Mint: PublicKey;
  token0Program: PublicKey;
  token1Program: PublicKey;
  vault0: PublicKey;
  vault1: PublicKey;
  tokenMint: PublicKey;
  tokenProgram: PublicKey;
  quote: QuoteCoin;
  quoteIsToken0: boolean;
  /** The pool's rewards, in its order, when they can be collected; each collected into the signer's own account. */
  rewards: Array<{ vault: PublicKey; mint: PublicKey; program: PublicKey }>;
  status: number;
}

/** A range position, as read and checked while preparing. */
export interface RangePositionPins {
  address: PublicKey;
  nftMint: PublicKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
}

export interface RangeIntent {
  kind: RangeKind;
  signer: PublicKey;
  cfg: CurveWriteConfig;
  maxPriorityLamports: bigint;
  pins: RangePins;
  /** The position changed (remove, close), or the new one's NFT mint (open): a fresh key that signs. */
  position: RangePositionPins | null;
  nftMint: PublicKey | null;
  /** A swap only: the mint paid in, and the bands (and far-band map) its quote walks, in order. */
  swap?: { inputMint: PublicKey; bands: PublicKey[]; extension: PublicKey | null };
  /** An opening's liquidity, planned from the fresh read: the only liquidity it may name. */
  openLiquidity?: bigint;
  /** A new pool only: the opening price it is created at, the only one it may name. */
  create?: { sqrtPriceX64: bigint };
}

/** A launch, a curve trade, a graduation or a launch pool's swap. Every field it had before liquidity stays required. */
export interface CurveIntent {
  /**
   * What this transaction is for. Each kind may call only its own programs: a create
   * never reaches the pool program, a curve trade never reaches Token Metadata.
   */
  kind: Exclude<TxKind, LpKind | 'venue-swap' | 'split-swap'>;
  signer: PublicKey;
  cfg: CurveWriteConfig;
  /** Read off the decoded global, never guessed. */
  feeRecipient: PublicKey;
  ammConfig: PublicKey;
  /** For curve trades: `curve.creator`, read off the decoded curve. */
  creator?: PublicKey;
  /** The launch mint this transaction is about. */
  mint: PublicKey;
  /** The most priority fee this transaction may carry, in lamports. */
  maxPriorityLamports: bigint;
  /** A launch pool's swap only: its fair price accounts when the rule applies (`PoolPins.fairPriceReference`). */
  fairPriceReference?: FairPriceReferenceKeys;
}

/**
 * One pool, as checked while preparing. Built ONLY by `poolPins()` from the
 * prepare-time read: each vault, the LP mint and the price record equal BOTH the
 * derivation from the pool address AND the pool's own recorded field. Never taken
 * from the page's copy, which can be stale or a hostile pool.
 */
export interface PoolPins {
  address: PublicKey;
  ammConfig: PublicKey;
  origin: 'launch-pool' | 'standard' | 'other';
  token0Mint: PublicKey;
  token1Mint: PublicKey;
  token0Program: PublicKey;
  token1Program: PublicKey;
  vault0: PublicKey;
  vault1: PublicKey;
  lpMint: PublicKey;
  observation: PublicKey;
  /** The side that is not the pairing coin. */
  tokenMint: PublicKey;
  tokenProgram: PublicKey;
  /**
   * The pairing coin (quotes.ts): SOL, USDC or BAYLA. The decoder looks its mint up in
   * the site's own list again and refuses any other, so a pin can never name a coin of
   * its own. SOL (`native`) is wrapped and unwrapped around the pool instruction; any
   * other coin moves through the signer's own account for it, under the coin's program.
   */
  quote: QuoteCoin;
  quoteIsToken0: boolean;
  /** Deposit: ATA(lpMint, signer, Tokenkeg). Withdraw: the pool-share account verified at prepare. */
  lpAccount: PublicKey;
  /**
   * A swap's three fair price accounts (cpswap/fairPrice.ts `fairPriceAccounts`), when the
   * pool's tier has the rule on and the pool names a reference: the swap must name exactly
   * these after its own 13. Absent: it names the 13 alone.
   */
  fairPriceReference?: FairPriceReferenceKeys;
}

/** The fair price reference's pool and its vaults of the pool's token 0 and token 1. */
export interface FairPriceReferenceKeys {
  pool: PublicKey;
  vault0: PublicKey;
  vault1: PublicKey;
}

/** Adding or removing liquidity: every account the pool instruction names is pinned by `pins`. */
export interface PoolIntent {
  kind: LpKind;
  signer: PublicKey;
  cfg: CurveWriteConfig;
  /** The most priority fee this transaction may carry, in lamports. */
  maxPriorityLamports: bigint;
  pins: PoolPins;
}

/**
 * A swap in one pool of ours: every account its one swap names is pinned by `pins`, as
 * for liquidity. What is paid out goes to the signer's own account for the other mint.
 */
export interface SwapIntent {
  kind: 'venue-swap' | 'split-swap';
  signer: PublicKey;
  cfg: CurveWriteConfig;
  /** The most priority fee this transaction may carry, in lamports. */
  maxPriorityLamports: bigint;
  /** The pool as read and checked while preparing. A swap never uses `lpAccount`. */
  pins: PoolPins;
  /** The mint paid in: one of the pool's two. */
  inputMint: PublicKey;
  /**
   * `split-swap` only: the aggregator's leg as it was quoted. Its one instruction (of the
   * aggregator's own program, intent.ts) must sell exactly `quote.inAmount` at
   * `quote.outAmount` and `quote.slippageBps`, spend from and pay into the signer's own
   * accounts and take exactly the venue's fee.
   */
  aggregator?: AggregatorLeg;
}

/** The aggregator's part of a split, as quoted: what its one instruction is held to. */
export interface AggregatorLeg {
  quote: { inputMint: string; outputMint: string; inAmount: string; outAmount: string; slippageBps: number };
  /** The venue's fee on this leg and the venue's own account for it, or 0 and null. */
  feeBps: number;
  feeAccount: string | null;
}

/**
 * Bounds the simulated balance change must fall inside. Network fees (base +
 * priority) are added to `maxSolOut` by the checker, so a simulator that does or
 * does not deduct them both pass.
 */
export interface Expectation {
  /** The most SOL the signer may lose, excluding network fees. */
  maxSolOut: bigint;
  /** For sells: the least SOL the signer must gain, before network fees. */
  minSolIn?: bigint;
  tokens: Array<{ account: PublicKey; mint: PublicKey; minDelta: bigint; maxDelta: bigint }>;
  /** What a watched wallet (`WatchList.solAccounts`) must gain, in lamports, and the refusal's words when it does not. */
  solIn?: Array<{ account: PublicKey; min: bigint; max: bigint; refuse: string }>;
  /**
   * The most the `WatchList.mayOpen` accounts may take together as opening deposits, paid
   * from the signer's SOL. What they take is allowed on top of `maxSolOut` (and off
   * `minSolIn`), and nothing more. Unset: none may take any.
   */
  maxOpened?: bigint;
  /**
   * The network's rent per byte (an account's 128-byte header counted), read while preparing.
   * Set, each opening deposit is held to its account's rent: a lamport more is SOL paid away.
   */
  rentPerByte?: bigint;
}

export interface WatchList {
  signer: PublicKey;
  /**
   * The signer's own token accounts, plus (create only) the treasury's and the
   * Workshop's, marked by `role`. `decimals` is that mint's, when the builder knows
   * it; the review falls back to the page's token decimals without it.
   */
  tokenAccounts: Array<{ account: PublicKey; mint: PublicKey; role?: TokenRole; decimals?: number }>;
  /** Plain wallets whose SOL alone is watched (a fee a program pays straight to the vault), never read as token accounts. */
  solAccounts?: PublicKey[];
  /**
   * Accounts a step this site did not write (the aggregator's, in a split) names as writable
   * and that did not exist when read. A venue on its route may open one for the signer
   * (Pump.fun's AMM opens one on a wallet's first buy there), paid from the signer's SOL.
   * Watched for their SOL alone (`SimulatedEffect.opened`, `Expectation.maxOpened`).
   */
  mayOpen?: PublicKey[];
}

export type NotSent = {
  status: 'not-sent';
  /** `gate`: the heat door refused the maker at submit (LaunchCreateForm), before any build. */
  stage: 'gate' | 'build' | 'simulate' | 'sign' | 'send';
  message: string;
  logs?: string[];
  /** A read or a check could not run, so nothing was learned about the transaction: asking again may work. */
  retry?: true;
};

export type TxOutcome =
  | { status: 'confirmed'; signature: string; slot: number | null }
  | {
      status: 'reverted';
      signature: string;
      program: 'launch' | 'cp-swap' | 'other';
      code: number | null;
      message: string;
    }
  /** The blockhash ran out and the network has no record of it. Nothing happened; trying again is safe. */
  | { status: 'expired'; signature: string; message: string }
  /** Sent, not confirmed. NEVER render as failed. */
  | { status: 'unknown'; signature: string; message: string }
  | NotSent;

export type Prepared = { ok: true; prepared: PreparedTx } | { ok: false; outcome: NotSent };

/** The one wallet capability the write path uses. It never asks a wallet to broadcast. */
export interface TxSigner {
  publicKey: PublicKey;
  signTransaction<T extends Transaction>(tx: T): Promise<T>;
  /**
   * Sign a SIMD-0385 version 1 message as raw bytes through the Wallet Standard
   * `solana:signTransaction` feature, returning the signed wire. Only a wallet that
   * advertises version 1 has one (lib/solana/v1Signer.ts); the rest get legacy.
   */
  signV1?: (bytes: Uint8Array, chain: SolanaChain) => Promise<Uint8Array>;
}

export type WriteRpc = Pick<
  Connection,
  | 'rpcEndpoint'
  | 'getLatestBlockhash'
  | 'simulateTransaction'
  | 'sendRawTransaction'
  | 'getSignatureStatuses'
  | 'getTransaction'
  | 'getRecentPrioritizationFees'
  | 'getAccountInfo'
  | 'getMinimumBalanceForRentExemption'
  | 'getMultipleAccountsInfo'
  | 'getMultipleAccountsInfoAndContext'
  | 'getBlockHeight'
  | 'getSlot'
>;

export interface SubmitDeps {
  /**
   * Called once the signature is known and BEFORE the first send, with the
   * transaction's blockhash window. From that moment it may land even if the page
   * goes away, so this is where a page writes the note that survives a reload.
   */
  onSent?: (signature: string, lastValidBlockHeight: number) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Hard ceiling on how long to keep watching, whatever the block height says. */
  timeoutMs?: number;
  /** How often to re-send and re-check. */
  intervalMs?: number;
  /** A swap's route kind and the tickers its screen showed, for the count once it lands (lib/solana/landedCounts.ts). */
  count?: SwapCountHint;
}
