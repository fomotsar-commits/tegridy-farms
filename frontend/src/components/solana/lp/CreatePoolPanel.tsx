import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PublicKey } from '@solana/web3.js';
import { formatSol, parseDecimalToBaseUnits } from '../../../lib/launcher/solana/curve/format';
import { displaySafe } from '../../../lib/launchMetadata/validate';
import { METAPLEX_CREATE_FEE_LAMPORTS, sortMints, type AmmConfigView } from '../../../lib/solana/cpswap/program';
import { CREATOR_FEE_SWITCH, feeSplit } from '../../../lib/solana/cpswap/venue';
import { LOCKED_LP, feeReserveFor, planCreate, solSetAside, spendableSol, type CreatePlan, type CreateProblem } from '../../../lib/solana/lp/liquidityMath';
import { assessOpening, estimatedLoss, matchMarket, mostBothAtMarket, openingPricePerToken } from '../../../lib/solana/lp/opening';
import { priceInQuote, type OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import { PRICE_TOLERANCE, noPriceClause } from '../../../lib/solana/lp/poolHealth';
import { SOL_QUOTE, orList, otherSideLine, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { tokenTicker } from '../../../lib/solana/lp/identity';
import { parseMintInput } from '../../../lib/solana/lp/mintInput';
import type { PairChoice } from '../../../lib/solana/lp/outsideCoin';
import { WSOL_MINT } from '../../../lib/solana/lp/mints';
import { shortCannotFund, shortCheckLine, shortTokenWarning } from '../../../lib/solana/lp/shortWords';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { afterFee, feeNow, feeRateText } from '../../../lib/solana/lp/transferFee';
import { formatSolPrice } from '../../../lib/solana/lp/format';
import { bringIntoView } from '../../../lib/bringIntoView';
import { pourHues, pourLevels, type PourSide, type PourState } from '../../../lib/pour/pourMath';
import { Pour } from '../../pour/Pour';
import { CoinDisc } from '../../pour/CoinDisc';
import type { PourGate } from '../../pour/PourTank';
import { PriceNeedle } from '../../pour/PriceNeedle';
import { Stat, StatGrid, Tell } from '../../ui/Tell';
import { Notice, Row } from '../curve/ui';
import { SHADOW, baseUnitsToInput, inputCls, inputStyle } from '../curve/uiFormat';
import { Link } from 'react-router-dom';
import { FeeTierValue, TxFlowView } from '../curve/TxFlowView';
import { WalletNeeded } from '../curve/WalletNeeded';
import { useReturnFocus, useTxFlow, type OnSettled } from '../curve/useTxFlow';
import type { LpOpenGate, LpWriteApi, TierState, TierTerms } from '../curve/ports';
import { txVersionOf } from '../../../lib/launcher/solana/write/txVersion';
import { FundingNextStep } from './FundingNextStep';
import { LpAmountPair, type LpSide } from './LpAmountPair';
import { CoinRiskNotice, LpBeforeYouOpen, LpReviewDisclosure, MONEY_NOTE } from './LpDisclosures';
import { PanelFrame } from './PanelFrame';
import { LOCKED_SHARES_TEXT, cannotFundText, coinAbout, coinExact, haveText, reviewOffWhy, sharePct, solAbout, solAboutUp, solExact, tokensAbout, unitsExact, useDebounced, useFlowReports, useSettledAlert, useWalletFacts } from './panelKit';
import { POOL_RISK_CODES, createHeld, type CreateOffer, type PairFacts } from './offers';
import { coinArt } from '../../../lib/coinArt';
import { useLpWrites, type LpWrites } from './useLpWrites';

const LP_DECIMALS = 9;
/** "0.84" for 0.840: the same number, with no zeros at its end. */
const pctText = (pct: number) => String(Number(pct.toFixed(3)));
/** What a live mint authority can do to the new pool: the pool holds the pairing coin, so that is what is at risk. */
const mintAuthorityLine = (coin: QuoteCoin) => `Whoever holds that mint authority can make new tokens at any time and sell them into your pool for its ${coin.symbol}.`;

/**
 * What an opening off the market is estimated to cost, in the words the review says again
 * (write/liquidity.ts `LP_COPY.priceGapLoss`, pinned to these by a test). `loss` is in the
 * chosen coin. Null is a loss that could not be worked out: it is said as that, never as 0.
 */
const lossLine = (loss: string | null) =>
  loss === null
    ? 'What a move back to the market price would cost you at these amounts could not be worked out.'
    : `At these amounts, a move back to the market price would take up to about ${loss} of what you put in. That is an estimate.`;

// The same words as the builder's refusals (write/createPool.ts CREATE_COPY), said here
// before Review. The builder is not imported: this file is in the page's own bundle, and
// the write layer loads only through lpWriteApi.ts. The locked part is said in 9
// decimals, as every share count on this page is.
const TOO_SMALL = `Too small: the pool program keeps ${LOCKED_SHARES_TEXT} in every new pool forever, and this opening would not cover them. Put in more of either side.`;
const lockTooLarge = (pct: string) =>
  `Too small to be worth it: the ${LOCKED_SHARES_TEXT} the pool program keeps forever would be ${pct}% of this pool. Put in more, so that part is 0.1% or less.`;
// The leave rule (liquidityMath.ts `openingProblem`): with one smallest unit on a side, the
// opener's own shares would pay 0 of it, and the pool program refuses a withdrawal that
// pays 0 on a side. `what` is the coin's symbol, or "the token".
const cannotLeave = (what: string) =>
  `Too small: your own share of this pool could never be taken out, because it would pay out less than one unit of ${what}. Put in more of it.`;

/** A token that can be paired with nothing (SOL itself) still draws the form, on SOL, with Review off elsewhere. */
const NO_PAIR: PairFacts = { coin: SOL_QUOTE, advice: { kind: 'none' }, warned: false, hasPool: false, taken: null, standard: 'empty' };

/**
 * Why an open panel's Review is off when its card no longer offers an opening. 'held'
 * has its own line, and an unready tier has the tier's line.
 */
function offerOffLine(offer: CreateOffer): string | null {
  switch (offer) {
    case 'offer':
    case 'held':
      return null;
    default:
      return 'Opening a pool is off right now (the card above says why), so Review is off here.';
  }
}

/**
 * What an opening here adds to, said next to Review while the card offers one, for a pair
 * that is not taken (a taken pair has its own line instead, and Review is off).
 *
 * It follows the CHOSEN coin: a pool paired with SOL is not a pool to add to for someone
 * opening the first USDC pool, so it is not said to them. `named` puts the coin in the
 * sentence: always for a coin that is not SOL, and for SOL once another coin has a pool
 * of its own to point to (then "a pool" would not say which).
 */
function adviceLine(pair: PairFacts, named: boolean): string | null {
  const a = named ? `a ${pair.coin.symbol} pool` : 'a pool';
  switch (pair.advice.kind) {
    // 'exists' names the pool that takes the pair (offers.ts `pairTaken`): its own line says so.
    case 'none':
    case 'exists':
      return null;
    case 'opened-here':
      return `You opened ${a} for this token just now. Opening again makes a second, separate pool and pays the fee to open again.`;
  }
}

/**
 * For a coin that is not SOL and has no pool yet: that this would be the first pool
 * paired with it. A cut pool list (offers.ts `poolListCut`) never says "the first": a
 * pool that was not read may be paired with this coin.
 */
function firstLine(pair: PairFacts, cut: boolean): string | null {
  if (pair.coin.native || pair.hasPool || pair.advice.kind !== 'none') return null;
  const coin = pair.coin.symbol;
  return cut
    ? `None of the pools read for this token is paired with ${coin}. This token has more pools than our pool index lists, so one that was not read may be.`
    : `No pool pairs this token with ${coin} yet. Yours would be the first.`;
}

const rentBand = (most: string) =>
  `That would leave your wallet with too little SOL to pay the fee to open, the account deposits and the share's name record, and stay open on the network. The most you can put in from this wallet is ${most}.`;

/** The locked part as a percent of the pool: three significant digits, more whenever three would read as 0.1 or less. */
function lockPct(supply: bigint): string {
  const x = (Number(LOCKED_LP) / Number(supply)) * 100;
  let digits = 3;
  let shown = Number(x.toPrecision(digits));
  while (shown <= 0.1 && digits < 15) shown = Number(x.toPrecision(++digits));
  return String(shown);
}

const gapText = (diff: number) => `${(Math.abs(diff) * 100).toFixed(1)}% ${diff >= 0 ? 'above' : 'below'}`;

const terms = (c: AmmConfigView): TierTerms => ({
  createPoolFee: c.createPoolFee,
  tradeFeeRate: c.tradeFeeRate,
  protocolFeeRate: c.protocolFeeRate,
  fundFeeRate: c.fundFeeRate,
  creatorFeeRate: c.creatorFeeRate,
});

// A line that is shown once typing settles is kept for half a second after it changes. A
// change of coin inside that half second must not leave the old coin's line on the new
// coin's form, so a settled line carries the coin it was worked out for, and is shown
// only under that coin.
const forCoin = (coin: QuoteCoin, text: string) => (text === '' ? '' : `${coin.mint}\n${text}`);
const ofCoin = (coin: QuoteCoin, kept: string) => (kept.startsWith(`${coin.mint}\n`) ? kept.slice(coin.mint.length + 1) : '');

/** One price read, as one string: two reads that give the same string said the same thing. */
const priceKey = (p: OutsidePrice | null) => (p === null ? 'none' : p.kind === 'ok' ? `ok:${p.solPerToken}` : `${p.kind}:${p.detail}`);

/**
 * Open a new pool for one token on the public fee tier, in place inside its card
 * (SPEC_S2_CREATE 4.3). The person types both sides; the boxes never move each other.
 * Everything shown before Review is worked out from what the page read, for the preview
 * only: Review reads the tier, the fee account, the token, the market price and the
 * wallet again, and builds from those (write/createPool.ts `prepareLpCreate`).
 *
 * THE PAIRING COIN. The opener chooses what the token is paired with (quotes.ts: SOL,
 * USDC or BAYLA, as far as the token allows). Everything on the coin's side is in THAT
 * coin: its box is parsed and printed in the coin's own decimals, the wallet is read for
 * it, the market price is the token's price in it, and the pool to add to first and the
 * standard address are that pair's own. Nothing read or typed for one coin is ever shown
 * under another: a change of coin empties the coin's box and drops the old coin's
 * answers. The token amount is kept (its units do not change with the coin), and the
 * form's status line says the coin changed.
 * The fee to open, the account deposits and the network fee are SOL whatever the coin.
 *
 * WARNINGS NEVER SWITCH REVIEW OFF (owner ruling 2026-10-04: any token may have a pool).
 * A price more than 3% from the market, a token with no market price at all, a pairing
 * coin Jupiter has no price for (owner ruling 2026-10-07), a token its
 * creator can freeze and a copy of a well-known name are each said above Review, in the
 * check's own words (opening.ts `assessOpening`), and the review says them again from its
 * own fresh reads. What still switches Review off is what stops an opening (an amount the
 * wallet cannot cover, a pool too small) and everything that could not be READ: a failed
 * price read is not "no market price".
 */
export function CreatePoolPanel(p: {
  mint: string;
  safety: TokenSafety;
  decimals: number | null;
  /** The TOKEN's market price, in SOL. A coin that is not SOL has its own price read here. */
  outside: OutsidePrice | null;
  outsideAt: number | null;
  tier: TierState | null;
  /**
   * One entry per coin this token can be paired with, SOL first (offers.ts `pairFacts`):
   * that pair's own pool to add to first, whether its standard address is free, and the
   * pool that already takes the pair (`taken`): that one switches Review off for its coin
   * (one pool per pair and fee tier). The rest is said next to Review, for the coin chosen.
   */
  pairs: readonly PairFacts[];
  /** The pool index cut its list: a new pool is then never called "the first". */
  cut: boolean;
  /** The card's answer now. An open panel obeys it: Review only while it is `offer`. */
  offer: CreateOffer;
  /** The card's inputs are being read again: Review waits for the new answer. */
  reading: boolean;
  onClose: () => void;
  onReread: () => void;
  /** The coin the address asks to pair with (`?pair=`), as read with the last lookup, and where its pool opens. */
  pairChoice?: { mint: string; choice: PairChoice } | null;
  /** Another coin: write the coin to pair with to the address; the next lookup reads it. Left out, no Another coin. */
  onPair?: (m: string | null) => void;
  /** The pair pressed on the card's board: a coin's mint, or 'another' for a coin by its address. */
  startWith?: string | null;
  /** The account deposits and the name record as the page read them, for a form with no wallet yet. Null: not read. */
  setupCost?: bigint | null;
  /** The pools this card sends a visitor to (CreatePoolCard `addInstead`): a taken pair's is one press away. */
  goes?: ReadonlySet<string>;
  /** A taken pair's pool priced off its reference: the card's own line for it, said instead of "add to that pool". */
  offMarket?: (pool: string) => string | null;
}) {
  const writes = useLpWrites();
  const gate = writes?.gate?.kind === 'open' ? writes.gate : null;
  if (!writes || !writes.api || !gate) return null;
  return <CreateInner {...p} writes={writes} api={writes.api} gate={gate} />;
}

function CreateInner({
  mint,
  safety,
  decimals,
  outside,
  outsideAt,
  tier,
  pairs,
  cut,
  offer,
  reading,
  onClose,
  onReread,
  pairChoice = null,
  onPair,
  startWith = null,
  setupCost = null,
  goes,
  offMarket,
  writes,
  api,
  gate,
}: Parameters<typeof CreatePoolPanel>[0] & { writes: LpWrites; api: LpWriteApi; gate: LpOpenGate }) {
  // The terms shown are the last ones read as ready. A re-read that finds the tier
  // changed shows the new terms; one that finds it gone keeps the panel (and any outcome
  // on it) and switches Review off.
  const readyConfig = tier?.kind === 'ready' ? tier.config : null;
  const [shownConfig, setShownConfig] = useState<AmmConfigView | null>(readyConfig);
  if (readyConfig && readyConfig !== shownConfig) setShownConfig(readyConfig);
  const config = readyConfig ?? shownConfig;

  // The coin the pool is paired with. It starts on the first in rank order (SOL first)
  // whose pair is not taken (offers.ts `pairTaken`), else on the first. Chosen once, as the
  // form opens: a pair taken while the form is open (a stranger's pool lands) keeps the
  // form on that coin, where it says so, instead of moving it under the opener.
  // A coin the address asks for (`?pair=`, read as one to pair with here) is the one it starts on.
  const [picked, setPicked] = useState<string | null>(() => {
    const asked = startWith ?? (pairChoice?.choice.kind === 'here' ? pairChoice.choice.coin.mint : null);
    if (asked !== null && pairs.some((x) => x.coin.mint === asked)) return asked;
    return (pairs.find((x) => x.taken === null) ?? pairs[0])?.coin.mint ?? null;
  });
  const pair = pairs.find((x) => x.coin.mint === picked) ?? pairs[0] ?? NO_PAIR;
  const coin = pair.coin;

  const tokenProgram = safety.kind === 'read' && safety.facts?.program === 'token-2022' ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
  const quoteIsToken0 = useMemo(() => sortMints(new PublicKey(coin.mint), new PublicKey(mint)).token0.toBase58() === coin.mint, [mint, coin.mint]);
  const signer = writes.signerState.kind === 'ready' ? writes.signerState.signer : null;
  const [factsNonce, setFactsNonce] = useState(0);
  // Asked for the chosen coin. The answer is kept only for the coin it was asked about,
  // so right after a change of coin this is null ("reading"), never the other coin's.
  const facts = useWalletFacts(writes, signer?.publicKey ?? null, { tokenMint: mint, tokenProgram, lpMint: null, opening: true, quote: coin }, factsNonce);

  const [boxes, setBoxes] = useState<{ quote: string; token: string }>({ quote: '', token: '' });
  const [driving, setDriving] = useState<LpSide | null>(null);
  /**
   * The box this form filled from the other one, at the market price. While there is one the two move together
   * (typed or poured); typing in it makes it the opener's own, and from then on neither moves the other.
   */
  const [auto, setAuto] = useState<LpSide | null>(null);
  /** The water at the press of Review: the boxes are emptied once the pool is open, and the tank is not. */
  const [kept, setKept] = useState<{ a: number; b: number } | null>(null);
  const [lift, setLift] = useState<'shut' | 'rising' | 'mixing'>('shut');
  const needsRef = useRef<HTMLDivElement | null>(null);

  // ── the coin's own market price ──
  // The page has the TOKEN's price in SOL. A pool paired with USDC or BAYLA is priced in
  // that coin, which takes the coin's own price in SOL too: read here, when the coin is
  // chosen, and again whenever the card reads its own inputs again (so the two prices are
  // of one moment). SOL needs none. Nor does a token Jupiter ANSWERED it has no market
  // price for: nothing is compared then, so the coin's price is not asked for and never
  // holds Review off.
  const noMarket = outside?.kind === 'no-route';
  const wantsCoinPrice = !coin.native && !noMarket;
  const [coinAsk, setCoinAsk] = useState(0);
  const [seenReading, setSeenReading] = useState(reading);
  if (seenReading !== reading) {
    setSeenReading(reading);
    if (reading) setCoinAsk((n) => n + 1);
  }
  const coinKey = wantsCoinPrice ? `${coin.mint}#${coinAsk}` : null;
  const [coinPrice, setCoinPrice] = useState<{ key: string; price: OutsidePrice } | null>(null);
  const { readers } = writes;
  useEffect(() => {
    if (!coinKey) return;
    let live = true;
    // An answer that lands after its read was left (another coin, or a newer read of this
    // one) is dropped: kept, it would take the place of the answer the form is showing.
    const done = (price: OutsidePrice) => {
      if (live) setCoinPrice({ key: coinKey, price });
    };
    // Read again (`coinAsk`) asks Jupiter itself, as the card's own read again does (PoolFinder.tsx).
    const read = coinAsk > 0 ? readers.outsidePrice(coin.mint, coin.decimals, { fresh: true }) : readers.outsidePrice(coin.mint, coin.decimals);
    read.then(done, (e: unknown) => done({ kind: 'unread', detail: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [readers, coinKey, coinAsk, coin.mint, coin.decimals]);
  // Only the answer to the read that is out now. While the coin's price is read again its
  // old price is not a price: beside the token's new one it would give a market price of
  // no moment at all. Until both are in, the form says "reading" and Match is off.
  // The other order too: the coin's read is one call and the token's comes back with the
  // whole pool search, so the coin's new price can land first. It is held back until the
  // card's own read is in (`reading`): beside the token's OLD price it was shown as the
  // market price, with the old read time, and the opening was checked against it
  // (review, 2026-10-04).
  const coinOutside = !reading && coinPrice !== null && coinPrice.key === coinKey ? coinPrice.price : null;
  // Being read, for the first time or again. Review waits for the answer by itself: with
  // no coin price the opening check has nothing to compare with, and says "not read".
  const coinReading = coinKey !== null && coinOutside === null;

  const lastOutcome = useRef<string | null>(null);
  const { pending, remember, refreshCreateFacts } = writes;
  const onSettled = useCallback<OnSettled>(
    (outcome, prepared, sentSignature) => {
      lastOutcome.current = outcome.status;
      pending.record(outcome, prepared, sentSignature);
      if (outcome.status === 'confirmed' && prepared?.summary.kind === 'lp-create') {
        remember(prepared.summary.pool.toBase58(), prepared.summary.tokenMint.toBase58());
      }
    },
    [pending, remember],
  );
  const flow = useTxFlow(api, writes.rpc, onSettled, pending.sent);
  const { target: reviewRef, fallback: headingRef } = useReturnFocus(flow.state.step);
  const reread = useCallback(() => {
    setFactsNonce((n) => n + 1);
    // A refusal before signing is often "the terms changed": read the tier again too.
    if (lastOutcome.current === 'not-sent') refreshCreateFacts();
    // Opened: the amounts it opened with are spent. Nothing here may be reviewed again.
    if (lastOutcome.current === 'confirmed') {
      setBoxes({ quote: '', token: '' });
      setDriving(null);
      setAuto(null);
    }
  }, [refreshCreateFacts]);
  useFlowReports(writes, flow.state.step, flow.locked, reread);

  // Every amount on the coin's side is in the CHOSEN coin's decimals: 9 for SOL, 6 for
  // USDC and BAYLA. Read in another coin's, a typed 50 would be a thousand times off.
  const dec = decimals ?? 0;
  const sideDecimals = (s: LpSide) => (s === 'quote' ? coin.decimals : dec);
  const parse = (s: LpSide): bigint | null => {
    const t = boxes[s].trim();
    if (t === '' || (s === 'token' && decimals === null)) return null;
    return parseDecimalToBaseUnits(t, sideDecimals(s));
  };
  const quoteRaw = parse('quote');
  const tokRaw = parse('token');
  const bad = (s: LpSide) => boxes[s].trim() !== '' && (s === 'quote' ? quoteRaw : tokRaw) === null && !(s === 'token' && decimals === null);

  // What the wallet must keep back in SOL: the fee to open, the pool's own account
  // deposits, the share token's name record, the pool-share account and two signatures' fees. A SOL opening also opens a
  // wrapped-SOL account; any other coin wraps nothing. Unread is null, never 0.
  const neverRefunded = facts?.kind === 'ok' ? (facts.rents.neverRefunded ?? null) : null;
  const nameRecord = facts?.kind === 'ok' ? (facts.rents.nameRecord ?? null) : null;
  const lpRent = facts?.kind === 'ok' ? facts.rents.tokenAccount165 : null;
  const lamports = facts?.kind === 'ok' ? facts.lamports : null;
  const band =
    facts?.kind === 'ok' && config && neverRefunded !== null && nameRecord !== null
      ? {
          walletFloor: facts.rents.walletFloor,
          feeReserve: feeReserveFor(2),
          lpAccountRent: facts.rents.tokenAccount165,
          wsolCreateRent: coin.native && !facts.wsol.exists ? facts.rents.tokenAccount165 : 0n,
          alsoPaid: config.createPoolFee + neverRefunded + nameRecord,
        }
      : null;
  const setAside = band ? solSetAside(band) : null;
  // What can go in on the coin's side. SOL: what is left after everything above. Any
  // other coin: the wallet's balance of that coin, from its own account for it (no account
  // there is a real 0; an answer with no coin read in it is unread, never 0).
  const availableQuote =
    facts?.kind !== 'ok' ? null : coin.native ? (band ? spendableSol({ lamports: facts.lamports, ...band }) : null) : facts.coin ? facts.coin.amount : null;
  // A coin that is not SOL puts no SOL in, but the wallet's SOL must still cover the costs
  // (the write layer's own rule, `lamports < setAside`). Short of it, Review is off.
  const solShort = !coin.native && lamports !== null && setAside !== null && lamports < setAside;
  // What the wallet holds of the token. Null while the token itself is not read: an open
  // form stays open when a re-read of the token fails, and then its program is not known
  // (`tokenProgram` above falls back to the classic one). The wallet, asked under the wrong
  // program, answers "no account", and that was shown as "holds none of this token" to a
  // wallet that held it (review, 2026-10-04). Nothing is claimed about the holding until
  // the token is read again. With the token read, no account is a real 0.
  // `decimals` is the token's own, from that read: null exactly when the token is not read.
  const availableToken = facts?.kind === 'ok' && decimals !== null ? (facts.token?.amount ?? 0n) : null;
  // Said before anything is typed: a wallet that can put nothing in is not left with a greyed-out Review.
  const cannotOpen = cannotFundText({
    doing: 'open a pool',
    forWhat: 'the fee to open, the account deposits, the name record and network fees',
    quote: coin,
    lamports,
    setAside,
    availableQuote,
    availableToken,
  });
  // The token's market price in the chosen coin: Jupiter's SOL price for SOL, and that
  // over the coin's own SOL price for any other coin. Null while either is not read.
  const quoted = outside ? priceInQuote(outside, coin, coinOutside) : null;
  const market = quoted?.kind === 'ok' ? quoted.perToken : null;
  // Jupiter ANSWERED that it has no route for the chosen COIN (owner ruling 2026-10-07):
  // the token has a price, but there is no market price in this coin. An answer, like
  // `noMarket` above: the form says so, there is nothing to match, the check's warning is
  // above Review, and Review stays on. A read of the coin's price that FAILED is not this.
  const noCoinMarket = quoted?.kind === 'no-route' && quoted.of === 'coin';

  const both = quoteRaw !== null && tokRaw !== null && quoteRaw > 0n && tokRaw > 0n;
  // The token's transfer fee: its vault gets what is sent less the fee, and the pool's
  // shares and price come from that. With a change pending the page uses the larger of
  // the two settings; the review says exactly (transferFee.ts `feeNow`).
  const tokenFee = feeNow(safety.kind === 'read' ? safety.facts?.transferFee : null, null);
  const tokToPool = tokRaw === null ? null : afterFee(tokenFee, tokRaw);
  const free = both ? planCreate({ quoteIsToken0, quote: quoteRaw, token: tokRaw, availableQuote: null, availableToken: null, tokenFee }) : null;
  const preview: CreatePlan | null = free && !('problem' in free) ? free : null;
  const planned = both ? planCreate({ quoteIsToken0, quote: quoteRaw, token: tokRaw, availableQuote, availableToken, tokenFee }) : null;
  const problem: CreateProblem | null = planned && 'problem' in planned ? planned : null;
  const check = assessOpening({ tokenMint: mint, quote: coin, quoteAmount: quoteRaw ?? 0n, token: tokToPool ?? 0n, tokenDecimals: decimals, outside, coinOutside, safety });
  const opening = both && decimals !== null && tokToPool !== null && tokToPool > 0n ? openingPricePerToken(quoteRaw, tokToPool, decimals, coin) : null;

  const otherBox = (side: LpSide): LpSide => (side === 'quote' ? 'token' : 'quote');
  /** There is a market price to fill the other box at, and neither price is being read again. */
  const follows = market !== null && decimals !== null && !reading;
  /** The other side of `amount` at the market price; null when there is none. */
  const matched = (side: LpSide, amount: bigint): bigint | null =>
    market === null || decimals === null || reading ? null : matchMarket({ keep: side, amount, pricePerToken: market, tokenDecimals: decimals, quote: coin, tokenFee });
  const onType = (side: LpSide, text: string) => {
    const to = otherBox(side);
    setDriving(side);
    // The other box follows at the market price until it holds an amount of the opener's own.
    if (follows && (auto === to || boxes[to].trim() === '')) {
      const typed = parseDecimalToBaseUnits(text.trim(), sideDecimals(side));
      const other = typed ? matched(side, typed) : null;
      setBoxes((b) => ({ ...b, [side]: text, [to]: other === null ? '' : baseUnitsToInput(other, sideDecimals(to)) }));
      setAuto(other === null ? null : to);
      return;
    }
    setBoxes((b) => ({ ...b, [side]: text }));
    setAuto(null);
  };
  /** An amount put in a box by a button: the same as typing it. */
  const put = (side: LpSide, v: bigint) => onType(side, baseUnitsToInput(v, sideDecimals(side)));
  const keep: LpSide | null = driving && (driving === 'quote' ? quoteRaw : tokRaw) ? driving : quoteRaw ? 'quote' : tokRaw ? 'token' : null;
  const matchTo = (k: LpSide | null) => {
    // `reading`: the Match under a price warning is a second way in here, and is not greyed out.
    if (!k || market === null || decimals === null || reading) return;
    const amount = k === 'quote' ? quoteRaw : tokRaw;
    if (!amount) return;
    const other = matched(k, amount);
    if (other === null) return;
    const to = otherBox(k);
    setBoxes((b) => ({ ...b, [to]: baseUnitsToInput(other, sideDecimals(to)) }));
    setDriving(k);
    setAuto(to);
  };
  // Off while either price is being read again: the coin's new price can land before the
  // token's, and the two together are then a price that was never true (review, 2026-10-04).
  // For a coin that is not SOL there is no `market` for that whole time (`coinOutside`
  // above). On SOL the last price stays on screen while it is read again, so `reading`
  // is what switches Match off there.
  const canMatch = keep !== null && market !== null && decimals !== null && !reading;
  const mostBoth =
    availableQuote !== null && availableToken !== null && market !== null && decimals !== null
      ? mostBothAtMarket({ spendableQuote: availableQuote, tokenBalance: availableToken, pricePerToken: market, tokenDecimals: decimals, quote: coin, tokenFee })
      : null;
  const applyMostBoth = () => {
    if (!mostBoth) return;
    setBoxes({ quote: baseUnitsToInput(mostBoth.quote, coin.decimals), token: baseUnitsToInput(mostBoth.token, dec) });
    setDriving('quote');
    setAuto('token');
  };

  // ── hints ──
  const tok = (v: bigint) => tokensAbout(v, dec);
  const hintFor = (side: LpSide): string => {
    if (!signer) return '';
    if (!facts) return 'Reading your wallet…';
    if (facts.kind === 'unread') return `Balance not read (${facts.detail})`;
    // Not read is said as that: never as 0, and never as a count in the wrong decimals.
    if (side === 'token') return availableToken === null ? 'Balance not read' : `You have ${haveText(availableToken, dec)}`;
    if (coin.native) {
      return availableQuote === null
        ? `You have ${haveText(facts.lamports, 9)} SOL`
        : // What is left after the fee to open, the account deposits, the name record and network fees (Costs to open, below).
          `Up to ${haveText(availableQuote, 9)} SOL`;
    }
    return availableQuote === null ? 'Balance not read' : `You have ${haveText(availableQuote, coin.decimals)} ${coin.symbol}`;
  };
  const parseError = (side: LpSide) =>
    bad(side)
      ? side === 'quote'
        ? `Not a ${coin.symbol} amount (at most ${coin.decimals} decimals)`
        : `Not an amount of this token (at most ${dec} decimals)`
      : null;

  // ── the problems line: one sentence ──
  // Only what stops an opening. A price off the market does not: it is a warning (below).
  let problemText = '';
  let problemShort = '';
  let fix: { label: string; run: () => void } | null = null;
  if (problem?.problem === 'too-small') {
    problemShort = 'Too small to open';
    problemText = TOO_SMALL;
  } else if (problem?.problem === 'lock-too-large') {
    problemShort = `Too small: ${lockPct(problem.supply)}% of it would be locked forever`;
    problemText = lockTooLarge(lockPct(problem.supply));
  } else if (problem?.problem === 'cannot-leave') {
    problemShort = 'Too small: your share could never be taken out';
    problemText = cannotLeave(problem.side === 'quote' ? coin.symbol : 'the token');
  } else if (problem?.problem === 'overflow') {
    problemShort = 'Too large for one transaction';
    problemText = 'The amounts are too large for one transaction.';
  } else if (problem?.problem === 'over-balance' && problem.side === 'quote') {
    // SOL: what is left after the costs. Any other coin: the wallet's balance of it.
    problemShort = `The most you can put in is ${coinExact(problem.have, coin)}`;
    problemText = coin.native ? rentBand(solExact(problem.have)) : `You have ${coinExact(problem.have, coin)}; this needs ${coinExact(problem.need, coin)}.`;
    const have = problem.have;
    // The coin side now drives: left on the token side, "Match the market price" put the
    // coin straight back over the limit and the two fixes undid each other for ever.
    if (have > 0n) {
      fix = {
        label: `Use ${coinExact(have, coin)}`,
        run: () => put('quote', have),
      };
    }
  } else if (problem?.problem === 'over-balance' && problem.side === 'token') {
    problemShort = `You have ${tok(problem.have)}`;
    problemText = `You have ${tok(problem.have)}; this needs ${tokensAbout(problem.need, dec, true)}.`;
    if (mostBoth) fix = { label: 'Use the most both balances allow', run: applyMostBoth };
  }

  // ── the warnings: said above Review, and never a reason to switch it off ──
  // The check's own sentences: about the token (a copy, a freezable one, a changing
  // amount), and about the price once both amounts are typed (off the market, or no market
  // price at all). A price off the market also gets what it is estimated to cost at the
  // typed amounts, in the chosen coin, worked out against the price the check compared with.
  const warned: { text: string; short?: string }[] = check.warnings.map((text) => ({ text }));
  if (both && decimals !== null && check.price.state === 'disagrees') {
    const loss = estimatedLoss({ quoteAmount: quoteRaw, token: tokToPool ?? tokRaw, tokenDecimals: decimals, marketPricePerToken: check.price.reference, quote: coin });
    warned.push({ text: lossLine(loss === null ? null : coinExact(loss, coin)), short: loss === null ? 'What that could cost you was not worked out' : `That could cost you up to about ${coinAbout(loss, coin, true)}` });
  }

  // ── the preview ──
  const fee = config?.createPoolFee ?? null;
  // What a screen reader hears once typing settles: the price, and that it carries a warning.
  const statusPrice =
    check.price.state === 'disagrees'
      ? ` That price is ${gapText(check.price.diff)} the market price: the warning above Review says what that may cost.`
      : check.price.state === 'no-market'
        ? ` There is no market price${check.price.of === 'coin' ? ` in ${coin.symbol}` : ''} to compare it with: you are setting the price yourself.`
        : '';
  const status = ofCoin(
    coin,
    useDebounced(
      forCoin(
        coin,
        preview && opening !== null ? `You would open the pool at 1 token = ${formatSolPrice(opening)} ${coin.symbol} and get ${unitsExact(preview.lp, LP_DECIMALS)} pool shares.${statusPrice}` : '',
      ),
    ),
  );
  // Read out once typing settles, never on every keystroke (its numbers change with each digit).
  const [alertShort = '', alertFull = ''] = ofCoin(coin, useSettledAlert(forCoin(coin, problemText === '' ? '' : `${problemShort}\n${problemText}`))).split('\n');
  const held = createHeld(pending.notes);
  const blockedByOther = writes.busy && flow.state.step === 'idle';
  const canReview =
    !!signer &&
    !!config &&
    readyConfig !== null &&
    decimals !== null &&
    both &&
    !!planned &&
    !problem &&
    pair.taken === null &&
    check.verdict === 'allowed' &&
    !solShort &&
    !held &&
    offer === 'offer' &&
    !reading &&
    !flow.locked &&
    !blockedByOther;
  const review = () => {
    if (!canReview || !signer || !config || quoteRaw === null || tokRaw === null) return;
    const build = () =>
      api.prepareLpCreate(writes.rpc, gate, writes.readers, {
        owner: signer.publicKey,
        txVersion: txVersionOf(signer),
        tokenMint: new PublicKey(mint),
        // The chosen coin, and its amount in that coin's own base units.
        quoteMint: new PublicKey(coin.mint),
        // A coin off the list is built only as this form showed it (write/createPool.ts). A listed coin is looked up there.
        ...(coin.outside ? { shownCoin: coin } : {}),
        quote: quoteRaw,
        token: tokRaw,
        shown: { terms: terms(config), standard: pair.standard },
      });
    setKept(pourLevels(pourState));
    setLift('shut');
    void flow.prepare(build, { repeatable: true });
  };

  // The token's own warnings, above the boxes. The ones that change what a pool risks
  // (offers.ts `POOL_RISK_CODES`) are left out here: the check says each of them above
  // Review (`warned`), and up here they pushed the amount boxes off a phone's first screen.
  const warnings = safety.kind === 'read' && safety.verdict === 'warn' ? safety.warnings.filter((w) => !POOL_RISK_CODES.has(w.code)) : [];
  const walletReady = writes.signerState.kind === 'ready';
  // An amount that does not parse has its own line under its box: it is not "type both amounts".
  const reviewWhy = reviewOffWhy({ hasWallet: !!signer, cannot: cannotOpen !== null, hasAmounts: both || bad('quote') || bad('token'), amountsWord: 'both amounts' });
  // A coin whose own price is missing: which price it is, said beside the Review it
  // switches off. Never said when the coin's price is not needed (nothing is compared).
  // Only while it is being read, or when its read FAILED. A coin Jupiter ANSWERED it has
  // no route for switches nothing off (owner ruling 2026-10-07): that is a warning above
  // Review, and no line here.
  const coinPriceWhy = !wantsCoinPrice
    ? null
    : coinOutside === null
      ? `Review is off while the price of ${coin.symbol} is read: your opening price is checked in ${coin.symbol}.`
      : coinOutside.kind === 'unread'
        ? `Review is off: the price of ${coin.symbol} could not be read, so your opening price cannot be checked in ${coin.symbol}. Press Read the market price again.`
        : null;
  const callsItself =
    safety.kind === 'read' && safety.verdict !== 'blocked' && (safety.name || safety.symbol)
      ? `${displaySafe(safety.name ?? '', 32)} (${displaySafe(safety.symbol ?? '', 12)})`
      : null;
  const wsolKept = coin.native && facts?.kind === 'ok' && facts.wsol.exists && facts.wsol.amount > 0n;
  const confirmedPool =
    flow.state.step === 'outcome' && flow.state.outcome.status === 'confirmed' && flow.state.prepared?.summary.kind === 'lp-create'
      ? flow.state.prepared.summary.pool.toBase58()
      : null;
  // A pressed Read again for the market price: what the line said before, until the new
  // answer is in. For a coin that is not SOL the answer is both prices.
  const marketKey = coin.native ? priceKey(outside) : `${priceKey(outside)}|${coin.mint}:${priceKey(coinOutside)}`;
  const priceReading = reading || coinReading;
  const [askedMarket, setAskedMarket] = useState<string | null>(null);
  const [saidMarket, setSaidMarket] = useState<'same' | 'changed' | null>(null);
  if (askedMarket !== null && !priceReading) {
    setAskedMarket(null);
    setSaidMarket(askedMarket === marketKey ? 'same' : 'changed');
  }
  const readMarketAgain = () => {
    if (priceReading) return;
    setAskedMarket(marketKey);
    setSaidMarket(null);
    onReread();
  };
  // Said in the form's status line after a change of coin, until the new coin's amount is in.
  const [coinNote, setCoinNote] = useState('');
  // Answered once the coin's box holds an amount, however it got there: typed, Max, Match
  // or the most both balances allow. Emptying the box later, to type another amount, then
  // does not say it again (review, 2026-10-04).
  if (coinNote !== '' && boxes.quote.trim() !== '') setCoinNote('');
  const chooseCoin = (next: QuoteCoin) => {
    if (next.mint === coin.mint) return;
    setPicked(next.mint);
    // An amount typed for one coin is never carried into another: 50 is 50 SOL in one and
    // 50 USDC in the next. The token amount is kept: its units are the same under any coin.
    const cleared = boxes.quote.trim() !== '';
    setBoxes((b) => ({ quote: '', token: b.token }));
    // A token amount this form had filled itself still follows what is typed next.
    setAuto((was) => (was === 'token' ? 'token' : null));
    // Never silent: the arrow keys in the radio group change the coin, and a typed amount goes with it.
    // What the new coin adds to the risks appears beside the group as it is chosen, so the
    // line says that too: the notice alone is not read out to a screen reader.
    setCoinNote(`Now pairing with ${next.symbol}.${next.risk ? ` ${next.risk}` : ''}${cleared ? ` Type the ${next.symbol} amount again.` : ''}`);
    // The coin that was left keeps no price: coming back to it reads its price again, and
    // says "reading" until that answer is in. Its old price is never shown as the current one.
    setCoinPrice(null);
    // What the last Read again found was about the old coin's market price.
    setAskedMarket(null);
    setSaidMarket(null);
  };
  const coinSaid = boxes.quote.trim() === '' ? coinNote : '';

  // ── Another coin (owner, 2026-12-15: any token may be paired with any token) ──
  // Its address is written to the page's address (`onPair`), and the next lookup reads the
  // coin and its pair's pool (PoolFinder). A coin the address already asks for, that this form
  // cannot pair here, opens the box with its answer. A coin it can is chosen under Another
  // coin, never as a chip of its own: the chips are this site's own coins (owner, 2026-12-15).
  // `another`: the box is open with no coin from it in use yet, so the form waits.
  const startsAnother = pairChoice !== null && pairChoice.choice.kind !== 'here';
  const asksAnother = startWith === 'another' || (startsAnother && startWith === null);
  const [another, setAnother] = useState(asksAnother);
  const [typedCoin, setTypedCoin] = useState(pairChoice?.mint ?? '');
  const [typedWhy, setTypedWhy] = useState<string | null>(null);
  // A coin chosen by its address is one chip: the list and the address box are put away until Change.
  const [changing, setChanging] = useState(false);
  const settled = coin.outside === true && !another && !changing;
  // The coin asked for from the box, until the lookup that read it is in.
  const [askedCoin, setAskedCoin] = useState<string | null>(startsAnother ? pairChoice!.mint : null);
  const answeredCoin = askedCoin !== null && pairChoice?.mint === askedCoin && !reading ? pairChoice.choice : null;
  // Read as a coin this form pairs with: it is chosen, and the form opens under the box.
  const landed = answeredCoin?.kind === 'here' ? (pairs.find((x) => x.coin.mint === answeredCoin.coin.mint)?.coin ?? null) : null;
  if (another && landed) {
    setAnother(false);
    setChanging(false);
    setAskedCoin(null);
    chooseCoin(landed);
  }
  const pickChip = (q: QuoteCoin) => {
    setAnother(false);
    setChanging(false);
    setAskedCoin(null);
    chooseCoin(q);
  };
  // A press, not only a change: when this form chooses a coin by itself (Use it, or a coin read
  // in), the browser unticks the radio that was ticked without React hearing of it, and a
  // press on that radio is then no change to React. Both handlers, so the press still counts.
  const pressChip = (q: QuoteCoin) => {
    if (another || q.mint !== coin.mint) pickChip(q);
  };
  const pressAnother = () => {
    if (!another && !coin.outside) setAnother(true);
  };
  const submitTypedCoin = () => {
    const parsed = parseMintInput(typedCoin);
    const m = parsed.ok ? parsed.mint : typedCoin.trim() === WSOL_MINT ? WSOL_MINT : null;
    if (m === null) {
      setTypedWhy(parsed.ok ? null : parsed.reason);
      return;
    }
    if (m === mint) {
      setTypedWhy('That is this token itself. Paste the other coin.');
      return;
    }
    // A coin already on the chips (SOL, USDC, …): that chip.
    const chip = pairs.find((x) => x.coin.mint === m);
    if (chip) {
      setTypedWhy(null);
      pickChip(chip.coin);
      return;
    }
    if (m === WSOL_MINT || !onPair) {
      setTypedWhy('Pick that coin above.');
      return;
    }
    setTypedWhy(null);
    setAskedCoin(m);
    // The form waits for the new coin: what it shows is in the old one.
    setAnother(true);
    // The same coin asked again (after a read that failed): read it again.
    if (pairChoice?.mint === m) onReread();
    else onPair(m);
  };
  const taken = readyConfig !== null && offer === 'offer' ? (pair.taken?.pool ?? null) : null;
  const takenOff = taken ? (offMarket?.(taken.address) ?? null) : null;
  const priceState =
    check.price.state === 'agrees' || check.price.state === 'disagrees' || check.price.state === 'empty' || check.price.state === 'no-market' ? check.price.state : 'unread';
  const readAt = outsideAt === null ? '' : `, read ${new Date(outsideAt).toLocaleTimeString('en-GB', { hour12: false })}`;
  // No market price is an answer, not a failed read: the opener sets the price, and is told so.
  // Else, with the token's price read, what is missing for a market price in this coin is the coin's own.
  const marketLine =
    market !== null
      ? `Market price (Jupiter${readAt}): 1 token = ${formatSolPrice(market)} ${coin.symbol}.`
      : noMarket
        ? `Market price (Jupiter${readAt}): there is none for this token. You are setting this pool’s first price yourself.`
        : coin.native || outside?.kind !== 'ok'
          ? `Market price (Jupiter): could not be read (${outside && outside.kind !== 'ok' ? outside.detail : 'not read'}).`
          : coinOutside === null
            ? `Market price in ${coin.symbol}: reading the price of ${coin.symbol} from Jupiter…`
            : coinOutside.kind === 'no-route'
              ? // An answer about the COIN, said as one: there is no market price in it. It names
                // the coin: Jupiter's own words say "this token", which here would mean the wrong one.
                `Market price in ${coin.symbol}: none. ${noPriceClause('coin', coin)}.`
              : `Market price in ${coin.symbol}: could not be worked out (${quoted && quoted.kind !== 'ok' ? quoted.detail : 'not read'}).`;
  const marketShort =
    market !== null
      ? `Market: ${formatSolPrice(market)} ${coin.symbol}`
      : noMarket || noCoinMarket
        ? `No market price${noCoinMarket ? ` in ${coin.symbol}` : ''}: you set the first price`
        : priceReading
          ? 'Reading the market price…'
          : 'Market price not read';
  const openingText =
    opening === null
      ? ''
      : market !== null && (check.price.state === 'agrees' || check.price.state === 'disagrees')
        ? `Your opening price: 1 token = ${formatSolPrice(opening)} ${coin.symbol}. Market: ${formatSolPrice(market)} ${coin.symbol}. Yours is ${gapText(check.price.diff)} the market.${check.price.state === 'agrees' ? ' Close enough to the market.' : ''}`
        : check.price.state === 'no-market'
          ? `Your opening price: 1 token = ${formatSolPrice(opening)} ${coin.symbol}. There is no market price${check.price.of === 'coin' ? ` in ${coin.symbol}` : ''} to compare it with.`
          : // Not read is not "none": the two are never said in the same words.
            `Your opening price: 1 token = ${formatSolPrice(opening)} ${coin.symbol}. It is not checked: the market price has not been read.`;
  // A pairing coin looked up as the token (USDC) is paired only with the coins that outrank
  // it. Its pool with a lower coin (USDC with BAYLA) is the same pool read from the other
  // side, and a visitor who started from USDC was left at a dead end (phone walk, 2026-10-03).
  // The card and the pool list say the same sentence before the form is opened.
  const otherSide = otherSideLine(mint);
  const pairLabel = useId();
  const warningsId = useId();
  const pairName = useId();
  const anotherId = useId();
  // What Review is described by, so a screen reader says it when focus reaches the button:
  // the check's warnings, then what the chosen coin itself adds to the risks. The coin's
  // line was not among them, so a clean USDC opening had a Review described by nothing.
  const coinRiskId = useId();
  const describedBy = [warned.length > 0 ? warningsId : null, coin.risk ? coinRiskId : null].filter((id) => id !== null).join(' ') || undefined;
  // SOL keeps its plain words until another coin has a pool to point to as well.
  const named = !coin.native || pairs.filter((x) => x.advice.kind !== 'none').length > 1;
  const advice = adviceLine(pair, named);
  const first = firstLine(pair, cut);
  const freeCoins = pairs.filter((x) => x.taken === null).map((x) => x.coin.symbol);

  // ── the pour ──
  // As every pool screen names it (identity.ts): a copy of a well-known coin reads "fake USDC", so its box and
  // its price are never said in the real one's name.
  const ticker = (safety.kind === 'read' && safety.verdict === 'blocked' ? null : tokenTicker(mint, safety)) ?? '';
  const tokenName = ticker || 'token';
  // No wallet yet: the taps still run, on amounts to play with. They only fill the boxes, as typing does; nothing
  // can be reviewed without a wallet, and a connected one is held to what it has.
  const toyQuote = signer ? null : coin.native ? 5n * 10n ** 9n : 1_000n * 10n ** BigInt(coin.decimals);
  const toyToken = toyQuote === null ? null : ((market !== null ? matched('quote', toyQuote) : null) ?? 1_000_000n * 10n ** BigInt(dec));
  const toy = toyQuote !== null && toyToken !== null && toyToken > 0n ? { a: toyQuote, b: toyToken } : null;
  const pourState: PourState = {
    a: quoteRaw,
    b: tokRaw,
    aDecimals: coin.decimals,
    bDecimals: dec,
    availableA: toy ? toy.a : availableQuote,
    availableB: toy ? toy.b : availableToken,
    price: reading ? null : market,
    linked: follows && (auto !== null || (boxes.quote.trim() === '' && boxes.token.trim() === '')),
    mostBoth: toy ? (market !== null ? toy : null) : mostBoth && !reading ? { a: mostBoth.quote, b: mostBoth.token } : null,
    match: (side, amount) => matched(side === 'a' ? 'quote' : 'token', amount),
  };
  const onPour = (side: PourSide, next: { a?: bigint; b?: bigint }) => {
    const text = (v: bigint, decimalsOf: number) => (v > 0n ? baseUnitsToInput(v, decimalsOf) : '');
    setBoxes((b) => ({ quote: next.a === undefined ? b.quote : text(next.a, coin.decimals), token: next.b === undefined ? b.token : text(next.b, dec) }));
    setDriving(side === 'a' ? 'quote' : 'token');
    setAuto(next.a !== undefined && next.b !== undefined ? (side === 'a' ? 'token' : 'quote') : null);
  };
  const step = flow.state.step;
  const gateAt: PourGate =
    flow.state.step === 'outcome'
      ? flow.state.outcome.status === 'confirmed'
        ? 'open'
        : 'shut'
      : step === 'submitting' || step === 'sent'
        ? 'mixing'
        : step === 'review'
          ? lift
          : 'shut';
  const tank = (
    <Pour
      state={pourState}
      a={{ symbol: coin.symbol, logo: coinArt('solana', coin.mint), amount: quoteRaw === null ? `No ${coin.symbol}` : coinExact(quoteRaw, coin) }}
      b={{ symbol: tokenName, logo: coinArt('solana', mint), amount: tokRaw === null ? 'No tokens' : `${unitsExact(tokRaw, dec)} ${tokenName}` }}
      gate={gateAt}
      kept={step === 'idle' ? null : (kept ?? { a: 0, b: 0 })}
      onAmounts={onPour}
      onBlocked={() => {
        // A tap with nothing behind it: what is missing opens, and comes to the middle of the screen.
        needsRef.current?.querySelector('details')?.setAttribute('open', '');
        bringIntoView(needsRef.current, { block: 'center' });
      }}
      testId="lp-create-pour"
    />
  );

  // ── the numbers ──
  // What opening takes on top of what goes in. Without a wallet the deposits are the page's own read (`setupCost`).
  const deposits = neverRefunded !== null && nameRecord !== null && lpRent !== null ? neverRefunded + nameRecord + lpRent : null;
  const openingCost = fee === null ? null : deposits !== null ? fee + deposits : setupCost !== null ? fee + setupCost : null;
  const split = config ? feeSplit(config) : null;
  const shortOf = {
    sol: coin.native ? availableQuote === 0n : solShort,
    coin: !coin.native && availableQuote === 0n,
    token: availableToken === 0n,
  };
  const walletAddress = signer?.publicKey.toBase58() ?? null;
  const getLink = (to: string, name: string) => (
    <Link to={`/solana?out=${to}`} className="inline-flex items-center min-h-[44px] underline underline-offset-4 font-bold">
      Get {name}
    </Link>
  );

  return (
    <PanelFrame testId="lp-create-panel" title="Open a pool for this token" headingRef={headingRef}>
      {/* The coin by its own ticker and its whole address; what it calls itself is one press away. */}
      <Tell
        short={
          <>
            {ticker && <b>{ticker} </b>}
            <span className="font-mono text-[10.5px] tracking-tight [overflow-wrap:anywhere]">{mint}</span>
          </>
        }
      >
        <Row label="Token" value={mint} />
        {callsItself && (
          <>
            <Row label="Calls itself" value={callsItself} mono={false} />
            <p>Check this is the token you mean: compare the address with the one its project publishes. Names can be copied.</p>
          </>
        )}
      </Tell>
      {readyConfig === null && step === 'idle' && (
        <Notice tone="warn" short="Fee tier not ready: Review is off">
          The public fee tier is not ready to open pools right now (see the card above), so Review is off.
        </Notice>
      )}
      {readyConfig !== null && step === 'idle' && offerOffLine(offer) && (
        <Notice tone="warn" short="Opening is off right now">
          {offerOffLine(offer)}
        </Notice>
      )}
      {step !== 'idle' ? (
        <>
          {tank}
          {confirmedPool && (
            <Notice tone="good">
              Your pool is open at <span className="font-mono [overflow-wrap:anywhere]">{confirmedPool}</span>. Swaps can start one second after it landed.
            </Notice>
          )}
          <TxFlowView
            flow={flow}
            api={api}
            cluster={gate.cfg.cluster}
            decimals={decimals}
            signer={signer}
            extraReview={<LpReviewDisclosure kind="create" />}
            preparingText="Checking the price and test-running your opening…"
            hold={{ label: 'Hold to open the pool', onPress: (what) => setLift(what === 'begin' ? 'rising' : what === 'sent' ? 'mixing' : 'shut') }}
          />
        </>
      ) : (
        <>
          {/* First on the form: everything under it is in the coin chosen here. */}
          {settled ? (
            <div className="coin-chips" data-testid="lp-create-pair" data-coin={coin.symbol}>
              <button
                type="button"
                className="coin-chip"
                data-on=""
                style={{ '--hue': pourHues(coin.symbol, coin.symbol).a } as CSSProperties}
                aria-label={`Paired with ${coin.symbol}. Change the coin`}
                onClick={() => setChanging(true)}
              >
                <CoinDisc symbol={coin.symbol} logo={coinArt('solana', coin.mint)} />
                <span>{coin.symbol}</span>
                <span aria-hidden="true" className="text-white/55">▾</span>
              </button>
            </div>
          ) : pairs.length > 1 || onPair ? (
            <div role="radiogroup" aria-labelledby={pairLabel} data-testid="lp-create-pair" data-coin={coin.symbol}>
              <span id={pairLabel} className="sr-only">
                Pair with
              </span>
              {/* Real radio buttons under the chips: one Tab stop, and the arrow keys move the
                  choice. The whole chip is the 44px target. */}
              <div className="coin-chips">
                {/* This site's own coins only: a coin from Another coin is chosen under it. */}
                {pairs.filter(({ coin: q }) => !q.outside).map(({ coin: q }) => (
                  <label
                    key={q.mint}
                    className="coin-chip"
                    style={{ '--hue': pourHues(q.symbol, q.symbol).a } as CSSProperties}
                  >
                    <input type="radio" name={pairName} value={q.symbol} checked={!another && q.mint === coin.mint} onChange={() => pressChip(q)} onClick={() => pressChip(q)} />
                    <CoinDisc symbol={q.symbol} logo={coinArt('solana', q.mint)} />
                    <span>{q.symbol}</span>
                  </label>
                ))}
                {onPair && (
                  <label
                    className="coin-chip"
                    style={{ '--hue': 44 } as CSSProperties}
                  >
                    <input type="radio" name={pairName} value="Another coin" checked={another || coin.outside} onChange={pressAnother} onClick={pressAnother} />
                    <span className="pl-1">Another coin</span>
                  </label>
                )}
              </div>
            </div>
          ) : (
            // Nothing to choose: the coin is said, and no group is drawn.
            <Row label="Paired with" value={`${coin.symbol}: this site pairs this token with ${coin.symbol} only.${otherSide ? ` ${otherSide}` : ''}`} mono={false} />
          )}
          {(another || coin.outside) && !settled && (
            <div className="space-y-2" data-testid="lp-create-another">
              <label htmlFor={anotherId} className="text-white text-[11px] block" style={SHADOW}>
                The other coin’s address
              </label>
              <div className="flex gap-2">
                <input
                  id={anotherId}
                  className={`${inputCls} font-mono min-w-0`}
                  style={inputStyle}
                  value={typedCoin}
                  placeholder="Paste its address"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setTypedCoin(e.target.value);
                    setTypedWhy(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      submitTypedCoin();
                    }
                  }}
                />
                <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px] shrink-0 whitespace-nowrap" onClick={submitTypedCoin}>
                  Use it
                </button>
              </div>
              <div role="status" className="space-y-2 [overflow-wrap:anywhere]">
                {typedWhy !== null ? (
                  <Notice tone="warn">{typedWhy}</Notice>
                ) : askedCoin === null ? null : answeredCoin === null ? (
                  <p>Reading that coin…</p>
                ) : answeredCoin.kind === 'no' ? (
                  <Notice tone="warn">{answeredCoin.reason}</Notice>
                ) : answeredCoin.kind === 'there' ? (
                  <div className="space-y-2" data-testid="lp-create-there">
                    <Notice short={`This pair opens from ${answeredCoin.name}’s page`}>
                      A pool of these two coins is priced in this token, so it opens from {answeredCoin.name}’s page (
                      <span className="font-mono">{askedCoin}</span>), with this token as the coin it is paired with.
                    </Notice>
                    <Link className="btn-primary inline-flex items-center justify-center w-full sm:w-auto min-h-[44px] px-4 text-[13px]" to={`/pools?mint=${askedCoin}&pair=${mint}&task=create`}>
                      Open it from {answeredCoin.name}’s page
                    </Link>
                  </div>
                ) : null}
              </div>
              {/* With a coin in use, the form below has its own Close. */}
              {another && (
                <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onClose}>
                  Close
                </button>
              )}
            </div>
          )}
          {!another && (
          <>
          {/* A coin off the list: its ticker is its own claim, so its whole address is said with it. */}
          {coin.outside && <Row label={`${coin.symbol} address`} value={coin.mint} />}
          {/* One pool per pair and fee tier (offers.ts `pairTaken`, owner ruling 2026-11-01):
              the pool is named in the card's own words for it, and Review is off. */}
          {readyConfig !== null && offer === 'offer' && pair.taken && (
            <div data-testid="lp-create-taken" data-coin={coin.symbol}>
              <Notice tone="warn" short={`The ${coin.symbol} pool is already open${takenOff ? ', but its price is off the market' : goes?.has(pair.taken.pool.address) ? ': add to it' : ''}`}>
                This token already has a {coin.symbol} pool on the public fee tier that {pair.taken.warned ? 'takes deposits, with a warning' : 'passes the checks'}:{' '}
                <span className="font-mono [overflow-wrap:anywhere]">{pair.taken.pool.address}</span>. One pool per pair and fee tier, so a second is not opened here
                {takenOff ? `. ${takenOff}` : ': add to that pool instead.'}
                {freeCoins.length > 0 && ` You can still open one paired with ${orList(freeCoins)}.`}
              </Notice>
            </div>
          )}
          {readyConfig !== null && offer === 'offer' && !pair.taken && advice && (
            <div data-testid="lp-create-advice">
              <Notice tone="warn" short={`You just opened a ${coin.symbol} pool for this token`}>
                {advice}
              </Notice>
            </div>
          )}
          {readyConfig !== null && offer === 'offer' && first && (
            <div data-testid="lp-create-first">
              <Notice tone={cut ? 'info' : 'good'} short={cut ? `No ${coin.symbol} pool found` : `First ${coin.symbol} pool for this token`}>
                {first}
              </Notice>
            </div>
          )}
          {/* A pair that has its pool has nothing to fill in here: one press goes to that pool's own form. */}
          {!taken && (
          <>
          {tank}
          <LpAmountPair
            pour
            coin={coin}
            quote={boxes.quote}
            token={boxes.token}
            driving={driving}
            tokenDecimals={decimals}
            linked={false}
            labels={{ quote: `${coin.symbol} to put in`, token: `${ticker || 'Tokens'} to put in` }}
            onType={onType}
            onMax={(side) => {
              if (side === 'quote' && availableQuote !== null) put('quote', availableQuote);
              if (side === 'token' && availableToken !== null) put('token', availableToken);
            }}
            canMax={{ quote: availableQuote !== null, token: availableToken !== null && decimals !== null }}
            hints={{ quote: hintFor('quote'), token: hintFor('token') }}
            errors={{ quote: parseError('quote'), token: parseError('token') }}
            extra={{
              quote: shortOf.coin ? getLink(coin.mint, coin.symbol) : undefined,
              token: shortOf.token ? getLink(mint, ticker || 'the token') : undefined,
            }}
          />
          {/* A wallet that cannot pay for an opening: what it is short of, under the boxes it is short for. */}
          <div ref={needsRef}>
            {cannotOpen && (
              <div data-testid="lp-create-cannot">
                <Notice tone="warn" short={shortCannotFund({ quote: coin, lamports, setAside, availableQuote, availableToken }) ?? cannotOpen}>
                  <span className="block">{cannotOpen}</span>
                  <FundingNextStep coin={coin} needsSol={shortOf.sol} needsCoin={shortOf.coin} needsToken={shortOf.token} mint={mint} wallet={walletAddress} />
                </Notice>
              </div>
            )}
          </div>
          <PriceNeedle
            testId="lp-create-price"
            state={priceState}
            gap={check.price.state === 'agrees' || check.price.state === 'disagrees' ? check.price.diff : null}
            band={PRICE_TOLERANCE}
            price={opening !== null ? `1 ${tokenName} = ${formatSolPrice(opening)} ${coin.symbol}` : 'Pour both coins to set the price'}
            // With no market price there is nothing to match: the button is not drawn. The same
            // when the token has a price but Jupiter has none for the chosen coin.
            onSnap={noMarket || noCoinMarket ? undefined : () => matchTo(keep)}
            snapOff={!canMatch}
            snapTestId="lp-create-match"
          >
            <Tell short={marketShort} tone={market === null && !priceReading ? 'warn' : 'info'}>
              {opening !== null && <p>{openingText}</p>}
              <p data-testid="lp-create-market">{marketLine}</p>
              <div data-testid="lp-create-market-again">
                <button
                  type="button"
                  className="min-h-[44px] font-bold underline underline-offset-4 aria-disabled:opacity-60"
                  aria-disabled={priceReading}
                  // A read, not a payment: a blade of light on hover, never while it reads. The rest of the form stays still.
                  data-fx-sheen={priceReading ? undefined : ''}
                  onClick={readMarketAgain}
                >
                  Read the market price again
                </button>
                <p role="status" className="text-white/55 text-[11px]">
                  {askedMarket !== null
                    ? 'Reading the market price again…'
                    : saidMarket === 'same'
                      ? 'Read again just now: the same answer.'
                      : saidMarket === 'changed'
                        ? 'Read again just now: the market price above is new.'
                        : ''}
                </p>
              </div>
            </Tell>
          </PriceNeedle>
          {/* The numbers, each with its own words one press away. How the opener earns and what the venue keeps stay in view. */}
          <StatGrid testId={preview && config ? 'lp-create-preview' : undefined}>
            <Stat
              label="To open"
              tone={solShort ? 'warn' : undefined}
              value={openingCost !== null ? `~${solAboutUp(openingCost).replace(/ SOL$/, '')}` : fee !== null ? `${formatSol(fee, 9)}+` : 'not read'}
              unit={openingCost === null && fee === null ? undefined : shortOf.sol && lamports !== null ? `SOL · you have ${formatSol(lamports, 4)}` : 'SOL'}
              meter={shortOf.sol && setAside !== null && lamports !== null ? Number(lamports) / Number(setAside) : undefined}
            >
              {/* Someone putting in USDC must not read the fee as USDC, or think their SOL is not
                  needed. The need is the notice's own figure, rounded up the same way (`solAboutUp`):
                  cut down, it read as less than the balance printed beside it. */}
              {!coin.native && (
                <p data-testid="lp-create-paid-in-sol">
                  Paid in SOL, whatever the pair.{setAside !== null && lamports !== null ? ` You need about ${solAboutUp(setAside)} and have ${formatSol(lamports, 4)} SOL.` : ''}
                </p>
              )}
              <Row label="Fee to open" value={fee === null ? 'not read' : `${formatSol(fee, 9)} SOL, to the team's vault (not refundable)`} mono={false} />
              <Row
                label="Account deposits"
                value={
                  neverRefunded !== null && lpRent !== null
                    ? `about ${solAbout(neverRefunded, true)}, never returned, plus ${solExact(lpRent)} back if you close your share account`
                    : signer
                      ? 'could not be read'
                      : 'read once a wallet is connected (Rates, on this page, has the amount)'
                }
                mono={false}
              />
              <Row
                label="Name record"
                value={
                  nameRecord !== null
                    ? `${solExact(nameRecord)}, never returned (${solExact(METAPLEX_CREATE_FEE_LAMPORTS)} is Metaplex's fee)`
                    : signer
                      ? 'could not be read'
                      : 'read once a wallet is connected'
                }
                mono={false}
              />
              {preview && config && (
                <>
                  <Row label="You put in" value={`${coinExact(quoteRaw ?? 0n, coin)} and ${unitsExact(tokRaw ?? 0n, dec)} tokens`} mono={false} />
                  <Row
                    label="In all, from your wallet"
                    value={
                      neverRefunded !== null && nameRecord !== null && lpRent !== null
                        ? coin.native
                          ? // The tokens leave the wallet too: "in all" names them (phone walk, 2026-10-03).
                            `about ${solAbout((quoteRaw ?? 0n) + config.createPoolFee + neverRefunded + nameRecord + lpRent, true)} and ${unitsExact(tokRaw ?? 0n, dec)} tokens, plus the network fee`
                          : // Three things leave the wallet, and they are never added together. The SOL
                            // is what the wallet must pay, so it is rounded up like the need above.
                            `${coinExact(quoteRaw ?? 0n, coin)} and ${unitsExact(tokRaw ?? 0n, dec)} tokens, and about ${solAboutUp(config.createPoolFee + neverRefunded + nameRecord + lpRent)} plus the network fee`
                        : signer
                          ? 'could not be worked out (the account deposits could not be read)'
                          : 'worked out once a wallet is connected'
                    }
                    mono={false}
                  />
                  <p>Checked again when you press Review.</p>
                </>
              )}
              {coin.native && wsolKept && facts?.kind === 'ok' && <p>You already hold {unitsExact(facts.wsol.amount, 9)} wrapped SOL. None of it is spent.</p>}
            </Stat>
            <Stat label="LPs earn" value={split ? `${pctText(split.lpKeepsPct)}%` : 'not read'} unit={split ? 'of a trade' : undefined}>
              <p>{MONEY_NOTE}</p>
            </Stat>
            <Stat label="Venue keeps" value={split ? `${pctText(split.venueTakesPct)}%` : 'not read'} unit={split ? 'of a trade' : undefined}>
              <div className="space-y-1.5" data-testid="lp-create-terms">
                {/* Opened with cp-swap's `initialize`, so the new pool never charges the tier's creator fee. */}
                <Row label="Fee tier" value={<FeeTierValue config={config} enableCreatorFee={CREATOR_FEE_SWITCH.publicOpen} />} mono={false} />
                {/* Each pair has its own standard address: this row is the chosen coin's. */}
                <Row
                  label="Pool address"
                  value={pair.standard === 'empty' ? 'the standard address for fee tier 1' : 'a new address of its own (the standard address is already taken)'}
                  mono={false}
                />
              </div>
            </Stat>
            {preview && config && (
              <Stat label="Your share" value={sharePct(preview.lp, preview.supply)}>
                <Row label="You get" value={`${unitsExact(preview.lp, LP_DECIMALS)} pool shares`} mono={false} />
                <Row label="Your share of the pool" value={sharePct(preview.lp, preview.supply)} mono={false} />
                <Row
                  label="Locked in the pool forever"
                  value={`${LOCKED_SHARES_TEXT}, worth about ${coinExact(preview.locked.quote, coin)} and ${unitsExact(preview.locked.token, dec)} tokens`}
                  mono={false}
                />
                <Row label="Trading opens" value="right away" mono={false} />
              </Stat>
            )}
            {preview && config && tokenFee && (
              <Stat label={`${tokenName} transfer fee`} tone="warn" value={feeRateText(tokenFee)}>
                <Row
                  label="The token’s own transfer fee"
                  value={`${unitsExact(preview.fee.token, dec)} of those tokens (${feeRateText(tokenFee)}), kept by the token for its fee collector; the pool starts with ${unitsExact(preview.vault.token, dec)}`}
                  mono={false}
                />
              </Stat>
            )}
          </StatGrid>
          {/* Always there, so a new problem is read out the moment it appears. */}
          <div className="space-y-2">
            <div role="alert">{alertShort !== '' && <Tell tone="bad" short={alertShort}>{alertFull}</Tell>}</div>
            {fix && (
              <button type="button" className="btn-secondary w-full min-h-[44px] text-[12px]" onClick={fix.run}>
                {fix.label}
              </button>
            )}
          </div>
          {held && (
            <Notice tone="warn" short="Your last pool is still landing">
              A pool you opened is not confirmed yet (see the top of this section), so opening another is off.
            </Notice>
          )}
          {/* Under the boxes and above Review, where this form puts its lines: above the
              boxes, on a phone, they pushed the first box off the first screen. Each is a
              warning: none of them switches Review off. */}
          {warnings.length > 0 && (
            <div className="space-y-1">
              {warnings.map((w) => (
                <Notice key={w.code} tone="warn" short={shortTokenWarning(w.code) ?? undefined}>
                  {w.text}
                  {w.code === 'mint-authority' && ` ${mintAuthorityLine(coin)}`}
                </Notice>
              ))}
            </div>
          )}
          <CoinRiskNotice coin={coin} id={coinRiskId} />
          {warned.length > 0 && (
            <div id={warningsId} className="space-y-1" data-testid="lp-create-warnings">
              {warned.map((w) => (
                <Notice key={w.text} tone="warn" short={w.short ?? shortCheckLine(w.text) ?? undefined}>
                  {w.text}
                </Notice>
              ))}
            </div>
          )}
          {/* A taken pair says why above; typing amounts would not switch Review on. */}
          {signer && !canReview && reviewWhy && !pair.taken && (
            <p className="text-amber-300/90 text-[12px]" data-testid="lp-review-why">
              {reviewWhy}
            </p>
          )}
          {coinPriceWhy && (
            <div data-testid="lp-create-coin-price">
              <Notice tone="warn" short={coinOutside === null ? `Reading the price of ${coin.symbol}…` : `The price of ${coin.symbol} was not read: Review is off`}>
                {coinPriceWhy}
              </Notice>
            </div>
          )}
          {/* One big press: Connect until there is a wallet, then Review. */}
          {!walletReady && <WalletNeeded state={writes.signerState} />}
          </>
          )}
          {/* One Close for the form and for a taken pair: the pair becomes taken under a person's hand, when the
              read after an opening lands, and a Close drawn anew there lost the press and the focus. The other
              button is keyed, so a press that began on Review can never end on Add. */}
          <div className="flex flex-col sm:flex-row gap-2">
            {taken ? (
              goes?.has(taken.address) && (
                <button key="add" type="button" className="btn-primary w-full min-h-[48px] text-[14px] font-bold" onClick={() => writes.open('add', `add:${taken.address}`, null)}>
                  Add to the {coin.symbol} pool
                </button>
              )
            ) : (
            <button
              key="review"
              ref={reviewRef}
              type="button"
              className={`btn-primary w-full min-h-[48px] text-[14px] font-bold disabled:opacity-60 disabled:grayscale${walletReady ? '' : ' hidden'}`}
              disabled={!canReview}
              aria-describedby={describedBy}
              onClick={review}
            >
              Review: open the pool
            </button>
            )}
            <button key="close" type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onClose}>
              Close
            </button>
          </div>
          {!taken && walletAddress && (
            <Tell short={`From ${walletAddress.slice(0, 4)}…${walletAddress.slice(-4)}`}>
              <Row label="Your wallet" value={walletAddress} />
            </Tell>
          )}
          </>
          )}
        </>
      )}
      <LpBeforeYouOpen fee={fee ?? 0n} neverRefunded={neverRefunded} nameRecord={nameRecord} walletConnected={!!signer} coin={coin} reviewing={step === 'review'} />
      <p role="status" className="sr-only">
        {step === 'idle' ? [coinSaid, status].filter(Boolean).join(' ') : ''}
      </p>
    </PanelFrame>
  );
}
