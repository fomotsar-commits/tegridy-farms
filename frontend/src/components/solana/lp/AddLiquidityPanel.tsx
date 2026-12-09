import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { raiseAddReceipt } from './addReceipt';
import { momentWanted } from '../../../hooks/useMomentShare';
import { addClip, askMoment, momentClip, warmAddMoment } from '../../../lib/momentShare';
import { useConnection } from '@solana/wallet-adapter-react';
import { ownTicker, tokenTicker } from '../../../lib/solana/lp/identity';
import { PublicKey } from '@solana/web3.js';
import { parseDecimalToBaseUnits } from '../../../lib/launcher/solana/curve/format';
import { displaySafe } from '../../../lib/launchMetadata/validate';
import { feeReserveFor, planDeposit, poolFeesOf, solSetAside, spendableSol, type DepositPlan } from '../../../lib/solana/lp/liquidityMath';
import { planRestart, type RestartPlan, type RestartProblem } from '../../../lib/solana/lp/restart';
import { feeNow, feeRateText } from '../../../lib/solana/lp/transferFee';
import { estimatedLoss } from '../../../lib/solana/lp/opening';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import { REFERENCE_NAME, type PoolHealth } from '../../../lib/solana/lp/poolHealth';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { priceText, solText, tokenText, worthText } from '../../../lib/solana/lp/format';
import { Notice, Row, SlippagePicker } from '../curve/ui';
import { DEFAULT_SLIPPAGE_BPS, baseUnitsToInput } from '../curve/uiFormat';
import { TxFlowView } from '../curve/TxFlowView';
import { WalletNeeded } from '../curve/WalletNeeded';
import { useReturnFocus, useTxFlow, type OnSettled } from '../curve/useTxFlow';
import type { LpOpenGate, LpWriteApi } from '../curve/ports';
import { txVersionOf } from '../../../lib/launcher/solana/write/txVersion';
import { FundingNextStep } from './FundingNextStep';
import { LpAmountPair, type LpSide } from './LpAmountPair';
import { LpBeforeYouAdd, LpReviewDisclosure } from './LpDisclosures';
import { PanelFrame } from './PanelFrame';
import { FinePrint } from '../../ui/FinePrint';
import { ALL_BPS, PercentPicker } from './PercentPicker';
import { NOTES_BELOW, cannotFundText, coinAbout, coinExact, priceGapLossText, reviewOffWhy, sharePct, solExact, tokensAbout, unitsExact, useDebounced, useFlowReports, useSettledAlert, useWalletFacts } from './panelKit';
import { lpHeld } from './offers';
import { useLpWrites, type LpWrites } from './useLpWrites';
import { WhatIfPriceMoves } from './WhatIfPriceMoves';

const ADD_HINT = 'If the pool’s price moves more than this before your deposit runs, it is refused and only the network fees are spent.';
/** The words while the review is read and test-run: the form's own, and the wait before a review that opens by itself. */
const PREPARING_TEXT = 'Reading the pool and the price again, then test-running your deposit on the network…';
/** How long a form told to open on its review waits for this wallet's balances before it opens as a form. */
export const OPEN_ON_REVIEW_MS = 8_000;

/**
 * Add liquidity to one pool, in place inside its card. The numbers here are worked out
 * from the pool as the card read it, for the preview only: pressing Review reads the
 * pool, the token, the price and the wallet again and builds from those
 * (write/liquidity.ts `prepareLpDeposit`). The typed number is the most that can leave
 * on that side; the other side's limit is worked out from it.
 *
 * THE POOL'S COIN (`view.quote`: SOL, USDC or BAYLA). Every amount on the coin's side is
 * read and printed in THAT coin's decimals, never SOL's 9: a USDC amount read as SOL
 * would be a thousand times too small. A SOL pool wraps the wallet's SOL, so what can go
 * in is what is left after the fees and the account deposits. Any other coin is spent
 * from the wallet's own account for it: the whole balance can go in, and the wallet's
 * SOL only has to cover the network fee and the pool-share account's deposit.
 *
 * WARNINGS (owner ruling 2026-10-04: any token may have a pool). A pool whose checks say
 * 'allowed' may carry warnings (`health.deposits.warnings`): its price is off, it has no
 * market price to be checked against, its token copies a well-known name or can be frozen.
 * Each is said here, above Review, and again on the review, which reads everything fresh.
 * A price that is off also gets what it is estimated to cost at the amounts typed, in the
 * pool's own coin. A warning never switches Review off: the visitor is told, and decides.
 *
 * A RESTART (restart.ts). A pool whose one refusal is that it is almost empty, with the
 * outside price read (`health.restart`), is added to as a restart: the same form, worked
 * out on the pool as the top-up to that price leaves it (`planRestart`), with the top-up
 * and the check-back said, and Review builds `prepareLpRestart`.
 */
