import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { associatedTokenAddress } from '../../../lib/launcher/solana/curve/ix';
import { formatTokenAmount } from '../../../lib/launcher/solana/curve/format';
import { displaySafe } from '../../../lib/launchMetadata/validate';
import { swapEnabled } from '../../../lib/solana/cpswap/program';
import { claimableShares, feeReserveFor, isPlanProblem, planWithdraw, planWithdrawShares, poolFeesOf, type PlanProblem, type WithdrawPlan } from '../../../lib/solana/lp/liquidityMath';
import { feeNow, feeRateText } from '../../../lib/solana/lp/transferFee';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import { formatWhen } from '../../../lib/solana/lp/poolHealth';
import type { Position } from '../../../lib/solana/lp/positions';
import { quoteCoin } from '../../../lib/solana/lp/quotes';
import { tokenTicker } from '../../../lib/solana/lp/identity';
import { TOKEN_PROGRAM, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { FinePrint } from '../../ui/FinePrint';
import { Stat, StatGrid, Tell } from '../../ui/Tell';
import { DrainTank } from '../../pour/DrainTank';
import { coinArt } from '../../../lib/coinArt';
import { Notice, Row, SlippagePicker } from '../curve/ui';
import { DEFAULT_SLIPPAGE_BPS, sharePercent } from '../curve/uiFormat';
import { TxFlowView } from '../curve/TxFlowView';
import { WalletNeeded } from '../curve/WalletNeeded';
import { useReturnFocus, useTxFlow } from '../curve/useTxFlow';
import type { LpClaimBasis, LpOpenGate, LpWriteApi, PreparedTx } from '../curve/ports';
import { txVersionOf } from '../../../lib/launcher/solana/write/txVersion';
import { ALL_BPS, PercentPicker } from './PercentPicker';
import { PanelFrame } from './PanelFrame';
import { coinAbout, coinExact, sharePct, solAbout, solExact, tokensAbout, unitsExact, useDebounced, useFlowReports, useSettledAlert, useWalletFacts } from './panelKit';
import { lpHeld } from './offers';
import { dropClaimSent, noteClaimSent } from '../../../lib/solana/lp/claimed';
import { useLpWrites, type LpWrites } from './useLpWrites';

const REMOVE_HINT = 'If the pool’s price moves more than this before your withdrawal runs, it is refused and only the network fees are spent.';
/** One signature's network fee, for the row that says what leaving costs. */
const BASE_FEE_LAMPORTS = 5_000n;

/**
 * Take liquidity out of one pool, in place inside its position row. Offered whenever
 * the pool program itself would let the person leave (offers.ts `withdrawOffer`), and
 * never held back for the price, the open time, the swap or deposit switches or the
 * token's verdict. Pressing Review reads the pool and the pool-share account again and
 * builds from those (write/liquidity.ts `prepareLpWithdraw`).
 *
 * THE POOL'S COIN (`view.quote`: SOL, USDC or BAYLA). What comes back on the coin's side
 * is printed in THAT coin's decimals, never SOL's 9. SOL comes back as plain SOL. Any
 * other coin is paid into the wallet's own account for it, which the withdrawal opens
 * when it is missing. Nothing about the coin ever switches Review off: not a missing
 * account, not a balance that could not be read, not a wallet that may be short of the
 * SOL to open an account. That last one is said as a warning, and the review's own
 * reads and its test run decide.
 *
 * AFTER IT LANDS. The confirmed card says what came out, from the review's own figures, and
 * offers the two ways on: swap the token on the site's Solana swap, or the All pools list
 * (`onAllPools`, set by the section) to add it somewhere else.
 *
 * CLAIM FEES (`claim`). The same withdrawal, of the shares that are the position's fee
 * growth alone (liquidityMath.ts `claimableShares`, from the ledger's basis): no percent to
 * pick, and what was put in stays in the pool. The pool program has no claim step of its
 * own; this is its ordinary withdraw, sized so. Shares that changed since the ledger was
 * worked out are said, and nothing is offered for review. ONE PRESS: the row's Claim fees
 * test-runs the claim at once and opens the wallet when it passes, the review on screen
 * beside it; no Review or Sign press.
 */
export function RemoveLiquidityPanel(p: {
  position: Position;
  view: PoolView;
  safety: TokenSafety | null;
  tokenDecimals: number | null;
  chainNow: bigint | null;
  setAside: boolean;
  onClose: () => void;
  /** Set by the section: "Add to another pool" brings the All pools list onto the screen. */
  onAllPools?: () => void;
  /** Claim fees: the ledger's figures for the shares held when it was worked out. */
  claim?: LpClaimBasis;
  /** Claim fees on a position with a withdrawal: its Fees earned counts fees that withdrawal already took out. */
  claimAfterWithdrawal?: boolean;
}) {
  const writes = useLpWrites();
  const gate = writes?.gate?.kind === 'open' ? writes.gate : null;
  if (!writes || !writes.api || !gate) return null;
  return <RemoveInner {...p} writes={writes} api={writes.api} gate={gate} />;
}

function RemoveInner({
  position,
  view,
  safety,
  tokenDecimals,
  chainNow,
  setAside,
  onClose,
  onAllPools,
  claim,
  claimAfterWithdrawal = false,
  writes,
  api,
  gate,
}: {
  position: Position;
  view: PoolView;
  safety: TokenSafety | null;
  tokenDecimals: number | null;
  chainNow: bigint | null;
  setAside: boolean;
  onClose: () => void;
  onAllPools?: () => void;
  claim?: LpClaimBasis;
  claimAfterWithdrawal?: boolean;
  writes: LpWrites;
  api: LpWriteApi;
  gate: LpOpenGate;
}) {
  const pool = view.snapshot.pool;
  const coin = view.quote;
  const decimals = tokenDecimals ?? (view.quoteIsToken0 ? pool.mint1Decimals : pool.mint0Decimals);
  const tokenProgram = view.quoteIsToken0 ? pool.token1Program : pool.token0Program;
  const signer = writes.signerState.kind === 'ready' ? writes.signerState.signer : null;
  const [factsNonce, setFactsNonce] = useState(0);
  const facts = useWalletFacts(writes, signer?.publicKey ?? null, { tokenMint: view.tokenMint, tokenProgram, lpMint: null, quote: coin }, factsNonce);

  // Nothing chosen at first: nothing can be reviewed until the person picks.
  const [pct, setPct] = useState<bigint | 'bad' | null>(null);
  const [slippageBps, setSlippageBps] = useState<bigint | null>(DEFAULT_SLIPPAGE_BPS);

  const flow = useTxFlow(api, writes.rpc, writes.pending.record, writes.pending.sent);
  const { target: reviewRef, fallback: headingRef } = useReturnFocus(flow.state.step);
  const reread = useCallback(() => setFactsNonce((n) => n + 1), []);
  // A claim once sent is never offered again on the balance it was worked out for, unless its
  // outcome says it did not land (claimed.ts).
  const claimStep = !claim ? null : flow.state.step === 'sent' ? 'sent' : flow.state.step === 'outcome' ? flow.state.outcome.status : null;
  useEffect(() => {
    if (!claim || claimStep === null) return;
    // Sent, landed, or not known yet: each may be on chain. (A quick send can reach its outcome before 'sent' is drawn.)
    if (claimStep === 'sent' || claimStep === 'confirmed' || claimStep === 'unknown') noteClaimSent(position.lpAccount, claim.heldAtRead);
    else if (claimStep === 'expired' || claimStep === 'reverted' || claimStep === 'not-sent') dropClaimSent(position.lpAccount, claim.heldAtRead);
  }, [claimStep, claim, position.lpAccount]);
  useFlowReports(writes, flow.state.step, flow.locked, reread);

  const held = position.lpAmount;
  // The token's transfer fee, taken off its payout. With a change pending the page uses
  // the larger of the two settings; the review says exactly (transferFee.ts `feeNow`).
  const tokenFee = feeNow(safety?.kind === 'read' ? safety.facts?.transferFee : null, null);
  // A claim's figures belong to the shares they were worked out for; any other balance is said, never claimed against.
  const claimStale = !!claim && claim.heldAtRead !== held;
  const result = useMemo(() => {
    const bps = slippageBps ?? DEFAULT_SLIPPAGE_BPS;
    const fees = poolFeesOf(view.quoteIsToken0, tokenFee);
    if (claim) {
      if (claimStale) return null;
      const lp = claimableShares(view.snapshot, claim);
      return lp < 1n ? ({ problem: 'too-small', minLp: null } as const) : planWithdrawShares(view.snapshot, { held, lp, bps, fees });
    }
    return typeof pct === 'bigint' ? planWithdraw(view.snapshot, { held, pctBps: pct, bps, fees }) : null;
  }, [claim, claimStale, pct, view, held, slippageBps, tokenFee]);
  const plan: WithdrawPlan | null = result && !isPlanProblem(result) ? result : null;
  const problem: PlanProblem | null = result && isPlanProblem(result) ? result : null;
  // The coin's side of a plan, in the coin's own base units, and the token's.
  const coinOut = (pl: WithdrawPlan) => ({ out: view.quoteIsToken0 ? pl.out0 : pl.out1, min: view.quoteIsToken0 ? pl.min0 : pl.min1 });
  // `fee`: what the token's transfer fee keeps of its payout; `out` is already after it.
  const tokOut = (pl: WithdrawPlan) => ({ out: view.quoteIsToken0 ? pl.out1 : pl.out0, min: view.quoteIsToken0 ? pl.min1 : pl.min0, fee: view.quoteIsToken0 ? pl.fee1 : pl.fee0 });
  const shares = (v: bigint) => unitsExact(v, pool.lpMintDecimals);
  const tok = (v: bigint) => tokensAbout(v, decimals);

  let problemText = '';
  // The fact in a few words, over the whole of `problemText`; empty when the whole line is already short.
  let problemShort = '';
  let takeAll = false;
  if (claimStale) {
    problemText = 'Your pool shares changed since your fees were worked out. Work them out again, then claim.';
    problemShort = 'Your shares changed: work fees out again';
  } else if (claim && problem) {
    problemText =
      problem.problem === 'dust-remainder'
        ? 'Taking out just the fees would leave too few shares to ever take out at this pool’s size. Remove all of it instead.'
        : 'The fees in this position are too small to take out yet: one side would round to zero.';
    problemShort = problem.problem === 'dust-remainder' ? 'Would strand your last shares' : 'Fees too small to take out yet';
  } else if (pct === 'bad') problemText = 'Enter a percent from 0.01 to 100.';
  else if (problem) {
    switch (problem.problem) {
      case 'dust-remainder':
        problemText = `That would leave ${shares(problem.keep)} pool shares, too few to ever take out at this pool’s size. Take out all of it instead?`;
        problemShort = `Would strand ${shares(problem.keep)} shares`;
        takeAll = true;
        break;
      case 'too-small':
        problemText = 'Too small: one side would round to zero. Take out a larger share, or all of it.';
        problemShort = 'Too small: one side rounds to zero';
        break;
      default:
        problemText = 'This could not be worked out from the pool as the page read it. Read your positions again.';
        problemShort = 'Not worked out: read positions again';
    }
  }
  // Read out once typing settles, never on every keystroke (its numbers change with each digit).
  const alertText = useSettledAlert(problemText);

  // Where the tokens land: the associated account under the pool's token program, which
  // the withdrawal opens when it is missing. Said only once the wallet was read.
  const owner = signer?.publicKey ?? null;
  const tokenMissing = facts?.kind === 'ok' && !facts.token;
  const tokenAccount = useMemo(
    () =>
      !owner || facts?.kind !== 'ok'
        ? null
        : facts.token
          ? facts.token.address
          : associatedTokenAddress(new PublicKey(view.tokenMint), owner, new PublicKey(tokenProgram)).toBase58(),
    [owner, facts, view.tokenMint, tokenProgram],
  );
  // A classic account is 165 bytes; a Token-2022 one is larger and sized by its mint (D20),
  // so its deposit is left to the review, which reads it exactly.
  const rent = facts?.kind === 'ok' && tokenProgram === TOKEN_PROGRAM ? facts.rents.tokenAccount165 : null;
  const solArrives =
    facts?.kind !== 'ok'
      ? 'not read yet (the review will say)'
      : facts.wsol.exists && facts.wsol.amount > 0n
        ? 'as wrapped SOL in the account you already hold'
        : 'as plain SOL';
  // A coin that is not SOL arrives in the wallet's own account for it, opened here when
  // there is none. Null for SOL, and while the wallet is unread: nothing is said of an
  // account that was not looked at.
  const coinAccount = !coin.native && facts?.kind === 'ok' ? facts.coin : null;
  const coinMissing = coinAccount !== null && !coinAccount.exists;
  // Sized by the coin's own mint (165 bytes for USDC, 170 for BAYLA), so it is the kit's figure.
  const coinRent = facts?.kind === 'ok' ? (facts.rents.coinAccount ?? null) : null;
  // The accounts this withdrawal opens, each with the deposit it keeps (null: the review reads it).
  const opens = [...(tokenMissing ? [{ what: 'token', rent }] : []), ...(coinMissing ? [{ what: coin.symbol, rent: coinRent }] : [])];
  const opensText = opens.map((o) => `the ${o.what} account`).join(' and ');
  const depositsKnown = opens.every((o) => o.rent !== null);
  // What those accounts' deposits come to. One that was not read is counted at the classic
  // account's deposit, never at 0: no token account costs less, so the sum is then the
  // LEAST they can come to (`depositsKnown` says whether it is exact). Counted as 0, a
  // wallet short of SOL was told a figure half the truth, or told nothing (review, 2026-10-04).
  const smallestDeposit = facts?.kind === 'ok' ? facts.rents.tokenAccount165 : 0n;
  const deposits = opens.reduce((sum, o) => sum + (o.rent ?? smallestDeposit), 0n);
  // The wallet pays those deposits and the fee in SOL before anything comes back, and
  // must keep its own floor. Below that it MAY be refused: said, never a reason to stop
  // someone leaving. Only for a coin that is not SOL (a SOL pool's words are unchanged).
  const mayLackSol =
    !coin.native && facts?.kind === 'ok' && opens.length > 0 && facts.lamports < deposits + feeReserveFor(1) + facts.rents.walletFloor
      ? { has: facts.lamports, deposits }
      : null;

  const swapsLine = !swapEnabled(pool)
    ? 'Swaps on this pool are switched off. That does not stop you taking your liquidity out.'
    : chainNow !== null && chainNow < pool.openTime
      ? `Swaps on this pool are blocked until ${formatWhen(pool.openTime)}. That does not stop you taking your liquidity out.`
      : null;
  const blockedLine =
    safety?.kind === 'read' && safety.verdict === 'blocked'
      ? `This site does not take new deposits of this token (${safety.blocks[0]?.text ?? 'see the token check'}). You can still take your liquidity out.`
      : null;

  const value = position.value;
  const holdText = value
    ? `${value.sharePct.toFixed(4)}% of the pool, worth about ${coinAbout(view.quoteIsToken0 ? value.token0 : value.token1, coin)} and ${tok(view.quoteIsToken0 ? value.token1 : value.token0)}`
    : `${shares(held)} pool shares`;

  const status = useDebounced(
    plan ? `You would give back ${shares(plan.lp)} pool shares and get at least ${coinExact(coinOut(plan).min, coin)} and ${unitsExact(tokOut(plan).min, decimals)} tokens.` : '',
  );

  // A withdrawal from this pool still pending (this panel's own, or one found after a reload) holds it.
  const pendingHere = lpHeld(writes.pending.notes, view.address, 'remove');
  const amountChosen = claim ? !claimStale : typeof pct === 'bigint';
  const canReview = !!signer && !!plan && slippageBps !== null && !flow.locked && !pendingHere && amountChosen;
  const review = () => {
    if (!signer || !plan || !amountChosen || slippageBps === null) return;
    const base = {
      owner: signer.publicKey,
      txVersion: txVersionOf(signer),
      pool: new PublicKey(view.address),
      tokenMint: new PublicKey(view.tokenMint),
      quoteMint: new PublicKey(view.quote.mint),
      // A coin off the list is built only as this page read it (write/liquidity.ts). A listed coin is looked up there.
      ...(view.quote.outside ? { shownCoin: view.quote } : {}),
      lpAccount: new PublicKey(position.lpAccount),
      slippageBps,
    };
    const build = () =>
      claim ? api.prepareLpWithdraw(writes.rpc, gate, { ...base, claim }) : api.prepareLpWithdraw(writes.rpc, gate, { ...base, pctBps: pct as bigint });
    void flow.prepare(build, { repeatable: true });
  };
  // ONE PRESS (owner, 2026-11-19): the row's Claim fees opens this panel already test-running
  // the claim, and the wallet opens when it passes (TxFlowView `signWhenReady`). Only when it
  // could go the moment the panel opened; otherwise the form says why, and its Claim fees
  // button is the one press.
  const firstLook = useRef(true);
  useEffect(() => {
    if (!firstLook.current) return;
    firstLook.current = false;
    if (claim && canReview) review();
  });

  const callsItself = !setAside && safety?.kind === 'read' && (safety.name || safety.symbol)
    ? `${displaySafe(safety.name ?? '', 32)} (${displaySafe(safety.symbol ?? '', 12)})`
    : null;

  // The token by name on the confirmed card, as the pool's heading says it (identity.ts): a
  // copy of a well-known ticker reads "fake USDC", never "5 USDC". A row set aside, or a
  // blocked token, is named only when it is a pairing coin. Else "tokens".
  const tokenName =
    !setAside && (safety?.kind !== 'read' || safety.verdict !== 'blocked') ? tokenTicker(view.tokenMint, safety) : (quoteCoin(view.tokenMint)?.symbol ?? null);
  // What came out, from the transaction that was signed: "about", as the review said it
  // (the pool read when it was built). Nothing is said without that summary.
  const removed = (prepared: PreparedTx | null) => {
    const s = prepared?.summary.kind === 'lp-withdraw' ? prepared.summary : null;
    const got = s
      ? `${coinAbout(s.quoted.quote, s.quote)} and ${tokenName ? `${formatTokenAmount(s.quoted.token, s.tokenDecimals, 4).text} ${tokenName}` : tokensAbout(s.quoted.token, s.tokenDecimals)}`
      : null;
    return (
      <div className="space-y-2" data-testid="lp-removed">
        {got && <p className="text-white/85">You got about {got}.</p>}
        {/* A claim leaves the position in the pool: nothing to swap or move on with here. */}
        {!claim && (
        <div className="flex flex-col sm:flex-row gap-2">
          {/* The swap opens paying with the token for the pool's coin, each by its address. A set-aside token is not offered. */}
          {!setAside && (
            <Link
              to={`/solana?in=${view.tokenMint}&out=${coin.mint}`}
              className="btn-secondary min-h-[44px] w-full px-4 text-[12px] inline-flex items-center justify-center"
            >
              Swap it
            </Link>
          )}
          {onAllPools && (
            <button
              type="button"
              className="btn-secondary min-h-[44px] w-full px-4 text-[12px]"
              onClick={() => {
                // The pools and positions are read again, as Close does, and the list comes onto the screen.
                writes.finished();
                onAllPools();
              }}
            >
              Add to another pool
            </button>
          )}
        </div>
        )}
      </div>
    );
  };

  return (
    <PanelFrame testId={claim ? 'lp-claim-panel' : 'lp-remove-panel'} title={claim ? 'Claim fees from this pool' : 'Remove liquidity from this pool'} headingRef={headingRef}>
      <Tell
        short={
          <>
            {tokenName && <b>{tokenName} </b>}
            <span className="font-mono text-[10.5px] tracking-tight [overflow-wrap:anywhere]">{view.tokenMint}</span>
          </>
        }
      >
        <Row label="Pool" value={view.address} />
        {callsItself && <Row label="Calls itself" value={callsItself} mono={false} />}
        <Row label="Pool shares you hold" value={shares(held)} mono={false} />
      </Tell>
      {!claim && <DrainTank a={{ symbol: coin.symbol, logo: coinArt('solana', coin.mint) }} b={{ symbol: tokenName ?? '?', logo: tokenName === null ? null : coinArt('solana', view.tokenMint) }} out={typeof pct === 'bigint' ? Number(pct) / 10_000 : 0} testId="lp-remove-tank" />}
      {flow.state.step !== 'idle' ? (
        <TxFlowView
          flow={flow}
          api={api}
          cluster={gate.cfg.cluster}
          decimals={decimals}
          signer={signer}
          preparingText={
            claim
              ? 'Reading the pool again and test-running your claim on the network. Your wallet opens next…'
              : 'Reading the pool again and test-running your withdrawal on the network…'
          }
          afterConfirmed={removed}
          signWhenReady={!!claim}
          // Held to send, as every add and opening is. A claim opens the wallet from its one press.
          hold={claim ? undefined : { label: 'Hold to take it out' }}
        />
      ) : (
        <>
          {claim ? (
            <div className="space-y-1">
              <Row label="You hold" value={holdText} mono={false} />
              <Tell short="Pays out fees; the rest stays in">Gives back just enough of your shares to pay out the fees they earned. The rest stay in the pool.</Tell>
              {claimAfterWithdrawal && (
                <Tell testId="lp-claim-after-withdrawal" short="Only fees still in the pool">
                  Fees earned also counts any fees your earlier withdrawals took out. This pays out only the ones still in the pool.
                </Tell>
              )}
            </div>
          ) : (
            <>
              <Row label="You hold" value={holdText} mono={false} />
              <PercentPicker valueBps={typeof pct === 'bigint' ? pct : null} onChange={(v) => setPct(v.bad ? 'bad' : v.bps)} />
            </>
          )}
          {plan && (
            <div className="space-y-1.5" data-testid={claim ? 'lp-claim-preview' : 'lp-remove-preview'}>
              <Row label="You get about" value={`${coinAbout(coinOut(plan).out, coin)} and ${tok(tokOut(plan).out)}`} mono={false} />
              <Row label="You get at least" value={`${coinExact(coinOut(plan).min, coin)} and ${unitsExact(tokOut(plan).min, decimals)} tokens`} mono={false} />
              {tokenFee && (
                <Row
                  label="The token’s own transfer fee"
                  value={`about ${tokensAbout(tokOut(plan).fee, decimals, true)} more (${feeRateText(tokenFee)}), kept by the token for its fee collector; the amounts above are after it`}
                  mono={false}
                />
              )}
              <FinePrint summary="Every detail">
              <p>An estimate, from your position as the page read it. Review reads it all again.</p>
              <Row label="You give back" value={`${shares(plan.lp)} pool shares (${sharePercent(plan.lp, held) ?? sharePct(plan.lp, held)} of yours)`} mono={false} />
              <Row label="You keep" value={plan.keep > 0n ? `${shares(plan.keep)} pool shares` : 'none in this pool'} mono={false} />
              {coin.native ? (
                <Row label="The SOL arrives" value={solArrives} mono={false} />
              ) : coinAccount ? (
                <>
                  <Row label={`The ${coin.symbol} arrives in`} value={coinAccount.address} />
                  {coinMissing && (
                    <p className="text-white/55 text-[10px]">
                      {coinRent !== null
                        ? `Opened for you; its deposit of ${solExact(coinRent)} stays in that account.`
                        : 'Opened for you; its deposit stays in that account (the review shows the amount).'}
                    </p>
                  )}
                </>
              ) : (
                <Row label={`The ${coin.symbol} arrives in`} value={`this wallet’s own ${coin.symbol} account, opened for you if it has none (not read yet; the review will say)`} mono={false} />
              )}
              {tokenAccount && (
                <>
                  <Row label="The tokens arrive in" value={tokenAccount} />
                  {tokenMissing && (
                    <p className="text-white/55 text-[10px]">
                      {rent !== null
                        ? `Opened for you; its deposit of ${solExact(rent)} stays in that account.`
                        : 'Opened for you; its deposit stays in that account (the review shows the amount).'}
                    </p>
                  )}
                </>
              )}
              <Row label="Pool fee to take out" value="none" mono={false} />
              </FinePrint>
            </div>
          )}
          <StatGrid>
            <Stat label="Slippage" value={slippageBps === null ? '–' : `${Number(slippageBps) / 100}%`} tone={slippageBps === null ? 'warn' : undefined}>
              <SlippagePicker valueBps={slippageBps} onChange={setSlippageBps} hint={REMOVE_HINT} />
            </Stat>
            <Stat
              testId="lp-remove-fee"
              label={opens.length > 0 ? 'Fee and deposit' : 'Network fee'}
              value={facts?.kind === 'ok' && depositsKnown ? solExact(BASE_FEE_LAMPORTS + deposits) : `from ${solAbout(BASE_FEE_LAMPORTS)}`}
            >
              <p>
                {opens.length > 0 && !depositsKnown
                  ? `About ${solAbout(BASE_FEE_LAMPORTS)}, plus a deposit for ${opensText} it opens (the review shows ${opens.length > 1 ? 'them' : 'it'}).`
                  : facts?.kind !== 'ok'
                    ? `About ${solAbout(BASE_FEE_LAMPORTS)}, plus a deposit if your token account${coin.native ? '' : ` or your ${coin.symbol} account`} is missing.`
                    : opens.length > 0
                      ? `The network fee, about ${solAbout(BASE_FEE_LAMPORTS)}, and a deposit for ${opensText} it opens.`
                      : 'The pool takes no fee to leave.'}
              </p>
            </Stat>
          </StatGrid>
          {swapsLine && (
            <Notice tone="warn" short={swapEnabled(pool) ? 'Swaps not open yet: you can still leave' : 'Swaps off: you can still leave'}>
              {swapsLine}
            </Notice>
          )}
          {blockedLine && (
            <Notice tone="warn" short="No new deposits: you can still leave">
              {blockedLine}
            </Notice>
          )}
          {/* A warning only. Review stays on: its own reads and its test run decide. */}
          {mayLackSol && (
            <div data-testid="lp-remove-may-lack-sol">
              <Notice tone="warn" short={`May be short of SOL: has ${solExact(mayLackSol.has)}`}>
                {`This wallet may be short of SOL for this. It has ${solExact(mayLackSol.has)}. This withdrawal opens ${opensText}, ${
                  opens.length > 1 ? 'whose deposits come to' : 'whose deposit is'
                } ${depositsKnown ? solExact(mayLackSol.deposits) : `at least ${solExact(mayLackSol.deposits)} (the review shows the exact figure)`}, and pays the network fee. You can still press Review: it test-runs the withdrawal and says for sure. If it is refused, send a little SOL to this wallet and try again.`}
              </Notice>
            </div>
          )}
          <div className="space-y-2">
            <div role="alert" className="text-rose-300/90">
              {alertText && alertText === problemText && problemShort ? (
                <Tell tone="bad" short={problemShort}>
                  {alertText}
                </Tell>
              ) : (
                alertText
              )}
            </div>
            {takeAll && (
              <button type="button" className="btn-secondary w-full min-h-[44px] text-[12px]" onClick={() => setPct(ALL_BPS)}>
                Take out all of it
              </button>
            )}
          </div>
          {/* One big press: Connect until there is a wallet, then Review. */}
          {!signer && <WalletNeeded state={writes.signerState} />}
          <div className="flex flex-col sm:flex-row gap-2">
            <button ref={reviewRef} type="button" className={`btn-primary w-full min-h-[48px] text-[14px] font-bold disabled:opacity-60 disabled:grayscale${signer ? '' : ' hidden'}`} disabled={!canReview} onClick={review}>
              {claim ? 'Open my wallet to claim' : 'Review: remove liquidity'}
            </button>
            <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onClose}>
              Close
            </button>
          </div>
          {owner && (
            <Tell short={`From ${owner.toBase58().slice(0, 4)}…${owner.toBase58().slice(-4)}`}>
              <Row label="Your wallet" value={owner.toBase58()} />
            </Tell>
          )}
        </>
      )}
      <p role="status" className="sr-only">
        {flow.state.step === 'idle' ? status : ''}
      </p>
    </PanelFrame>
  );
}
