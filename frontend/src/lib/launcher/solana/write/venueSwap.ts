// A swap in one of our pools, from the swap page (kind `venue-swap`). One fresh read of
// the pool (`readPoolForWrite`); the quote comes from that read and the pool's OWN fee
// settings; nothing is built when the pool now pays less than the aggregator was seen to
// pay (`aggregator`); the bytes go through `buildAndSimulate`. What is paid out goes to
// the signer's own associated account: the pool program does not check whose it is.
// Nothing here signs or sends.
//
// A split (kind `split-swap`, `prepareSplitSwap`) is the same swap for PART of the order,
// read and checked the same way, with the aggregator's one swap instruction for the rest
// after it, in one transaction: both fill or neither does.

import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import { PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, WSOL_MINT } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import { formatTokenAmount } from '../curve/format';
import { applySlippage } from '../curve/math';
import { swapBaseInputIx } from '../../../solana/cpswap/ix';
import { quoteOwnPoolOrWhy, type OwnPoolAnswer } from '../../../solana/cpswap/read';
import { FAIR_PRICE_COPY, fairPriceLimitText } from '../../../solana/cpswap/fairPrice';
import { OWN_ROUTE_COPY } from '../../../solana/swap/ownPoolRoute';
import type { RawAccount } from '../../../solana/lp/accounts';
import { LAUNCH_TIER_POOL } from '../../../solana/lp/poolFinder';
import { poolFeesOf } from '../../../solana/lp/liquidityMath';
import { isWithdrawOnly, readPair, withdrawOnlyRefusal, type QuoteCoin } from '../../../solana/lp/quotes';
import { BUILDABLE_EXTENSIONS, EXACT_EXTENSIONS, decodeMintAccount, extensionPlain } from '../../../solana/lp/tokenSafety';
import { MAX_OWN_PRIORITY_LAMPORTS } from './budget';
import { LP_COPY, POOL_READ_FAILED, accountCheck, coinAccount, feeLine, poolPins, readPoolForWrite, tokenFeeAt, type AccountWant } from './liquidity';
import { bodySteps, buildAndSimulate, notRead, notSent, rentPerByteOf } from './prepare';
import { clipDetail } from '../curve/read';
import { slippageProblem } from './trade';
import type { AggregatorLeg, AggregatorSeen, IntentStep, Prepared, PreState, SwapOpenGate, TxSummary, TxVersion, WatchList, WriteRpc } from './types';
import type { Expectation } from './types';
import { closeWsolIxs, openWsolIx, syncCredit, wrapIxs, wsolPlanFrom, type WsolPlan } from './wsol';
import { SPLIT_ROUTE_COPY } from '../../../solana/swap/splitCopy';

export const VENUE_SWAP_COPY = {
  notOurPair: 'This page read no pool of ours for these two coins, so nothing was built.',
  poolUnread: 'We could not read the pool just now, so nothing was built. Try again in a moment.',
  launchTier: `${LAUNCH_TIER_POOL} Nothing was built.`,
  notAToken: (why: string) => `This token cannot be swapped here: ${why}.`,
  tokenExtension: (what: string) =>
    `This token uses ${what}, so this site cannot work out exactly what a swap in this pool pays. Nothing was built.`,
  feesUnread: 'This pool’s fee settings could not be read, so the swap could not be priced. Nothing was built.',
  noClock: 'Could not read the network clock to check the pool is open.',
  cannotPrice: 'This pool gives no price for this trade right now.',
  tooSmall: 'That amount is too small to protect with a price limit.',
  routeMoved: OWN_ROUTE_COPY.routeMoved,
  underLastQuote: OWN_ROUTE_COPY.underLastQuote,
  noSource: (what: string, address: string) => `You hold no ${what} in your main account for it (${address}).`,
  short: (need: string, have: string) => `This needs ${need} and your wallet has ${have}.`,
  cannotSize: 'This site cannot open your account for what this swap pays out, so nothing was built.',
} as const;

export const SPLIT_SWAP_COPY = {
  needsV1: 'Splitting a swap needs a wallet that signs the newer transaction format. Nothing was built.',
  legsDisagree: 'The two parts of this split do not add up to the order. Nothing was built.',
  noLongerBetter: SPLIT_ROUTE_COPY.noLongerBetter,
  transferFee: 'This token keeps a fee on every transfer, so this site does not split its swaps. Nothing was built.',
} as const;

/**
 * How many token accounts' deposits a split's aggregator part may take together, for
 * accounts a venue on its route opens for the wallet. Pump.fun's AMM opens one (137 bytes,
 * less than one token account's deposit) on a wallet's first buy there.
 */
