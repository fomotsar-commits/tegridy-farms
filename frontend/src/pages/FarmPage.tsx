import { useState, useEffect, useRef, useCallback, type CSSProperties } from 'react';
import { m } from 'framer-motion';
import { useAccount } from 'wagmi';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { CURRENT_SEASON, LOCK_OPTIONS } from '../lib/constants';
import { formatEther } from 'viem';
import { localeCut } from '../lib/formatting';
import { stakingClaimPaid, stakingStakeReturned, NOTHING_PAID_COPY } from '../lib/stakingClaimPaid';
import { stakingBetaPhase, betaReadsFromHooks, NEW_STAKES_CLOSED_LINE } from '../lib/stakingBetaOver';
import { StakingBetaOverNotice } from '../components/farm/StakingBetaOverNotice';
import { WrongChainBanner } from '../components/ui/WrongChainGuard';
import { calculateBoost } from '../lib/boostCalculations';
import { useFarmStats } from '../hooks/useFarmStats';
import { usePoolData } from '../hooks/usePoolData';
import { useUserPosition } from '../hooks/useUserPosition';
import { useFarmActions } from '../hooks/useFarmActions';
import { useNFTBoost } from '../hooks/useNFTBoost';
import { useTOWELIPrice } from '../contexts/PriceContext';
import { usePriceHistory } from '../hooks/usePriceHistory';
import { useTransactionReceipt } from '../hooks/useTransactionReceipt';
import type { ReceiptType } from '../hooks/useTransactionReceipt';
import { useConfetti } from '../hooks/useConfetti';
import { usePoolTVL } from '../hooks/usePoolTVL';
import { useLPFarming } from '../hooks/useLPFarming';
import { useAutoRefreshBoost } from '../hooks/useAutoRefreshBoost';
import { useOneClickStake } from '../hooks/useOneClickStake';
import { usePageTitle } from '../hooks/usePageTitle';
import { useAutoReset } from '../hooks/useAutoReset';
import { safeParseEther } from '../lib/safeParseEther';
import { surfaceTxError, isUserRejection } from '../lib/txErrors';
import { seasonStatus } from '../lib/season';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { ConnectPrompt } from '../components/ui/ConnectPrompt';

import { BUNGALOWS, DEFAULT_BUNGALOW_ID } from '../lib/bungalows';
import { useActiveBungalowId } from '../hooks/useActiveBungalowId';
import { BungalowFarmPanel } from '../components/bungalow/BungalowFarmPanel';
import { VenuePoolIndex } from '../components/farm/VenuePoolIndex';
import { IsoIsland } from '../components/farm/IsoIsland';
import { rowTerms, venuePoolRows } from '../lib/venuePools';
import { planAspect } from '../lib/isoPlan';
import { EDITORIAL_GRAIN, EDITORIAL_GREEN, EDITORIAL_INK, HEADING_FONT, pad2 } from '../lib/editorial';
import { SheetRuler } from '../components/dwg/SheetRuler';
import { HarvestCard } from '../components/farm/HarvestCard';
import { BackToEarn } from '../components/farm/BackToEarn';
import { FarmStatsRow } from '../components/farm/FarmStatsRow';
import { IncentivesStrip } from '../components/farm/IncentivesStrip';
import { RealYieldProof } from '../components/RealYieldProof';
import { LPFarmingSection } from '../components/farm/LPFarmingSection';
import { StakingCard } from '../components/farm/StakingCard';
import type { ConfirmState } from '../components/farm/StakingCard';
import { LegacyStakingExit } from '../components/farm/LegacyStakingExit';
import { BoostScheduleTable } from '../components/farm/BoostScheduleTable';
import { UPCOMING_POOLS } from '../components/farm/poolConfig';
import { LivePoolCard } from '../components/farm/LivePoolCard';
import { UpcomingPoolCard } from '../components/farm/UpcomingPoolCard';
import { ArtImg } from '../components/ArtImg';
import { CardArt } from '../components/ui/CardArt';
import { PageArtBackdrop } from '../components/PageArtBackdrop';
import { FinePrint } from '../components/ui/FinePrint';
import { FxLight } from '../components/fx';
import { lpFarmDeposit } from '../lib/lpEmissions';

/**
 * Earn's Staking tab. `/earn` is the list of every pool (VenueEarn) whatever
 * room is active, so the top-bar word and the tab always lead back to it.
 * `/earn/<id>` is one pool, its room already entered (App.tsx EarnPoolRoute):
 * a room with its own token gets its self-gating farm panel, and the TOWELI
 * room gets the classic farm. Until 2026-09-30 the ROOM picked the pool on a
 * single /farm, so a visitor inside one pool had no way back to the list.
 * The branch lives in this wrapper so ToweliFarm's hook order never changes,
 * and it re-reads when the skin switches in place.
 */
