import { Outlet, useLocation } from 'react-router-dom';
import { ToweliRoomStrip } from './ToweliRoomStrip';
import { isToweliRoomPage } from '../../lib/routeVoice';
import { useAccount, useSwitchChain } from 'wagmi';
import { trackWalletConnect } from '../../lib/analytics';
import { mainnet } from 'wagmi/chains';
import { TopNav } from './TopNav';
import { BottomNav } from './BottomNav';
import { ActionSheet } from '../sheet/ActionSheet';
import { ReceiptCard } from '../ReceiptCard';
import { GlowCard } from '../GlowCard';
import { Background } from './Background';
import { Footer } from './Footer';
import { Toaster } from 'sonner';
import { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { useTheme } from '../../contexts/ThemeContext';

import { isChainServed, servedEvmChainNames, unconfiguredChainLabel } from '../../lib/chains';
import { PriceProvider } from '../../contexts/PriceContext';
import { ConfettiProvider } from '../Confetti';
import { TransactionReceiptProvider } from '../TransactionReceipt';
// AUDIT Batch 15: ParticleBackground + GlitchTransition + LiveActivity are
// decorative — they don't need to block first paint. Lazy-load so the main
// App chunk ships without the framer-motion-heavy animation code, which
// previously added significant bytes to the critical path.
const ParticleBackground = lazy(() =>
  import('../ParticleBackground').then(m => ({ default: m.ParticleBackground })),
);
import { RouteGlitch } from './RouteGlitch';
import { LiveActivity } from '../LiveActivity';
// PERF-15 (2026-09-03): the floating assistant (20,823 B) and its answer corpus
// (lib/towelieKnowledge, 28,495 B) rode the always-loaded layout chunk — ~49 KB
// of source on the critical path for a component that is conditionally rendered,
// purely supplementary, and never part of first paint. It is also the ONLY
// importer of that corpus, so lazying it moves both.
const TowelieAssistant = lazy(() =>
  import('../TowelieAssistant').then((m) => ({ default: m.TowelieAssistant })),
);
import { TowelieProvider } from '../../hooks/useTowelie';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { PageTransition } from '../motion';
import { PageSkeleton } from '../PageSkeleton';
import { useMarksPagesMounted } from '../../lib/pageMounted';
import { OnboardingModal } from '../ui/OnboardingModal';
import { BungalowPicker } from '../BungalowPicker';
import { BungalowOnboarding } from '../bungalow/BungalowOnboarding';
import { BUNGALOWS, getBungalowIdentity, OPEN_BUNGALOWS_EVENT, OPEN_BUNGALOW_ABOUT_EVENT } from '../../lib/bungalows';
import { readsVaultEarly } from '../../lib/solana/vaultQueueEarly';
import { WalletConnectWatchdog } from '../ui/WalletConnectWatchdog';
import { isToweliVoice, OPEN_VENUE_WELCOME_EVENT } from '../../lib/arrival';
import { useActiveBungalowId } from '../../hooks/useActiveBungalowId';
import { useReferralAttribution } from '../../hooks/useReferralAttribution';

export function AppLayout() {
  const location = useLocation();
  // Any page drawn here, with PageSuspense or not (the 404 has none), means a later page holds it (PageSuspense.tsx).
  useMarksPagesMounted();
  // Everything below that reads the skin re-renders when a door switches it.
  useActiveBungalowId();
  // A `?ref=0x…` or `?r=<code>` link is captured on whatever route the app is entered
  // on, once per load. Its only mount was the /referrals page until that left Earn
  // (2026-10-14), so a short link or a `/swap?ref=` link was credited only to a
  // visitor who later opened that page.
  useReferralAttribution();

  // True when the current path IS a settled (not-live) resident's door — the
  // landing page speaks for that token, so every other voice stays outside.
  const onSettledDoorstep = BUNGALOWS.some(
    (b) => !b.live && location.pathname === `/${b.id}`,
  );
  const { chainId: walletChainId, isConnected, connector } = useAccount();
  const { switchChain } = useSwitchChain();
  const { isDark } = useTheme();
  // MULTICHAIN (2026-08-20): the GLOBAL banner fires only for chains the venue
  // does not serve at all. A wallet on Base or Robinhood Chain is a served user,
  // not a wrong one; surfaces whose contracts live on one chain carry their own
  // per-surface guards (WrongChainGuard requiredChainId / chainId-pinned writes)
  // and keep saying "switch to Ethereum Mainnet" where that is the real
  // requirement.
  //
  // The RAW `chainId` field, deliberately: wagmi's `chain` object is resolved by
  // config.chains.find(...), so it is UNDEFINED for exactly the unserved chains
  // this banner exists to catch — a `chain && !isChainConfigured(chain.id)`
  // guard is structurally unreachable dead code. HyperEVM counts once its venue is live.
  const wrongNetwork = isConnected && walletChainId != null && !isChainServed(walletChainId);

  // The banner's height, as `--app-alert-h` on <html>, so anything else pinned under the top bar
  // (the dashboard's frame, IslandDashboard.tsx) pins under the banner instead of beneath it. Its
  // copy wraps to three lines on a phone, so it is measured, not assumed.
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = alertRef.current;
    const root = document.documentElement;
    if (!el) return;
    const measure = () => root.style.setProperty('--app-alert-h', `${el.offsetHeight}px`);
    measure();
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    resized?.observe(el);
    return () => {
      resized?.disconnect();
      root.style.removeProperty('--app-alert-h');
    };
  }, [wrongNetwork]);

  useEffect(() => {
    if (isConnected && connector?.name) trackWalletConnect(connector.name);
  }, [isConnected, connector?.name]);

  // The team's vault is read as a room, the pools or the sheet loads, before the Add sheet's line
  // asks for it (readsVaultEarly). The reader is its own chunk.
  const readsVault = readsVaultEarly(location.pathname, location.search);
  useEffect(() => {
    if (readsVault) void import('../../lib/solana/vaultQueue').then((m) => m.startVaultQueueRead()).catch(() => { /* the line's own read tries again */ });
  }, [readsVault]);

  // ANSWER TEN, RULING 1: THE VENUE OPENS STRAIGHT TO THE PAGE. The layout used to
  // wrap everything in the arrival curtain, and three things rode on it: a
  // `splashDone` flag that held the welcomes back until the curtain lifted, an
  // arrival record (`tf_loaded`) that decided whether the curtain played, and a
  // picker leg that auto-opened on a first TOWELI visit once the curtain was
  // gone. With no curtain there is nothing to wait for and nothing to record, so
  // all three are gone rather than left dangling: the welcomes render from the
  // first commit, and the picker opens only when someone asks for it. The film
  // itself kept its home on /island, behind its own tap.
  //
  // The bungalow picker. Footer's "Bungalows" button (and anything else) opens it.
  const [pickerRequested, setPickerRequested] = useState(false);
  useEffect(() => {
    const openPicker = () => setPickerRequested(true);
    window.addEventListener(OPEN_BUNGALOWS_EVENT, openPicker);
    return () => window.removeEventListener(OPEN_BUNGALOWS_EVENT, openPicker);
  }, []);
  // ARRIVAL FLOW 2026-08-31: the venue welcome opens by invitation only.
  const [welcomeRequested, setWelcomeRequested] = useState(false);
  useEffect(() => {
    const openWelcome = () => setWelcomeRequested(true);
    window.addEventListener(OPEN_VENUE_WELCOME_EVENT, openWelcome);
    return () => window.removeEventListener(OPEN_VENUE_WELCOME_EVENT, openWelcome);
  }, []);

  // WAVE SEVEN, element E: the room's welcome, on request only. Same shape as
  // the venue's above, because it is the same rule — a modal exists behind a tap.
  const [aboutRequested, setAboutRequested] = useState(false);
  useEffect(() => {
    const openAbout = () => setAboutRequested(true);
    window.addEventListener(OPEN_BUNGALOW_ABOUT_EVENT, openAbout);
    return () => window.removeEventListener(OPEN_BUNGALOW_ABOUT_EVENT, openAbout);
  }, []);
  // BY TAP ONLY, EVERYWHERE (element E, and answer ten ruling 1(c)). The auto-open
  // leg used the curtain as its only delay; with no curtain it would have opened
  // over a cold TOWELI page at mount.
  const pickerOpen = pickerRequested;
  const closePicker = () => setPickerRequested(false);
  // Token-first bungalow (Bayla): mute the Towelie personality surfaces —
  // the assistant bubble and the TOWELI-scripted onboarding are the wrong
  // voice there. Both return untouched in the Toweli default.
  const bungalowIdentity = getBungalowIdentity();

  // F44: announce route changes to screen readers. SPA navigations are otherwise
  // silent — title changes aren't reliably announced on route change. We read
  // document.title (set by usePageTitle) one tick after navigation so the new
  // page's title is in place, then push it into a polite live region.
  const [routeAnnouncement, setRouteAnnouncement] = useState('');
  useEffect(() => {
    const id = window.setTimeout(() => setRouteAnnouncement(document.title), 120);
    return () => window.clearTimeout(id);
  }, [location.pathname]);

  return (
    <PriceProvider>
    <ConfettiProvider>
    <TransactionReceiptProvider>
    <TowelieProvider>
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {/* F44: visually-hidden polite live region announcing the current page. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">{routeAnnouncement}</div>
      <Background />
      <Suspense fallback={null}>
        <ParticleBackground />
      </Suspense>
      <TopNav />
      <RouteGlitch />

      {/* pb-20 for bottom nav height + safe-area-inset-bottom for notched devices.
          F13, RE-POINTED 2026-09-03: drop the reserved band at `min-[800px]:` to
          match BottomNav's own breakpoint. It used to be `sm:` (640px), tracking a
          BottomNav that hid at 640px — the boundary that opened the 640-790px dead
          band (see TopNav.tsx). This padding must move with BottomNav or it
          re-introduces the dead space F13 removed; index.css's
          `safe-area-content-bottom` block is the third site and ends at 799px.
          F8: the content top-offset matches the header's safe-area-aware height
          (calc(3.5rem + env(safe-area-inset-top))) so nothing tucks under the
          fixed header on a notched standalone launch. */}
      <div
        className="min-h-screen relative z-10 pb-20 min-[800px]:pb-0 safe-area-content-bottom"
        style={{ paddingTop: 'var(--app-header-h, calc(3.5rem + env(safe-area-inset-top, 0px)))' }}
      >
        {/* #82 audit + R039: wrong-network banner.
            A11Y-R08: this was `position: fixed` directly under the header while
            the content wrapper's paddingTop stayed at the header height alone —
            so the banner sat ON TOP of the first ~40px of whatever page the user
            had navigated to (three wrapped lines at 390px), covering the h1 and
            the top of the hero. As the first child INSIDE the wrapper it
            reserves its own height in flow, with no magic number to keep in sync
            with the copy, and `sticky` at the same header offset keeps what made
            it fixed in the first place: it stays visible as the page scrolls. */}
        {wrongNetwork && (
          <div
            ref={alertRef}
            className="sticky z-50 bg-red-600/95 backdrop-blur-sm text-white text-center py-2 px-4 text-[12px] md:text-[13px] font-medium shadow-lg"
            style={{
              top: 'var(--app-header-h, calc(56px + env(safe-area-inset-top, 0px)))',
              paddingLeft: 'max(1rem, env(safe-area-inset-left))',
              paddingRight: 'max(1rem, env(safe-area-inset-right))',
            }}
          >
            You are connected to <strong>{unconfiguredChainLabel(walletChainId)}</strong>,
            which this app doesn&apos;t serve. Supported: {servedEvmChainNames().join(', ')}.
            {switchChain && (
              <button
                onClick={() => switchChain({ chainId: mainnet.id })}
                className="ml-3 underline underline-offset-2 hover:text-white transition-colors"
              >
                Switch now
              </button>
            )}
          </div>
        )}
        {/* F29: tabIndex={-1} so the skip-link target reliably receives focus —
            without it some browsers scroll but leave focus in the nav, sending
            the next Tab back to the header instead of into the content. */}
        <main id="main-content" tabIndex={-1}>
          {/* WAVE SEVEN, row Q: TOWELI's protocol pages carry the room's band,
              in flow and first in main (ToweliRoomStrip says why). */}
          {isToweliRoomPage(location.pathname) && <ToweliRoomStrip />}
          {/* Mounted once, outside the page's keyed wrapper: a page still arriving on a navigation suspends here,
              and React keeps the old page on screen meanwhile (PageSuspense.tsx). */}
          <Suspense fallback={<PageSkeleton />}>
            <PageTransition pathname={location.pathname}>
              <ErrorBoundary resetKeys={[location.pathname]}>
                <Outlet />
              </ErrorBoundary>
            </PageTransition>
          </Suspense>
        </main>
        <Footer />
      </div>

      <BottomNav />
      {/* The sheet (island answer twenty-five, build 3): Add or Buy over whatever page is under it. */}
      <ActionSheet />
      {/* The receipt card (island answer twenty-five, build 6): every Solana swap and add ends on it. */}
      <ReceiptCard />
      {/* THE GLOW (the island, the owner's word 11-20): the first read of the connected wallet past a line, on the receipt card's shell. */}
      <GlowCard />
      {/* LiveActivity's ticker is TOWELI-denominated (price pill, protocol
          feed) — muted alongside the assistant in a token-first bungalow,
          where the muse's quiet line takes the corner instead. */}
      {!bungalowIdentity && !onSettledDoorstep && isToweliVoice() && <LiveActivity />}
      {/* NO VOICE ON ANOTHER RESIDENT'S DOORSTEP: a settled door renders that
          token's landing inside this layout while the visitor's own skin
          stays active — without this gate, Bayla's welcome modal and muse
          line (or Towelie's assistant) greeted people arriving at /pepe.
          Caught live on the 2026-08-30 island sweep; pinned by the doors
          e2e ("no other resident's voice on a settled doorstep"). */}
      {/* ARRIVAL IDENTITY 2026-08-27: Towelie floats only inside his own
          bungalow. Identity bungalows keep the muse; the venue default
          keeps the arrival clean. */}
      {/* WAVE SEVEN, element E: the MuseBubble mount is GONE from every room.
          It floated bottom-right over the page on arrival, unasked, which is
          the whole class this element removes. Nothing is lost: the muse LINE
          already renders in the room's own hero pill (BungalowHero:89-97),
          which is where a visitor reads it without a thing appearing over
          their content. Towelie keeps his assistant in his own farm. */}
      {!onSettledDoorstep && !bungalowIdentity && isToweliVoice() && (
        <Suspense fallback={null}>
          <TowelieAssistant />
        </Suspense>
      )}
      <BungalowPicker open={pickerOpen} onClose={closePicker} />
      {/* Held back while the bungalow picker is up, so the two are never
          stacked. In a token-first bungalow the TOWELI-scripted tour is
          replaced by the bungalow's own three-step welcome.
          ARRIVAL FLOW 2026-08-31: the venue arrival auto-opens nothing — the
          intro hands straight to the hero and the hall of doors. The venue's
          five-step welcome renders in INVITED mode (opens only from the
          hero's tour pill via OPEN_VENUE_WELCOME_EVENT). */}
      {/* WAVE SEVEN, element E: a room's welcome is INVITED now, like the
          venue's. It opened itself on the first visit to every bungalow; it
          waits for the room's "About this bungalow" link instead. The copy is
          kept, not cut — the lore card and this modal both still say it. */}
      {/* ANSWER TEN, RULING 1: no welcome opens unasked, on any route, the TOWELI
          room included. The TOWELI-voice welcome was the last one that opened
          itself (it waited only for the curtain); it is invited now like the
          venue's, from the "Take the tour" link on the TOWELI home, and still
          carries TOWELI's own script. */}
      {!pickerOpen && !onSettledDoorstep && (
        bungalowIdentity
          ? (
            <BungalowOnboarding
              bungalow={bungalowIdentity}
              invitedOpen={aboutRequested}
              onInvitedClose={() => setAboutRequested(false)}
            />
          )
          : <OnboardingModal invited invitedOpen={welcomeRequested} onInvitedClose={() => setWelcomeRequested(false)} />
      )}
      {/* R046 / H-1: the consent ask is a footer row now (ConsentRow, wave
          seven row S). Telemetry stays blocked until it is answered. */}
      {/* WALLET-02: advisory notice when a wallet connection stalls. Not a
          <Toaster> toast on purpose — RainbowKit pins its modal at
          z-index 2147483646, so anything lower renders behind the very
          spinner it is trying to explain. */}
      <WalletConnectWatchdog />

      {/* F28: at every width a toast rests under the header (as TopNav measures it) and
          under the wrong-network banner (--app-alert-h, above), so neither's switch is covered.
          sonner reads `offset` above 600px and `mobileOffset` at 600px and under. An object
          leaves the sides it does not name at sonner's 24px, so `right` is named. */}
      <Toaster
        position="top-right"
        theme={isDark ? 'dark' : 'light'}
        offset={{
          top: 'calc(var(--app-header-h, calc(3.5rem + env(safe-area-inset-top, 0px))) + var(--app-alert-h, 0px) + 1rem)',
          right: '4.5rem',
        }}
        mobileOffset={{
          top: 'calc(var(--app-header-h, calc(3.5rem + env(safe-area-inset-top, 0px))) + var(--app-alert-h, 0px) + 0.5rem)',
        }}
        toastOptions={{
          // sonner draws a toast's button 24px tall; on a phone or an iPad (the app's
          // `handheld:`, index.css) it takes the 44px floor.
          classNames: { actionButton: 'handheld:min-h-[44px] handheld:min-w-[44px] handheld:justify-center' },
          style: {
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-text-primary)',
            fontFamily: "'Inter', sans-serif",
          },
        }}
      />
    </TowelieProvider>
    </TransactionReceiptProvider>
    </ConfettiProvider>
    </PriceProvider>
  );
}