const LEG_OPENS_MAX = 2n;

export interface VenueSwapArgs {
  owner: PublicKey;
  /** The format the connected wallet signs (txVersion.ts); legacy when unset. */
  txVersion?: TxVersion;
  /** One of our pools for this pair, as the route chose it. Read again here, whole. */
  pool: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  amountIn: bigint;
  slippageBps: bigint;
  /**
   * The pool's OUTSIDE pairing coin as the page read it (outsideCoin.ts), for a pool of two
   * coins off the list: one of the two mints. Read again with the pool and refused unless
   * identical. Ignored when either mint is listed.
   */
  shownCoin?: QuoteCoin;
  /**
   * What the aggregator was seen to pay for the same trade, just before this call. When
   * it quoted, the pool must pay at least that. It is carried to the review as it is.
   */
  aggregator: AggregatorSeen;
}

type NotBuilt = Extract<Prepared, { ok: false }>;

function amountOf(acc: RawAccount | null): bigint {
  return acc && acc.data.length >= 72 ? new DataView(acc.data.buffer, acc.data.byteOffset, acc.data.byteLength).getBigUint64(64, true) : 0n;
}

/**
 * The decoded steps of a swap must be exactly the plan. A string says what differs.
 * `wraps`: the lamports wrapped when SOL is paid in, null when nothing is wrapped.
 * `opens`: every account it opens. `closes`: whether the wrapped-SOL account is closed.
 */
export function swapStepsProblem(
  steps: IntentStep[],
  want: {
    pool: PublicKey;
    inputMint: PublicKey;
    outputMint: PublicKey;
    amountIn: bigint;
    minimumAmountOut: bigint;
    wraps: bigint | null;
    opens: PublicKey[];
    closes: boolean;
    /** A split's other part: the aggregator's swap, exactly as quoted. Absent: there is none. */
    aggregator?: { amountIn: bigint; quotedOut: bigint; minimumAmountOut: bigint };
  },
): string | null {
  const body = bodySteps(steps);
  const swaps = body.filter((s) => s.kind === 'pool-swap');
  const s = swaps[0];
  if (swaps.length !== 1 || !s || s.kind !== 'pool-swap') return 'The swap is missing from the transaction.';
  if (s.amountIn !== want.amountIn || s.minimumAmountOut !== want.minimumAmountOut) return 'The swap in the transaction does not match the quote.';
  if (!s.pool.equals(want.pool)) return 'The swap names a different pool.';
  if (!s.inputMint.equals(want.inputMint) || !s.outputMint.equals(want.outputMint)) return 'The swap trades different tokens than the quote.';
  const legs = body.filter((x) => x.kind === 'aggregator-swap');
  const leg = legs[0];
  if (!want.aggregator) {
    if (legs.length !== 0) return 'The transaction swaps through the aggregator, and this swap does not.';
  } else if (
    legs.length !== 1 || !leg || leg.kind !== 'aggregator-swap' ||
    leg.amountIn !== want.aggregator.amountIn || leg.quotedOut !== want.aggregator.quotedOut || leg.minimumAmountOut !== want.aggregator.minimumAmountOut ||
    !leg.inputMint.equals(want.inputMint) || !leg.outputMint.equals(want.outputMint)
  ) {
    return 'The aggregator’s part of the transaction does not match its quote.';
  }
  const wraps = body.filter((x) => x.kind === 'wrap-sol');
  const syncs = body.filter((x) => x.kind === 'sync-wsol').length;
  if (want.wraps === null) {
    if (wraps.length !== 0 || syncs !== 0) return 'The transaction wraps SOL, and this swap does not pay in SOL.';
  } else if (wraps.length !== 1 || wraps[0]?.kind !== 'wrap-sol' || wraps[0].lamports !== want.wraps || syncs !== 1) {
    return 'The SOL wrapped for the swap does not match what it pays in.';
  }
  const creates = body.filter((x) => x.kind === 'create-token-account');
  const opens = (k: PublicKey) => creates.filter((x) => x.kind === 'create-token-account' && x.address.equals(k)).length === 1;
  if (creates.length !== want.opens.length || !want.opens.every(opens)) return 'The transaction opens accounts other than the ones this swap needs.';
  if (body.filter((x) => x.kind === 'close-wsol').length !== (want.closes ? 1 : 0)) {
    return 'The transaction closes your wrapped-SOL account when it should not, or keeps it when it should close it.';
  }
  return null;
}