export function AddLiquidityPanel(p: AddPanelProps) {
  const writes = useLpWrites();
  const gate = writes?.gate?.kind === 'open' ? writes.gate : null;
  if (!writes || !writes.api || !gate) return null;
  return <AddInner {...p} writes={writes} api={writes.api} gate={gate} />;
}

interface AddPanelProps {
  view: PoolView;
  health: PoolHealth;
  safety: TokenSafety | null;
  tokenDecimals: number | null;
  onClose: () => void;
  /**
   * Step 2 of "Add with one coin" (AddOneCoinPanel.tsx): the amount and slippage it opens with, its title, the line above it, and its answers.
   * `review`: it opens ON its review (island answer thirty-five). Review is pressed once on the visitor's behalf, when this
   * wallet's balances are read and the amounts stand; Cancel on that review is this form.
   */
  initial?: { side: LpSide; text: string; bps?: bigint; review?: boolean };
  /** THE HOLD (step 2b): the review's Sign is held, with these words. Only the Add sheet's step 2 passes it. */
  hold?: { label: string; onPress?: (what: 'begin' | 'abort' | 'sent') => void };
  title?: string;
  lead?: ReactNode;
  onSettled?: OnSettled;
  /** Step 1 of an add made with one coin: its signature and the coin it paid. The receipt shows that swap's fee. */
  leg?: { signature: string; paid: 'quote' | 'token' };
}