export default function FarmPage() {
  useActiveBungalowId();
  const { poolId } = useParams();
  const bungalow = poolId ? BUNGALOWS.find((b) => b.id === poolId && b.live) : undefined;
  // The venue speaks for the whole island, not for one resident.
  if (!bungalow) return <VenueEarn />;
  if (bungalow.id === DEFAULT_BUNGALOW_ID) return <ToweliFarm />;
  return <BungalowFarmPanel key={bungalow.id} bungalow={bungalow} />;
}

/**
 * The venue's own /earn: every resident's pool.
 *
 * ⚠️ ITS OWN COMPONENT, NOT JSX INLINED IN THE WRAPPER, and the reason is the
 * same one the wrapper's note gives for keeping the bungalow branch out of
 * ToweliFarm: hooks. This branch needs `usePageTitle`, and calling it inside a
 * wrapper that returns three different trees would make it conditional. As a
 * component it owns its own hook order.
 *
 * It shipped without a title for exactly one build, and e2e/smoke.spec.ts caught
 * it — the document kept the venue's default title, so "did this route mount?"
 * had no honest answer on the page a stranger sees first.
 */
function VenueEarn() {
  usePageTitle(
    'Earn',
    'Every resident pool on Jungle Bay Island — stake a token for a share of its rewards, or provide liquidity and earn a cut of the swaps.',
  );
  const navigate = useNavigate();
  // The pool pointed at, on the site model or in the schedule: each lights it on the other.
  const [active, setActive] = useState<string | null>(null);
  const pools = venuePoolRows();
  const chains = new Set(pools.map((r) => r.chain).filter((c) => c !== 'tbd')).size;
  // The model takes 84% of the sheet, but never more than 66% of the screen's height, so on a
  // short laptop screen the schedule is not pushed far down by the drawing.
  const modelWidth = { '--model-w': `min(84%, calc(66vh * ${planAspect(pools).toFixed(3)}))` } as CSSProperties;
  return (
    <div className="relative">
      <PageArtBackdrop pageId="earn" />
      {/* `relative` with no z-index: above the backdrop by coming after it, and
          not a stacking context that would trap a dialog under the tab strip. */}
      <div className="relative mx-auto w-full max-w-[1120px] px-3 sm:px-4 py-6 sm:py-10">
        {/* One sheet, set out as an architect's drawing (owner, 2026-11-14: "avantegarde edition
            5d architect vibes"): the title and the island's site model, Harvest, then the schedule
            of every pool. The menu's editorial look (lib/editorial.ts), the same in both themes. */}
        <div className="relative border border-white/15" style={{ color: EDITORIAL_INK, textShadow: 'none' }}>
          <CropMarks />
          {/* The frame is live: a point of light runs once round its hairline, then rests, as a
              plotter's pen closes a border (styles/fx-earn-farm.css §3). Marks only, on the frame. */}
          <span aria-hidden="true" data-fx-earn-farm-rim="" className="pointer-events-none absolute -inset-px overflow-hidden">
            <i />
            <i />
            <i />
            <i />
          </span>
          {/* One heading, one line (owner, 2026-10-14: as few words as possible).
              The island's name is in the list's own heading below. */}
          <header
            className="relative isolate overflow-hidden px-4 pt-5 pb-4 md:px-7 md:pt-6 lg:px-10 lg:pt-7 max-md:flex max-md:flex-col md:grid md:grid-cols-1"
            style={{ background: 'rgba(5,8,15,0.9)' }}
            data-fx-surface=""
            data-fx-earn-farm-under=""
          >
            <div aria-hidden="true" className="absolute inset-0 -z-10 pointer-events-none opacity-[0.08] mix-blend-screen" style={{ backgroundImage: EDITORIAL_GRAIN }} />
            {/* A drafting table's cursor where the pointer rests: dashed hairlines across the sheet,
                ticked at its frame, and a reticle; over the model, under the words (fx-earn-farm.css §2). */}
            <span aria-hidden="true" data-fx-earn-farm-cad="" className="pointer-events-none absolute inset-0" />
            {/* The village takes most of the sheet (owner, 2026-11-14: the bungalows "much much
                further"), and the words stand in the corners its plan leaves empty: the count top
                left, the title bottom left. All three share one grid cell from 768px, so the sheet
                is as tall as the taller of them. The word lets a pointer through to the houses
                behind it, and the line under it takes it back on its own text. The small print has
                a row of its own under that cell, so opening it makes the sheet taller below the
                model rather than lifting the word onto the houses.
                A phone: the model has a row of its own under the line, the sheet's full width, so
                every house is whole and takes a tap (owner, 2026-11-15: it "doesnt fit the screen
                properly"). Until then it stood behind the word, cut off at the screen's right edge
                and under the word's letters, and seven of its eleven houses could not be tapped.
                A press on a house enters its bungalow (`/<id>`), as its door on the front page
                and the bungalow picker do; the row under it opens its pool. */}
            <div className="max-md:order-2 max-md:-mx-4 max-md:mt-4 md:[grid-area:1/1] md:justify-self-end md:w-[var(--model-w)] md:-mr-6 lg:-mr-9 md:-mt-4 md:mb-2" style={modelWidth}>
              <IsoIsland rows={pools} active={active} onActive={setActive} onOpen={(id) => navigate(`/${id}`)} />
            </div>
            <p className="relative flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-[#f5e4b8]/60 md:[grid-area:1/1] md:self-start md:justify-self-start">
              <span aria-hidden="true" className="w-1.5 h-1.5 bg-[#22c55e]" />
              {pools.length} pools · {chains} chains
            </p>
            <div className="relative min-w-0 md:[grid-area:1/1] md:self-end md:justify-self-start md:max-w-[46%] md:pointer-events-none md:[&>p]:pointer-events-auto">
              {/* The word rises from under a mask, as the menu's do; its outline stands a step
                  down and to the right of it, as a plan's projection does (drawn from `data-echo`,
                  so the heading holds the one word). */}
              <h1
                className="mt-2 font-black leading-[0.86] tracking-[-0.055em] text-[clamp(4.5rem,24vw,7rem)] md:text-[clamp(6rem,15vw,10.5rem)]"
                style={{ ...HEADING_FONT, textShadow: 'none' }}
              >
                <span className="block overflow-hidden pb-[0.09em] pr-[0.09em]">
                  <span data-echo="Earn" className="earn-word relative block w-max">Earn</span>
                </span>
              </h1>
              <p className="mt-3 text-[14px] md:text-[15px] leading-snug text-[#f5e4b8]/80 max-w-[62ch]">
                Pick a coin, open its pool, stake.
              </p>
            </div>
            <FinePrint summary="How it works" className="relative mt-1 max-w-[62ch] max-md:order-3 md:[grid-area:2/1] md:max-w-[46%]">
                <p>
                  Stake for a share of a pool&rsquo;s rewards. Longer locks earn more.
                </p>
                <p>
                  Stake a token to earn a share of its pool, or provide liquidity and take a cut of every
                  swap that routes through it. The longer you lock, the larger your share of the same
                  rewards.
                </p>
                <p>
                  The drawing is the island&rsquo;s pools, one street per chain. Every pool is the same brick
                  bungalow, wearing its own room&rsquo;s picture on its walls and its colour on its ridge and
                  chimney. A ladder on its wall means the pool has a lock ladder, its rungs drawn to scale from
                  0.40&times; at seven days to 4.00&times; at four years: the longer the lock, the higher the
                  share. It shows each pool&rsquo;s terms, never a rate. Point at a bungalow, or its row, and its
                  roof lifts off.
                </p>
              </FinePrint>
          </header>
          {/* One press claims every pool's rewards (owner, 2026-10-24). */}
          <HarvestCard className="px-3 pb-5 md:px-7 lg:px-10 bg-[#05080f]/90" />
          <VenuePoolIndex activeId={active} onActive={setActive} />
        </div>
      </div>
    </div>
  );
}