/** Steps 1 to 4 of either builder: the inputs, one fresh read of the pool and its token, and its quote at any amount. */
interface OwnPoolRead {
  cfg: SwapOpenGate['cfg'];
  coin: QuoteCoin;
  tokenMint: PublicKey;
  paysCoin: boolean;
  snap: Exclude<Awaited<ReturnType<typeof readPoolForWrite>>, string | typeof POOL_READ_FAILED>;
  config: NonNullable<OwnPoolRead['snap']['view']['config']>;
  tokenFee: Exclude<ReturnType<typeof tokenFeeAt>, string>;
  tokenProgram: PublicKey;
  tokenDecimals: number;
  /** The pool's own quote for `amountIn` of `inputMint`, by the chain's clock, or why it gives none. */
  quote: (amountIn: bigint) => OwnPoolAnswer;
}

type OwnSwapArgs = Pick<VenueSwapArgs, 'owner' | 'pool' | 'inputMint' | 'outputMint' | 'amountIn' | 'slippageBps' | 'shownCoin'>;

/**
 * How the swap reads its pair: as quotes.ts reads it when either coin is listed; else
 * priced in the page's outside coin, when that is one of the two (the pool read then
 * decides whether it really is that pool's pairing coin, `readPoolForWrite`).
 */
function swapPair(input: string, output: string, shown: QuoteCoin | undefined): { quote: QuoteCoin; tokenMint: string } | null {
  const listed = readPair(input, output);
  if (listed) return listed;
  if (!shown?.outside || input === output) return null;
  if (shown.mint === input) return { quote: shown, tokenMint: output };
  if (shown.mint === output) return { quote: shown, tokenMint: input };
  return null;
}

async function readOwnPool(rpc: WriteRpc, gate: SwapOpenGate, a: OwnSwapArgs): Promise<OwnPoolRead | NotBuilt> {
  // 1. Inputs.
  const bad = slippageProblem(a.slippageBps);
  if (bad) return notSent('build', bad);
  if (a.amountIn <= 0n) return notSent('build', 'Enter an amount above zero.');
  const pair = swapPair(a.inputMint.toBase58(), a.outputMint.toBase58(), a.shownCoin);
  if (!pair) return notSent('build', VENUE_SWAP_COPY.notOurPair);
  // No swap in our pool when it is priced in a delisted coin: withdraw-only (quotes.ts).
  if (isWithdrawOnly(pair.quote)) return notSent('build', withdrawOnlyRefusal(pair.quote));
  const cfg = gate.cfg;
  const coin = pair.quote;
  const tokenMint = new PublicKey(pair.tokenMint);
  const paysCoin = a.inputMint.toBase58() === coin.mint;

  // 2. One fresh read; the pool is the pool, and pairs exactly these two.
  const snap = await readPoolForWrite(rpc, cfg, { pool: a.pool, tokenMint, quote: coin, owner: a.owner });
  if (snap === POOL_READ_FAILED) return notRead('build', VENUE_SWAP_COPY.poolUnread);
  if (typeof snap === 'string') return notSent('build', snap);
  const { view } = snap;
  if (view.launchTierWithoutLaunch) return notSent('build', VENUE_SWAP_COPY.launchTier);
  const p = view.snapshot.pool;
  const coinIs0 = view.quoteIsToken0;
  const tokenProgram = new PublicKey(coinIs0 ? p.token1Program : p.token0Program);
  const tokenDecimals = coinIs0 ? p.mint1Decimals : p.mint0Decimals;

  // 3. The token: the mint the pool names, and nothing that changes what a transfer
  // moves beyond what this site works out (the one set the liquidity builders use). A
  // transfer fee is subtracted the pool program's way, at the network's epoch now, so
  // the sum, and the comparison with the aggregator, is what reaches the wallet.
  const mint = decodeMintAccount(snap.mint.owner, snap.mint.data);
  if (!mint.ok) return notSent('build', VENUE_SWAP_COPY.notAToken(mint.reason));
  if (snap.mint.owner !== tokenProgram.toBase58()) return notSent('build', LP_COPY.poolChanged("the token's program"));
  if (mint.value.decimals !== tokenDecimals) return notSent('build', LP_COPY.poolChanged("the token's decimals"));
  const outside = mint.value.extensions.find((e) => !BUILDABLE_EXTENSIONS.has(e));
  if (outside !== undefined) return notSent('build', VENUE_SWAP_COPY.tokenExtension(extensionPlain(outside)));
  const tokenFee = tokenFeeAt(mint.value, snap.chainEpoch);
  if (typeof tokenFee === 'string') return notSent('build', tokenFee);
  // The pairing coin's own mint, when it sits under Token-2022 (BAYLA): every transfer of
  // it must move exactly what is sent, as the withdrawal builder holds it. `readPoolForWrite`
  // read it in the same slot.
  if (snap.quoteMint && coin.program === TOKEN_2022_PROGRAM_ID.toBase58()) {
    const coinMint = decodeMintAccount(snap.quoteMint.owner, snap.quoteMint.data);
    if (!coinMint.ok) return notSent('build', LP_COPY.coinChanged(coin.symbol, coinMint.reason));
    const coinOutside = coinMint.value.extensions.find((e) => !EXACT_EXTENSIONS.has(e));
    if (coinOutside !== undefined) return notSent('build', LP_COPY.coinChanged(coin.symbol, `it uses ${extensionPlain(coinOutside)}`));
  }
  if (view.vaultsFrozen) return notSent('build', LP_COPY.vaultFrozen(coin.risk === null ? undefined : `The token's issuer, or ${coin.symbol}'s,`));
  const config = view.config;
  if (!config) return notRead('build', VENUE_SWAP_COPY.feesUnread);

  // 4. The quote, by the CHAIN's clock.
  if (snap.chainNow === null && p.openTime > 0n) return notRead('build', VENUE_SWAP_COPY.noClock);
  const now = snap.chainNow === null ? 0 : Number(snap.chainNow);
  const fees = poolFeesOf(coinIs0, tokenFee);
  const inputMint = a.inputMint.toBase58();
  return {
    cfg, coin, tokenMint, paysCoin, snap, config, tokenFee, tokenProgram, tokenDecimals,
    quote: (amountIn) => quoteOwnPoolOrWhy(view.snapshot, config, inputMint, amountIn, now, fees),
  };
}