function AddInner({
  view,
  health,
  safety,
  tokenDecimals,
  onClose,
  initial,
  title: titleGiven,
  lead,
  onSettled,
  leg,
  hold,
  writes,
  api,
  gate,
}: AddPanelProps & {
  writes: LpWrites;
  api: LpWriteApi;
  gate: LpOpenGate;
}) {
  const pool = view.snapshot.pool;
  const coin = view.quote;
  // A restart at the market price, when that is the only way in (restart.ts); null for an ordinary add.
  const restartAt = health.deposits.verdict !== 'allowed' ? health.restart : null;
  const title = titleGiven ?? (restartAt ? 'Restart this pool at the market price' : 'Add liquidity to this pool');
  // The pool records its token's decimals; the token read must agree before Review
  // builds anything, so the record is a safe fallback for the preview.
  const decimals = tokenDecimals ?? (view.quoteIsToken0 ? pool.mint1Decimals : pool.mint0Decimals);
  const tokenProgram = view.quoteIsToken0 ? pool.token1Program : pool.token0Program;
  const signer = writes.signerState.kind === 'ready' ? writes.signerState.signer : null;
  const [factsNonce, setFactsNonce] = useState(0);
  const facts = useWalletFacts(writes, signer?.publicKey ?? null, { tokenMint: view.tokenMint, tokenProgram, lpMint: pool.lpMint, quote: coin }, factsNonce);

  const [typed, setTyped] = useState<{ side: LpSide; text: string } | null>(initial ? { side: initial.side, text: initial.text } : null);
  const [slippageBps, setSlippageBps] = useState<bigint | null>(initial?.bps ?? DEFAULT_SLIPPAGE_BPS);

  const { record } = writes.pending;
  const { connection } = useConnection();
  const ticker = tokenTicker(view.tokenMint, safety) ?? 'tokens';
  // The receipt card names the coin in its line and its post only by a ticker of the coin's own.
  const named = ownTicker(view.tokenMint, safety) !== null;
  const owner = signer?.publicKey.toBase58() ?? null;
  const settled = useCallback<OnSettled>(
    (outcome, prepared, sig) => {
      record(outcome, prepared, sig);
      // Every add that lands ends on the receipt card (island answer twenty-five, build 6).
      if (outcome.status === 'confirmed' && owner) raiseAddReceipt(connection, outcome.signature, { view, wallet: owner, ticker, named, decimals, leg, holders: writes.readers.holders });
      onSettled?.(outcome, prepared, sig);
    },
    [record, onSettled, connection, owner, view, ticker, named, decimals, leg, writes.readers.holders],
  );
  const flow = useTxFlow(api, writes.rpc, settled, writes.pending.sent);
  // The moment for every coin (the island, 11-19): the review signed, the add's clip is asked of the island, so the
  // receipt's first tap carries the GIF even when the island is making it for the first time.
  useEffect(() => {
    if (flow.state.step !== 'submitting' || !momentWanted()) return;
    const flash = momentClip({ action: 'added', coin: { symbol: ticker, mint: view.tokenMint }, pairing: coin.symbol, unnamed: !named });
    askMoment(flash);
    // The add's own picture is asked too, only to start the island's make: its file is asked again once the add lands.
    if (owner) warmAddMoment(addClip({ action: 'added', wallet: owner, pool: view.address }, flash));
    // One ask a signing: the step is what moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.state.step]);
  const { target: reviewRef, fallback: headingRef } = useReturnFocus(flow.state.step);
  const reread = useCallback(() => setFactsNonce((n) => n + 1), []);
  useFlowReports(writes, flow.state.step, flow.locked, reread);

  // The coin's box is read in the coin's own decimals (9 for SOL, 6 for USDC and BAYLA).
  const sideDecimals = (s: LpSide) => (s === 'quote' ? coin.decimals : decimals);
  const maxIn = typed && typed.text.trim() !== '' ? parseDecimalToBaseUnits(typed.text, sideDecimals(typed.side)) : null;
  const typedBad = !!typed && typed.text.trim() !== '' && maxIn === null;

  // What the wallet can put in. Unread is null, never 0: then no Max and no balance rule.
  const band = facts?.kind === 'ok'
    ? {
        walletFloor: facts.rents.walletFloor,
        feeReserve: feeReserveFor(1),
        lpAccountRent: facts.lpAccountExists ? 0n : facts.rents.tokenAccount165,
        // Only SOL is wrapped: any other coin opens no wrapped-SOL account, so it costs none.
        wsolCreateRent: !coin.native || facts.wsol.exists ? 0n : facts.rents.tokenAccount165,
      }
    : null;
  const setAside = band ? solSetAside(band) : null;
  // SOL: what is left after the fees, the deposits and what must stay in the wallet.
  // Any other coin: the wallet's balance of it, in its own account for it. Never the
  // wrapped-SOL account, which is not read for these pools. No account is a real 0; a
  // balance that was not read stays null.
  const availableQuote =
    facts?.kind !== 'ok' || !band ? null : coin.native ? spendableSol({ lamports: facts.lamports, ...band }) : (facts.coin?.amount ?? null);
  const availableToken = facts?.kind === 'ok' ? (facts.token?.amount ?? 0n) : null;
  // A coin that is not SOL puts no SOL in, but the fee and the deposits are still paid
  // in SOL. The write layer refuses below this figure, so the form says so first.
  const shortOfSol = !coin.native && facts?.kind === 'ok' && setAside !== null && facts.lamports < setAside;
  // Said before anything is typed: a wallet that can put nothing in is not left with a greyed-out Review.
  const cannotAdd = cannotFundText({
    doing: 'add to this pool',
    forWhat: 'fees and account deposits',
    quote: coin,
    lamports: facts?.kind === 'ok' ? facts.lamports : null,
    setAside,
    availableQuote,
    availableToken,
  });

  // The token's transfer fee, sent on top of what the pool takes. The page does not read
  // the network's epoch: with a change pending this is the larger of the two settings, and
  // the review says exactly (transferFee.ts `feeNow`).
  const tokenFee = feeNow(safety?.kind === 'read' ? safety.facts?.transferFee : null, null);
  const plans = useMemo((): { free: DepositPlan | RestartPlan | RestartProblem; plan: DepositPlan | RestartPlan | RestartProblem } | null => {
    if (!typed || maxIn === null || maxIn === 0n) return null;
    const base = { quoteIsToken0: view.quoteIsToken0, driving: typed.side, maxIn, bps: slippageBps ?? DEFAULT_SLIPPAGE_BPS, fees: poolFeesOf(view.quoteIsToken0, tokenFee) };
    if (restartAt) {
      const at = { ...base, quoteDecimals: coin.decimals, tokenDecimals: decimals, perToken: restartAt.perToken };
      return {
        free: planRestart(view.snapshot, { ...at, availableQuote: null, availableToken: null }),
        plan: planRestart(view.snapshot, { ...at, availableQuote, availableToken }),
      };
    }
    return {
      // The pool's own answer, with no balance rule: what the other box shows.
      free: planDeposit(view.snapshot, { ...base, availableQuote: null, availableToken: null }),
      plan: planDeposit(view.snapshot, { ...base, availableQuote, availableToken }),
    };
  }, [typed, maxIn, slippageBps, view, availableQuote, availableToken, tokenFee, restartAt, coin.decimals, decimals]);
  // A restart's deposit is a deposit like any other, on the pool as its top-up leaves it.
  const depositOf = (x: DepositPlan | RestartPlan | RestartProblem | undefined): DepositPlan | null => (!x || 'problem' in x ? null : 'deposit' in x ? x.deposit : x);
  const free = depositOf(plans?.free);
  const plan = depositOf(plans?.plan);
  const restarted: RestartPlan | null = plans && !('problem' in plans.plan) && 'deposit' in plans.plan ? plans.plan : null;
  const problem: RestartProblem | null = plans && 'problem' in plans.plan ? plans.plan : null;

  // The coin's side of a plan, in the coin's own base units, and the token's.
  const coinOf = (pl: DepositPlan) => ({ cost: view.quoteIsToken0 ? pl.cost0 : pl.cost1, max: view.quoteIsToken0 ? pl.max0 : pl.max1 });
  // `fee`: the token's transfer fee inside `cost`, which never reaches the pool.
  const tokOf = (pl: DepositPlan) => ({ cost: view.quoteIsToken0 ? pl.cost1 : pl.cost0, max: view.quoteIsToken0 ? pl.max1 : pl.max0, fee: view.quoteIsToken0 ? pl.fee1 : pl.fee0 });
  const other: LpSide | null = typed ? (typed.side === 'quote' ? 'token' : 'quote') : null;
  const otherText = free && other ? baseUnitsToInput(other === 'quote' ? coinOf(free).cost : tokOf(free).cost, sideDecimals(other)) : '';
  const boxes = { quote: typed?.side === 'quote' ? typed.text : otherText, token: typed?.side === 'token' ? typed.text : otherText };

  const onType = (side: LpSide, text: string) => setTyped(text.trim() === '' ? null : { side, text });
  const setDriving = (side: LpSide, v: bigint) => setTyped({ side, text: baseUnitsToInput(v, sideDecimals(side)) });

  // A part (25%, 50%, 75%) of what a side can put in: the very figure its Max uses. For
  // SOL that is what is left after fees and account deposits, never the wallet's balance.
  // Offered only when that figure was read and a quarter of it is a whole smallest unit.
  const canPutIn = { quote: availableQuote, token: availableToken };
  const [part, setPart] = useState<{ side: LpSide; bps: bigint } | null>(null);
  const partOf = (side: LpSide, bps: bigint) => ((canPutIn[side] ?? 0n) * bps) / ALL_BPS;
  // It reads as pressed only while the box still holds exactly that part of what was read.
  const pressedPart = (side: LpSide) => (part?.side === side && typed?.side === side && maxIn === partOf(side, part.bps) ? part.bps : null);
  const partsFor = (side: LpSide, legend: string) =>
    (canPutIn[side] ?? 0n) < 4n ? undefined : (
      <PercentPicker
        partsOnly
        legend={legend}
        valueBps={pressedPart(side)}
        onChange={(v) => {
          if (v.bps === null) return;
          setPart({ side, bps: v.bps });
          setDriving(side, partOf(side, v.bps));
        }}
      />
    );

  // ── hints ──
  const balanceHint = (side: LpSide): string => {
    if (!signer) return 'Connect a wallet to see what you can put in.';
    if (!facts) return 'Reading your wallet…';
    if (facts.kind === 'unread') return `You have: could not read (${facts.detail})`;
    if (side === 'token') return `You have ${tokenText(availableToken ?? 0n, decimals)}.`;
    if (coin.native) return `You have ${solText(facts.lamports)}. Up to ${solText(availableQuote ?? 0n)} can go in after fees and account deposits.`;
    // Not SOL: the whole balance can go in, because the fees are not paid out of the coin.
    if (!facts.coin) return `You have: could not read (this wallet’s ${coin.symbol} was not read)`;
    return facts.coin.exists ? `You have ${coinExact(facts.coin.amount, coin)}.` : `You have no ${coin.symbol}: this wallet has no account for it.`;
  };
  const hintFor = (side: LpSide): string => {
    const base = balanceHint(side);
    if (!free || !typed || typed.side === side) return base;
    const max = side === 'quote' ? coinExact(coinOf(plan ?? free).max, coin) : `${unitsExact(tokOf(plan ?? free).max, decimals)} tokens`;
    return `Worked out from the ${typed.side === 'quote' ? coin.symbol : 'token'} amount: at most ${max} can leave your wallet. ${base}`;
  };
  const parseError = (side: LpSide) =>
    typed?.side === side && typedBad
      ? side === 'quote'
        ? `That is not a ${coin.symbol} amount (at most ${coin.decimals} decimals).`
        : `That is not an amount this token can hold (at most ${decimals} decimals).`
      : null;

  // ── the problems line ──
  const tok = (v: bigint) => tokensAbout(v, decimals);
  let problemText = '';
  let fix: { label: string; run: () => void } | null = null;
  if (problem && typed) {
    switch (problem.problem) {
      case 'too-small':
        problemText = 'Too small: at this pool’s size one side would round to zero. Add a larger amount.';
        break;
      case 'over-balance':
        if (problem.side === 'quote' && coin.native) {
          problemText = `That would leave your wallet with too little SOL to stay open on the network. The most you can add is ${solExact(problem.have)}.`;
          fix = { label: `Use ${solExact(problem.have)}`, run: () => setDriving('quote', problem.have) };
        } else if (problem.side === 'quote') {
          // Not SOL: `have` is the wallet's whole balance of the coin, so it is said as that.
          const have = problem.have;
          problemText = `This needs up to ${coinExact(problem.need, coin)} and your wallet has ${coinExact(have, coin)}.`;
          if (have > 0n) fix = { label: `Use ${coinExact(have, coin)}`, run: () => setDriving('quote', have) };
        } else {
          problemText = `This needs up to ${tokensAbout(problem.need, decimals, true)} and your wallet has ${tok(problem.have)}. Lower the ${typed.side === 'quote' ? coin.symbol : 'token'} amount, or use the most both balances allow.`;
          const most = problem.mostBoth;
          if (most !== null && most > 0n) fix = { label: 'Use the most both balances allow', run: () => setDriving(typed.side, most) };
        }
        break;
      case 'no-price':
        problemText = 'This pool is empty on one side, so it has no price to add at.';
        break;
      case 'overflow':
        problemText = 'These amounts are too large for one transaction.';
        break;
      case 'transfer-fee':
        problemText = 'The pool program would refuse this token’s transfer fee at exactly this amount. Change the amount a little.';
        break;
      case 'too-small-to-restart': {
        const least = problem.least;
        problemText =
          least === null
            ? 'Too small to restart this pool. Put in more.'
            : `Too small to restart this pool. Put in at least ${typed.side === 'quote' ? coinExact(least, coin) : `${unitsExact(least, decimals)} tokens`}.`;
        if (least !== null) fix = { label: 'Use the least that restarts it', run: () => setDriving(typed.side, least) };
        break;
      }
      case 'no-target':
        problemText = 'This pool could not be set to the market price just read. Close this and read the pool again.';
        break;
      default:
        problemText = 'These amounts could not be worked out.';
    }
  }
  // Read out once typing settles, never on every keystroke (its numbers change with each digit).
  const alertText = useSettledAlert(problemText);

  // ── the preview ──
  const S = pool.lpSupply;
  const held = writes.heldShares(pool.lpMint);
  // A restart keeps its shares less the check-back's.
  const gets = restarted ? restarted.keep : (plan?.lp ?? 0n);
  const shareRow = plan
    ? held === null
      ? `about ${sharePct(gets, S + gets)} from this deposit`
      : `${sharePct(held, S)} → ${sharePct(held + gets, S + gets)}`
    : '';
  const wsolKept = facts?.kind === 'ok' && facts.wsol.exists && facts.wsol.amount > 0n;

  // ── the warnings ──
  // The pool's price is off what it was checked against. That is a warning, not a stop,
  // so the form says what it is estimated to cost at the amounts typed. The same sum as
  // the review's (opening.ts `estimatedLoss`), fed what goes in (not the maximums) and
  // the price the check compared with. The answer is in the COIN's base units and is
  // printed in the coin's decimals. Null is "could not be worked out", never 0.
  // A restart sets the pool's price, so how far off it was costs nothing.
  const off = !restartAt && health.price.state === 'disagrees' ? health.price : null;
  const loss =
    off && plan
      ? estimatedLoss({ quoteAmount: coinOf(plan).cost, token: tokOf(plan).cost - tokOf(plan).fee, tokenDecimals: decimals, marketPricePerToken: off.reference, quote: coin })
      : null;
  const lossLine = !off
    ? null
    : !plan
      ? typed && typed.text.trim() !== ''
        ? null
        : 'Type an amount to see about how much that could cost you.'
      : priceGapLossText(loss === null ? null : coinExact(loss, coin), REFERENCE_NAME[off.against]);
  // The pool's own warnings, then the cost line: the same order as on the review.
  const ownWarnings = restartAt ? restartAt.warnings : health.deposits.warnings;
  const warningLines = lossLine ? [...ownWarnings, lossLine] : ownWarnings;
  // An open form stays open when its pool is read again, so it can sit under a card that
  // no longer takes deposits. That is said whenever the pool's check is not 'allowed',
  // with warnings or with none: drawn only beside warnings, a form on a pool with none
  // said nothing at all (review, 2026-10-04). Review is left as it is: the builder reads
  // everything again and refuses.
  const allowed = health.deposits.verdict === 'allowed' || restartAt !== null;
  const showWarnings = warningLines.length > 0 || !allowed;
  // "You can still add" is about the pool AND this wallet: not said when the form has just
  // told this wallet, above, that it cannot add.
  const warningsHead = !allowed
    ? `This pool’s checks no longer let a deposit through (its card above says why).${warningLines.length > 0 ? ' Its warnings:' : ''}`
    : cannotAdd
      ? 'Read these before you review. Each one is a risk to what you put in:'
      : 'Read these before you review. You can still add, and each one is a risk to what you put in:';
  // Review is described by them, so a screen reader says them when focus reaches the
  // button: the pool's warnings, then what the pool's coin itself adds to the risks
  // (quotes.ts `risk`), which sat outside the description on a pool with no other warning.
  const warningsId = useId();
  const coinRiskId = useId();
  const describedBy = [showWarnings ? warningsId : null, coin.risk ? coinRiskId : null].filter((id) => id !== null).join(' ') || undefined;

  // A price that is off is read out with the amounts: its cost changes with them.
  const status = useDebounced(
    plan
      ? `You would add about ${coinAbout(coinOf(plan).cost, coin)} and ${tok(tokOf(plan).cost)} and get ${unitsExact(gets, pool.lpMintDecimals)} pool shares.${lossLine ? ` ${lossLine}` : ''}`
      : '',
  );

  // A deposit to this pool still pending (this panel's own, or one found after a reload) holds it.
  const pendingHere = lpHeld(writes.pending.notes, view.address, 'add');
  // `shortOfSol`: the amounts can fit the coin and the token and still not be payable.
  const canReview = !!signer && !!plan && slippageBps !== null && !typedBad && !problem && !flow.locked && !pendingHere && maxIn !== null && !shortOfSol;
  const review = () => {
    if (!signer || !plan || !typed || maxIn === null || slippageBps === null) return;
    const shownOtherMax = typed.side === 'quote' ? tokOf(plan).max : coinOf(plan).max;
    const build = () =>
      (restartAt ? api.prepareLpRestart : api.prepareLpDeposit)(writes.rpc, gate, writes.readers, {
        owner: signer.publicKey,
        txVersion: txVersionOf(signer),
        pool: new PublicKey(view.address),
        tokenMint: new PublicKey(view.tokenMint),
        quoteMint: new PublicKey(view.quote.mint),
        driving: typed.side,
        maxIn,
        slippageBps,
        shownOtherMax,
      });
    void flow.prepare(build, { repeatable: true });
  };

  // THE SECOND SIGNATURE IS THE SECOND TAP (island answer thirty-five; `initial.review`). Step 2 of an add
  // made with one coin opened this form on what step 1 left, as two boxes to type in, and a person who had
  // chosen 0.1 SOL read 0.0498 as the wrong amount, typed 0.1 again and added double. Now Review is pressed
  // once on their behalf: the same press, asking for the same build, when this wallet's balances are read
  // and the amounts stand. Until then the form is not drawn, so its boxes never flash by. When it cannot be
  // asked for (no wallet, balances not read in OPEN_ON_REVIEW_MS, a problem with the amounts, a deposit
  // still pending), the form opens at once with its own words for why. It never opens a review by itself twice.
  const [opening, setOpening] = useState(initial?.review === true);
  const balancesRead = facts?.kind === 'ok';
  const cannotOpen = !signer || facts?.kind === 'unread' || (balancesRead && !canReview);
  // Over for good the moment it cannot be asked for, and once it was (the flow has left the form).
  if (opening && (cannotOpen || flow.state.step !== 'idle')) setOpening(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!opening || asked.current || !balancesRead || !canReview) return;
    asked.current = true;
    review();
    // `review` reads this render's amounts; it runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, balancesRead, canReview]);
  useEffect(() => {
    if (!opening) return;
    const t = setTimeout(() => setOpening(false), OPEN_ON_REVIEW_MS);
    return () => clearTimeout(t);
  }, [opening]);
  const waitsForReview = opening && !cannotOpen;

  const warnings = safety?.kind === 'read' && safety.verdict === 'warn' ? safety.warnings : [];
  const walletReady = writes.signerState.kind === 'ready';
  const reviewWhy = reviewOffWhy({ hasWallet: !!signer, cannot: cannotAdd !== null, hasAmounts: !!typed && typed.text.trim() !== '', amountsWord: 'an amount' });
  const callsItself = safety?.kind === 'read' && safety.verdict !== 'blocked' && (safety.name || safety.symbol)
    ? `${displaySafe(safety.name ?? '', 32)} (${displaySafe(safety.symbol ?? '', 12)})`
    : null;

  return (
    <PanelFrame testId="lp-add-panel" title={title} headingRef={headingRef}>
      {lead}
      <div className="space-y-1.5">
        <Row label="Pool" value={view.address} />
        <Row label="Token" value={view.tokenMint} />
        {callsItself && <Row label="Calls itself" value={callsItself} mono={false} />}
      </div>
      {flow.state.step !== 'idle' ? (
        <TxFlowView
          flow={flow}
          api={api}
          cluster={gate.cfg.cluster}
          decimals={decimals}
          signer={signer}
          extraReview={<LpReviewDisclosure kind="add" origin={view.origin} />}
          preparingText={PREPARING_TEXT}
          hold={hold}
        />
      ) : waitsForReview ? (
        <p role="status" data-testid="lp-add-opening" className="text-white/55">
          {PREPARING_TEXT}
        </p>
      ) : (
        <>
          {warnings.length > 0 && (
            <div className="space-y-1">
              <Notice tone="warn">Read these about this token first:</Notice>
              <ul className="list-disc pl-4 text-amber-300/90 space-y-0.5 [overflow-wrap:anywhere]">
                {warnings.map((w) => (
                  <li key={w.code}>{w.text}</li>
                ))}
              </ul>
            </div>
          )}
          {/* First on the form: no wallet yet, or a wallet that cannot pay for a deposit. */}
          {!walletReady && <WalletNeeded state={writes.signerState} />}
          {cannotAdd && (
            <div data-testid="lp-add-cannot" className="text-[13px] leading-relaxed space-y-1">
              <Notice tone="warn">{cannotAdd}</Notice>
              <FundingNextStep
                coin={coin}
                needsSol={coin.native ? availableQuote === 0n : shortOfSol}
                needsCoin={availableQuote === 0n}
                needsToken={availableToken === 0n}
                mint={view.tokenMint}
                wallet={signer?.publicKey.toBase58() ?? null}
              />
            </div>
          )}
          <LpAmountPair
            coin={coin}
            quote={boxes.quote}
            token={boxes.token}
            driving={typed?.side ?? null}
            tokenDecimals={decimals}
            linked
            onType={onType}
            onMax={(side) => {
              if (side === 'quote' && availableQuote !== null) setDriving('quote', availableQuote);
              if (side === 'token' && availableToken !== null) setDriving('token', availableToken);
            }}
            canMax={{ quote: availableQuote !== null, token: availableToken !== null }}
            hints={{ quote: hintFor('quote'), token: hintFor('token') }}
            errors={{ quote: parseError('quote'), token: parseError('token') }}
            extra={{
              quote: partsFor('quote', coin.native ? 'Part of the SOL that can go in' : `Part of your ${coin.symbol}`),
              token: partsFor('token', 'Part of your tokens'),
            }}
          />
          <SlippagePicker valueBps={slippageBps} onChange={setSlippageBps} hint={ADD_HINT} />
          {plan && (
            <div className="space-y-1.5" data-testid="lp-add-preview">
              <p className="text-white/45 text-[10px]">Worked out from the pool as the page read it; checked again on fresh reads when you press Review.</p>
              <Row label="You put in about" value={`${coinAbout(coinOf(plan).cost, coin)} and ${tok(tokOf(plan).cost)}`} mono={false} />
              <Row label="At most" value={`${coinExact(coinOf(plan).max, coin)} and ${unitsExact(tokOf(plan).max, decimals)} tokens`} mono={false} />
              {tokenFee && (
                <Row
                  label="The token’s own transfer fee"
                  value={`about ${tokensAbout(tokOf(plan).fee, decimals, true)} of those (${feeRateText(tokenFee)}), kept by the token for its fee collector; the pool gets the rest`}
                  mono={false}
                />
              )}
              {restarted && restartAt && (
                <>
                  <Row label="Restarts at" value={`${priceText(restartAt.perToken, coin)} (Jupiter)`} mono={false} />
                  <Row
                    label="Also goes in, for good"
                    value={`${coinExact(view.quoteIsToken0 ? restarted.topUpSent0 : restarted.topUpSent1, coin)} and ${unitsExact(view.quoteIsToken0 ? restarted.topUpSent1 : restarted.topUpSent0, decimals)} tokens (${worthText(coinAbout(restarted.costQuote, coin, true))}), to set the pool to that price`}
                    mono={false}
                  />
                </>
              )}
              <Row label="You get" value={`${unitsExact(gets, pool.lpMintDecimals)} pool shares, exactly`} mono={false} />
              <Row label="Your share of the pool" value={shareRow} mono={false} />
              <Row label="Pool fee to add" value="none" mono={false} />
            </div>
          )}
          {walletReady && <WalletNeeded state={writes.signerState} />}
          {/* Always there, so a new problem is read out the moment it appears. */}
          <div className="space-y-2">
            <p role="alert" className="text-rose-300/90">
              {alertText}
            </p>
            {fix && (
              <button type="button" className="btn-secondary w-full min-h-[44px] text-[12px]" onClick={fix.run}>
                {fix.label}
              </button>
            )}
          </div>
          {/* What the pool's own checks warn of, said before Review and again on the review. It never
              switches Review off. Also here: that the pool's checks no longer let a deposit through. */}
          {showWarnings && (
            <div id={warningsId} data-testid="lp-add-warnings" className="space-y-1">
              <Notice tone="warn">{warningsHead}</Notice>
              {warningLines.map((w) => (
                <Notice key={w} tone="warn">
                  {w}
                </Notice>
              ))}
            </div>
          )}
          {/* What this coin adds to the risks (quotes.ts), said before Review and again on it. */}
          {coin.risk && (
            <div id={coinRiskId} data-testid="lp-add-coin-risk">
              <Notice tone="warn">{coin.risk}</Notice>
            </div>
          )}
          <p className="text-white/60">{NOTES_BELOW}</p>
          {!canReview && reviewWhy && (
            <p className="text-amber-300/90 text-[12px]" data-testid="lp-review-why">
              {reviewWhy}
            </p>
          )}
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              ref={reviewRef}
              type="button"
              className="btn-primary w-full min-h-[44px] text-[13px] disabled:opacity-60 disabled:grayscale"
              aria-describedby={describedBy}
              disabled={!canReview}
              onClick={review}
            >
              {restartAt ? 'Review: restart this pool' : 'Review: add liquidity'}
            </button>
            <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onClose}>
              Close
            </button>
          </div>
          {/* Only SOL is wrapped. The coin's words are the review's own (TxFlowView.tsx). */}
          <FinePrint summary={`Your ${coin.symbol}`}>
            <p>
              {!coin.native
                ? `Your ${coin.symbol} is spent straight from your own ${coin.symbol} account. Nothing is wrapped, and what the pool does not use never leaves that account. The network fee and any account deposit are paid in SOL.`
                : wsolKept && facts?.kind === 'ok'
                  ? `You already hold ${unitsExact(facts.wsol.amount, 9)} wrapped SOL. None of it is spent. Up to ${plan ? solExact(coinOf(plan).max - coinOf(plan).cost) : 'the unused part'} of this deposit that the pool does not use stays in that account as wrapped SOL; your wallet app can unwrap it.`
                  : 'Your SOL is wrapped into a token account for the deposit, and the account is closed at the end, so anything not used comes back as plain SOL.'}
            </p>
          </FinePrint>
          {/* Under Review, so it never pushes the button down; first of the notes the line above Review points to. */}
          <WhatIfPriceMoves view={view} />
        </>
      )}
      <LpBeforeYouAdd launchPool={view.origin === 'launch-pool'} config={view.config} enableCreatorFee={pool.enableCreatorFee} reviewing={flow.state.step === 'review'} />
      <p role="status" className="sr-only">
        {flow.state.step === 'idle' ? status : ''}
      </p>
    </PanelFrame>
  );
}
