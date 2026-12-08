import { useMemo, useEffect, useRef, useState, lazy, Suspense } from 'react';
import { m } from 'framer-motion';
import { useAccount, useBalance, useChainId, useReadContract, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { formatEther } from 'viem';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { TOWELI_ADDRESS, REVENUE_DISTRIBUTOR_ADDRESS, POL_ACCUMULATOR_ADDRESS, SWAP_FEE_ROUTER_ADDRESS, CHAIN_ID, isDeployed } from '../lib/constants';
import { ERC20_ABI, REVENUE_DISTRIBUTOR_ABI } from '../lib/contracts';
import { getAddressUrl } from '../lib/explorer';
import { stakingClaimPaid, NOTHING_PAID_COPY, RESERVE_EMPTY_COPY } from '../lib/stakingClaimPaid';
import { stakingBetaPhase, betaReadsFromHooks, NEW_STAKES_CLOSED_LINE } from '../lib/stakingBetaOver';
import { StakingBetaOverNotice } from '../components/farm/StakingBetaOverNotice';
import { useUserPosition } from '../hooks/useUserPosition';
import { useLpPosition } from '../hooks/useLpPosition';
import { usePoolData } from '../hooks/usePoolData';
import { useTOWELIPrice } from '../contexts/PriceContext';
import { useFarmActions } from '../hooks/useFarmActions';
import { useReceiptOutcome } from '../hooks/useReceiptOutcome';
import { useNFTBoost } from '../hooks/useNFTBoost';
import { useAutoRefreshBoost } from '../hooks/useAutoRefreshBoost';
import { useDCA } from '../hooks/useDCA';
import { useLimitOrders } from '../hooks/useLimitOrders';
import { useMyLoans } from '../hooks/useMyLoans';
import { pageArt, artStyle } from '../lib/artConfig';
import { formatTokenAmount, formatCurrency, formatWholeNumber, formatWholeNumberCut, formatWei, toFixedUp } from '../lib/formatting';
import { Skeleton } from '../components/ui/Skeleton';
import { AnimatedCounter } from '../components/AnimatedCounter';
import { Sparkline } from '../components/Sparkline';
import { PulseDot } from '../components/PulseDot';
import { PositionHealth } from '../components/PositionHealth';
import { usePriceHistory } from '../hooks/usePriceHistory';
import { FlashValue } from '../components/FlashValue';
import { PriceChart } from '../components/chart/PriceChart';
// Both PriceChart mounts below sit in the TOWELI branch of this page (the
// wrapper returns <VenueDashboard /> for every other arrival voice), and they
// used to rely on PriceChart defaulting to this market. The default is gone —
// a chart that picks a resident by omission is how the venue ended up speaking
// as one — so the branch that means it says so.
import { TOWELI_MARKET } from '../lib/chart/market';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { ConnectPrompt } from '../components/ui/ConnectPrompt';
import { usePageTitle } from '../hooks/usePageTitle';
import { useNetworkCheck } from '../hooks/useNetworkCheck';
import { useRevenueStats } from '../hooks/useRevenueStats';
import { ReferralWidget } from '../components/ReferralWidget';
import { PriceAlertWidget } from '../components/PriceAlertWidget';
import { ArtImg } from '../components/ArtImg';
import { CardArt } from '../components/ui/CardArt';
import { PositionMark, positionHost } from '../components/ui/PositionMark';
import { FinePrint } from '../components/ui/FinePrint';
import { useTowelie } from '../hooks/useTowelie';
import { useTabListKeys } from '../hooks/useTabListKeys';
import { usePortfolio } from '../hooks/usePortfolio';
import { UnifiedPortfolio } from '../components/portfolio/UnifiedPortfolio';
import { getBungalowIdentity } from '../lib/bungalows';
import { isToweliVoice } from '../lib/arrival';
import { IslandDashboard } from '../components/IslandDashboard';
import { PageSkeleton } from '../components/PageSkeleton';
import { FxLight } from '../components/fx';
import { fxMorph, fxTier } from '../lib/fx';

// Jungle Bay bungalows: lazy so the @solana/* wallet stack rides ONLY the
// bungalow-dashboard chunk — the default EVM dashboard never pays for it.
const BungalowDashboardPanel = lazy(() =>
  import('../components/bungalow/BungalowDashboardPanel').then((m) => ({ default: m.BungalowDashboardPanel })),
);
// The EVM sibling (wagmi, no Solana providers) — split the same way.
const EvmBungalowDashboardPanel = lazy(() =>
  import('../components/bungalow/EvmBungalowDashboardPanel').then((m) => ({ default: m.EvmBungalowDashboardPanel })),
);
import { artImgProps } from '../lib/artSrcSet';
import { noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../lib/txErrors';

// AUDIT DASH-UX: tabbed view promised by commit b21fed0 but never shipped.
// Header + summary stats stay above the tabs so at-a-glance portfolio value
// is always in view; the rest of the page is split by concern.
type DashTab = 'overview' | 'positions' | 'loans' | 'rewards';
const DASH_TABS: { key: DashTab; label: string }[] = [
  { key: 'overview',  label: 'Overview' },
  { key: 'positions', label: 'Positions' },
  { key: 'loans',     label: 'Loans' },
  { key: 'rewards',   label: 'Rewards' },
];
const VALID_DASH_TABS: DashTab[] = ['overview', 'positions', 'loans', 'rewards'];

// dashboard:15-25 are the notice and status cards, 26-29 the four projection tiles
// (the horizons below; idx wraps if a horizon is added).
const PROJECTION_ART_SLOTS = 4;
// The empty-reserve warning under each Claim button sits on the stat strip's dark plate with
// the page's amber warning border, so it reads over light art and wraps inside a phone.
const RESERVE_EMPTY_PLATE = { background: 'rgba(0,0,0,0.78)', border: '1px solid rgba(245,158,11,0.25)' } as const;
const RESERVE_EMPTY_CLASS = 'text-amber-200 text-[12px] leading-snug mt-2 px-3 py-2 rounded-lg w-fit max-w-full';
function dashTabFromQuery(v: string | null): DashTab | null {
  if (!v) return null;
  return (VALID_DASH_TABS as string[]).includes(v) ? (v as DashTab) : null;
}

/**
 * Jungle Bay bungalows: a token-first bungalow (Bayla) gets its own dashboard
 * — a Solana wallet standing panel — because every number below is EVM/TOWELI.
 * Branch lives in this wrapper so the classic component's hook order is
 * untouched; the active bungalow only changes via persist + reload.
 *
 * ⚠️ THE THIRD STATE, ADDED 2026-09-05 — the same defect FarmPage carried, in
 * the same shape. `getBungalowIdentity()` is null for BOTH "the TOWELI
 * bungalow" AND "no bungalow chosen", so the venue's own arrival fell into the
 * classic branch and a stranger's dashboard read "TOWELI Price", "TOWELI
 * Balance" and about fifteen more occurrences of one resident's ticker.
 *
 * `isToweliVoice()` (arrival.ts) is the gate that tells those two apart. The
 * classic dashboard is untouched and still lives behind its own door; what the
 * venue shows instead is a wallet-agnostic pointer at the island's pools,
 * because a venue-level portfolio across three chains is a different feature
 * and inventing an empty one here would be worse than saying where to look.
 */
export default function DashboardPage() {
  const bungalow = getBungalowIdentity();
  if (!bungalow && !isToweliVoice()) return <VenueDashboard />;
  if (bungalow) {
    // Chain picks the panel: the Solana one is wallet-adapter-built to the
    // bone; EVM residents get the wagmi sibling (same seam as the farm
    // panel's lighthouse branch).
    return (
      <Suspense fallback={<PageSkeleton />}>
        {bungalow.chain === 'solana'
          ? <BungalowDashboardPanel bungalow={bungalow} />
          : <EvmBungalowDashboardPanel bungalow={bungalow} />}
      </Suspense>
    );
  }
  return <ToweliDashboard />;
}

/**
 * The venue's own /dashboard.
 *
 * ⚠️ ITS OWN COMPONENT, FOR THE REASON FarmPage's VenueEarn IS. This branch
 * needs `usePageTitle`, and calling it inside a wrapper that returns three
 * different trees would make it a conditional hook. It also shipped INLINE for
 * one commit, which meant the venue dashboard kept whatever title, canonical
 * URL and og:* tags the previously-visited route had set — usePageTitle's
 * cleanup resets `document.title` only, so every other tag persists across a
 * client-side navigation. FarmPage had already been extracted for exactly this;
 * this one had not, and an adversarial review of the diff caught it.
 */
function VenueDashboard() {
  usePageTitle(
    'Dashboard',
    'Every pool on Jungle Bay Island. Positions live in the room they were opened in — each resident pool is its own token, on its own chain.',
  );
  return (
    <div className="page-column mx-auto w-full px-4 md:px-6 py-8 sm:py-10">
      <IslandDashboard headingLevel={1} />
    </div>
  );
}

function ToweliDashboard() {
  usePageTitle('Dashboard', 'Real-time protocol analytics, TVL, and TOWELI token metrics.');
  const { isConnected, address, isReconnecting, isConnecting } = useAccount();
  const { isWrongNetwork } = useNetworkCheck();
  const [searchParams, setSearchParams] = useSearchParams();
  // R007 Pattern A — derive `tab` directly from ?tab=. URL is source of truth.
  const tab: DashTab = dashTabFromQuery(searchParams.get('tab')) ?? 'overview';
  const handleTabChange = (next: DashTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };
  // T10 (F145): WAI-ARIA tabs roving-focus + arrow-key navigation.
  const tabKeys = useTabListKeys(VALID_DASH_TABS, tab, handleTabChange);
  // FX: a tab change melts (lib/fx fxMorph) and the lit tab glides to the one pressed
  // (styles/fx-dashboard.css). handleTabChange itself is unchanged: page state, never a money
  // form's. The mark on the tab bar scopes the glide's transition name to this page's own morph,
  // so another surface's transition (the onboarding sheet) never lifts the pill above itself.
  // Reduced motion: no mark, and fxMorph is the plain update.
  const tabMorphTimer = useRef(0);
  const morphTab = (bar: HTMLElement | null, next: DashTab) => {
    if (bar && fxTier() !== 'off') {
      bar.setAttribute('data-fx-dashboard-morph', '');
      window.clearTimeout(tabMorphTimer.current);
      tabMorphTimer.current = window.setTimeout(() => bar.removeAttribute('data-fx-dashboard-morph'), 900);
    }
    fxMorph(() => handleTabChange(next));
  };
  // R047 M1: chain-pin balance reads so a wrong-network wallet doesn't price
  // another chain's native balance as mainnet ETH in the Portfolio Value.
  const { data: ethBalance, isLoading: isEthLoading, error: ethError } = useBalance({ address, chainId: CHAIN_ID });
  // useToweliPrice already fetches from GeckoTerminal as fallback — no duplicate fetch needed
  const price = useTOWELIPrice();
  const farmActions = useFarmActions();
  const nft = useNFTBoost();
  const dca = useDCA();
  const limitOrders = useLimitOrders();
  const myLoans = useMyLoans();
  const pos = useUserPosition();
  const lpPos = useLpPosition(address);
  // AUDIT F-7, detection only: the pending-rewards figure below accrues on the
  // farm's EFFECTIVE balance, so a stale boost makes it read low. No callback is
  // passed — refreshBoost is a transaction and the Farm page owns that write.
  const lpBoost = useAutoRefreshBoost({});
  const pool = usePoolData();
  const { history: priceHistory } = usePriceHistory();
  const revenueStats = useRevenueStats();

  const { data: toweliBalance, isLoading: isToweliLoading, error: toweliError } = useReadContract({
    address: TOWELI_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [address!],
    chainId: CHAIN_ID,
    query: { enabled: !!address },
  });

  const walletToweli = useMemo(() => toweliBalance ? Number(formatEther(toweliBalance)) : 0, [toweliBalance]);
  const pendingTotal = Number(pos.pendingFormatted);
  const stakedTotal = Number(pos.stakedFormatted);

  // Portfolio value in USD
  const ethBal = useMemo(() => ethBalance ? Number(formatEther(ethBalance.value)) : 0, [ethBalance]);
  // USD value of the user's LP position (redeemable TOWELI + WETH).
  const lpUsd = useMemo(() => price.isLoaded
    ? (lpPos.toweliAmount * price.priceInUsd) + (price.oracleStale ? 0 : lpPos.wethAmount * price.ethUsd)
    : 0, [lpPos.toweliAmount, lpPos.wethAmount, price.isLoaded, price.priceInUsd, price.ethUsd, price.oracleStale]);
  // The headline figure is no longer assembled here. It was a single sum over seven
  // legs in which an unread leg and an empty leg were both `0`, and a stale ETH
  // oracle silently marked the ETH-denominated legs to nothing — a portfolio that FELL
  // by the user's ETH balance with only a chip beside it to explain the drop. The sum,
  // the per-source availability, and the freshness model now live in usePortfolio, which
  // withholds the total rather than shrinking it. See lib/portfolio/aggregate.ts.
  const portfolio = usePortfolio();

  // F155: manual refresh affordance + relative age stamp. The page already polls in the
  // background; this gives the user an explicit re-read. `nowTick` re-renders the
  // relative label ~every 10s so the stamp doesn't sit stale between background polls.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [, setNowTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNowTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, []);
  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([pos.refetchAll(), revenueStats.refetch(), portfolio.refetch()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  // TOWELI staking v1 is closing: where it stands, from the chain (lib/stakingBetaOver).
  const betaPhase = stakingBetaPhase(betaReadsFromHooks(pool, pos));
  // getReward and claimUnsettled are whenNotPaused: during a READ pause they only revert.
  const claimsPaused = pos.isPaused === true;

  // Claim handler
  const handleClaim = () => {
    if (isWrongNetwork || claimsPaused || pendingTotal < 0.01 || !pos.hasPosition) return;
    farmActions.claim(pos.tokenId);
  };

  // Show success toast after claim confirms.
  // R047 M2: dedup by tx hash so a wagmi cache rehydration that surfaces
  // `isSuccess: true` on remount can't fire a second toast for the same tx.
  const claimToastFiredRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!farmActions.isSuccess) return;
    const key = farmActions.hash ?? '__no_hash__';
    if (claimToastFiredRef.current.has(key)) return;
    claimToastFiredRef.current.add(key);
    // Claim and Claim Unsettled both land here, and on an empty reserve both
    // confirm while paying nothing. Say which happened, from the receipt.
    if (stakingClaimPaid(farmActions.receipt) === 0n) toast.warning(NOTHING_PAID_COPY);
    else toast.success('Rewards claimed successfully!');
    // F137 (T5): refetch the position immediately so the Claimable card and the
    // Claim button drop to ~0 within a block instead of staying re-clickable for
    // up to 30s. Gated once-per-hash by claimToastFiredRef above.
    pos.refetchAll();
    revenueStats.refetch();
  }, [farmActions.isSuccess, farmActions.hash]); // eslint-disable-line react-hooks/exhaustive-deps -- pos/revenueStats refetch handles are stable; intentionally fire once per confirmed hash

  // Towelie nudge: surface unclaimed yield. Dedup by `key` so the bubble
  // doesn't re-fire on every price tick or remount — once per page load.
  // R047 H1: depend on `nudgeKey = floor(pendingTotal*100)` so sub-cent
  // floating-point churn from the position hook doesn't re-fire the effect
  // on every price tick. `say` is stable from `TowelieProvider` (useCallback).
  // Silent until the reserve is read and not empty: a claim on an empty one pays 0.
  const { say } = useTowelie();
  const nudgeKey = Math.floor(pendingTotal * 100);
  const reserveEmptyOrUnread = pool.isDry || pool.rewardsRemainingUnread;
  useEffect(() => {
    if (!isConnected || isWrongNetwork || claimsPaused || reserveEmptyOrUnread) return;
    if (!pos.hasPosition || nudgeKey < 1) return;
    const amount = formatTokenAmount(pos.pendingFormatted, 2);
    say(`You've got ${amount} TOWELI waiting. Claim it.`, { key: 'unclaimed-yield' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- say is stable; nudgeKey is the de-floated dep
  }, [isConnected, isWrongNetwork, claimsPaused, reserveEmptyOrUnread, pos.hasPosition, nudgeKey]);

  // Price change indicator
  const priceChangeStr = price.priceChange !== 0
    ? `${price.priceChange > 0 ? '+' : ''}${(price.priceChange ?? 0).toFixed(2)}%`
    : '';
  // Every price source has answered or failed and none gave a price.
  const priceUnread = price.priceInUsd <= 0 && price.priceSettled;

  // F173 (T11): during wallet auto-reconnect on cold reload, `isConnected` is
  // briefly false-then-true (or true-then-false), which made the connected
  // skeleton grid flash and collapse to the connect gate — a bait-and-switch.
  // Gate on the resolving signal: while reconnecting/connecting and not yet
  // connected, show a neutral resolving state instead of either extreme.
  if (!isConnected && (isReconnecting || isConnecting)) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="dashboard" idx={0} fallbackPosition="center 5%" alt="" loading="lazy" className="w-full h-full object-cover" />
          {/* Live light over the page's art: it only adds light (components/fx/FxLight.tsx). The
              layer is already fixed to the viewport, so the light fills it. */}
          <FxLight variant="fill" strength={0.5} />
        </div>
        <div className="relative z-10 min-h-screen flex items-center justify-center px-6" role="status" aria-label="Reconnecting wallet">
          <div className="relative isolate flex flex-col items-center gap-3 px-6 py-8 rounded-2xl" style={{ background: 'rgba(6, 12, 26, 0.82)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', border: '1px solid rgba(245, 228, 184, 0.12)' }}>
            <CardArt pageId="dashboard" idx={15} />
            <div className="w-6 h-6 rounded-full border-2 border-white/20 border-t-white/70 animate-spin" />
            <p className="text-white/70 text-[13px]">Reconnecting your wallet…</p>
          </div>
        </div>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="dashboard" idx={0} fallbackPosition="center 5%" alt="" loading="lazy" className="w-full h-full object-cover" />
          {/* Live light over the page's art: it only adds light (components/fx/FxLight.tsx). */}
          <FxLight variant="fill" strength={0.5} />
        </div>
        {/* F138 / F170 (T7): render the wallet-independent protocol data for
            logged-out visitors instead of an empty connect void. TOWELI price,
            TVL, APR and lifetime ETH distributed all read from connection-
            independent hooks; the price chart needs no account. Additive over
            the camo art — the ConnectPrompt stays as the action slot below. */}
        <div className="relative z-10 max-w-[1100px] mx-auto px-4 md:px-6 pt-20 pb-10">
          <m.div className="mb-6" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
            <h1 className="heading-luxury text-2xl md:text-3xl lg:text-4xl text-white tracking-tight mb-1">Dashboard</h1>
            <p className="text-white text-[13px]">Live protocol metrics &middot; connect to track your position</p>
          </m.div>

          {/* Public protocol-stats strip — same data the connected dashboard shows. */}
          <div className="flex flex-wrap gap-3 mb-6">
            {([
              { l: 'TOWELI Price', v: price.isLoaded && price.priceInUsd > 0 ? formatCurrency(price.priceInUsd, 6) : '–', showSparkline: true },
              { l: 'TVL', v: pool.isDeployed && Number(pool.totalStaked) > 0 ? `${formatWholeNumber(Number(pool.totalStaked))} TOWELI` : '–' },
              { l: 'Base APR', v: pool.isDeployed && pool.aprNum > 0 ? `${pool.apr}%` : '–' },
              // Three states, never two: loading (skeleton), READ FAILED (em dash
              // plus a named reason), and a real figure. Gating only on
              // isDataLoading printed a hard `0.0000 ETH` whenever the contract
              // read errored — a fabricated number about the protocol's flagship
              // claim, on the first screen a disconnected visitor sees. Same
              // shape RealYieldProof.tsx uses per call.
              // `|| globalUnread`: isDataError is the QUERY-level flag and
              // allowFailure defaults true, so it cannot see one failed leg —
              // which is the case that renders a fabricated 0.0000 ETH here.
              revenueStats.isDataError || revenueStats.globalUnread
                ? { l: 'ETH Paid to Stakers', v: '–', sub: 'read unavailable' }
                : { l: 'ETH Paid to Stakers', v: revenueStats.isDataLoading ? null : `${revenueStats.totalDistributed.toFixed(4)} ETH` },
            ] as { l: string; v: string | null; sub?: string; showSparkline?: boolean }[]).map((s) => (
              <div key={s.l} className="flex items-center gap-3 px-4 py-2.5 rounded-lg"
                style={{ background: 'rgba(0,0,0,0.78)', border: '1px solid rgba(76,175,80,0.35)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}>
                <span className="text-[12px]" style={{ color: 'var(--color-kyle)', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{s.l}</span>
                <span className="stat-value text-[13px]" style={{ color: 'var(--color-kyle)', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
                  {s.v === null ? <span className="inline-block w-16 h-4 rounded bg-black/60 shimmer" /> : s.v}
                </span>
                {s.sub && <span className="text-[11px] text-white/60">{s.sub}</span>}
                {s.showSparkline && priceHistory.length > 1 && (
                  <Sparkline data={priceHistory} width={48} height={16} />
                )}
              </div>
            ))}
          </div>

          {/* TOWELI price chart — wallet-independent. */}
          <div className="relative isolate rounded-xl glass-card-animated p-4 mb-2" style={{ border: '1px solid var(--color-purple-75)', background: 'rgba(6,12,26,0.72)' }} data-fx-dashboard-land="">
            <CardArt pageId="dashboard" idx={16} />
            <div className="h-[260px]">
              <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-white text-[13px]">Chart unavailable</div>}><PriceChart market={TOWELI_MARKET} /></ErrorBoundary>
            </div>
          </div>
        </div>

        {/* F519: use the shared dark-card ConnectPrompt (same as /earn/toweli) so the
            wallet-gate stays legible over the busy camo art instead of the bare
            text-center block that dissolved into the camouflage at 820px+. */}
        <div className="relative z-10 flex items-center justify-center px-6 pb-16">
          <ConnectPrompt surface="dashboard" />
        </div>
      </div>
    );
  }

  return (
    <div className="-mt-14 relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="dashboard" idx={1} fallbackPosition="center 85%" alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* Live light over the page's art: it only adds light (components/fx/FxLight.tsx). One of
            this page's two: the other is on the portfolio card (UnifiedPortfolio.tsx). */}
        <FxLight variant="fill" strength={0.5} />
      </div>

      <ErrorBoundary>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-20 pb-28 md:pb-12">
        {isWrongNetwork && (
          <div role="alert" aria-live="assertive" className="relative isolate mb-4 px-4 py-3 rounded-xl bg-warning/10 border border-warning/30 text-warning text-[13px] text-center">
            <CardArt pageId="dashboard" idx={17} />
            Wrong network. Switch to Ethereum Mainnet.
          </div>
        )}
        {/* Page header. The portfolio figure lives in <UnifiedPortfolio/> below, which
            owns both the number and the disclosure that qualifies it — they must not be
            separable, so nothing here may render a total. */}
        <m.div className="mb-8" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-3">
              <h1 className="heading-luxury text-2xl md:text-3xl lg:text-4xl text-white tracking-tight mb-1">Dashboard</h1>
              {nft.boostLabel && (
                <span className="badge badge-warning text-[10px]">{nft.boostLabel}</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <Link to="/history" data-fx-magnet="" data-fx-sheen="" className="text-[12px] text-white/70 hover:text-white transition-colors">
                History &#8594;
              </Link>
            </div>
          </div>
        </m.div>

        {/* One view over every tracked source, each reporting its own availability, and a
            total that withholds itself rather than under-report. */}
        <UnifiedPortfolio
          sources={portfolio.sources}
          total={portfolio.total}
          summary={portfolio.summary}
          onRefresh={handleRefresh}
          isRefreshing={isRefreshing}
        />

        {/* Summary Stats */}
        {/* FX: a blade of light passes along the four tiles, one after another (styles/fx-dashboard.css,
            the wave); each tile takes the pointer's light over its art (data-fx-surface) and its art
            settles into frame as it comes into view (the art lands). */}
        <m.div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} data-fx-dashboard-wave="">
          {[
            { l: 'TOWELI Balance', numVal: walletToweli, decimals: 0, sub: price.isLoaded ? formatCurrency(walletToweli * price.priceInUsd) : '–', art: pageArt('dashboard', 2), loading: isToweliLoading, error: toweliError },
            { l: 'ETH Balance', numVal: ethBal, decimals: 4, sub: ethBalance && price.ethUsd > 0 ? formatCurrency(ethBal * price.ethUsd) : '–', art: pageArt('dashboard', 3), loading: isEthLoading, error: ethError },
            // F141: the claimable TOWELI amount comes from useUserPosition, not
            // the price feed — gate the value's skeleton on pos.isLoading so it
            // doesn't flash "0.00" while the position loads, nor spin forever when
            // only the price feed is unavailable (the USD sub-line still uses price).
            // Live accrual: between the 30s position refetches the counter interpolates
            // from this position's real on-chain rate and snaps back to the exact
            // `earned` value on each refetch. Falls back to the static figure when no
            // rate is derivable. The USD sub-line and Portfolio Value deliberately stay
            // on the settled `pendingTotal` so the dollar figure doesn't jitter.
            // Not on an empty reserve: the contract accrues nothing there, so a
            // ticking figure would be phantom accrual (StakingCard §2.7 pins too).
            { l: 'Claimable', numVal: pos.accrualPerSec > 0 && !pool.isDry ? pos.pendingLive : pendingTotal, decimals: pos.accrualPerSec > 0 && !pool.isDry ? 4 : 2, sub: price.isLoaded ? formatCurrency(pendingTotal * price.priceInUsd) : '–', accent: true, art: pageArt('dashboard', 4), loading: pos.isLoading },
            // A price that could not be read is neither still loading nor zero: once every
            // leg has answered or failed (priceSettled) with nothing to show, the card says so.
            { l: 'TOWELI Price', numVal: price.priceInUsd, decimals: price.priceInUsd < 0.01 ? 8 : 6, prefix: '$', sub: priceUnread ? 'Could not load' : priceChangeStr || (price.priceInUsd > 0 ? 'Live' : (price.oracleStale ? 'Stale' : '–')), priceUp: price.priceChange > 0, priceDown: price.priceChange < 0, stale: !priceUnread && price.oracleStale, art: pageArt('dashboard', 5), showSparkline: true, isPrice: true, loading: price.priceInUsd <= 0 && !price.priceSettled, error: priceUnread, unread: priceUnread },
          ].map((s) => (
            <div key={s.l} className="relative overflow-hidden rounded-xl glass-card-animated card-hover" style={{ border: '1px solid var(--color-purple-75)' }} data-fx-surface="" data-fx-dashboard-land="">
              <div className="absolute inset-0">
                <img src={s.art.src} {...artImgProps(s.art.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(s.art)} />
              </div>
              {/* Semi-transparent content panel — art bleeds through while kyle-green stat
                  text stays readable against the dimmed backdrop. */}
              <div className="relative z-10 m-2 md:m-3 rounded-lg p-3 md:p-4 pt-6 pb-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div className="flex items-center gap-1.5">
                <p className="text-[11px] uppercase tracking-wider label-pill mb-2" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{s.l}</p>
                {s.error && (
                  <span className="w-2 h-2 rounded-full bg-danger mb-2 shrink-0" title="Failed to load" />
                )}
              </div>
              <div className="flex items-center gap-2">
                {s.loading ? (
                  <Skeleton width={80} height={24} />
                ) : s.unread ? (
                  <span className="stat-value text-2xl" style={{ color: '#22c55e', textShadow: '0 1px 8px rgba(0,0,0,0.95)' }}>–</span>
                ) : s.isPrice ? (
                  <FlashValue value={s.numVal}>
                    <AnimatedCounter value={s.numVal} prefix={s.prefix} decimals={s.decimals} nearest className="stat-value text-2xl" style={{ color: '#22c55e', textShadow: '0 1px 8px rgba(0,0,0,0.95)' }} />
                  </FlashValue>
                ) : (
                  <AnimatedCounter value={s.numVal} prefix={s.prefix} decimals={s.decimals} className="stat-value text-2xl" style={{ color: '#22c55e', textShadow: '0 1px 8px rgba(0,0,0,0.95)' }} />
                )}
                {s.showSparkline && priceHistory.length > 1 && (
                  <Sparkline data={priceHistory} width={48} height={18} />
                )}
              </div>
              <p className="text-[12px] mt-1.5" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
                {s.priceUp && '▲ '}{s.priceDown && '▼ '}
                {s.stale ? (
                  <span className="inline-flex items-center gap-1">
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold" style={{ background: 'rgba(245,158,11,0.15)', color: '#f59e0b' }}>Stale</span>
                  </span>
                ) : s.sub === 'Live' ? <span className="inline-flex items-center gap-1">Live <PulseDot size={5} /></span> : s.sub}
                {(s.priceUp || s.priceDown) && <span className="text-[10px] ml-1" style={{ color: '#22c55e' }}>since session start</span>}
              </p>
              </div>
            </div>
          ))}
        </m.div>

        {/* TOWELI staking v1 is closing: said to every wallet with something in it. */}
        {pool.isDeployed && (pos.hasPosition || pos.unsettledRewards > 0n || pos.positionUnread) && (
          <div className="fx-rise">
          <StakingBetaOverNotice
            phase={betaPhase}
            onRetry={() => { void pool.refetch(); void pos.refetchAll(); }}
            art={<CardArt pageId="dashboard" idx={30} />}
          />
          </div>
        )}

        {/* Position Health (#7) — proactive warnings (lock expiring, boost at
            risk, rewards to claim). Self-gates to null when there's no position.
            FX: the section rises into place on scroll (styles/fx.css fx-rise). */}
        <div className="mb-6 fx-rise">
          <PositionHealth reserveEmpty={pool.isDry} />
        </div>

        {/* AUDIT DASH-UX: tab bar — Header + Summary Stats above the bar stay
            visible on every tab so portfolio value is always in frame; tabs
            partition the rest of the page by concern. ?tab= deep-links come
            from Dashboard → History link and from external pages. */}
        <div
          className="flex gap-1.5 mb-6 p-1 rounded-2xl overflow-x-auto"
          style={{ background: 'rgba(13,21,48,0.4)', border: '1px solid rgba(255,255,255,0.20)' }}
          role="tablist"
          aria-label="Dashboard sections"
          onKeyDown={tabKeys.onKeyDown}
        >
          {DASH_TABS.map(({ key, label }) => (
            <button
              key={key}
              role="tab"
              id={`dash-tab-${key}`}
              aria-selected={tab === key}
              // Only the SELECTED panel is mounted — the panels live inside an
              // AnimatePresence keyed on the active tab. Emitting aria-controls
              // unconditionally pointed the three inactive tabs at element ids
              // that do not exist in the DOM, which is an invalid reference: a
              // screen reader is told the control targets a region and then
              // cannot find it. Set it only when the target is really there.
              aria-controls={tab === key ? `dash-panel-${key}` : undefined}
              tabIndex={tabKeys.tabIndex(key)}
              ref={tabKeys.ref(key)}
              // FX: the panel melts into the next one and the lit tab glides there (morphTab above;
              // the plain switch where the browser has no view transitions or motion is off).
              // Navigation state only: no money form reads it back. The tab already open, and the
              // arrow keys, switch as before, at once. A blade of light crosses the tab on hover.
              onClick={(e) => (tab === key ? handleTabChange(key) : morphTab(e.currentTarget.parentElement, key))}
              data-fx-sheen=""
              className={`flex-1 px-3 md:px-4 py-2.5 min-h-[44px] rounded-xl text-[13px] md:text-sm font-medium transition-all whitespace-nowrap ${
                tab === key ? 'text-white' : 'text-white/70 hover:text-white'
              }`}
              style={tab === key ? {
                background: 'var(--color-stan)',
                boxShadow: '0 4px 12px var(--color-stan-40)',
              } : undefined}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Overview */}
        {tab === 'overview' && (
          <m.div role="tabpanel" id="dash-panel-overview" aria-labelledby="dash-tab-overview" tabIndex={0} className="outline-none" key="overview"
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
            {/* DCA Due Alerts */}
            {dca.dueSchedules.length > 0 && (
              <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-dashboard-land="">
                <div className="absolute inset-0">
                  <ArtImg pageId="dashboard" idx={9} alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="relative z-10 p-4 flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <p className="text-warning text-[13px] font-medium">{dca.dueSchedules.length} DCA swap{dca.dueSchedules.length > 1 ? 's' : ''} due</p>
                    <p className="text-white text-[11px]">Go to Swap to execute</p>
                  </div>
                  <Link to="/swap" className="btn-secondary px-4 py-2 text-[12px]">Execute &#8594;</Link>
                </div>
              </m.div>
            )}

            {/* Active Limit Orders */}
            {limitOrders.activeOrders.length > 0 && (
              <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-dashboard-land="">
                <div className="absolute inset-0">
                  <ArtImg pageId="dashboard" idx={10} alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="relative z-10 p-4">
                  <p className="text-white text-[13px] font-medium mb-1">{limitOrders.activeOrders.length} active limit order{limitOrders.activeOrders.length > 1 ? 's' : ''}</p>
                  <p className="text-white text-[11px]">Check Swap for details</p>
                </div>
              </m.div>
            )}

            {/* Price Alerts */}
            <m.div className="mb-6" initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
              <PriceAlertWidget />
            </m.div>

            {/* Chart */}
            <m.div initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
              <h3 className="heading-luxury text-[16px] text-white mb-3">Price Chart</h3>
              <div className="relative isolate rounded-xl overflow-hidden glass-card-animated h-[280px] md:h-[400px]" style={{ background: '#000', border: '1px solid var(--color-purple-75)' }} data-fx-dashboard-land="">
                <CardArt pageId="dashboard" idx={18} />
                <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-white text-[13px]">Chart unavailable</div>}><PriceChart market={TOWELI_MARKET} /></ErrorBoundary>
              </div>
            </m.div>
          </m.div>
        )}

        {/* Positions */}
        {tab === 'positions' && (
          <m.div role="tabpanel" id="dash-panel-positions" aria-labelledby="dash-tab-positions" tabIndex={0} className="outline-none" key="positions"
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
            {/* Claim Button */}
            {pendingTotal >= 0.01 && pos.hasPosition && (
              <m.div className="mb-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <button onClick={handleClaim}
                  disabled={farmActions.isPending || farmActions.isConfirming || claimsPaused}
                  aria-describedby={pool.isDry ? 'claim-reserve-empty-positions' : undefined}
                  className="btn-primary px-6 py-2.5 text-[13px] disabled:opacity-70 disabled:cursor-not-allowed">
                  {farmActions.isPending || farmActions.isConfirming
                    ? 'Claiming...'
                    : `Claim Rewards (${formatTokenAmount(pos.pendingFormatted, 2)} TOWELI)`}
                </button>
                {pool.isDry && (
                  <p id="claim-reserve-empty-positions" className={RESERVE_EMPTY_CLASS} style={RESERVE_EMPTY_PLATE} data-testid="claim-reserve-empty">{RESERVE_EMPTY_COPY}</p>
                )}
              </m.div>
            )}

            {/* POL Accumulator (FX: rises into place on scroll; the render stays bare, unguarded, as
                DashboardPage.pol.test pins) */}
            <div className="fx-rise"><POLAccumulatorCard /></div>

            {/* Position */}
            <h2 className="heading-luxury text-[16px] text-white mb-4">Your Position</h2>
            {pos.hasPosition ? (
              <m.div className={positionHost('relative overflow-hidden rounded-xl glass-card-animated mb-10 card-hover', pos.hasPosition)} style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} data-fx-surface="" data-fx-dashboard-land="">
                <PositionMark inPosition={pos.hasPosition} />
                <div className="absolute inset-0">
                  <ArtImg pageId="dashboard" idx={12} alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="relative z-10 p-5">
                  <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                    <div>
                      <p className="text-white text-[10px] mb-0.5">Staked</p>
                      <AnimatedCounter value={stakedTotal} decimals={2} className="stat-value text-[16px] text-white" />
                    </div>
                    <div>
                      <p className="text-white text-[10px] mb-0.5">Boost</p>
                      <AnimatedCounter value={pos.boostMultiplier} decimals={2} suffix="x" nearest className="stat-value text-[16px] text-white" />
                    </div>
                    <div>
                      <p className="text-white text-[10px] mb-0.5">Lock Expires</p>
                      <p className="stat-value text-[14px] text-white">
                        {pos.autoMaxLock ? 'Auto-Max (Forever)' : pos.isLocked ? new Date(pos.lockEnd * 1000).toLocaleDateString() : 'Unlocked'}
                      </p>
                    </div>
                    <div>
                      <p className="text-white text-[10px] mb-0.5">Voting Power</p>
                      <AnimatedCounter value={pos.isLocked ? stakedTotal * pos.boostMultiplier : 0} decimals={0} className="stat-value text-[14px] text-white" />
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-4 flex-wrap">
                    {pos.isLocked && (
                      <span className="badge badge-warning text-[10px]">
                        {pos.autoMaxLock ? 'Auto-Max Lock' : `Locked until ${new Date(pos.lockEnd * 1000).toLocaleDateString()}`}
                      </span>
                    )}
                    {nft.boostLabel && (
                      <span className="badge badge-primary text-[10px]">{nft.boostLabel}</span>
                    )}
                  </div>
                </div>
              </m.div>
            ) : pos.positionUnread ? (
              /* Three branches, never two: "No staking position yet" is a claim
                 about the chain, so it is gated on having actually read the
                 chain. An unanswered multicall is not an empty position. */
              <div
                className="relative isolate rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 mb-10 text-[13px] text-amber-100"
                data-testid="dashboard-position-unread"
                data-fx-dashboard-land=""
              >
                <CardArt pageId="dashboard" idx={19} />
                <p>
                  Your staking position could not be read just now. Retry before acting on
                  this panel.
                </p>
                <button
                  type="button"
                  className="btn-secondary mt-3 px-4 py-1.5 text-[12px]"
                  onClick={() => { void pos.refetchAll(); }}
                  data-fx-sheen=""
                >
                  Retry
                </button>
                <FinePrint className="mt-1">
                  <p>
                    The network did not answer. This is not a statement that you have nothing
                    staked: anything you staked is still staked, and the contract is the record.
                  </p>
                </FinePrint>
              </div>
            ) : (
              <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-10" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-tilt="" data-fx-dashboard-land="">
                <div className="absolute inset-0">
                  <ArtImg pageId="dashboard" idx={13} fallbackPosition="center 20%" alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="relative z-10 p-8 py-12 text-center">
                  <p className="text-white text-[15px] mb-2">No staking position</p>
                  <p className="text-white/70 text-[12px]" data-testid="dashboard-staking-v1-closed">{NEW_STAKES_CLOSED_LINE}</p>
                </div>
              </m.div>
            )}

            {/* Projections */}
            {pos.hasPosition && (
              <m.div className="mb-10" initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
                <h3 className="heading-luxury text-[16px] text-white mb-4">Earnings Projection</h3>
                <Projections staked={stakedTotal} apr={pool.aprNum || 0} price={price.priceInUsd} boost={pos.boostMultiplier} secondsRemaining={pool.secondsRemaining} aprDisclaimer={pool.aprDisclaimer} />
              </m.div>
            )}

            {/* Liquidity position (LP) — surfaces TGLP that wallets otherwise hide.
                THREE branches, never two. The silent branch here is "render nothing",
                and rendering nothing is exactly how a failed read deleted an LP
                provider's position from this page — no figure to look wrong, no error,
                just an absence. So the unread notice comes FIRST and the card is gated
                on NOT-unread; the honest no-position silence keeps the last slot. */}
            {lpPos.lpUnread && (
              <m.div className="mb-10" initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
                <h3 className="heading-luxury text-[16px] text-white mb-4">Your Liquidity</h3>
                <div className="relative isolate overflow-hidden rounded-xl glass-card-animated" style={{ border: '1px solid rgba(255,178,55,0.35)' }} data-fx-dashboard-land="">
                  <CardArt pageId="dashboard" idx={20} />
                  <div className="relative z-10 p-8 py-12 text-center" data-testid="dash-lp-unread">
                    <p className="text-amber-300 text-[15px] mb-2">Couldn't read your liquidity position</p>
                    <p className="text-white/70 text-[12px] max-w-sm mx-auto">
                      This refreshes automatically; reload before concluding anything here.
                    </p>
                    <FinePrint className="mt-1 max-w-sm mx-auto">
                      <p>
                        A network read failed, so we can't show your TGLP, your pool share or what
                        it redeems for. This is not a statement that you have none — anything you
                        provided is still yours and the pair contract is the record.
                      </p>
                    </FinePrint>
                  </div>
                </div>
              </m.div>
            )}

            {!lpPos.lpUnread && lpPos.hasPosition && (
              <m.div className="mb-10" initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
                <h3 className="heading-luxury text-[16px] text-white mb-4">Your Liquidity</h3>
                <div className={positionHost('relative overflow-hidden rounded-xl glass-card-animated card-hover', lpPos.hasPosition)} style={{ border: '1px solid var(--color-purple-75)' }} data-fx-surface="" data-fx-dashboard-land="">
                  <PositionMark inPosition={lpPos.hasPosition} />
                  <div className="absolute inset-0">
                    <ArtImg pageId="dashboard" idx={14} fallbackPosition="center 30%" alt="" loading="lazy" className="w-full h-full object-cover" />
                  </div>
                  <div className="relative z-10 p-5">
                    <div className="fx-stagger grid grid-cols-2 md:grid-cols-4 gap-4">
                      <div>
                        <p className="text-white text-[10px] mb-0.5">LP Tokens</p>
                        <p className="stat-value text-[16px] text-white">{formatTokenAmount(lpPos.lpBalanceFormatted, 4)} <span className="text-white/50 text-[11px]">TGLP</span></p>
                        {lpPos.stakedLp > 0n && (
                          <p className="text-white/45 text-[10px]">{formatTokenAmount(lpPos.stakedLpFormatted, 4)} staked</p>
                        )}
                      </div>
                      <div>
                        <p className="text-white text-[10px] mb-0.5">Pool Share</p>
                        {/* An unreadable number is an en-dash, never 0. A 0.00% share and a
                            $0.00 valuation are measurements; these three are the absence of
                            one, and printing them as figures marked a live position to zero. */}
                        <p className="stat-value text-[16px] text-white">{lpPos.reservesUnread ? '–' : lpPos.sharePct < 0.01 ? '<0.01%' : `${lpPos.sharePct.toFixed(2)}%`}</p>
                      </div>
                      <div>
                        <p className="text-white text-[10px] mb-0.5">Redeemable</p>
                        <p className="text-white text-[12px]">{lpPos.reservesUnread ? '–' : `${formatTokenAmount(lpPos.wethAmount.toString(), 4)} ETH`}</p>
                        <p className="text-white text-[12px]">{lpPos.reservesUnread ? '\u2013' : `${formatWholeNumberCut(lpPos.toweliAmount)} TOWELI`}</p>
                      </div>
                      <div>
                        <p className="text-white text-[10px] mb-0.5">Value</p>
                        <p className="stat-value text-[16px] text-white">{lpPos.reservesUnread ? '–' : formatCurrency(lpUsd)}</p>
                      </div>
                    </div>
                    {lpBoost.needsRefresh && (
                      <div className="mt-4 px-3 py-2 rounded-lg flex items-start gap-2" style={{ background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)' }}>
                        <span className="text-amber-300 text-[13px] leading-none" aria-hidden="true">⚠</span>
                        <p className="text-amber-200 text-[11px] leading-snug">
                          JBAC boost not applied: pending is accruing at the unboosted rate. Refresh it on the{' '}
                          <Link to="/earn/toweli" className="underline hover:text-amber-100">Farm page</Link>.
                        </p>
                      </div>
                    )}
                    <div className="flex items-center gap-2 mt-4 flex-wrap">
                      <span className="text-white/50 text-[11px]">
                        {lpPos.farmingDeployed && (lpPos.stakedLp > 0n || lpPos.pendingRewards > 0)
                          ? `Staked & earning · ${formatTokenAmount(lpPos.pendingRewards.toString(), 4)} TOWELI pending`
                          : 'Held in your wallet as the TGLP token · earns a cut of swap fees'}
                      </span>
                      {lpPos.farmingDeployed && lpPos.stakedLp > 0n ? (
                        <Link to="/earn/toweli" data-fx-magnet="" data-fx-sheen="" className="text-[11px] text-white/70 hover:text-white transition-colors ml-auto">
                          Manage on Farm &#8594;
                        </Link>
                      ) : (
                        <Link to="/liquidity" data-fx-magnet="" data-fx-sheen="" className="text-[11px] text-white/70 hover:text-white transition-colors ml-auto">
                          Manage liquidity &#8594;
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              </m.div>
            )}
          </m.div>
        )}

        {/* Loans */}
        {tab === 'loans' && (
          <m.div role="tabpanel" id="dash-panel-loans" aria-labelledby="dash-tab-loans" tabIndex={0} className="outline-none" key="loans"
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
            {myLoans.isLoading && myLoans.loans.length === 0 ? (
              // F136: the chunked loan scan takes seconds — show a skeleton instead
              // of flashing the "No outstanding loans" empty state + borrow CTAs.
              <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-10" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <div className="relative z-10 p-5">
                  <Skeleton width={180} height={20} />
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
                    {[...Array(4)].map((_, i) => (
                      <div key={i}>
                        <Skeleton width={60} height={12} />
                        <div className="mt-2"><Skeleton width={80} height={22} /></div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 space-y-2">
                    {[...Array(2)].map((_, i) => (
                      <Skeleton key={i} width="100%" height={44} />
                    ))}
                  </div>
                </div>
              </m.div>
            ) : myLoans.loans.length > 0 ? (
              <OutstandingLoans loans={myLoans.loans} unreadCount={myLoans.unreadCount} />
            ) : myLoans.isError ? (
              // Don't render "no loans" when the reads actually FAILED — that
              // showed the borrow CTAs as if the user had none. Say so honestly.
              <m.div className="relative isolate overflow-hidden rounded-xl glass-card-animated mb-10" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-dashboard-land="">
                <CardArt pageId="dashboard" idx={21} />
                <div className="relative z-10 p-8 py-12 text-center">
                  <p className="text-white text-[15px] mb-2">Couldn’t load your loans</p>
                  <p className="text-white/70 text-[12px] max-w-sm mx-auto">
                    A network read failed. This refreshes automatically.
                  </p>
                </div>
              </m.div>
            ) : myLoans.loansUnread ? (
              // A PARTIAL SWEEP IS NOT AN EMPTY BOOK. Some loan records did not
              // answer, so "No outstanding loans" - under two borrow CTAs - would
              // be a claim about a set we already know has holes in it.
              <m.div className="relative isolate overflow-hidden rounded-xl glass-card-animated mb-10" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-dashboard-land="">
                <CardArt pageId="dashboard" idx={22} />
                <div className="relative z-10 p-8 py-12 text-center">
                  <p className="text-amber-300 text-[15px] mb-2">Some loan records couldn't be read</p>
                  <p className="text-white/70 text-[12px] max-w-sm mx-auto">
                    {myLoans.unreadCount === null
                      ? 'Part of the loan sweep did not answer, so we cannot say how many records are missing.'
                      : `${myLoans.unreadCount} loan ${myLoans.unreadCount === 1 ? 'record' : 'records'} could not be read.`}{' '}
                    Reload before concluding anything here.
                  </p>
                  <FinePrint className="mt-1 max-w-sm mx-auto">
                    <p>
                      None of the records that did come back are yours - but this is not a
                      statement that you have no loans.
                    </p>
                  </FinePrint>
                </div>
              </m.div>
            ) : (
              <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-10" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-dashboard-land="">
                <div className="absolute inset-0">
                  <ArtImg pageId="dashboard" idx={11} fallbackPosition="center 30%" alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
                <div className="relative z-10 p-8 py-12 text-center">
                  <p className="text-white text-[15px] mb-2">No outstanding loans</p>
                  <p className="text-white/70 text-[12px] mb-4 max-w-sm mx-auto">
                    Borrow WETH against NFTs, or lend to earn interest.
                  </p>
                  <div className="flex items-center justify-center gap-3 flex-wrap">
                    {/* FX: a door, so it leans toward the pointer (no sheen: it would paint over btn-primary's gradient). */}
                    <Link to="/nft-finance?section=nftlending" data-fx-magnet="" className="btn-primary px-5 py-2.5 text-[13px]">NFT Lending &#8594;</Link>
                  </div>
                </div>
              </m.div>
            )}
          </m.div>
        )}

        {/* Rewards */}
        {tab === 'rewards' && (
          <m.div role="tabpanel" id="dash-panel-rewards" aria-labelledby="dash-tab-rewards" tabIndex={0} className="outline-none" key="rewards"
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
            {/* Claim staking rewards — primary action if pending */}
            {pendingTotal >= 0.01 && pos.hasPosition && (
              <m.div className="mb-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <button onClick={handleClaim}
                  disabled={farmActions.isPending || farmActions.isConfirming || claimsPaused}
                  aria-describedby={pool.isDry ? 'claim-reserve-empty-rewards' : undefined}
                  className="btn-primary px-6 py-2.5 text-[13px] disabled:opacity-70 disabled:cursor-not-allowed">
                  {farmActions.isPending || farmActions.isConfirming
                    ? 'Claiming...'
                    : `Claim Staking Rewards (${formatTokenAmount(pos.pendingFormatted, 2)} TOWELI)`}
                </button>
                {pool.isDry && (
                  <p id="claim-reserve-empty-rewards" className={RESERVE_EMPTY_CLASS} style={RESERVE_EMPTY_PLATE} data-testid="claim-reserve-empty">{RESERVE_EMPTY_COPY}</p>
                )}
              </m.div>
            )}

            {/* F148: Unsettled rewards — surfaced here too (was Farm-page only).
                On breach/rounding the staking contract can hold rewards that
                getReward() won't sweep; claimUnsettled() recovers them. */}
            {pos.unsettledRewards > 0n && (
              <m.div className="relative isolate overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-dashboard-land="">
                <CardArt pageId="dashboard" idx={23} />
                <div className="relative z-10 p-4 flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <p className="text-white text-[13px] font-medium">Unsettled Rewards</p>
                    <span className="stat-value text-[16px] text-white">{formatTokenAmount(pos.unsettledFormatted)} TOWELI</span>
                  </div>
                  <button onClick={() => farmActions.claimUnsettled()}
                    disabled={farmActions.isPending || farmActions.isConfirming || isWrongNetwork || claimsPaused}
                    className="btn-secondary px-5 py-2.5 text-[13px] disabled:opacity-70">
                    {farmActions.isPending || farmActions.isConfirming ? 'Claiming...' : 'Claim Unsettled'}
                  </button>
                </div>
              </m.div>
            )}

            {/* ETH Revenue Sharing (only renders when pending > 0) */}
            {address && <ETHRevenueClaim address={address} isWrongNetwork={isWrongNetwork} />}

            {/* F148: friendly "all claimed" empty state when there's nothing
                outstanding across staking, unsettled, ETH revenue, and referrals. */}
            {/* `pendingUnread` is required here because this panel makes the
                one claim a user acts on by doing NOTHING. pendingETH and
                getReferralInfo collapse to 0n on a failed leg, and
                `isDataError` cannot see a single failed leg (allowFailure
                defaults true), so the panel rendered "all caught up" over
                unread balances. Claiming is what resets the 7d / 14d / 90d
                forfeiture clocks — silence here runs them down. */}
            {!revenueStats.pendingUnread && pendingTotal < 0.01 && pos.unsettledRewards <= 0n && revenueStats.pendingRevenue < 0.000001 && revenueStats.referralPending < 0.000001 && (
              <m.div className="relative isolate overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-tilt="" data-fx-dashboard-land="">
                <CardArt pageId="dashboard" idx={24} />
                <div className="relative z-10 p-6 text-center">
                  <p className="text-white text-[14px] mb-1">All caught up — nothing to claim right now</p>
                  <p className="text-white/60 text-[12px]">
                    {/* "Keeps accruing" only while the rate runs and the reserve is not empty. */}
                    {pos.hasPosition
                      ? (betaPhase === 'closing' && !pool.isDry
                        ? 'Your staking rewards keep accruing. Check back as they build up.'
                        : 'Nothing new accrues on TOWELI staking v1 now.')
                      : NEW_STAKES_CLOSED_LINE}
                  </p>
                </div>
              </m.div>
            )}

            {/* Referral Widget */}
            {address && (
              <ReferralWidget
                address={address}
                referredCount={revenueStats.referredCount}
                referralEarned={revenueStats.referralEarned}
                referralPending={revenueStats.referralPending}
                referralPendingBig={revenueStats.referralPendingBig}
                hasReferrer={revenueStats.hasReferrer}
                referrerUnread={revenueStats.referrerUnread}
                referrer={revenueStats.referrer}
                onClaim={revenueStats.claimReferralRewards}
                onSetReferrer={revenueStats.setReferrer}
                isPending={revenueStats.isPending}
                isConfirming={revenueStats.isConfirming}
              />
            )}
          </m.div>
        )}

      </div>
      </ErrorBoundary>
    </div>
  );
}

/**
 * POL Accumulator card.
 *
 * 🔄 2026-08-12 — DEAD BRANCH REPAIR. This card was `{!isDeployed(POL_ACCUMULATOR_ADDRESS) && …}`:
 * a "Coming Soon" promise that rendered ONLY while the accumulator address was
 * the zero address. The contract deployed (0x2A5f…D11D2 went into constants.ts),
 * `isDeployed()` flipped true, the negation went false, and the card silently
 * vanished. Nothing replaced it. The promise was neither kept nor withdrawn —
 * it just stopped being visible, which is the worst of the three outcomes,
 * because the dashboard now says nothing at all about a feature it once
 * advertised and that still has not delivered a wei.
 *
 * Verified against mainnet 2026-08-12 before writing this copy:
 *   POLAccumulator 0x2A5f65f4C74b1e49e77aE9A57e20fBDb0cED11D2 — unpaused,
 *     totalETHReceived() = 0, totalLPCreated() = 0, balance 0. Never funded.
 *   SwapFeeRouter  0x6d5791A660e79175F74C6D639584C98422d5956E —
 *     polShareBps() = 0 and polAccumulator() = address(0).
 *
 * A note on the framing: it is NOT true that this contract "cannot receive a
 * wei" — `POLAccumulator.receive()` (POLAccumulator.sol:282) is unguarded, so
 * anyone can send it ETH. What is true, and what this card says, is that it
 * cannot be funded from PROTOCOL FEES as currently wired: SwapFeeRouter's POL
 * share is 0 bps, and its `polAccumulator` slot is unset, so the POL leg of
 * `distributeFeesToStakers` (SwapFeeRouter.sol:1392-1404) is dead code and its
 * slice would fold into treasury even if the share were raised first.
 *
 * The state is READ, not hardcoded, so this card cannot rot the same way twice:
 * wire the router to the accumulator and it starts reporting real LP.
 */
const POL_WIRING_ABI = [
  { type: 'function', name: 'polShareBps', inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'polAccumulator', inputs: [], outputs: [{ name: '', type: 'address' }], stateMutability: 'view' },
] as const;
const POL_ACCUMULATOR_STATS_ABI = [
  { type: 'function', name: 'totalETHReceived', inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'totalLPCreated', inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
] as const;

export function POLAccumulatorCard() {
  const deployed = isDeployed(POL_ACCUMULATOR_ADDRESS);

  const { data: polShareBps } = useReadContract({
    address: SWAP_FEE_ROUTER_ADDRESS, abi: POL_WIRING_ABI, functionName: 'polShareBps', chainId: CHAIN_ID,
    query: { enabled: deployed, refetchInterval: 300_000, staleTime: 60_000 },
  });
  const { data: routerPolTarget } = useReadContract({
    address: SWAP_FEE_ROUTER_ADDRESS, abi: POL_WIRING_ABI, functionName: 'polAccumulator', chainId: CHAIN_ID,
    query: { enabled: deployed, refetchInterval: 300_000, staleTime: 60_000 },
  });
  const { data: totalETHReceived } = useReadContract({
    address: POL_ACCUMULATOR_ADDRESS, abi: POL_ACCUMULATOR_STATS_ABI, functionName: 'totalETHReceived', chainId: CHAIN_ID,
    query: { enabled: deployed, refetchInterval: 300_000, staleTime: 60_000 },
  });
  const { data: totalLPCreated } = useReadContract({
    address: POL_ACCUMULATOR_ADDRESS, abi: POL_ACCUMULATOR_STATS_ABI, functionName: 'totalLPCreated', chainId: CHAIN_ID,
    query: { enabled: deployed, refetchInterval: 300_000, staleTime: 60_000 },
  });

  // "Wired" means the router would actually send it something: a non-zero POL
  // share AND the router's polAccumulator slot pointing at this contract. Both
  // are required — DEEP-R-M04 lets governance set one without the other, and a
  // non-zero share with an unset target folds straight into treasury.
  const targetMatches =
    typeof routerPolTarget === 'string' &&
    routerPolTarget.toLowerCase() === POL_ACCUMULATOR_ADDRESS.toLowerCase();
  const shareBps = polShareBps !== undefined ? Number(polShareBps as bigint) : undefined;
  const wired = deployed && targetMatches && shareBps !== undefined && shareBps > 0;
  const wiringKnown = deployed && shareBps !== undefined && routerPolTarget !== undefined;
  const everFunded = totalETHReceived !== undefined && (totalETHReceived as bigint) > 0n;

  // `wired` is false both when the contract genuinely is not wired AND when
  // the two reads it depends on did not come back. Collapsing those made the
  // badge assert "Deployed · Unfunded" about a contract whose funding it had
  // simply failed to read — and contradicted the detail line below, which was
  // already honest about it via wiringKnown. Three states, not two.
  const badge = !deployed
    ? 'Coming Soon'
    : !wiringKnown ? 'Deployed · Status Unknown'
    : wired ? 'Live'
    : 'Deployed · Unfunded';
  const badgeStyle = wired
    ? { background: 'rgba(52,211,153,0.22)', color: '#6ee7b7', border: '1px solid rgba(52,211,153,0.45)' }
    : !wiringKnown && deployed
      ? { background: 'rgba(245,158,11,0.20)', color: '#fcd34d', border: '1px solid rgba(245,158,11,0.45)' }
      : { background: 'var(--color-purple-75)', color: '#000000', border: '1px solid var(--color-purple-20)' };

  return (
    <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-dashboard-land="">
      <div className="absolute inset-0">
        <ArtImg pageId="dashboard" idx={8} alt="" loading="lazy" className="w-full h-full object-cover" />
      </div>
      <div className="relative z-10 p-5">
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <span className="text-white text-[15px] font-medium">POL Accumulator</span>
          <span className="px-2 py-0.5 rounded text-[9px] font-semibold tracking-wider uppercase" style={badgeStyle}>{badge}</span>
        </div>

        {/* What the contract was built for, and where the swap fee goes instead (the routers pay
            the treasury Safe since 2026-11-28). The badge carries the status; its sentences sit
            one press away, under Status. */}
        <p className="text-white text-[12px] leading-relaxed max-w-lg">
          Protocol-Owned Liquidity was built to turn a share of swap fees into LP. None goes to it: the swap fee goes to the treasury Safe (on Ethereum after a referral share).
        </p>

        {deployed && (
          <FinePrint summary="Status" className="mt-2 max-w-lg">
            {wired ? (
              <p className="text-white/70 text-[11px] leading-relaxed">
                Wired and earning: SwapFeeRouter routes {((shareBps ?? 0) / 100).toFixed(2)}% of each
                distributed fee here.{' '}
                {totalLPCreated !== undefined && (
                  <>Lifetime LP minted to the protocol: <span className="font-mono text-white/85">{formatWei(totalLPCreated as bigint, 18, 6)}</span> LP.</>
                )}
              </p>
            ) : !wiringKnown ? (
              <p className="text-white/70 text-[11px] leading-relaxed">
                <span className="text-amber-300/90 font-medium">Status unknown:</span> the contract is
                deployed and unpaused on mainnet, but SwapFeeRouter&apos;s POL share and accumulator
                target did not come back from the network just now, so this card cannot tell you
                whether it is funded or earning. That is a read failure, not a finding — reload
                before treating either answer as fact.
              </p>
            ) : (
              <p className="text-white/70 text-[11px] leading-relaxed">
                <span className="text-amber-300/90 font-medium">Status:</span> the contract is deployed
                and unpaused on mainnet, but it has never received a wei
                {totalETHReceived !== undefined && !everFunded ? ' (totalETHReceived is 0)' : ''} and
                cannot be funded from swap fees as wired today. SwapFeeRouter&apos;s POL share is{' '}
                <span className="font-mono text-white/85">{wiringKnown ? `${((shareBps ?? 0) / 100).toFixed(2)}%` : '—'}</span>
                {wiringKnown && !targetMatches ? ' and its accumulator target is not set to this contract' : ''}
                , so every fee that reaches the distributable pool goes to the treasury instead.
              </p>
            )}
            <a
              href={getAddressUrl(CHAIN_ID, POL_ACCUMULATOR_ADDRESS)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block mt-2 text-white/55 hover:text-white text-[10px] underline underline-offset-2 transition-colors break-all"
            >
              Verify on the block explorer: {POL_ACCUMULATOR_ADDRESS} ↗
            </a>
          </FinePrint>
        )}
      </div>
    </m.div>
  );
}

export function ETHRevenueClaim({ address, isWrongNetwork }: { address: string; isWrongNetwork: boolean }) {
  // R047 M1: pin chainId on the read so a wallet on the wrong chain can't
  // surface stale 0 ETH from a different network. Wrong-chain UI surfaces
  // the page-level "Wrong network detected" banner instead.
  const chainId = useChainId();
  const onCorrectChain = chainId === CHAIN_ID;

  const { data: pendingETH, error: pendingError, refetch: refetchPendingETH } = useReadContract({
    address: REVENUE_DISTRIBUTOR_ADDRESS,
    abi: REVENUE_DISTRIBUTOR_ABI,
    functionName: 'pendingETH',
    args: [address as `0x${string}`],
    chainId: CHAIN_ID,
    query: { enabled: !!address && onCorrectChain },
  });

  const { writeContract, data: hash, isPending } = useWriteContract();
  const claimQuery = useWaitForTransactionReceipt({ hash, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  const { isLoading: isConfirming } = claimQuery;
  // AUDIT (receipt-status, 2026-08-24): wagmi's isSuccess only means the receipt
  // was FETCHED. 2026-09-17: and a revert never reaches it — wagmi THROWS on a
  // reverted receipt, so the revert toast below was dead and a reverted claim
  // silent. useReceiptOutcome reads the thrown revert.
  const { isSuccess: isClaimSuccess, isReverted: isClaimReverted } = useReceiptOutcome(claimQuery, {
    hash,
    chainId: CHAIN_ID,
    repeatCost: 'claiming again only claims what has accrued since, or reverts if nothing has.',
  });

  const pending = pendingETH ? Number(formatEther(pendingETH as bigint)) : 0;

  // Show success toast after ETH claim confirms.
  // R047 M2: dedup keyed on tx hash; effect early-returns when no hash so a
  // cache-rehydrated `isSuccess: true` from a stale render can't toast.
  const ethToastFiredRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isClaimSuccess || !hash) return;
    if (ethToastFiredRef.current.has(hash)) return;
    ethToastFiredRef.current.add(hash);
    toast.success('ETH revenue claimed successfully!');
    // F137 (T5): refetch pendingETH so the claimable amount drops to 0 and the
    // claim card collapses immediately, rather than the button staying clickable
    // until the next background poll. Gated once-per-hash by ethToastFiredRef.
    refetchPendingETH();
  }, [isClaimSuccess, hash]); // eslint-disable-line react-hooks/exhaustive-deps -- refetchPendingETH is stable; fire once per confirmed hash

  // Reverted on-chain — dedup per hash like the success toast above.
  const ethRevertToastFiredRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isClaimReverted || !hash) return;
    if (ethRevertToastFiredRef.current.has(hash)) return;
    ethRevertToastFiredRef.current.add(hash);
    toast.error('ETH claim reverted on-chain — nothing was claimed and your pending ETH is unchanged.');
  }, [isClaimReverted, hash]);

  // F142: a failed pendingETH read leaves `pending === 0`, which is otherwise
  // indistinguishable from "nothing to claim" — the card would silently vanish.
  // Surface a small error row so an RPC failure can't hide claimable ETH.
  if (pendingError && !pending) {
    return (
      <m.div className="relative isolate overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid rgba(239,68,68,0.25)' }}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-dashboard-land="">
        <CardArt pageId="dashboard" idx={25} />
        <div className="relative z-10 p-4 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-danger shrink-0" aria-hidden="true" />
          <div>
            <p className="text-white text-[13px] font-medium">ETH Revenue</p>
            <p className="text-white/70 text-[11px]">Couldn&rsquo;t load your claimable ETH — retrying. Refresh if it persists.</p>
          </div>
        </div>
      </m.div>
    );
  }

  if (pending > 0) {
    return (
      <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-5" style={{ border: '1px solid var(--color-purple-75)' }}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} data-fx-surface="" data-fx-dashboard-land="">
        <div className="absolute inset-0">
          <ArtImg pageId="dashboard" idx={7} fallbackPosition="center 55%" alt="" loading="lazy" className="w-full h-full object-cover" />
        </div>
        <div className="relative z-10 p-4 flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <p className="text-white text-[13px] font-medium">ETH Revenue</p>
              {pendingError && (
                <span className="w-2 h-2 rounded-full bg-danger shrink-0" title="Failed to load" />
              )}
            </div>
            <span className="stat-value text-[16px] text-success"><AnimatedCounter value={pending} decimals={6} suffix=" ETH" /></span>
          </div>
          <button onClick={() => writeContract({ chainId: CHAIN_ID, address: REVENUE_DISTRIBUTOR_ADDRESS, abi: REVENUE_DISTRIBUTOR_ABI, functionName: 'claim' })}
            disabled={isPending || isConfirming || isWrongNetwork}
            className="btn-primary px-5 py-2.5 text-[13px] disabled:opacity-70">
            {isPending || isConfirming ? 'Claiming...' : 'Claim ETH'}
          </button>
        </div>
      </m.div>
    );
  }

  return null;
}

function OutstandingLoans({ loans, unreadCount }: {
  loans: import('../hooks/useMyLoans').MyLoan[];
  /** Loan records that did not answer, from useMyLoans. Null when a loanCount
   *  read failed and the size of the gap is itself unknown. A non-null zero is
   *  the only value that licenses reading the figures below as totals. */
  unreadCount: number | null;
}) {
  const borrower = loans.filter(l => l.role === 'borrower');
  const lender = loans.filter(l => l.role === 'lender');
  const overdue = loans.filter(l => l.status === 'overdue').length;
  const owed = borrower.reduce((acc, l) => acc + l.principal, 0n);
  const earning = lender.reduce((acc, l) => acc + l.principal, 0n);
  return (
    <m.div className="mb-10" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <h2 className="heading-luxury text-[16px] text-white">
          Outstanding Loans
          {overdue > 0 && (
            <span className="ml-2 align-middle badge badge-warning text-[10px]">
              {overdue} overdue
            </span>
          )}
        </h2>
        <Link to="/nft-finance" data-fx-magnet="" data-fx-sheen="" className="text-[12px] text-white/70 hover:text-white transition-colors">
          Manage in NFT Finance &#8594;
        </Link>
      </div>
      <div className="relative overflow-hidden rounded-xl glass-card-animated" style={{ border: '1px solid var(--color-purple-75)' }} data-fx-surface="" data-fx-dashboard-land="">
        <div className="absolute inset-0">
          <ArtImg pageId="dashboard" idx={11} fallbackPosition="center 45%" alt="" loading="lazy" className="w-full h-full object-cover" />
        </div>
        <div className="relative z-10 p-5">
          {unreadCount !== 0 && (
            // OUTAGE-AS-COMPLETE. Every figure below is a sum over the records that
            // came back. Some did not, so this panel is a floor, not a total - and a
            // missing record is exactly as likely to be the overdue one as any other.
            <div className="mb-4 px-3 py-2 rounded-lg text-[11px] text-amber-300" style={{ background: 'rgba(255,178,55,0.10)', border: '1px solid rgba(255,178,55,0.35)' }}>
              {unreadCount === null
                ? 'Part of the loan sweep did not answer, so an unknown number of loan records are missing from this panel.'
                : `${unreadCount} loan ${unreadCount === 1 ? 'record' : 'records'} could not be read.`}{' '}
              The counts and totals below cover only the records that came back. Reload before
              acting on these figures.
            </div>
          )}
          <div className="fx-stagger grid grid-cols-2 md:grid-cols-4 gap-4 mb-4 pb-4" style={{ borderBottom: '1px solid var(--color-purple-20)' }}>
            <div>
              <p className="text-white/60 text-[10px] uppercase tracking-wider mb-1">Open</p>
              <p className="stat-value text-[18px] text-white">{loans.length}</p>
            </div>
            <div>
              <p className="text-white/60 text-[10px] uppercase tracking-wider mb-1">Borrowing</p>
              <p className="stat-value text-[18px] text-white">{borrower.length}</p>
              {/* Labelled "principal": loan principal only (accrued interest is not summed
                  here). The borrower owes it back, so it is rounded up, as on the loan card. */}
              <p className="text-[10px] text-white/55 font-mono">{toFixedUp(formatEther(owed), 4)} ETH principal</p>
            </div>
            <div>
              <p className="text-white/60 text-[10px] uppercase tracking-wider mb-1">Lending</p>
              <p className="stat-value text-[18px] text-success">{lender.length}</p>
              <p className="text-[10px] text-success/70 font-mono">{formatWei(earning, 18, 4)} ETH out</p>
            </div>
            <div>
              <p className="text-white/60 text-[10px] uppercase tracking-wider mb-1">Overdue</p>
              <p className={`stat-value text-[18px] ${overdue > 0 ? 'text-warning' : 'text-white'}`}>{overdue}</p>
            </div>
          </div>
          {/* FX: the rows arrive one after another (styles/fx.css fx-stagger); a blade of light crosses
              a row on hover (data-fx-sheen, LoanRow). */}
          <div className="fx-stagger space-y-2">
            {loans.slice(0, 5).map(loan => (
              <LoanRow key={loan.id} loan={loan} />
            ))}
            {loans.length > 5 && (
              <Link to="/nft-finance"
                data-fx-sheen=""
                className="block text-center text-[12px] text-white/70 hover:text-white py-2 rounded-lg transition-colors"
                style={{ background: 'rgba(255,255,255,0.03)' }}>
                View {loans.length - 5} more &#8594;
              </Link>
            )}
          </div>
        </div>
      </div>
    </m.div>
  );
}

function LoanRow({ loan }: { loan: import('../hooks/useMyLoans').MyLoan }) {
  // Tick once per minute so the countdown stays accurate without an impure
  // Date.now() read during render.
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 60_000);
    return () => clearInterval(id);
  }, []);
  const remaining = Number(loan.deadline) - nowSec;
  // F146: derive overdue locally from the live `remaining` (defense-in-depth) so
  // a loan crossing its deadline while mounted flips to "Overdue" even before the
  // useMyLoans status refreshes; show minutes under an hour instead of "0h".
  const isOverdue = loan.status === 'overdue' || remaining <= 0;
  const days = Math.max(0, Math.floor(remaining / 86400));
  const hours = Math.max(0, Math.floor((remaining % 86400) / 3600));
  const minutes = Math.max(0, Math.floor((remaining % 3600) / 60));
  const countdown = isOverdue
    ? 'Overdue'
    : days > 0 ? `${days}d ${hours}h` : remaining < 3600 ? `${minutes}m` : `${hours}h`;
  const isUrgent = !isOverdue && remaining < 86400;
  const roleLabel = loan.role === 'borrower' ? 'You borrowed' : 'You lent';
  const roleColor = loan.role === 'borrower' ? 'text-white' : 'text-success';
  const roleBadgeClass = loan.role === 'borrower'
    ? 'bg-orange-500/15 text-orange-200 border-orange-500/35'
    : 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35';
  const linkTo = '/nft-finance?section=nftlending';
  return (
    <Link to={linkTo} data-fx-sheen="" className="flex items-center justify-between gap-3 p-3 rounded-lg hover:bg-white/5 transition-colors"
      style={{ background: 'rgba(255,255,255,0.02)' }}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 mb-0.5 flex-wrap">
          <span className={`text-[9px] px-1.5 py-0.5 rounded border font-semibold uppercase tracking-wider ${roleBadgeClass}`}>{loan.role}</span>
          <span className="text-white text-[13px] font-semibold">#{loan.id}</span>
          <span className="text-white/60 text-[11px]">·</span>
          <span className={`stat-value text-[13px] ${roleColor}`}>{roleLabel} {loan.role === 'borrower' ? toFixedUp(formatEther(loan.principal), 4) : formatWei(loan.principal, 18, 4)} ETH</span>
          <span className="text-white/60 text-[11px]">@ {(Number(loan.aprBps) / 100).toFixed(2)}% APR</span>
        </div>
        <p className="text-white/70 text-[11px]">Token #{loan.tokenId.toString()}</p>
      </div>
      <div className={`text-right shrink-0 ${isOverdue ? 'text-warning' : isUrgent ? 'text-warning' : 'text-white'}`}>
        <p className="text-[10px] uppercase tracking-wider opacity-60">
          {isOverdue ? 'Overdue' : 'Due in'}
        </p>
        <p className="stat-value text-[13px]">{countdown}</p>
      </div>
    </Link>
  );
}

function Projections({ staked, apr, price, boost = 1, secondsRemaining = 0, aprDisclaimer }: {
  staked: number; apr: number; price: number; boost?: number;
  // F131: emission runway + the disclaimer the hook already computes, so a 1-year
  // figure projected past the reward pool isn't presented as guaranteed.
  secondsRemaining?: number; aprDisclaimer?: string;
}) {
  const daily = (staked * apr / 100) / 365 * boost;
  // F131: flag any horizon longer than the funded runway at the current rate.
  const runwayDays = secondsRemaining > 0 ? secondsRemaining / 86400 : 0;
  return (
    <>
      {/* FX: the four horizons arrive one after another (styles/fx.css fx-stagger), keeping their
          glass glow (data-fx-dashboard-horizons, styles/fx-dashboard.css), and each one's art
          settles into frame (styles/fx-dashboard.css, the art lands). */}
      <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3" data-fx-dashboard-horizons="">
        {[{ l: '7 Days', m: 7 }, { l: '30 Days', m: 30 }, { l: '90 Days', m: 90 }, { l: '1 Year', m: 365 }].map(({ l, m }, i) => {
          const exceedsRunway = runwayDays > 0 && m > runwayDays;
          return (
            <div key={l} className="relative isolate glass-card rounded-lg p-3 text-center card-hover" style={exceedsRunway ? { opacity: 0.6 } : undefined} data-fx-dashboard-land="">
              <CardArt pageId="dashboard" idx={26 + (i % PROJECTION_ART_SLOTS)} />
              <p className="text-white text-[10px] mb-1">{l}</p>
              <AnimatedCounter value={daily * m} decimals={0} className="stat-value text-[14px] text-white" />
              <p className="text-white text-[9px]">~{formatCurrency(daily * m * price)}</p>
              {exceedsRunway && (
                <p className="text-amber-300/80 text-[8px] mt-0.5 leading-tight" title="Exceeds the funded reward runway at the current rate">
                  beyond ~{Math.round(runwayDays)}d runway
                </p>
              )}
            </div>
          );
        })}
      </div>
      {aprDisclaimer && (
        <p className="text-white/40 text-[10px] mt-2">{aprDisclaimer}. Projections assume the current rate holds.</p>
      )}
    </>
  );
}