/**
 * Why the pool gives no quote, in the builder's words. The fair price rule's limit says how
 * much more can trade through the pool in this moment, in its token 1 (the flow it counts).
 */
function noQuote(r: OwnPoolRead, answer: Exclude<OwnPoolAnswer, { kind: 'quote' }>): NotBuilt {
  if (answer.kind === 'fair-price-limit') {
    const coinIs1 = !r.snap.view.quoteIsToken0;
    const decimals = coinIs1 ? r.coin.decimals : r.tokenDecimals;
    const room = `${formatTokenAmount(answer.room, decimals, decimals).text} ${coinIs1 ? r.coin.symbol : 'tokens'}`;
    return notSent('build', fairPriceLimitText(answer.room, room));
  }
  if (answer.kind === 'fair-price-unread') return notRead('build', FAIR_PRICE_COPY.unread);
  if (answer.kind === 'fair-price-unreadable') return notSent('build', FAIR_PRICE_COPY.unreadable);
  return notSent('build', VENUE_SWAP_COPY.cannotPrice);
}

/** Steps 5 to 7: the wallet's two accounts, the wrapped-SOL plan, and the pool's pins. `spend` is what leaves the wallet in all. */
interface OwnAccounts {
  input: { program: PublicKey; decimals: number; name: string };
  output: { program: PublicKey; decimals: number; name: string };
  inIsSol: boolean;
  outIsSol: boolean;
  notices: string[];
  outRent: bigint | null;
  plan: WsolPlan | null;
  pins: Exclude<ReturnType<typeof poolPins>, string>;
  inAccount: PublicKey;
  outAccount: PublicKey;
  tokenAccounts: WatchList['tokenAccounts'];
}

