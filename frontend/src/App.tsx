import { lazy, Suspense, useEffect, Component, type ReactNode, type ErrorInfo } from 'react';
import { Routes, Route, Navigate, Link, useLocation, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { WagmiProvider } from 'wagmi';
import { RainbowKitProvider, darkTheme, lightTheme } from '@rainbow-me/rainbowkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LazyMotion, domAnimation, MotionConfig } from 'framer-motion';
import '@rainbow-me/rainbowkit/styles.css';
import { config } from './lib/wagmi';
import { AppLayout } from './components/layout/AppLayout';
import { DeepLinkSheet } from './components/sheet/ActionSheet';
import { PageSkeleton } from './components/PageSkeleton';
import { PageSuspense } from './components/PageSuspense';
import { FirstFrame } from './components/FirstFrame';
import { DoorFrame } from './components/DoorFrame';
import { PoolsFallback } from './components/PoolsFrame';
import { SwapSkeleton, FarmSkeleton, DashboardSkeleton } from './components/PageSkeletons';
import { safeSetItem, safeGetItem } from './lib/storage';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { usePageTitle } from './hooks/usePageTitle';
import { useOpensAtTheTop } from './hooks/useOpensAtTheTop';
import { useNewPageKey } from './hooks/useNewPageKey';
import { PwaRuntime } from './components/pwa/PwaRuntime';
import { BUNGALOWS, getActiveBungalow } from './lib/bungalows';
import { useSectionLink } from './hooks/useSectionLink';
import { BungalowDoor, VENUE_ID } from './components/bungalow/BungalowDoor';
import { EARN_PATH, isEarnPoolId, isVenuePoolId, legacyFarmTarget } from './lib/earnRoutes';
import { lazyLoadFailed } from './lib/staleBuild';
import { holdReloadWhileWalletWorks } from './lib/reloadHold';
import { StaleBuildFallback } from './components/StaleBuildFallback';
import { rangePoolsVisible } from './lib/solana/clmm/programId';
import { cardanoOwnPoolsVisible, cardanoSwapVisible } from './lib/cardano/flags';
import { hyperEvmLive } from './lib/chains/hyperEvm';
import { retryUnlessReceiptTimedOut } from './lib/txErrors';
import { earnPageCode, earnRoomCode, homePageCode, pageFrom } from './pages/roomCode';

// One import per page: a room's door waits on the same promise its page loads, and once that code is here
// the page is drawn on the door's own render (pages/roomCode.ts).
const HomePage = pageFrom(homePageCode);
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const GalleryPage = lazy(() => import('./pages/GalleryPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const CommunityPage = lazy(() => import('./pages/CommunityPage'));
const LearnPage = lazy(() => import('./pages/LearnPage'));
const NakamigosApp = lazy(() => import('./nakamigos/App'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
// R002: the classic art studio is dev-only. The DEV gate lets Rollup drop the chunk
// from production; the route below redirects there.
const ArtStudioPage = import.meta.env.DEV
  ? lazy(() => import('./pages/ArtStudioPage'))
  : null;
// The bungalow and door studios ship to prod unlisted and export-only: the save
// middleware is dev-only, so Save becomes a download. Their own chunks.
const BungalowArtStudioPage = lazy(() => import('./pages/BungalowArtStudioPage'));
const DoorArtStudioPage = lazy(() => import('./pages/DoorArtStudioPage'));
const InfoPage = lazy(() => import('./pages/InfoPage'));
// Tabbed section hosts: each lazy-imports the pages it hosts. A host is what a route
// renders, never where it points, so every URL below still lands.
const TrustPage = lazy(() => import('./pages/TrustPage'));
const EarnPage = pageFrom(earnPageCode);
const StatsPage = lazy(() => import('./pages/StatsPage'));
const LaunchHubPage = lazy(() => import('./pages/LaunchHubPage'));
const LaunchDoorPage = lazy(() => import('./pages/LaunchDoorPage'));
const TradeHostPage = lazy(() => import('./pages/TradeHostPage'));
// Liquidity, the venue's Solana AMM, and Zap — the Pools section (2026-09-05).
const PoolsHostPage = lazy(() => import('./pages/PoolsHostPage'));
// The Island lobby: cards, not tabs. See IslandPage.tsx for why.
const IslandPage = lazy(() => import('./pages/IslandPage'));
// The island drawn as a city, on one canvas: its own chunk, fetched only by a visitor to /city.
const CityPage = lazy(() => import('./pages/CityPage'));
// Docs for the keyed /api/v1 layer, rendered from api/_lib/apiTiers.js and
// /api/v1?route=status, so it cannot claim what is not configured.
const DeveloperPage = lazy(() => import('./pages/DeveloperPage'));
// The trade pages load inside TradeHostPage: @solana/* must never reach the main
// bundle (scripts/check-dist-graph.mjs pins it).
const CurveTokenPage = lazy(() => import('./pages/CurveTokenPage'));
// One launch on our own Solana curve. A bare route like /eth-curve/:token: a launch's
// page is a shareable record and does not arrive inside the Launch tabs.
const CurveLaunchDetailPage = lazy(() => import('./pages/CurveLaunchDetailPage'));
// Never gated: a launched token's disclosures stay reachable if the wizard is re-gated.
const LaunchTokenPage = lazy(() => import('./pages/LaunchTokenPage'));
// Wallet-free first-run flow; its steps come from the same gates the pages read.
const OnboardingFlow = lazy(() => import('./components/onboarding/OnboardingFlow'));
// The X wallet's way out (lib/xWalletExport.ts). Behind the literal so a build without an
// App ID carries no Privy code at all (scripts/check-dist-graph.mjs H).
const XWalletPage = import.meta.env.VITE_PRIVY_APP_ID ? lazy(() => import('./pages/XWalletPage')) : null;

// Error boundary catches render errors in lazy-loaded pages and prevents white-screen crashes
class RouteErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { hasError: boolean; error?: unknown }> {
  constructor(props: { children: ReactNode; resetKey?: string }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(error: unknown) { return { hasError: true, error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Route render error:', error, info.componentStack);
  }
  // A location change (resetKey) clears the error; not key={pathname}, which would
  // remount AnimatedRoutes and break its page transitions.
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }
  render() {
    if (this.state.hasError) {
      const generic = (
        <div className="min-h-[60vh] flex items-center justify-center px-6">
          <div className="text-center max-w-sm">
            <h1 className="heading-luxury text-3xl text-white mb-3">Something went wrong</h1>
            <p className="text-white/70 text-[13px] mb-6">
              An unexpected error occurred while rendering this page.
            </p>
            <button
              onClick={() => { this.setState({ hasError: false }); window.location.reload(); }}
              className="btn-primary inline-block px-7 py-2.5 text-[14px]"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
      // As in ui/ErrorBoundary: a lazy load that failed may be a deploy, not a fault.
      return lazyLoadFailed(this.state.error) ? <StaleBuildFallback>{generic}</StaleBuildFallback> : generic;
    }
    return this.props.children;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: retryUnlessReceiptTimedOut,
      staleTime: 30_000,
      gcTime: 300_000,
    },
  },
});

// While a wagmi write, signature or receipt wait is open on this client, the page never
// reloads itself (lib/staleBuild.ts).
holdReloadWhileWalletWorks(queryClient);

function NotFoundPage() {
  // No canonical (a soft-404 served 200) and noindex. A colon, not an em dash: AppLayout
  // reads document.title aloud through an aria-live region on every navigation.
  usePageTitle('404: Page Not Found', undefined, { noCanonical: true, noIndex: true });
  return (
    <div className="min-h-[60vh] flex items-center justify-center px-6">
      <div className="text-center max-w-sm">
        <h1 className="heading-luxury text-5xl text-white mb-3">404</h1>
        <h2 className="heading-luxury text-xl text-white mb-2">Page Not Found</h2>
        <p className="text-white/70 text-[13px] mb-6">
          The page you are looking for does not exist or has been moved.
        </p>
        <Link
          to="/"
          className="btn-primary inline-block px-7 py-2.5 text-[14px]"
        >
          Back to Home
        </Link>
        {/* F62: quick links so a mistyped URL still routes users somewhere useful. */}
        <div className="mt-6">
          <p className="text-white/40 text-[11px] uppercase tracking-wider mb-2">Or jump to</p>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            {[
              { to: '/earn', label: 'Earn' },
              { to: '/swap', label: 'Trade' },
              { to: '/dashboard', label: 'Dashboard' },
            ].map((l) => (
              <Link
                key={l.to}
                to={l.to}
                className="btn-secondary px-4 py-2 text-[13px]"
              >
                {l.label}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// Scroll to top on a PUSH/REPLACE to another page; on POP (Back/Forward) the browser restores
// the position, and a move that changes only the query stays where it is (useNewPageKey).
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  const navType = useNavigationType();
  useOpensAtTheTop(useNewPageKey());
  useEffect(() => {
    if (navType === 'POP') return;
    // A #section link is useSectionLink's to place, below: it waits for the section,
    // which a page whose code is still arriving has not drawn yet.
    if (hash) {
      return;
    }
  }, [pathname, hash, navType]);
  useSectionLink();
  return null;
}

/**
 * `/read/<address>`, the shared read link. Unfurl bots are answered at the edge by
 * middleware.js; a human lands here and is redirected to `?heat=`, the one hydration
 * path. The instrument validates the address, so a bad one shows its invalid state.
 */
function ReadRedirect() {
  const { address = '' } = useParams();
  const a = address.trim();
  return <Navigate to={a ? `/?heat=${encodeURIComponent(a)}` : '/'} replace />;
}

/** The studio's :bungalowId must be a registry id; anything else lands home. */
function BungalowStudioDoor() {
  const { bungalowId = '' } = useParams();
  if (!BUNGALOWS.some((b) => b.id === bungalowId)) return <Navigate to="/" replace />;
  return (
    <Suspense fallback={<PageSkeleton />}>
      {BungalowArtStudioPage ? <BungalowArtStudioPage bungalowId={bungalowId} /> : null}
    </Suspense>
  );
}

/**
 * `/earn/<id>`: one pool, inside its own room. The id is a live registry id
 * ('toweli' included); anything else goes back to the list. The pool's room is
 * entered the way its front door enters it (BungalowDoor), so the art, the nav
 * and the pool all agree — and a link opened in a wallet's own browser, which
 * shares none of this browser's storage, still lands on the same pool.
 */
function EarnPoolRoute() {
  const { poolId = '' } = useParams();
  if (!isEarnPoolId(poolId)) return <Navigate to={EARN_PATH} replace />;
  // A venue pool (Call to Arms) is no island room: its page opens in the venue's own skin, as `/` does,
  // so no resident's art or name stands behind a coin that is not theirs.
  return (
    <BungalowDoor key={poolId} id={isVenuePoolId(poolId) ? VENUE_ID : poolId} page={earnRoomCode}>
      <PageSuspense fallback={<FarmSkeleton />}><EarnPage /></PageSuspense>
    </BungalowDoor>
  );
}

/** `/farm`, Earn's address until 2026-09-30: an old link keeps its meaning (legacyFarmTarget). */
function LegacyFarmRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={legacyFarmTarget(search, hash, getActiveBungalow())} replace />;
}

/**
 * `/solana-lp`, the Solana LP tab until 2026-10-24: it mounted the same LP section as /pools,
 * so an old link opens /pools with its `?mint=&task=&pool=` kept (SolanaLpSection reads them).
 */
function SolanaLpRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={`/pools${search}${hash}`} replace />;
}

/**
 * `/swap`, with an old `?tab=liquidity` link sent to /liquidity before the swap page
 * loads: TradePage would read the unknown tab as 'swap', and redirecting from inside
 * it cost four serial chunk loads. The URL is known on the first render.
 */
function SwapRoute() {
  const [searchParams] = useSearchParams();
  if (searchParams.get('tab') === 'liquidity') return <Navigate to="/liquidity" replace />;
  return <PageSuspense fallback={<SwapSkeleton />}><TradeHostPage /></PageSuspense>;
}

function AnimatedRoutes() {
  return (
    <>
    <ScrollToTop />
    <Routes>
      {/* Nakamigos marketplace — renders outside AppLayout (has its own header/footer/background) */}
      <Route path="nakamigos/*" element={<NakamigosApp />} />
      {/* Art studio: dev tool, standalone. In prod ArtStudioPage is null, so the
          route redirects home. */}
      <Route
        path="art-studio"
        element={
          import.meta.env.DEV && ArtStudioPage
            ? <Suspense fallback={<PageSkeleton />}><ArtStudioPage /></Suspense>
            : <Navigate to="/" replace />
        }
      />
      {/* Studios are unlisted in prod, and none of these paths is an island slug,
          so door routing is untouched. */}
      <Route
        path="bayla-studio"
        element={<Suspense fallback={<PageSkeleton />}><BungalowArtStudioPage bungalowId="bayla" /></Suspense>}
      />
      <Route
        path="bungalow-studio/:bungalowId"
        element={<BungalowStudioDoor />}
      />
      <Route
        path="door-studio"
        element={<Suspense fallback={<PageSkeleton />}><DoorArtStudioPage /></Suspense>}
      />
      {/* Outside AppLayout: its top bar would restore the X sign-in with Privy's other SDK. */}
      {XWalletPage && (
        <Route path="x-wallet" element={<Suspense fallback={<PageSkeleton />}><XWalletPage /></Suspense>} />
      )}
      <Route element={<AppLayout />}>
        {/* `/` is the venue's own door: arriving clears a stored skin the way
            walking into /bayla sets one. The stored skin still dresses /swap
            and the rest; /earn/<id> enters its own pool's room. */}
        <Route
          index
          element={
            <BungalowDoor id={VENUE_ID} page={homePageCode}>
              {/* The venue's first frame, never "Loading...", while the home page's
                  chunk arrives (FirstFrame.tsx). */}
              <PageSuspense fallback={<FirstFrame />}><HomePage /></PageSuspense>
            </BungalowDoor>
          }
        />
        {/* One door per island slug, plus 'towelie' for toweli: home under that
            bungalow's skin (BungalowDoor). While the home page's chunk arrives, a
            door with a hero of its own keeps its heading on screen (DoorFrame). */}
        {[...BUNGALOWS.map((b) => ({ path: b.id, id: b.id })), { path: 'towelie', id: 'toweli' }].map(({ path, id }) => (
          <Route
            key={path}
            path={path}
            element={
              <BungalowDoor id={id} page={homePageCode}>
                <PageSuspense fallback={<DoorFrame id={id} />}><HomePage /></PageSuspense>
              </BungalowDoor>
            }
          />
        ))}
        {/* Earn is a tabbed host: /earn, the list of every pool, is its landing
            tab, and /earn/<id> is one pool under the same tab. */}
        <Route path="earn" element={<PageSuspense fallback={<FarmSkeleton />}><EarnPage /></PageSuspense>} />
        <Route path="earn/:poolId" element={<EarnPoolRoute />} />
        <Route path="farm" element={<LegacyFarmRedirect />} />
        {/* Swap is a tabbed host: Ethereum / Solana. */}
        <Route path="swap" element={<SwapRoute />} />
        <Route path="solana" element={<DeepLinkSheet><PageSuspense fallback={<SwapSkeleton />}><TradeHostPage /></PageSuspense></DeepLinkSheet>} />
        {/* No route until the Cardano swap is opened (lib/cardano/flags.ts). */}
        {cardanoSwapVisible() && <Route path="cardano" element={<PageSuspense fallback={<SwapSkeleton />}><TradeHostPage /></PageSuspense>} />}
        {/* No route until every HyperEVM address is deployed (lib/chains/hyperEvm.ts). */}
        {hyperEvmLive() && <Route path="hyperevm" element={<PageSuspense fallback={<SwapSkeleton />}><TradeHostPage /></PageSuspense>} />}
        {/* Pools is its own section: /liquidity, /pools, /range-pools and /zap. */}
        <Route path="liquidity" element={<PageSuspense fallback={<SwapSkeleton />}><PoolsHostPage /></PageSuspense>} />
        <Route path="solana-lp" element={<SolanaLpRedirect />} />
        {/* The Range tab: no route at all until range pools open (clmm/programId.ts). */}
        {rangePoolsVisible() && <Route path="range-pools" element={<PageSuspense fallback={<SwapSkeleton />}><PoolsHostPage /></PageSuspense>} />}
        {/* Opened on /pools itself, its heading is on screen from the HTML and stays (PoolsFrame.tsx). */}
        <Route path="pools" element={<DeepLinkSheet><PageSuspense fallback={<PoolsFallback />}><PoolsHostPage /></PageSuspense></DeepLinkSheet>} />
        {/* The venue's own Cardano pools: no route until CARDANO_OWN_POOLS_OPEN (lib/cardano/flags.ts). */}
        {cardanoOwnPoolsVisible() && <Route path="cardano-pools" element={<PageSuspense fallback={<SwapSkeleton />}><PoolsHostPage /></PageSuspense>} />}
        {hyperEvmLive() && <Route path="hyperevm-pools" element={<PageSuspense fallback={<SwapSkeleton />}><PoolsHostPage /></PageSuspense>} />}
        {/* No /solana-launch and no redirect for it: it 404s, because the rail it
            would point at cannot launch either. */}
        <Route path="curve-launch" element={<PageSuspense fallback={<PageSkeleton />}><LaunchHubPage /></PageSuspense>} />
        <Route path="curve-launch/:mint" element={<PageSuspense fallback={<PageSkeleton />}><CurveLaunchDetailPage /></PageSuspense>} />
        <Route path="eth-curve" element={<PageSuspense fallback={<PageSkeleton />}><LaunchHubPage /></PageSuspense>} />
        <Route path="eth-curve/:token" element={<PageSuspense fallback={<PageSkeleton />}><CurveTokenPage /></PageSuspense>} />
        <Route path="launch" element={<PageSuspense fallback={<PageSkeleton />}><LaunchDoorPage /></PageSuspense>} />
        <Route path="launch/:token" element={<PageSuspense fallback={<PageSkeleton />}><LaunchTokenPage /></PageSuspense>} />
        <Route path="launch-simulator" element={<PageSuspense fallback={<PageSkeleton />}><LaunchHubPage /></PageSuspense>} />
        <Route path="start" element={<PageSuspense fallback={<PageSkeleton />}><OnboardingFlow /></PageSuspense>} />
        <Route path="zap" element={<PageSuspense fallback={<SwapSkeleton />}><PoolsHostPage /></PageSuspense>} />
        <Route path="yield" element={<PageSuspense fallback={<PageSkeleton />}><EarnPage /></PageSuspense>} />
        {/* The nav labels this "Trade" — make the natural /trade URL resolve instead of 404. */}
        <Route path="copy-trading" element={<PageSuspense fallback={<PageSkeleton />}><EarnPage /></PageSuspense>} />
        {/* The trading competitions were deleted 2026-10-15 (island item 4); old links land on Earn. */}
        <Route path="competitions" element={<Navigate to="/earn" replace />} />
        <Route path="trade" element={<Navigate to="/swap" replace />} />
        <Route path="dashboard" element={<PageSuspense fallback={<DashboardSkeleton />}><DashboardPage /></PageSuspense>} />
        {/* The Island lobby is cards, not tabs (IslandPage.tsx). */}
        <Route path="island" element={<PageSuspense fallback={<PageSkeleton />}><IslandPage /></PageSuspense>} />
        <Route path="city" element={<PageSuspense fallback={<PageSkeleton />}><CityPage /></PageSuspense>} />
        <Route path="gallery" element={<PageSuspense fallback={<PageSkeleton />}><GalleryPage /></PageSuspense>} />
        <Route path="tokenomics" element={<PageSuspense fallback={<PageSkeleton />}><StatsPage /></PageSuspense>} />
        <Route path="history" element={<PageSuspense fallback={<PageSkeleton />}><ActivityPage /></PageSuspense>} />
        <Route path="lore" element={<PageSuspense fallback={<PageSkeleton />}><LearnPage /></PageSuspense>} />
        {/* /learn is a legacy alias for the first tab LearnPage owns. */}
        <Route path="learn" element={<Navigate to="/lore" replace />} />
        {/* The points program was deleted 2026-10-15 (island item 4); old links land on History. */}
        <Route path="leaderboard" element={<Navigate to="/history" replace />} />
        <Route path="community" element={<PageSuspense fallback={<PageSkeleton />}><CommunityPage /></PageSuspense>} />
        <Route path="grants" element={<Navigate to="/community" replace />} />
        <Route path="bounties" element={<Navigate to="/community" replace />} />
        <Route path="restake" element={<Navigate to="/earn/toweli" replace />} />
        <Route path="premium" element={<PageSuspense fallback={<PageSkeleton />}><ActivityPage /></PageSuspense>} />
        <Route path="bribes" element={<Navigate to="/community" replace />} />
        <Route path="admin" element={<PageSuspense fallback={<PageSkeleton />}><AdminPage /></PageSuspense>} />
        {/* An Earn tab, so the section's strip stays above it. */}
        <Route path="nft-finance" element={<PageSuspense fallback={<PageSkeleton />}><EarnPage /></PageSuspense>} />
        <Route path="lending" element={<Navigate to="/nft-finance" replace />} />
        <Route path="launchpad" element={<Navigate to="/nft-finance" replace />} />
        <Route path="nft-amm" element={<Navigate to="/nft-finance" replace />} />
        <Route path="governance" element={<Navigate to="/community" replace />} />
        <Route path="security" element={<PageSuspense fallback={<PageSkeleton />}><LearnPage /></PageSuspense>} />
        <Route path="terms" element={<PageSuspense fallback={<PageSkeleton />}><InfoPage /></PageSuspense>} />
        <Route path="privacy" element={<PageSuspense fallback={<PageSkeleton />}><InfoPage /></PageSuspense>} />
        <Route path="risks" element={<PageSuspense fallback={<PageSkeleton />}><InfoPage /></PageSuspense>} />
        <Route path="faq" element={<PageSuspense fallback={<PageSkeleton />}><LearnPage /></PageSuspense>} />
        <Route path="changelog" element={<PageSuspense fallback={<PageSkeleton />}><ActivityPage /></PageSuspense>} />
        <Route path="contracts" element={<PageSuspense fallback={<PageSkeleton />}><InfoPage /></PageSuspense>} />
        <Route path="treasury" element={<PageSuspense fallback={<PageSkeleton />}><StatsPage /></PageSuspense>} />
        <Route path="exposure" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        {/* The shared read link. Bots are answered at the edge by middleware.js;
            these two routes are the human path. See ReadRedirect. */}
        <Route path="read/:address" element={<ReadRedirect />} />
        <Route path="read" element={<Navigate to="/" replace />} />
        <Route path="scan" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        <Route path="deployer" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        <Route path="trust" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        <Route path="terminal" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        <Route path="chart" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        <Route path="alerts" element={<PageSuspense fallback={<PageSkeleton />}><TrustPage /></PageSuspense>} />
        {/* Referrals left Earn on 2026-10-14 (owner). A referral link is `/?ref=` and is read
            site-wide; the claim and share box stays on the TOWELI room's dashboard. */}
        <Route path="referrals" element={<Navigate to="/earn" replace />} />
        <Route path="checkout" element={<PageSuspense fallback={<PageSkeleton />}><EarnPage /></PageSuspense>} />
        <Route path="tax" element={<PageSuspense fallback={<PageSkeleton />}><StatsPage /></PageSuspense>} />
        <Route path="developers" element={<PageSuspense fallback={<PageSkeleton />}><DeveloperPage /></PageSuspense>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
    </>
  );
}

const rainbowDark = darkTheme({
  accentColor: '#2D8B4E',
  accentColorForeground: 'white',
  borderRadius: 'large',
  overlayBlur: 'small',
});

const rainbowLight = lightTheme({
  accentColor: '#2D8B4E',
  accentColorForeground: 'white',
  borderRadius: 'large',
  overlayBlur: 'small',
});

function AppInner() {
  const { isDark } = useTheme();
  const { pathname } = useLocation();

  return (
    <RainbowKitProvider theme={isDark ? rainbowDark : rainbowLight}>
      <RouteErrorBoundary resetKey={pathname}>
        <Suspense fallback={<PageSkeleton />}>
          <AnimatedRoutes />
        </Suspense>
      </RouteErrorBoundary>
      {/* The install offer and the worker's registration, here rather than in
          AppLayout because /nakamigos is routed outside it. Renders nothing unless
          the browser offers an install; never claims the app works offline. */}
      <PwaRuntime />
    </RainbowKitProvider>
  );
}

function App() {
  useEffect(() => {
    // F23: safeGetItem guards the SecurityError thrown by raw localStorage
    // access when the browser blocks site data.
    if (!safeGetItem('tegridy_first_visit')) {
      safeSetItem('tegridy_first_visit', Date.now().toString());
    }
  }, []);

  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          {/* LazyMotion ships only DOM-animation features; strict throws on a bare
              motion.X. reducedMotion="user" honours the OS setting app-wide. */}
          <LazyMotion features={domAnimation} strict>
            <MotionConfig reducedMotion="user">
              <AppInner />
            </MotionConfig>
          </LazyMotion>
        </ThemeProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

export default App;