/** The TOWELI room's colour for its sheet (lib/bungalows.ts), as every room's sheet takes its own. */
const TOWELI_SHEET = { '--s01-accent': BUNGALOWS.find((b) => b.id === DEFAULT_BUNGALOW_ID)?.accent ?? EDITORIAL_GREEN } as CSSProperties;

/** The TOWELI sheet's foot: its place in Earn's schedule and its terms, drawn from data, no words. */
function ToweliTitleBlock() {
  const rows = venuePoolRows();
  const at = rows.findIndex((r) => r.id === DEFAULT_BUNGALOW_ID);
  const room = BUNGALOWS.find((b) => b.id === DEFAULT_BUNGALOW_ID);
  return (
    <div className="dwg-title s01-title" aria-hidden="true">
      <div><div className="dwg-tcap" data-cap="Sheet" /><div className="dwg-sheetno" data-no="S-01" /></div>
      <div><div className="dwg-tcap" data-cap="Room" /><div className="dwg-tval" data-ink="room" data-val={room?.symbol ?? 'TOWELI'} /></div>
      <div><div className="dwg-tcap" data-cap="Chain" /><div className="dwg-tval" data-val="Ethereum" /></div>
      {at >= 0 && <div><div className="dwg-tcap" data-cap="Pool" /><div className="dwg-tval" data-val={`${pad2(at + 1)} / ${pad2(rows.length)}`} /></div>}
      {at >= 0 && <div><div className="dwg-tcap" data-cap="Terms" /><div className="dwg-tval" data-val={rowTerms(rows[at]!.terms)} /></div>}
    </div>
  );
}

/** The sheet's four corner marks, as a drawing's trim marks: outside the frame, in its margin. */
function CropMarks() {
  const arm = 'absolute bg-[#f5e4b8]/45 pointer-events-none';
  return (
    <span aria-hidden="true">
      <span className={`${arm} -top-px -left-2.5 h-px w-2`} />
      <span className={`${arm} -top-2.5 -left-px w-px h-2`} />
      <span className={`${arm} -top-px -right-2.5 h-px w-2`} />
      <span className={`${arm} -top-2.5 -right-px w-px h-2`} />
      <span className={`${arm} -bottom-px -left-2.5 h-px w-2`} />
      <span className={`${arm} -bottom-2.5 -left-px w-px h-2`} />
      <span className={`${arm} -bottom-px -right-2.5 h-px w-2`} />
      <span className={`${arm} -bottom-2.5 -right-px w-px h-2`} />
    </span>
  );
}