function ownAccounts(r: OwnPoolRead, a: OwnSwapArgs, spend: bigint): OwnAccounts | NotBuilt {
  const { snap, coin, tokenMint, tokenProgram, tokenDecimals, paysCoin } = r;
  // 5. The wallet's two accounts. SOL is wrapped from the wallet itself; anything else
  // paid in must already sit in the signer's own account for it.
  const tokenWant = (use: AccountWant['use']): AccountWant => ({ owner: a.owner, mint: tokenMint, program: tokenProgram, use, what: 'token', decimals: tokenDecimals });
  const tokenSide = { program: tokenProgram, decimals: tokenDecimals, held: snap.tokenAccount, rent: snap.rents.tokenAccountForMint, want: tokenWant, name: 'tokens' };
  const coinSide = {
    program: new PublicKey(coin.program),
    decimals: coin.decimals,
    held: snap.quoteAccount,
    rent: snap.rents.quoteAccount,
    want: (use: AccountWant['use']) => coinAccount(a.owner, coin, use),
    name: coin.symbol,
  };
  const input = paysCoin ? coinSide : tokenSide;
  const output = paysCoin ? tokenSide : coinSide;
  const inIsSol = coin.native && paysCoin;
  const outIsSol = coin.native && !paysCoin;
  const notices: string[] = [];

  const inCheck = accountCheck(input.held.account, input.want('source'));
  if (inCheck.refuse) return notSent('build', inCheck.refuse);
  if (!inIsSol) {
    if (!input.held.account) return notSent('build', VENUE_SWAP_COPY.noSource(input.name, input.held.address.toBase58()));
    const have = amountOf(input.held.account);
    if (have < spend) {
      const fmt = (v: bigint) => `${formatTokenAmount(v, input.decimals, input.decimals).text} ${input.name}`;
      return notSent('build', VENUE_SWAP_COPY.short(fmt(spend), fmt(have)));
    }
  }
  const outCheck = accountCheck(output.held.account, output.want('destination'));
  if (outCheck.refuse) return notSent('build', outCheck.refuse);
  notices.push(...outCheck.notices);
  // What opening the account for what is paid out costs. SOL's is the wrapped-SOL account.
  const outRent = outIsSol ? 0n : output.rent;
  if (!outIsSol && !output.held.account && outRent === null) return notSent('build', VENUE_SWAP_COPY.cannotSize);

  // 6. Wrapped SOL: only a SOL pool has a plan for it. `null` = nothing is wrapped.
  let plan: WsolPlan | null = null;
  if (coin.native) {
    const made = wsolPlanFrom(a.owner, snap.quoteAccount.account);
    if (typeof made === 'string') return notSent('build', made);
    plan = made;
  }

  // 7. Pins.
  const pins = poolPins(r.cfg, snap.view, { tokenMint, lpAccount: snap.lp.address });
  if (typeof pins === 'string') return notSent('build', pins);
  const inAccount = associatedTokenAddress(a.inputMint, a.owner, input.program);
  const outAccount = associatedTokenAddress(a.outputMint, a.owner, output.program);

  const tokenAccounts: WatchList['tokenAccounts'] = [];
  if (!inIsSol) tokenAccounts.push({ account: inAccount, mint: a.inputMint, role: paysCoin ? 'quote' : 'token', decimals: input.decimals });
  if (!outIsSol) tokenAccounts.push({ account: outAccount, mint: a.outputMint, role: paysCoin ? 'token' : 'quote', decimals: output.decimals });
  // The wrapped-SOL account is always watched, so a balance check can name it.
  if (plan) tokenAccounts.push({ account: plan.ata, mint: WSOL_MINT, role: 'wsol', decimals: 9 });
  return { input, output, inIsSol, outIsSol, notices, outRent, plan, pins, inAccount, outAccount, tokenAccounts };
}

/** The one swap in our pool, built from the pins. */
function ownSwapIx(r: OwnPoolRead, acc: OwnAccounts, a: OwnSwapArgs, amountIn: bigint, minimumAmountOut: bigint): TransactionInstruction {
  const { pins } = acc;
  const in0 = a.inputMint.equals(pins.token0Mint);
  return swapBaseInputIx({
    programId: r.cfg.cpSwapProgram,
    payer: a.owner,
    ammConfig: pins.ammConfig,
    poolState: pins.address,
    inputTokenAccount: acc.inAccount,
    outputTokenAccount: acc.outAccount,
    inputVault: in0 ? pins.vault0 : pins.vault1,
    outputVault: in0 ? pins.vault1 : pins.vault0,
    inputTokenProgram: acc.input.program,
    outputTokenProgram: acc.output.program,
    inputTokenMint: a.inputMint,
    outputTokenMint: a.outputMint,
    observationState: pins.observation,
    amountIn,
    minimumAmountOut,
    // The fair price rule's three accounts, read only, when the pool's tier has it on.
    fairPriceReference: pins.fairPriceReference,
  });
}

/** The body around the swaps: open what is paid out into, wrap `spend` when SOL is paid in, close the wrapped-SOL account when the plan says so. */
function bodyAround(acc: OwnAccounts, a: OwnSwapArgs, spend: bigint, swaps: TransactionInstruction[]): TransactionInstruction[] {
  const { plan } = acc;
  const openOut = createAssociatedTokenAccountIdempotentInstruction(a.owner, acc.outAccount, a.owner, a.outputMint, acc.output.program);
  return !plan
    ? [openOut, ...swaps]
    : acc.inIsSol
      ? [openWsolIx(a.owner), ...wrapIxs(a.owner, spend), openOut, ...swaps, ...closeWsolIxs(plan, a.owner)]
      : [openWsolIx(a.owner), ...swaps, ...closeWsolIxs(plan, a.owner)];
}

/**
 * The balance the simulation must show: at most `spend` goes out, at least `minOut` comes in.
 * No upper bound on either: a token a stranger sends in after the balance read must not block it.
 */
function expectAround(acc: OwnAccounts, a: OwnSwapArgs, spend: bigint, minOut: bigint): (pre: PreState, rents: { tokenAccount: bigint }) => Expectation {
  const { plan, outAccount, inAccount, outRent, inIsSol } = acc;
  return (pre, rents) => {
    const exists = (k: PublicKey) => pre.tokens.get(k.toBase58())?.exists ?? false;
    const openCost = exists(outAccount) ? 0n : outRent ?? 0n;
    const outRow = { account: outAccount, mint: a.outputMint, minDelta: minOut, maxDelta: 2n ** 64n };
    const inRow = { account: inAccount, mint: a.inputMint, minDelta: -spend, maxDelta: 2n ** 64n };
    if (!plan) return { maxSolOut: openCost, tokens: [inRow, outRow] };
    // A wrapped-SOL account we create and do not close keeps its rent.
    const wsolRent = !exists(plan.ata) && !plan.closeAfter ? rents.tokenAccount : 0n;
    if (inIsSol) {
      // Whatever was wrapped in is swapped out. Closed: the wrapped-SOL balance ends
      // where it began. Kept: at least what the wrap's sync credits from lamports it
      // already held, so the person's own wrapped SOL is never spent.
      const kept = plan.closeAfter ? 0n : syncCredit(pre.tokens.get(plan.ata.toBase58()), rents.tokenAccount);
      return {
        maxSolOut: spend + openCost + wsolRent,
        tokens: [outRow, { account: plan.ata, mint: WSOL_MINT, minDelta: kept, maxDelta: plan.closeAfter ? 0n : 2n ** 64n }],
      };
    }
    // SOL comes out. Closed: it arrives as plain SOL, and the account held nothing when
    // read, so wrapped SOL that arrived since is blocked rather than unwrapped.
    return plan.closeAfter
      ? { maxSolOut: 0n, minSolIn: minOut, tokens: [inRow, { account: plan.ata, mint: WSOL_MINT, minDelta: 0n, maxDelta: 0n }] }
      : { maxSolOut: wsolRent, tokens: [inRow, { account: plan.ata, mint: WSOL_MINT, minDelta: minOut, maxDelta: 2n ** 64n }] };
  };
}

/** What opening the account for what is paid out costs, when it is opened. */
const rentAround = (acc: OwnAccounts) => (pre: PreState): bigint =>
  !acc.outIsSol && !(pre.tokens.get(acc.outAccount.toBase58())?.exists ?? false) ? acc.outRent ?? 0n : 0n;

/** Every account the swap opens: the wrapped-SOL one in a SOL pool, and the one for what is paid out unless that is SOL. */
const opensAround = (acc: OwnAccounts): PublicKey[] => [...(acc.plan ? [acc.plan.ata] : []), ...(acc.outIsSol ? [] : [acc.outAccount])];

export async function prepareVenueSwap(rpc: WriteRpc, gate: SwapOpenGate, a: VenueSwapArgs): Promise<Prepared> {
  const r = await readOwnPool(rpc, gate, a);
  if ('ok' in r) return r;
  const { cfg, coin, tokenMint, tokenDecimals, paysCoin, config, tokenFee } = r;

  // 4. The routing rule held on the quote.
  const answer = r.quote(a.amountIn);
  if (answer.kind !== 'quote') return noQuote(r, answer);
  const quoted = answer.quote;
  if (a.aggregator.kind === 'quoted' && quoted.outAmount < a.aggregator.out) {
    return notSent('build', a.aggregator.when === 'now' ? VENUE_SWAP_COPY.routeMoved : VENUE_SWAP_COPY.underLastQuote);
  }
  const minimumAmountOut = applySlippage(quoted.outAmount, a.slippageBps);
  if (minimumAmountOut === null || minimumAmountOut <= 0n) return notSent('build', VENUE_SWAP_COPY.tooSmall);

  const acc = ownAccounts(r, a, a.amountIn);
  if ('ok' in acc) return acc;
  const { pins, plan, inIsSol, notices } = acc;
  const body = bodyAround(acc, a, a.amountIn, [ownSwapIx(r, acc, a, a.amountIn, minimumAmountOut)]);

  // 8. Simulate twice and compare.
  return buildAndSimulate(rpc, {
    kind: 'venue-swap',
    version: a.txVersion,
    body,
    extraSigners: [],
    intent: { kind: 'venue-swap', signer: a.owner, cfg, maxPriorityLamports: MAX_OWN_PRIORITY_LAMPORTS, pins, inputMint: a.inputMint },
    watch: { signer: a.owner, tokenAccounts: acc.tokenAccounts },
    expect: expectAround(acc, a, a.amountIn, minimumAmountOut),
    newAccountRent: rentAround(acc),
    summarize: (steps): TxSummary | string => {
      const problem = swapStepsProblem(steps, {
        pool: pins.address,
        inputMint: a.inputMint,
        outputMint: a.outputMint,
        amountIn: a.amountIn,
        minimumAmountOut,
        wraps: inIsSol ? a.amountIn : null,
        opens: opensAround(acc),
        closes: plan?.closeAfter ?? false,
      });
      if (problem) return problem;
      const s = bodySteps(steps).find((x) => x.kind === 'pool-swap');
      if (!s || s.kind !== 'pool-swap') return 'The swap is missing from the transaction.';
      return {
        kind: 'venue-swap',
        pool: pins.address,
        origin: pins.origin,
        config,
        tokenMint,
        tokenDecimals,
        coin,
        paysCoin,
        amountIn: s.amountIn,
        minimumAmountOut: s.minimumAmountOut,
        quoted,
        aggregator: a.aggregator,
        // Only the token has a fee: it is kept of what is paid in (selling it) or of what comes out (buying it).
        transferFee: feeLine(tokenFee, (paysCoin ? quoted.transferFees?.output : quoted.transferFees?.input) ?? 0n),
        unwrapsWsol: bodySteps(steps).some((x) => x.kind === 'close-wsol'),
        wsolHeldBefore: plan ? plan.heldBefore : 0n,
        notices,
      };
    },
  });
}