function ToweliFarm() {
  usePageTitle('Farm', 'The TOWELI farm on memetics.finance. Staking is closing: claim what you earned.');
  const { isConnected } = useAccount();
  // Wrong-chain display delegated to <WrongChainBanner/>; button-level chain
  // checks still happen inside useFarmActions before any write.
  const stats = useFarmStats();
  const pool = usePoolData();
  const pos = useUserPosition();
  const actions = useFarmActions();
  const nft = useNFTBoost();
  const price = useTOWELIPrice();
  const priceHistory = usePriceHistory();
  const { history: priceData, error: priceError } = priceHistory;

  const { showReceipt } = useTransactionReceipt();
  const confetti = useConfetti();
  const lastActionRef = useRef<ReceiptType | null>(null);
  const receiptShownHashRef = useRef<string | null>(null);
  // Capture values at submission time to avoid stale closures in the receipt effect
  const submittedDataRef = useRef<{ stakeAmount: string; lockLabel: string; boostDisplay: string } | null>(null);
  // F106: snapshot the claim/unstake amount at submit time so a 30s position
  // poll landing mid-flight can't produce a "claimed 0 TOWELI" receipt.
  const submittedAmountRef = useRef<string | null>(null);

  const [stakeAmount, setStakeAmount] = useState('');
  const [selectedLock, setSelectedLock] = useState(LOCK_OPTIONS[2]!); // Default 90 days
  const [extendLockDuration, setExtendLockDuration] = useState(LOCK_OPTIONS[2]!);
  const [confirms, setConfirms] = useState<ConfirmState>({
    withdraw: false,
    earlyWithdraw: false,
    emergencyExit: false,
    extendLock: false,
    autoMaxLock: false,
  });
  // F118: stable identity so useAutoReset's effect (which lists the setter in
  // its deps) doesn't clear + re-arm the 5s confirm-dismiss timer on every
  // background-poll rerender — otherwise the withdraw confirm dismisses at an
  // unpredictable time well past 5s.
  const setConfirm = useCallback((key: keyof ConfirmState, val: boolean) =>
    setConfirms((prev) => ({ ...prev, [key]: val })), []);

  const poolTVL = usePoolTVL();
  const lpFarm = useLPFarming();

  // AUDIT F-7: the LP farm only recomputes the boost inside stake/withdraw/exit,
  // so a wallet that stakes first and buys a JBAC second keeps earning at the
  // unboosted rate until it touches the farm again. Prompt mode (auto:false) —
  // refreshBoost is a transaction, so the user confirms it rather than having a
  // signature request appear on page load.
  const lpBoost = useAutoRefreshBoost({ onRefreshNeeded: lpFarm.refreshBoost });
  // A refresh earns nothing once the farm's rewards have ended (a landed periodFinish
  // in the past), so the prompt to pay gas for "the boosted rate" is not shown then.
  const lpDeposit = lpFarmDeposit(lpFarm.periodFinishUnread ? null : lpFarm.periodFinish);
  const lpRewardsEnded = !lpDeposit.open && lpDeposit.reason === 'ended';

  // EIP-5792: collapse approve + stake into one confirmation on wallets that
  // advertise atomic batching. Support is never assumed — `canBatch` stays false
  // until wallet_getCapabilities answers, and `batchUnavailable` retires the path
  // for the rest of the session if a batch is rejected by the wallet for any
  // reason other than the user declining it.
  const oneClickStake = useOneClickStake();
  const [batchUnavailable, setBatchUnavailable] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);

  // Auto-dismiss confirmation dialogs after 5 seconds (regular withdrawals only).
  // Emergency exit is a dangerous financial action — never auto-dismiss.
  // F118: memoize the per-key setters so useAutoReset's effect (setter is a dep)
  // doesn't re-arm the 5s timeout on every background-poll rerender.
  const setWithdrawConfirm = useCallback((v: boolean) => setConfirm('withdraw', v), [setConfirm]);
  const setEarlyWithdrawConfirm = useCallback((v: boolean) => setConfirm('earlyWithdraw', v), [setConfirm]);
  useAutoReset(confirms.withdraw, setWithdrawConfirm, 5000);
  useAutoReset(confirms.earlyWithdraw, setEarlyWithdrawConfirm, 5000);

  const boostBps = calculateBoost(selectedLock.seconds);
  // STAKING_LOOK §2.1: this flow calls plain stake(), which the contract
  // explicitly grants NO JBAC bonus (TegridyStaking.sol:1011 — the +0.5x
  // requires stakeWithBoost's NFT deposit, a path this UI does not drive).
  // The preview therefore must NOT add JBAC_BONUS_BPS: it promised 4.5x and
  // delivered 4.0x, in the exact window where the user decides. The bonus
  // returns to this preview if/when the NFT-deposit flow is wired.
  const totalBoostBps = Math.min(boostBps, 45000);
  const boostDisplay = (totalBoostBps / 10000).toFixed(2);

  const amtNum = parseFloat(stakeAmount) || 0;
  const effectiveStake = amtNum * totalBoostBps / 10000;

  // Season countdown. Math.max(0, …) used to live here, which meant the tile froze at
  // "0d left" forever once endDate passed; seasonStatus() reports the phase instead.
  const season = seasonStatus();

  // F101/F123: surface the honest "rewards remaining" (balance − staked −
  // unsettled) + runway on the Farm page itself, sourced from usePoolData (the
  // same hook that powers /tokenomics). pool.rewardsRemaining is a decimal
  // string; format it to a comma TOWELI figure, falling back to '–' when unread.
  const rewardsRemainingNum = parseFloat(pool.rewardsRemaining);
  // STAKING_LOOK §2.2: an EMPTY reserve is a real, displayable zero — '–'
  // means "could not read", and conflating the two was exactly the dry-day
  // display bug. isDry only flips once reads landed, so the distinction holds.
  const rewardsRemainingDisplay = pool.isDeployed && (rewardsRemainingNum > 0 || pool.isDry)
    ? `${localeCut(pool.rewardsRemaining, 0)} TOWELI`
    : '–';

  // TOWELI staking v1 is closing: where it stands, from the chain (lib/stakingBetaOver).
  const betaPhase = stakingBetaPhase(betaReadsFromHooks(pool, isConnected ? pos : undefined));
  const betaRetry = () => { void pool.refetch(); if (isConnected) void pos.refetchAll(); };

  // F98 (R034 H4): never let raw parseEther throw in the render path — a dust
  // balance routed through Max yields exponent notation that parseEther rejects,
  // which would blank the whole page via ErrorBoundary. safeParseEther returns
  // null instead; treat unparseable input as "no approval needed yet".
  const stakeNeedsApproval = pos.allowance < (amtNum > 0 ? (safeParseEther(stakeAmount) ?? 0n) : 0n);

  // Only worth batching when an approval would otherwise be a separate signature.
  // `batchSubmitting` is deliberately NOT part of this: it gates a second submit
  // inside handleStake, and folding it in here would relabel the button mid-prompt
  // to describe a flow the open wallet dialog is not running.
  const canBatchStake = stakeNeedsApproval && oneClickStake.canBatch && !batchUnavailable;

  const handleStake = () => {
    if (amtNum <= 0) return;
    if (canBatchStake) {
      if (batchSubmitting) return;
      const wei = safeParseEther(stakeAmount);
      if (wei === null || wei <= 0n) { toast.error('Invalid amount'); return; }
      setBatchSubmitting(true);
      // wallet_sendCalls resolves on SUBMISSION and returns a batch id, not a
      // mined tx hash — there is no receipt to key a stake receipt off, so this
      // path deliberately shows no receipt and no confetti. The position poll is
      // what reflects the stake once the batch actually lands.
      oneClickStake
        .stakeOneClick(wei, BigInt(selectedLock.seconds))
        .then(() => {
          toast.success('Approve + stake submitted in one confirmation', {
            description: 'Your position updates here once the batch confirms on-chain.',
          });
        })
        .catch((err: unknown) => {
          // A decline is not a broken wallet — keep the one-click affordance for
          // the retry. Anything else means this wallet cannot complete the batch,
          // so fall back to the proven sequential approve → stake flow.
          if (!isUserRejection(err)) setBatchUnavailable(true);
          surfaceTxError(err, toast, { component: 'FarmPage/oneClickStake' });
        })
        .finally(() => setBatchSubmitting(false));
      return;
    }
    if (stakeNeedsApproval) {
      // F95: tag the approve so the success effect shows an approve receipt (or
      // nothing) instead of fabricating a stake receipt + confetti.
      lastActionRef.current = 'approve';
      actions.approve(stakeAmount);
    } else {
      lastActionRef.current = 'stake';
      submittedDataRef.current = { stakeAmount, lockLabel: selectedLock.label, boostDisplay };
      actions.stake(stakeAmount, BigInt(selectedLock.seconds));
    }
  };

  // Show transaction receipt on farm action success
  useEffect(() => {
    if (actions.isSuccess && actions.hash && receiptShownHashRef.current !== actions.hash) {
      receiptShownHashRef.current = actions.hash;
      // F95: never assume 'stake'. When an action wasn't tagged (extendLock,
      // toggleAutoMaxLock, revalidateBoost, claimUnsettled, emergencyExit) the
      // ref is null — show no receipt + no confetti rather than a fabricated one.
      const actionType = lastActionRef.current;
      // F102 (T5): refresh the section on EVERY confirmed write before the
      // no-receipt early-return below. Untagged actions (extendLock,
      // emergencyExit, toggleAutoMaxLock, revalidateBoost, claimUnsettled) set
      // no actionType and would otherwise return here and never refetch, leaving
      // "Your Position" / lock state stale for up to 30s. A single targeted
      // refetch is not a poll storm.
      pos.refetchAll();
      if (!actionType) return;

      if (actionType === 'stake') {
        const submitted = submittedDataRef.current;
        showReceipt({
          type: 'stake',
          data: {
            amount: submitted?.stakeAmount ?? stakeAmount,
            token: 'TOWELI',
            lockDuration: submitted?.lockLabel ?? selectedLock.label,
            boost: submitted?.boostDisplay ?? boostDisplay,
            estimatedAPR: pool.isDeployed ? pool.apr : undefined,
            txHash: actions.hash,
          },
        });
        submittedDataRef.current = null;
      // 2026-07-26: an approval is a prerequisite, not a completion, so it now
      // gets NO receipt. The old full-screen "PERMISSION GRANTED" receipt (with
      // Share/Copy buttons) read like the stake had already happened — the exact
      // "looks finished but it's only an approval" confusion. useFarmActions now
      // fires a clear "approved — now confirm your stake" toast instead, and the
      // button relabels to "Stake & Lock". (Confetti already excluded approve.)
      } else if (actionType === 'claim') {
        // §2.5 (STAKING_LOOK): report what was PAID, from the tx's own
        // RewardPaid log — under a pool shortfall the contract transfers
        // min(pending, pool), so the submit-time snapshot can overstate the
        // payout exactly when the reserve matters. On an EMPTY reserve it pays
        // 0 and logs no RewardPaid at all; that used to fall through to the
        // snapshot and print a receipt for TOWELI nobody sent. The snapshot is
        // now only for a receipt that could not be read.
        const paid = stakingClaimPaid(actions.receipt);
        if (paid === 0n) {
          toast.warning(NOTHING_PAID_COPY);
          submittedAmountRef.current = null;
          return; // no receipt, no confetti
        }
        showReceipt({
          type: 'claim',
          data: {
            rewardAmount: paid !== null ? formatEther(paid) : submittedAmountRef.current ?? pos.pendingFormatted,
            token: 'TOWELI',
            txHash: actions.hash,
          },
        });
        submittedAmountRef.current = null;
      } else if (actionType === 'unstake') {
        // What came BACK, from the tx's own exit log (an early exit is net of its
        // penalty); the submit-time snapshot only when that log can't be read.
        const returned = stakingStakeReturned(actions.receipt);
        showReceipt({
          type: 'unstake',
          data: {
            amount: returned !== null ? formatEther(returned) : submittedAmountRef.current ?? pos.stakedFormatted,
            token: 'TOWELI',
            txHash: actions.hash,
          },
        });
        submittedAmountRef.current = null;
      }

      // Fire confetti on stake or claim success (approve/unstake excluded).
      if (actionType === 'stake' || actionType === 'claim') {
        confetti.fire();
      }

      // F105: clear the typed amount only after a stake completes (not approve —
      // keep the amount so the user can stake next). The refetch already fired
      // above, before the early-return, so it covers every confirmed action.
      if (actionType === 'stake') setStakeAmount('');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- stakeAmount/selectedLock/boostDisplay captured via submittedDataRef at submission time
  }, [actions.isSuccess, actions.hash, showReceipt, confetti, pool.isDeployed, pool.apr, pos.pendingFormatted, pos.stakedFormatted]);

  // Wallet-gate: render ConnectPrompt instead of broken interactive UI
  // when no wallet is connected. Keeps the scenery, swaps the content.
  if (!isConnected) {
    return (
      <div className="-mt-14 relative min-h-screen dwg" data-sheet="S">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="farm" idx={0} fallbackPosition="center 20%" alt="" loading="lazy" className="w-full h-full object-cover" />
          <div className="absolute inset-0" style={{ background: 'rgba(6, 12, 26, 0.55)' }} aria-hidden="true" />
          {/* Live light over the farm's art and its scrim; the layer is fixed to the screen already,
              so the light fills it. It only adds light (components/fx/FxLight.tsx). */}
          <FxLight variant="fill" strength={0.45} />
        </div>
        <div className="relative z-10 pt-20">
          {/* F115 / F169 (T7): render the public read-only data for logged-out
              visitors instead of hiding the whole farm behind the connect wall.
              All of these read from connection-independent hooks already
              instantiated above; only the stake/claim/LP actions stay gated
              (LPFarmingSection renders its own "Connect to stake" CTA, and the
              ConnectPrompt below remains the action-card slot). Additive — the
              jungle art hero and ConnectPrompt are untouched. */}
          <div className="page-column mx-auto px-4 md:px-6 pb-4">
            <BackToEarn />
            {/* Sheet S-01 (styles/dwg-staking.css): the ruler, one band for the farm's blocks as they
                stand, the title block. No heading is added here (a11y-routes pins this page's list). */}
            <div className="dwg-sheet s01-sheet" style={TOWELI_SHEET}>
            <SheetRuler />
            <div className="dwg-band s01-classic">
            {/* The thing a logged-out visitor came to press is Connect, so the
                action card is the FIRST card, not the last: on a 390px phone it
                sat 6,400px down, under five sections of figures (the lead's
                walk, 2026-10-14). The read-only figures follow it unchanged. */}
            {pool.isDeployed && (
              <StakingBetaOverNotice phase={betaPhase} onRetry={betaRetry} art={<CardArt pageId="farm" idx={3} />} />
            )}
            <ConnectPrompt
              surface="farm"
              description={`Connect to claim or withdraw. ${NEW_STAKES_CLOSED_LINE}`}
            />
            <IncentivesStrip apr={pool.apr} aprNum={pool.aprNum} rewardPool={stats.rewardPool} dailyEmissions={stats.dailyEmissions} rewardsRemaining={rewardsRemainingDisplay} secondsRemaining={pool.secondsRemaining} reserveEmpty={pool.isDry} />

            <FarmStatsRow
              stats={stats}
              pool={pool}
              price={price}
              priceData={priceData}
              priceError={priceError}
              season={season}
            />

            {/* Where swap fees go (the treasury Safe, owner ruling 2026-11-15), and what
                the stakers' payout contract has paid, read live. */}
            <RealYieldProof showWhenEmpty />

            {/* Native LP Pools — read-only pool cards (TVL, reserves, fees). */}
            <div className="mb-10 mt-2">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h2 className="heading-luxury text-white text-[22px] tracking-tight">Liquidity Pools</h2>
                  <p className="text-white text-[13px] mt-0.5">Add two coins. Earn from every trade.</p>
                </div>
                <Link to="/liquidity" data-fx-magnet="" data-fx-sheen="" className="text-white/60 text-[12px] hover:text-white transition-colors">
                  All pools &#8594;
                </Link>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                <LivePoolCard poolData={poolTVL} />
                {UPCOMING_POOLS.map((p) => (
                  <UpcomingPoolCard key={p.id} pool={p} />
                ))}
              </div>
            </div>

            {/* LP Farming — section renders read-only stats + a Connect-to-stake CTA. */}
            <LPFarmingSection lpFarm={lpFarm} isConnected={false} />

            {/* Boost schedule — pure lock-multiplier table, no wallet needed. */}
            <div className="mb-2">
              <BoostScheduleTable selectedLockLabel={selectedLock.label} aprNum={pool.aprNum} />
            </div>

            </div>
            <ToweliTitleBlock />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="-mt-14 relative min-h-screen dwg" data-sheet="S">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="farm" idx={0} fallbackPosition="center 20%" alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* Live light over the farm's art, the first of this page's two (the season card holds the other). */}
        <FxLight variant="fill" strength={0.45} />
      </div>

      <ErrorBoundary>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-20 pb-28 md:pb-12">
        <BackToEarn />
        {/* Wrong-chain banner via shared primitive. Replaces the inlined
            switch-CTA block added in Phase 4.3 — behavior identical, just
            centralized so Community/Farm/future pages share one component. */}
        <WrongChainBanner
          className="mb-4"
          message="Wrong network. Switch chains to stake, claim or withdraw."
        />
        <div className="dwg-sheet s01-sheet" style={TOWELI_SHEET}>
        <SheetRuler />
        <m.div className="mb-8 s01-hero dwg-grain" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="dwg-word s01-word"><span data-echo="Farm">Farm</span></h1>
          <p className="dwg-lede">Staking is closing: claim what you earned &middot; <span className="text-white">FAFO</span></p>
        </m.div>
        <div className="dwg-band s01-classic">

        {/* THE STAKE FORM AND THE POSITION COME FIRST (owner, 2026-10-14: "not
            even see the stuff they are to interact with"). This grid sat at the
            foot of the page, under the strip, the stats, the real-yield proof,
            the season banner, the pool cards and the LP farm: five phone
            screens before the amount field. Everything that was above it still
            renders, below it, in the same order it had. */}

        {/* Exit-only surface for retired pre-relaunch staking contracts; renders
            nothing unless the connected wallet holds a legacy position. */}
        <LegacyStakingExit />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-10">
          {/* Staking Card */}
          <StakingCard
            isConnected={isConnected}
            pos={pos}
            actions={actions}
            nft={nft}
            pool={{ apr: pool.apr, aprNum: pool.aprNum, isDeployed: pool.isDeployed, isDry: pool.isDry, secondsRemaining: pool.secondsRemaining, rewardsRemaining: pool.rewardsRemaining, rewardsRemainingUnread: pool.rewardsRemainingUnread }}
            input={{
              amount: stakeAmount,
              setAmount: setStakeAmount,
              lock: selectedLock,
              setLock: setSelectedLock,
              extendLockDuration,
              setExtendLockDuration,
            }}
            confirms={confirms}
            setConfirm={setConfirm}
            computed={{
              boostDisplay,
              totalBoostBps,
              amtNum,
              effectiveStake,
              // The CTA labels the next confirmation, not the allowance state: on a
              // batching wallet the single prompt approves AND stakes, so "Approve
              // TOWELI" would understate what the user is about to sign.
              stakeNeedsApproval: stakeNeedsApproval && !canBatchStake,
            }}
            handleStake={handleStake}
            lastActionRef={lastActionRef}
            submittedAmountRef={submittedAmountRef}
            betaOver={pool.isDeployed ? { phase: betaPhase, onRetry: betaRetry } : undefined}
          />

          {/* Boost Table */}
          <BoostScheduleTable selectedLockLabel={selectedLock.label} aprNum={pool.aprNum} />
        </div>

        {/* Incentives strip: real APR, reward pool, emissions, boost, and where swap fees go */}
        <IncentivesStrip apr={pool.apr} aprNum={pool.aprNum} rewardPool={stats.rewardPool} dailyEmissions={stats.dailyEmissions} rewardsRemaining={rewardsRemainingDisplay} secondsRemaining={pool.secondsRemaining} reserveEmpty={pool.isDry} />

        {/* Stats */}
        <FarmStatsRow
          stats={stats}
          pool={pool}
          price={price}
          priceData={priceData}
          priceError={priceError}
          season={season}
        />

        {/* Where swap fees go, and what stakers were paid: see the twin mount above. */}
        <RealYieldProof showWhenEmpty />

        {/* Season banner */}
        {/* The pointer's light over its art and under its words (data-fx-surface); the art drifts with
            the scroll inside the card (fx-earn-farm.css §4), with live light over it. */}
        <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-8" style={{ border: '1px solid var(--color-purple-75)' }}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="">
          <div className="absolute inset-0" data-fx-earn-farm-parallax="">
            <ArtImg pageId="farm" idx={1} alt="" loading="lazy" className="w-full h-full object-cover" />
            <FxLight variant="fill" strength={0.4} />
          </div>
          <div className="relative z-10 m-2 md:m-3 rounded-lg p-4 md:p-6 py-6 md:py-7 flex flex-col md:flex-row md:items-center justify-between gap-3" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-white text-[17px] font-semibold">{CURRENT_SEASON.name}</span>
                {nft.boostLabel && <span className="badge badge-warning text-[10px]">{nft.boostLabel}</span>}
              </div>
              <p className="text-white text-[13px]">
                Lock longer for a bigger boost, up to 4x.
              </p>
              <FinePrint summary="Details">
                <p>
                  Lock TOWELI for up to 4x boost. Longer lock = more rewards + governance power.
                </p>
              </FinePrint>
            </div>
            {nft.holdsJBAC && (
              <div className="md:text-right">
                <p className="stat-value text-[16px] text-white">+0.5x NFT Boost</p>
                <p className="text-white text-[11px]">{nft.holdsGoldCard ? 'Gold Card' : 'JBAC Holder'}</p>
              </div>
            )}
          </div>
        </m.div>

        {/* ── Native LP Pools ── */}
        <m.div className="mb-10" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}>
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="heading-luxury text-white text-[22px] tracking-tight">Liquidity Pools</h2>
              <p className="text-white text-[13px] mt-0.5">Add two coins. Earn from every trade.</p>
            </div>
            <Link to="/liquidity" data-fx-magnet="" data-fx-sheen="" className="text-white/60 text-[12px] hover:text-white transition-colors">
              All pools &#8594;
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            <LivePoolCard poolData={poolTVL} />
            {UPCOMING_POOLS.map((pool) => (
              <UpcomingPoolCard key={pool.id} pool={pool} />
            ))}
          </div>
        </m.div>

        {/* AUDIT F-7: staked before acquiring the JBAC → the farm is still paying
            the unboosted rate. Permissionless on-chain, so the user can fix it
            here in one transaction. */}
        {lpBoost.needsRefresh && !lpRewardsEnded && (
          <div
            className="relative isolate mb-4 px-4 py-3 rounded-xl flex flex-col sm:flex-row sm:items-center gap-3"
            style={{ background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)' }}
          >
            <CardArt pageId="farm" idx={2} />
            <div className="text-amber-200 text-[12px] leading-snug flex-1">
              <p>Your JBAC boost is not applied to your staked LP. Refresh it to earn the boosted rate.</p>
              <FinePrint summary="Why">
                <p>
                  The farm recalculates the boost only
                  when you stake, withdraw or exit, so LP staked before you acquired the NFT is still
                  earning at the unboosted rate until you refresh it.
                </p>
              </FinePrint>
            </div>
            <button
              onClick={() => lpFarm.refreshBoost()}
              disabled={lpFarm.isPending || lpFarm.isConfirming}
              className="btn-outline px-4 py-2 min-h-[44px] text-[12px] whitespace-nowrap disabled:opacity-50"
            >
              {lpFarm.isPending || lpFarm.isConfirming ? 'Confirming…' : 'Refresh boost'}
            </button>
          </div>
        )}

        {/* ── LP Farming ── */}
        <LPFarmingSection lpFarm={lpFarm} isConnected={isConnected} />

        </div>
        <ToweliTitleBlock />
        </div>
      </div>
      </ErrorBoundary>
    </div>
  );
}