export interface SplitSwapArgs extends Omit<VenueSwapArgs, 'aggregator'> {
  /** The part of `amountIn` (the whole order) for our pool. The rest is the aggregator leg's. */
  ownIn: bigint;
  /**
   * Our best range pool's quote for the whole order, as the form showed it (0n: none quoted).
   * Range pools take no part in a split, but one is a single route it must still pay more than.
   */
  rangeOnly: bigint;
  aggregator: {
    /** The leg as quoted: what its instruction is held to (intent.ts). */
    leg: AggregatorLeg;
    /** Its one swap instruction, as the aggregator built it for `leg.quote`. Checked byte by byte before anyone signs. */
    ix: TransactionInstruction;
    /** How the review names it, and the venues it says it routes through. */
    label: string;
    via: string[];
    /** What the aggregator quoted for the WHOLE order just before: the split must pay more. */
    whole: bigint;
  };
}

/**
 * One order cut between one of our pools and the aggregator, in one transaction. Built only
 * when, on the numbers read just now, the two parts together pay MORE than our pool alone
 * (read here, from the same pool read), more than the aggregator alone (`aggregator.whole`),
 * and more than our best range pool alone, as the form showed it (`rangeOnly`).
 * A tie is a single route. Version 1 only: the aggregator's instruction names many accounts
 * and this builder loads none from a lookup table.
 */
export async function prepareSplitSwap(rpc: WriteRpc, gate: SwapOpenGate, a: SplitSwapArgs): Promise<Prepared> {
  if (a.txVersion !== 1) return notSent('build', SPLIT_SWAP_COPY.needsV1);
  const q = a.aggregator.leg.quote;
  const otherIn = a.amountIn - a.ownIn;
  if (
    a.ownIn <= 0n || otherIn <= 0n || !/^\d+$/.test(q.inAmount) || !/^\d+$/.test(q.outAmount) || BigInt(q.inAmount) !== otherIn ||
    q.inputMint !== a.inputMint.toBase58() || q.outputMint !== a.outputMint.toBase58() || BigInt(q.slippageBps) !== a.slippageBps
  ) {
    return notSent('build', SPLIT_SWAP_COPY.legsDisagree);
  }
  const r = await readOwnPool(rpc, gate, a);
  if ('ok' in r) return r;
  const { cfg, coin, tokenMint, tokenDecimals, paysCoin, config } = r;
  // The aggregator's quote and ours would each have to carry the token's fee the same way.
  if (r.tokenFee) return notSent('build', SPLIT_SWAP_COPY.transferFee);

  // 4. Both single routes and the split, on the numbers read just now. The whole order past
  // the pool's fair price limit is a route that pays nothing; its part must still be quoted.
  const partAnswer = r.quote(a.ownIn);
  if (partAnswer.kind !== 'quote') return noQuote(r, partAnswer);
  const part = partAnswer.quote;
  const wholeAnswer = r.quote(a.amountIn);
  if (wholeAnswer.kind !== 'quote' && wholeAnswer.kind !== 'fair-price-limit') return notSent('build', VENUE_SWAP_COPY.cannotPrice);
  const wholeOut = wholeAnswer.kind === 'quote' ? wholeAnswer.quote.outAmount : 0n;
  const otherOut = BigInt(q.outAmount);
  const total = part.outAmount + otherOut;
  if (total <= wholeOut || total <= a.aggregator.whole || total <= a.rangeOnly) return notSent('build', SPLIT_SWAP_COPY.noLongerBetter);
  const ownMin = applySlippage(part.outAmount, a.slippageBps);
  const otherMin = applySlippage(otherOut, a.slippageBps);
  if (ownMin === null || ownMin <= 0n || otherMin === null || otherMin <= 0n) return notSent('build', VENUE_SWAP_COPY.tooSmall);

  const acc = ownAccounts(r, a, a.amountIn);
  if ('ok' in acc) return acc;
  const { pins, plan, inIsSol, notices } = acc;
  const body = bodyAround(acc, a, a.amountIn, [ownSwapIx(r, acc, a, a.ownIn, ownMin), a.aggregator.ix]);

  // 7b. What the aggregator's part may open. Its instruction names every account its route
  // writes; one that does not exist yet may be opened for this wallet from its SOL. Each is
  // watched, the deposits are held under LEG_OPENS_MAX token accounts' worth and each to its
  // account's rent, SOL reaching any account not opened for this wallet is refused
  // (prepare.ts notOpenedFor), and the review shows the deposits.
  const ours = new Set([a.owner, ...acc.tokenAccounts.map((t) => t.account)].map((k) => k.toBase58()));
  const named = [...new Map(a.aggregator.ix.keys.filter((k) => k.isWritable && !k.isSigner && !ours.has(k.pubkey.toBase58())).map((k) => [k.pubkey.toBase58(), k.pubkey] as const)).values()];
  let mayOpen: PublicKey[];
  try {
    const infos = named.length ? await rpc.getMultipleAccountsInfo(named, { commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }) : [];
    if (!Array.isArray(infos) || infos.length !== named.length) throw new Error('the read returned the wrong number of accounts');
    mayOpen = named.filter((_, i) => !infos[i]);
  } catch (e) {
    return notRead('build', `Could not read the network to prepare this: ${clipDetail(e)}`);
  }

  return buildAndSimulate(rpc, {
    kind: 'split-swap',
    version: 1,
    body,
    extraSigners: [],
    intent: { kind: 'split-swap', signer: a.owner, cfg, maxPriorityLamports: MAX_OWN_PRIORITY_LAMPORTS, pins, inputMint: a.inputMint, aggregator: a.aggregator.leg },
    watch: { signer: a.owner, tokenAccounts: acc.tokenAccounts, ...(mayOpen.length ? { mayOpen } : {}) },
    expect: (pre, rents) => ({
      ...expectAround(acc, a, a.amountIn, ownMin + otherMin)(pre, rents),
      ...(mayOpen.length ? { maxOpened: LEG_OPENS_MAX * rents.tokenAccount, rentPerByte: rentPerByteOf(rents) } : {}),
    }),
    newAccountRent: rentAround(acc),
    summarize: (steps): TxSummary | string => {
      const problem = swapStepsProblem(steps, {
        pool: pins.address,
        inputMint: a.inputMint,
        outputMint: a.outputMint,
        amountIn: a.ownIn,
        minimumAmountOut: ownMin,
        wraps: inIsSol ? a.amountIn : null,
        opens: opensAround(acc),
        closes: plan?.closeAfter ?? false,
        aggregator: { amountIn: otherIn, quotedOut: otherOut, minimumAmountOut: otherMin },
      });
      if (problem) return problem;
      const s = bodySteps(steps).find((x) => x.kind === 'pool-swap');
      if (!s || s.kind !== 'pool-swap') return 'The swap is missing from the transaction.';
      return {
        kind: 'split-swap',
        own: {
          pool: pins.address,
          origin: pins.origin,
          config,
          tokenMint,
          tokenDecimals,
          coin,
          paysCoin,
          amountIn: s.amountIn,
          minimumAmountOut: s.minimumAmountOut,
          quoted: part,
          transferFee: null,
        },
        aggregator: { label: a.aggregator.label, amountIn: otherIn, quotedOut: otherOut, minimumAmountOut: otherMin, feeBps: a.aggregator.leg.feeBps, via: a.aggregator.via },
        ownOnly: wholeOut,
        aggregatorOnly: a.aggregator.whole,
        rangeOnly: a.rangeOnly,
        unwrapsWsol: bodySteps(steps).some((x) => x.kind === 'close-wsol'),
        wsolHeldBefore: plan ? plan.heldBefore : 0n,
        notices,
      };
    },
  });
}
