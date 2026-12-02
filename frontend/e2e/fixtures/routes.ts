/**
 * The route table, as the browser sees it.
 *
 * WHY THIS FILE EXISTS. `a11y smoke covers 2 of 43 routes` was a standing
 * finding (docs/EVERYTHING_LEFT_2026_08_15.md) and the reason it stayed true
 * is that nothing in the test tree knew what the 43 were. Every spec picked
 * its own handful of paths by hand, so adding a route added zero obligations.
 * This is the single list; src/test/a11yRouteCoverage.test.ts re-derives the
 * same list from src/App.tsx and fails when the two disagree, which is what
 * makes a new route arrive with coverage attached instead of arriving silently.
 *
 * SEVEN of the pages host what used to be separate pages as TABS, and the tab is
 * selected from the URL path. Three are the originals (ActivityPage / LearnPage /
 * InfoPage — see `tabFromPath` in each); four arrived 2026-09-04 with the "More"
 * menu condensation (LaunchHubPage / EarnPage / StatsPage / TrustPage, all
 * driven by pages/SectionHost.tsx off their nav section). So a per-path sweep
 * does cover the tabs: /security is the LearnPage security tab, /scan is the
 * TrustPage scanner tab.
 *
 * `owner` stays the CONTENT page — the file where a failure is actually fixed —
 * and `tabOf` records the host that wraps it. Collapsing a section changes the
 * second and never the first, which is why nineteen entries here gained a
 * `tabOf` in that change and not one changed its owner. (/tokenomics and
 * /treasury are the exception, and in the other direction: they named their HOST
 * as owner while they were LearnPage/InfoPage tabs, and now name the page a
 * reader would open.)
 */

import type { RouteVoice } from '../../src/lib/routeVoice';
import type { Page } from '@playwright/test';

/** Why a route cannot be asserted the way the others are. Never left implicit. */
export type RouteGate =
  /** Renders its own content with no wallet and no deployed contract. */
  | null
  /** Not a page — asserts a redirect target instead. */
  | 'redirect'
  /** Only exists in a dev build; production redirects to `/`. */
  | 'dev-only'
  /**
   * Renders in production, but is absent from every nav, sitemap and link —
   * reachable by typing the URL and nothing else. NOT a security boundary:
   * "unlisted" is not "protected". It is acceptable only because the surface
   * is read/export-only in a production build — the save middleware is a vite
   * plugin declared `apply: 'serve'`, so no write endpoint is served at all.
   * Unlike `dev-only` there is no redirect to assert, so no `redirectsTo`.
   */
  | 'unlisted'
  /**
   * Routed only once what it needs is on the chain. Until then App.tsx declares no route for
   * it in any build the suite runs, the nav lists nothing, and the path is the not-found page.
   */
  | 'not-yet-routed';

export interface RouteSpec {
  /** Path as written in App.tsx. */
  path: string;
  /** Component that owns the rendered surface — where a failure is fixed. */
  owner: string;
  /** Hub tab this path selects, when the owner is a tabbed host. */
  tabOf?: string;
  gate: RouteGate;
  /**
   * WAVE SEVEN, ruling 2 (row Q): whose voice this route speaks. REQUIRED, so a
   * row cannot land without a verdict. `null` exactly when `gate` is not null:
   * a redirect or an unaudited route renders no page to judge.
   * a11yRouteCoverage.test.ts holds every audited verdict equal to the app's
   * own routeVoice(), and e2e/voice-census.spec.ts walks them.
   */
  voice: RouteVoice | null;
  /** Required when `gate` is not null; also used to record what an audited route does NOT reach. */
  why?: string;
  /** Required when `gate === 'redirect'` or `'dev-only'`: the path the router lands on. */
  redirectsTo?: string;
  /**
   * a11y rule ids this route violates today, from e2e/fixtures/a11yAudit.ts,
   * measured against `main#main-content` so shared chrome is not re-reported
   * forty times. Asserted EXACTLY — a new violation fails the route, and a
   * fixed one fails until it is deleted from here. A list that can only be
   * appended to is a list that stops being read.
   */
  knownViolations: readonly string[];
  /**
   * Same, for a second pass with the wallet mock connected. Present only on
   * routes whose DOM materially changes on connect — auditing the
   * disconnected surface alone would report a wallet gate as if it were the
   * page. `undefined` means the connected pass is not run for this route.
   */
  connectedViolations?: readonly string[];
}

/**
 * Lazy chunks + WebKit + parallel workers.
 *
 * Every page in this app is a `lazy()` import behind Suspense, so "navigated"
 * and "mounted" are separated by a chunk fetch. Playwright's default 5s expect
 * timeout covers that on Chromium at any worker count and on WebKit at
 * --workers=1 (which is what CI uses), and does NOT cover it on WebKit at the
 * local default worker count — measured on e2e/trust-pages.spec.ts: five tests
 * green at --workers=1 in ~2s each, red at 9 workers on the same machine and
 * the same build, `locator('h1') element(s) not found` after 5s. The page was
 * never broken; the budget was. Waiting on the mount explicitly is what makes
 * the result depend on the app instead of on the host's core count.
 */
export const ROUTE_MOUNT_TIMEOUT = 20_000;

/**
 * The Tradermigos landing gets a larger budget: on WebKit with nine workers
 * sharing one preview server it has been measured past 20s. (It was named for
 * the splash that used to play first; the splash was removed on 2026-11-14 and
 * the name is kept because a dozen specs import it.)
 */
export const SPLASH_MOUNT_TIMEOUT = 60_000;

/**
 * Navigate and wait for the lazy route chunk to have actually mounted.
 *
 * The probe is deliberately NOT "a heading appeared". That was the first
 * version and it hung for 20s on /solana — correctly, because the gated Solana
 * surface renders FeatureNotDeployed, which emits no heading at all. A mount
 * probe that a real page can fail turns a content defect into a timeout on an
 * unrelated line.
 *
 * What it waits on instead: the layout's `main` exists, no route fallback is still
 * inside it (each one a page's code is loading behind carries `data-route-loading`:
 * PageSkeleton, the PageSkeletons, FirstFrame, DoorFrame and PoolsFrame), and the
 * route put content there.
 *
 * NOT `aria-busy`, which it read until 2026-11-13. A section reading the chain is busy
 * too, and a read is not the page arriving: /earn/toweli's LP farm stayed busy while the
 * live Ethereum RPC did not answer, and with that RPC held this probe timed out on every
 * run (chromium and ipad-safari), as gauge-voting.spec.ts and page-width.spec.ts did
 * three attempts in a row on CI on 2026-10-22. With every outside host held, /earn/toweli
 * and a connected /dashboard were the only audited routes it could not mount.
 */
export async function gotoRoute(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForFunction(
    () => {
      const main = document.querySelector('main#main-content');
      if (!main) return false;
      if (main.querySelector('[data-route-loading]')) return false;
      return (main.textContent ?? '').trim().length > 30;
    },
    undefined,
    { timeout: ROUTE_MOUNT_TIMEOUT },
  );
}

/**
 * Wait until no section in `main` is still reading (`aria-busy="true"`), after gotoRoute.
 *
 * For a spec whose subject is the page as its reads leave it: an audit, or a sweep of its
 * words. gotoRoute no longer waits for reads, and the connected a11y audit of /earn/toweli
 * then found none of the LP farm's inputs its route entry declares: they arrive with the
 * read. A spec that only measures the page's frame does not need this.
 *
 * It waits on whatever the page reads: on /earn/toweli, the live Ethereum RPC.
 */
export async function waitForReads(page: Page): Promise<void> {
  await page.waitForFunction(
    () => !document.querySelector('main#main-content [aria-busy="true"]'),
    undefined,
    { timeout: ROUTE_MOUNT_TIMEOUT },
  );
}

/**
 * Wait until the DOM stops changing.
 *
 * A fixed `waitForTimeout` was here first, and it flaked exactly the way a
 * fixed timeout does: connected /farm audits the LP farming inputs, those
 * inputs arrive with a contract read, and under a loaded full-matrix run the
 * read landed after the sleep — so the sweep audited a page that had not
 * finished arriving and reported FEWER violations than the route declares.
 * That direction is the dangerous one: a slow page would have looked clean.
 *
 * `quietMs` of no mutations is the signal that the page is done, and it scales
 * with the machine instead of guessing at it. `timeout` caps the wait for
 * surfaces that never fully settle (poll-driven price tickers do exist here) —
 * hitting the cap is not an error, it just means the audit runs against the
 * busiest honest snapshot available.
 */
export async function waitForQuiescence(
  page: Page,
  { quietMs = 900, timeout = 15_000 }: { quietMs?: number; timeout?: number } = {},
): Promise<void> {
  await page.evaluate(
    ([quiet, cap]) =>
      new Promise<void>((resolve) => {
        let timer = 0;
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = window.setTimeout(finish, quiet);
        });
        const finish = () => {
          observer.disconnect();
          clearTimeout(timer);
          clearTimeout(hardStop);
          resolve();
        };
        const hardStop = window.setTimeout(finish, cap);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
        timer = window.setTimeout(finish, quiet);
      }),
    [quietMs, timeout] as [number, number],
  );
}

/**
 * `/nakamigos` as a first visit: the landing's `main` and its heading. There is
 * no splash in front of it any more (removed 2026-11-14), so this only waits for
 * the lazy marketplace chunk to mount.
 */
export async function gotoNakamigos(page: Page): Promise<void> {
  await page.goto('/nakamigos');
  await page.locator('main').first().waitFor({ state: 'attached', timeout: SPLASH_MOUNT_TIMEOUT });
  await page.locator('main').first().getByRole('heading', { level: 1 }).waitFor({ timeout: SPLASH_MOUNT_TIMEOUT });
}

/**
 * THE MEASUREMENT BEHIND THE FOUR GECKOTERMINAL ROWS.
 *
 * ⚠️ STILL VALID, BUT THE URL MOVED (2026-09-10). These four routes no longer
 * read api.geckoterminal.com browser-direct: every GeckoTerminal read now goes
 * to `/api/aggregator?resource=gecko-read` on our own origin, which forwards it
 * with an `s-maxage` (see api/_lib/gecko-read.js). The three branches below are
 * unchanged as a record of what was measured — what changes is the PATTERN a
 * future stub would have to match. `'**api.geckoterminal.com/**'` intercepts
 * nothing now; the equivalent is `GECKO_EDGE_GLOB` below.
 *
 * That note was written and the two specs still holding the old pattern were
 * not changed, so both went on aborting nothing for two days. It cost a red
 * trunk: em-dash-zero read /competitions at 16 instead of 17, because an
 * un-aborted read against `vite preview` gets the SPA fallback's 200 text/html,
 * fails at the JSON parse instead of at the socket, and the coverage notice
 * prints the 'schema' sentence (no dash) where it used to print 'network'
 * ("could not be reached — that is an outage"). Hence the exported constant:
 * one string, so the next move cannot leave a caller behind.
 *
 * /terminal, /chart, /copy-trading and /competitions each read
 * GeckoTerminal keyless, and nothing stubs it. So
 * their audited DOM depends on whether a third party answered — which is
 * exactly the shape that flakes an EQUALITY assertion, if the ready branch and
 * the degraded branch violate different rules. The obvious fix is a route stub;
 * the honest first step is to find out whether one is needed.
 *
 * It is not. Measured 2026-09-02/03 against the production build under
 * `vite preview` (what playwright.config.ts's webServer serves), on all four
 * device projects, in three branches per route:
 *
 *   ready     — every GeckoTerminal path fulfilled from a real capture, so the
 *               table/plot is actually drawn;
 *   degraded  — `page.route('**api.geckoterminal.com/**', r => r.abort())`,
 *               which really intercepts because `use.serviceWorkers: 'block'`
 *               is set (without it public/sw.js answers first and the stub is
 *               a no-op — see the comment on that setting);
 *   rate-limited — every read fulfilled 429, the state the keyless API really
 *               produces around the fifth rapid read from one address.
 *
 * The block was confirmed per run rather than assumed: request/response/
 * requestfailed counters on the page showed 0 succeeded and N failed under the
 * abort, and the pages rendered their unavailable copy.
 *
 * ALL 60 MEASUREMENTS RETURNED THE EMPTY VIOLATED-RULE SET — 48 of them the
 * four routes × three branches × four projects at the sweep's own timing, plus
 * 12 more for /copy-trading with the tape given 45s to settle first, because
 * that is the one route whose feed can still be in flight when the sweep's
 * quiescence wait gives up. (Unstubbed live reads were measured too, and are
 * described per row below; they are not counted here because their DOM depends
 * on the runner's remaining quota.) The DOM difference
 * is enormous — /copy-trading is a 154-row table of ~31.8k chars when the feed
 * answers and a ~5.5k-char list of per-pool "could not be read" notices when it
 * does not; /competitions 77 rows / ~9.3k vs no table / ~3.4k; /chart an SVG
 * plot plus a 117-row candle table vs neither — and the audit finds nothing
 * either way, because both branches are built from the same landmarks: one h1,
 * captioned tables with scoped headers, labelled controls, named buttons.
 *
 * That is why there is no GeckoTerminal fixture in e2e/fixtures/. One was
 * written (geckoTerminalPools.ts) and deleted unused on 2026-09-03: it would
 * have bought determinism these rows do not need, at the cost of auditing a
 * captured DOM instead of the one the app really renders. Re-measure before
 * adding one back — the reason to add it is a route whose two branches DO
 * differ, not the fact that a network read exists.
 */
/**
 * The glob that really intercepts a GeckoTerminal read, for a spec that wants
 * the degraded branch on purpose.
 *
 * It matches the SAME-ORIGIN edge (`/api/aggregator?resource=gecko-read&…`,
 * src/lib/geckoTerminal/edge.ts), which is where every such read goes since
 * 2026-09-10. Import this rather than writing a literal: a stub that matches
 * nothing does not fail, it silently measures whatever the unstubbed page did.
 */
export const GECKO_EDGE_GLOB = '**resource=gecko-read**';

const BOTH_BRANCHES_MEASURED =
  'BOTH BRANCHES MEASURED (2026-09-03, all four device projects): with the feed answering, with it ' +
  'aborted at the browser, and with it 429ing, this route violated NOTHING in every case — see the ' +
  'BOTH_BRANCHES_MEASURED block above for the numbers and for why no stub fixture exists. ';

/**
 * Every path App.tsx routes, in App.tsx order.
 *
 * KEEP IN SYNC WITH src/App.tsx. You do not have to remember to: the vitest
 * guard parses App.tsx and fails on any path in one and not the other.
 */
export const ROUTES: readonly RouteSpec[] = [
  // `heading-order` DROPPED 2026-09-05, because the page changed rather than the
  // rule. `/` is now wrapped in <BungalowDoor id={VENUE_ID}>, so it renders the
  // VENUE's identity instead of whatever skin happened to be stored — that is
  // the whole point of that change, and the venue hero's heading order is
  // correct where the skinned one's was not. Measured both ways: with the venue
  // pinned (no reload) and without it (letting the door's one reload settle),
  // the audit returns no violations at all.
  { path: '/', voice: 'venue', owner: 'pages/HomePage.tsx', gate: null, knownViolations: [] },
  // ── Bungalow doors (2026-08-28 audit) ────────────────────────────────────
  // App.tsx builds these routes by MAPPING over lib/bungalows.ts (`path={path}`
  // JSX expressions), which the sync-guard's `path="…"` regex cannot see — so
  // for months 14 real routes had zero e2e/a11y coverage while the guard's
  // "covers every routed path" stayed green. The guard now derives door paths
  // from the same BUNGALOWS map (see a11yRouteCoverage.test.ts), so this
  // literal list CANNOT drift: add a bungalow and the vitest guard fails until
  // its door is added here. LIVE doors render HomePage under the bungalow's
  // skin; settled-but-not-live doors render BungalowDoorLanding (2026-08-30).
  ...(['toweli', 'bayla', 'pepe', 'mfer', 'bnkr', 'drb', 'bobo', 'jbm', 'soy', 'brainlet', 'rizz', 'nb1', 'towelie'] as const).map(
    (slug) => ({
      path: `/${slug}`,
      voice: slug === 'toweli' || slug === 'towelie' ? ('toweli' as const) : ('bungalow' as const),
      owner: 'pages/HomePage.tsx',
      gate: null,
      // Measured per door class (re-measured 2026-08-30 when settled doors
      // gained LANDINGS): the two TOWELI-skin doors still render HomePage and
      // carry its heading-order violation; /bayla's token-first hero measures
      // CLEAN; every settled door (and the quiet slot) now renders
      // BungalowDoorLanding, whose plaque h1 orders correctly — CLEAN.
      knownViolations: slug === 'toweli' || slug === 'towelie' ? ['heading-order'] : [],
    }),
  ),
  {
    // 2026-09-30: Earn's landing tab moved from /farm to /earn, and it is ALWAYS
    // the list of every pool, whatever room is stored (the walletMock stores
    // toweli, and this still renders the list). One pool is /earn/:poolId.
    path: '/earn',
    voice: 'venue',
    owner: 'pages/FarmPage.tsx',
    tabOf: 'EarnPage · earn',
    gate: null,
    knownViolations: [],
  },
  {
    // One pool, its room entered on arrival. Audited at /earn/toweli, the
    // TOWELI farm, which inherits /farm's two measurements: the disconnected
    // surface is a wallet gate with no top-level heading (its h1 exists only
    // in the connected branch), and connecting brings the stake form's label
    // finding. Both lists are kept because a fix must satisfy both.
    path: '/earn/:poolId',
    voice: 'toweli',
    owner: 'pages/FarmPage.tsx',
    tabOf: 'EarnPage · earn',
    gate: null,
    knownViolations: ['page-has-heading-one'],
    connectedViolations: ['form-field-label'],
  },
  {
    path: '/farm',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: "Earn's address until 2026-09-30. An old link keeps its meaning: the stored room's pool (the walletMock stores toweli), or the list with no room.",
    redirectsTo: '/earn/toweli',
    knownViolations: [],
  },
  {
    path: '/swap',
    voice: 'venue',
    owner: 'pages/TradePage.tsx',
    tabOf: 'TradePage · swap',
    gate: null,
    knownViolations: ['aria-valid-attr-value'],
    connectedViolations: ['aria-valid-attr-value'],
  },
  {
    // 🔻 2026-09-05: this was `owner: pages/TradePage.tsx, tabOf: TradePage ·
    // liquidity` — because /liquidity was a PATH ALIAS that rendered the swap
    // host, which then opened TradePage's own inner `?tab=liquidity`. It is a
    // real page now (the Pools section's landing tab), so the owner is the page
    // rather than a tab of another one.
    path: '/liquidity',
    voice: 'venue',
    owner: 'pages/LiquidityPage.tsx',
    tabOf: 'PoolsHostPage · liquidity',
    gate: null,
    // ⚠️ EMPTIED, NOT CARRIED OVER — and the first draft of this entry got it
    // wrong by assuming the pin travelled with the form. `aria-valid-attr-value`
    // was never LiquidityTab's: LiquidityTab has no aria-controls /
    // aria-labelledby / aria-describedby at all. It was TRADEPAGE's inner strip,
    // which puts `aria-controls={`trade-panel-${t}`}` on all six tab buttons
    // (TradePage.tsx:259) while mounting only the active panel, leaving five
    // idrefs dangling. /liquidity inherited it by rendering that page.
    //
    // /liquidity renders LiquidityPage now, whose only idrefs resolve
    // (VenuePoolTable's aria-labelledby points at its own h2; RouteTabs points
    // every tab at the one mounted `pools-panel`). /swap keeps the pin because
    // /swap still renders TradePage — which is the cross-check that this is an
    // attribution fix and not a suppression.
    //
    // This file's own header warns about exactly this direction: a route that
    // STOPS violating a rule fails until the id is deleted from its list.
    knownViolations: [],
  },
  {
    path: '/solana',
    voice: 'venue',
    owner: 'pages/SolanaSwapPage.tsx',
    gate: null,
    why:
      'The surface is no longer gated on a fee account (2026-08-29: isSolanaConfigured was split ' +
      'into isSolanaFeeConfigured / isSolanaSwapLive), so this audits the REAL swap form. Quotes ' +
      'still need the Jupiter proxy, so the form renders without live prices in this suite.',
    // Re-measured 2026-08-30 on the reconciled tree: the un-gated page renders
    // its real <h1> ("Solana Swap", SolanaSwapPage.tsx) during the sweep, so
    // page-has-heading-one no longer fires — the pin follows the measurement.
    knownViolations: [],
  },
  {
    path: '/pools',
    voice: 'venue',
    owner: 'pages/PoolsPage.tsx',
    // Moved host 2026-09-05: it was a tab of the Trade strip (where a liquidity
    // surface had no business being) and is now a tab of Pools.
    tabOf: 'PoolsHostPage · pools',
    gate: null,
    why:
      'A build without VITE_SOLANA_CPSWAP_PROGRAM has no program to read, so this audits the ' +
      'live-probe status card and the "Fees · not read" sheet, which is what the page actually shows ' +
      'until its chain read returns a config, not a placeholder.',
    knownViolations: [],
  },
  {
    path: '/solana-lp',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why:
      'The Solana LP tab until 2026-10-24 (owner: "remove solana lp keep venue amm"): it mounted the same ' +
      'LP section as /pools, so a room door, a bookmark or a wallet card that still says /solana-lp lands there, query kept.',
    redirectsTo: '/pools',
    knownViolations: [],
  },
  {
    path: '/cardano',
    voice: 'venue',
    owner: 'pages/CardanoSwapPage.tsx',
    gate: null,
    why:
      'Opened 2026-10-24 (CARDANO_SWAP_OPEN, lib/cardano/flags.ts). The form audits with no wallet ' +
      'connected; quotes need the /api/cardano chain reads, so it renders without live prices in this suite.',
    knownViolations: [],
  },
  {
    path: '/cardano-pools',
    voice: null,
    owner: 'pages/CardanoPoolsPage.tsx',
    tabOf: 'PoolsHostPage · cardano-pools',
    gate: 'not-yet-routed',
    why:
      'The venue’s own Cardano pools: routed only once CARDANO_OWN_POOLS_OPEN (lib/cardano/flags.ts), which waits on ' +
      'the deploy filling api/_lib/cardano-own-pools.js. Walked in a --mode cardano-preview build until then.',
    knownViolations: [],
  },
  {
    path: '/hyperevm',
    voice: 'venue',
    owner: 'pages/HyperEvmSwapPage.tsx',
    gate: null,
    why:
      'The swap on our own Uniswap V3 pools on HyperEVM, routed since the venue was deployed (2026-11-25). ' +
      'It reads our factory live from the HyperEVM RPC, so it audits whichever answer comes: a quote, or ' +
      '"No pools are open on HyperEVM yet".',
    knownViolations: [],
  },
  {
    path: '/hyperevm-pools',
    voice: 'venue',
    owner: 'pages/HyperEvmPoolsPage.tsx',
    tabOf: 'PoolsHostPage · hyperevm-pools',
    gate: null,
    why:
      'Our HyperEVM pools and your positions, routed since the venue was deployed (2026-11-25). With no ' +
      'wallet it audits the pool list read live (or "No pools are open yet") and the connect prompt.',
    knownViolations: [],
  },
  {
    path: '/range-pools',
    voice: 'venue',
    owner: 'pages/RangePoolsPage.tsx',
    tabOf: 'PoolsHostPage · range-pools',
    gate: null,
    why:
      'Its fee tiers and pools are read live through the preview proxy to Solana, so it audits whichever ' +
      'answer comes: the pools, "none yet", or the "could not be read just now" notice. The em dash sweep seals it.',
    knownViolations: [],
  },
  { path: '/curve-launch', voice: 'venue', owner: 'pages/CurveLaunchPage.tsx',
    tabOf: 'LaunchHubPage · curve-launch', gate: null, knownViolations: [] },
  // One launch on the Solana curve. With writes off (every build but the owner's flip and
  // the local-validator e2e) it renders its h1 and the "not switched on here yet" card.
  { path: '/curve-launch/:mint', voice: 'venue', owner: 'pages/CurveLaunchDetailPage.tsx', gate: null, knownViolations: [] },
  { path: '/eth-curve', voice: 'venue', owner: 'pages/EthCurvePage.tsx',
    tabOf: 'LaunchHubPage · eth-curve', gate: null, knownViolations: [] },
  { path: '/eth-curve/:token', voice: 'venue', owner: 'pages/CurveTokenPage.tsx', gate: null, knownViolations: [] },
  // While the launch door is shut (island answer twenty-six) /launch is the countdown, not the hub's
  // first tab: no wizard, so no unlabelled field, and the door's eyebrow is the page's h1.
  { path: '/launch', voice: 'venue', owner: 'pages/LaunchDoorPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/launch/:token',
    voice: 'venue',
    owner: 'pages/LaunchTokenPage.tsx',
    gate: null,
    why:
      'Audited with a zero-address token, which is the unknown-token branch. A record for a ' +
      'token this deployment actually launched renders disclosure tables this sweep never sees; ' +
      'covering those needs a launched token on the chain the run points at.',
    knownViolations: [],
  },
  { path: '/launch-simulator', voice: 'venue', owner: 'pages/LaunchSimulatorPage.tsx',
    tabOf: 'LaunchHubPage · launch-simulator', gate: null, knownViolations: [] },
  {
    path: '/start',
    voice: 'venue',
    owner: 'components/onboarding/OnboardingFlow.tsx',
    gate: null,
    why:
      'Audited on step 1 with no wallet. The funding step mounts the on-ramp panel, which on ' +
      'an unconfigured build (no partner keys in CI) renders its "not configured" branch — the ' +
      'configured branch with a live partner link is not reachable from this suite.',
    knownViolations: [],
  },
  {
    path: '/zap',
    voice: 'toweli',
    owner: 'components/zap/ZapPage.tsx',
    // 2026-09-05: promoted out of orphanhood. It was routed and linked from
    // NOWHERE — no nav entry, no footer row, no page — and is a Pools tab now.
    tabOf: 'PoolsHostPage · zap',
    gate: null,
    why:
      'Audited with no wallet, which is the composer with its connect prompt: the venue menu renders from ' +
      'constants.ts, the plan and its refusals need an account and a live quote, and the run readout needs a ' +
      'transaction. The interrupted-run states — stopped, unread outcome, inconsistent record — are pure state ' +
      'and are covered by src/lib/zap/machine.test.ts instead.',
    knownViolations: [],
  },
  {
    path: '/yield',
    voice: 'venue',
    owner: 'pages/YieldPage.tsx',
    tabOf: 'EarnPage · yield',
    gate: null,
    why:
      'Audited with no wallet. Every rate, NAV, market-price and exit cell is read live from Ethereum ' +
      'mainnet over the keyless public RPC roster — a mock-mode run installs no page.route stubs at all ' +
      '(e2e/fixtures/wallet.ts routes the RPC hosts only when ANVIL_RPC_URL is set), so nothing intercepts ' +
      'those reads and each cell renders either its read value or the sentence saying it could not be read. ' +
      'The route buttons are ENABLED: lib/yield/venues.ts now carries real deposit targets, so the audited ' +
      'surface is a routable comparison table, not the all-disabled page this row used to describe. Each ' +
      'deposit panel stays COLLAPSED — YieldRouterPanel opens one only on click and this sweep never clicks ' +
      '— and the signing branches need a funded wallet; both are covered by src/lib/yield/deposit.test.ts ' +
      'and src/hooks/useYieldDeposit.test.ts instead.',
    knownViolations: [],
  },
  {
    path: '/copy-trading',
    voice: 'venue',
    owner: 'pages/CopyTradingPage.tsx',
    tabOf: 'EarnPage · copy-trading',
    gate: null,
    why:
      'Audited with no wallet and no indexer. The island tape reads api.geckoterminal.com live and keyless ' +
      'and nothing stubs it, so the tape read-ledger renders whichever answer the feed gives and the leader ' +
      'board is drawn ONLY when that read lands — a refused or rate-limited read leaves every pool unread ' +
      'and draws no board. A rule id pinned here therefore has to hold for both answers. The venue-router ' +
      'section below is one line in this build (VITE_INDEXER_URL is unset here, though production has it), ' +
      'so it draws no notice and no table. The ' +
      'follow form and the pasted-Solana-address field are the only live controls — both write to ' +
      'localStorage and need no chain. The sized mirror plans, their refusals and the realised entry-lag ' +
      'figures need a connected wallet and a live feed this sweep cannot guarantee, and are pinned ' +
      'deterministically by src/components/copytrade/TapeLeaderBoard.test.tsx and the lib/copytrade tests. ' +
      BOTH_BRANCHES_MEASURED +
      'This is the widest spread of the four: the settled ready DOM is a 154-row leaderboard of ~31.8k ' +
      'chars, the aborted one a ~5.5k-char list of per-pool outage notices with no table, the 429 one a ' +
      '~6.3k-char list that also names the pools it never asked. A fourth state was measured too, because ' +
      'the sweep can genuinely audit it: the tape reads each pool in turn and can still say "Reading the ' +
      'island tape…" when waitForQuiescence gives up at its 15s cap. That in-flight DOM violates nothing ' +
      'either, which is why this row does not need a longer wait to be stable.',
    knownViolations: [],
  },
  {
    path: '/competitions',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The trading competitions were deleted 2026-10-15 (island item 4: no seasons); an old link lands on Earn.',
    redirectsTo: '/earn',
    knownViolations: [],
  },
  {
    path: '/trade',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The nav labels this Trade; the natural URL resolves instead of 404ing.',
    redirectsTo: '/swap',
    knownViolations: [],
  },
  {
    path: '/dashboard',
    voice: 'venue',
    owner: 'pages/DashboardPage.tsx',
    gate: null,
    knownViolations: [],
    // Emptied 2026-08-22 — both declared violations are gone, and the list may
    // only shrink without a reason written here.
    // `aria-valid-attr-value`: the three inactive tabs carried aria-controls
    // pointing at panel ids that do not exist, because the panels live in an
    // AnimatePresence keyed on the active tab so only one is ever mounted. The
    // attribute is now emitted only for the selected tab, where its target is
    // real. `heading-order` had already been fixed upstream of this change and
    // the entry was simply stale, which is the failure mode this table exists
    // to prevent in the other direction.
    connectedViolations: [],
  },
  {
    path: '/island',
    voice: 'venue',
    owner: 'pages/IslandPage.tsx',
    gate: null,
    why:
      'The Island lobby (2026-09-05). Five links and a heading, no wallet, no chain read and no ' +
      'form — the section behind the top bar\'s "Island" word. It is cards rather than a tab ' +
      'strip because three of its destinations already own one; see IslandPage.tsx.',
    // Nothing here can violate: static links, one h1, one h2-less grid. Left as
    // [] rather than guessed — a11y-routes.spec.ts asserts this by EQUALITY, so
    // a real violation fails loudly instead of hiding behind a pre-declared pin.
    knownViolations: [],
  },
  {
    path: '/city',
    voice: 'venue',
    owner: 'pages/CityPage.tsx',
    gate: null,
    why:
      'The island drawn as a city on one canvas (2026-11-18). Read-only: no form and nothing to sign. ' +
      'The canvas is aria-hidden; every plot it shows is a button in the list under it.',
    knownViolations: [],
  },
  { path: '/gallery', voice: 'venue', owner: 'pages/GalleryPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/tokenomics',
    voice: 'toweli',
    owner: 'pages/TokenomicsPage.tsx',
    tabOf: 'StatsPage · tokenomics',
    gate: null,
    knownViolations: [],
  },
  {
    path: '/history',
    voice: 'venue',
    owner: 'pages/ActivityPage.tsx',
    tabOf: 'ActivityPage · history',
    gate: null,
    knownViolations: ['page-has-heading-one'],
  },
  { path: '/lore', voice: 'toweli', owner: 'pages/LearnPage.tsx', tabOf: 'LearnPage · lore', gate: null, knownViolations: [] },
  {
    path: '/learn',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    // Landed on /tokenomics until 2026-09-04, when Tokenomics moved to the Stats
    // host — the alias now points at the first tab LearnPage still owns rather
    // than bouncing out of the host it is named after.
    why: 'Hub alias for the LearnPage default tab.',
    redirectsTo: '/lore',
    knownViolations: [],
  },
  {
    path: '/leaderboard',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The points program (Venue Score) was deleted 2026-10-15 (island item 4); an old link lands on History.',
    redirectsTo: '/history',
    knownViolations: [],
  },
  { path: '/community', voice: 'venue', owner: 'pages/CommunityPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/grants',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'GrantsPage was merged into CommunityPage.',
    redirectsTo: '/community',
    knownViolations: [],
  },
  {
    path: '/bounties',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The bounty board is retired; old links land on Community.',
    redirectsTo: '/community',
    knownViolations: [],
  },
  {
    // WAVE SEVEN, element M. The shared read link. An unfurl BOT never reaches
    // this route: middleware.js answers it at the edge with the holder's card,
    // which is the whole reason the link exists. A HUMAN who clicks that card
    // lands here and is handed to the instrument with the address already in
    // it, so `?heat=` stays the one hydration path.
    path: '/read/:address',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The read link hands a human to the instrument, hydrated, at /?heat=<address>.',
    redirectsTo: '/',
    knownViolations: [],
  },
  // THE CALL (island answer forty §2): a buy shared from the venue opens as its call. Audited with a
  // signature no chain holds, the page's "no buy found" state, which keeps its heading.
  { path: '/call/:signature', voice: 'venue', owner: 'pages/CallPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/read',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'A read link with no address is not an error page; it is the venue.',
    redirectsTo: '/',
    knownViolations: [],
  },
  {
    path: '/restake',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'RestakePage was merged into the TOWELI farm, now at /earn/toweli.',
    redirectsTo: '/earn/toweli',
    knownViolations: [],
  },
  {
    path: '/premium',
    voice: 'toweli',
    owner: 'pages/ActivityPage.tsx',
    tabOf: 'ActivityPage · gold',
    gate: null,
    why:
      'PREMIUM_LIVE is false, so ActivityPage self-heals this to the Points tab (F523). The ' +
      'Gold Card surface itself is not reachable until the operator un-gates it.',
    knownViolations: [],
  },
  {
    path: '/bribes',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'Vote incentives are retired; old links land on Community.',
    redirectsTo: '/community',
    knownViolations: [],
  },
  { path: '/admin', voice: 'venue', owner: 'pages/AdminPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/nft-finance',
    voice: 'venue',
    owner: 'pages/LendingPage.tsx',
    gate: null,
    // heading-order left with the fewer-words pass (2026-10-14): no heading skips a level now.
    // form-field-label left with the Gondi lending form (2026-10-28): every field is labelled.
    // This is the LIVE NFT Lending tab. While GONDI_LOAN_ADDRESS is zero the tab draws its
    // "isn't live yet" notice instead, and this check reads heading-order there.
    knownViolations: ['aria-valid-attr-value'],
    connectedViolations: ['aria-valid-attr-value'],
  },
  {
    path: '/lending',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'Renamed surface; the sitemap lists the destination, not this.',
    redirectsTo: '/nft-finance',
    knownViolations: [],
  },
  {
    path: '/launchpad',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'LaunchpadPage was merged into LendingPage.',
    redirectsTo: '/nft-finance',
    knownViolations: [],
  },
  {
    path: '/nft-amm',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'NFTAMMPage was merged into LendingPage.',
    redirectsTo: '/nft-finance',
    knownViolations: [],
  },
  {
    path: '/governance',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'The governance surfaces live on CommunityPage.',
    redirectsTo: '/community',
    knownViolations: [],
  },
  { path: '/security', voice: 'venue', owner: 'pages/LearnPage.tsx', tabOf: 'LearnPage · security', gate: null, knownViolations: [] },
  { path: '/terms', voice: 'legal', owner: 'pages/InfoPage.tsx', tabOf: 'InfoPage · terms', gate: null, knownViolations: [] },
  { path: '/privacy', voice: 'venue', owner: 'pages/InfoPage.tsx', tabOf: 'InfoPage · privacy', gate: null, knownViolations: [] },
  { path: '/risks', voice: 'venue', owner: 'pages/InfoPage.tsx', tabOf: 'InfoPage · risks', gate: null, knownViolations: [] },
  // aria-valid-attr-value CLEARED by wave seven row Q: the answer panels are
  // always on the page now, so aria-controls names an id that exists.
  { path: '/faq', voice: 'venue', owner: 'pages/LearnPage.tsx', tabOf: 'LearnPage · faq', gate: null, knownViolations: [] },
  {
    path: '/changelog',
    voice: 'record',
    owner: 'pages/ActivityPage.tsx',
    tabOf: 'ActivityPage · changelog',
    gate: null,
    knownViolations: [],
  },
  {
    path: '/contracts',
    voice: 'record',
    owner: 'pages/InfoPage.tsx',
    tabOf: 'InfoPage · contracts',
    gate: null,
    knownViolations: ['aria-valid-attr-value'],
  },
  { path: '/treasury', voice: 'toweli', owner: 'pages/TreasuryPage.tsx', tabOf: 'StatsPage · treasury', gate: null, knownViolations: [] },
  {
    path: '/exposure',
    voice: 'venue',
    owner: 'pages/WalletExposurePage.tsx',
    tabOf: 'TrustPage · exposure',
    gate: null,
    knownViolations: [],
    connectedViolations: [],
  },
  { path: '/scan', voice: 'venue', owner: 'pages/ScannerPage.tsx',
    tabOf: 'TrustPage · scan', gate: null, knownViolations: [] },
  { path: '/deployer', voice: 'venue', owner: 'pages/DeployerPage.tsx',
    tabOf: 'TrustPage · deployer', gate: null, knownViolations: [] },
  { path: '/trust', voice: 'venue', owner: 'pages/TrustHubPage.tsx',
    tabOf: 'TrustPage · trust', gate: null, knownViolations: [] },
  {
    path: '/terminal',
    voice: 'venue',
    owner: 'pages/TerminalPage.tsx',
    tabOf: 'TrustPage · terminal',
    gate: null,
    why:
      'Audited with no indexer configured, on the default view (Ethereum · new pools). The market feed ' +
      'reads api.geckoterminal.com browser-direct and keyless and nothing stubs it, so the audited surface ' +
      'is whichever answer the live feed gives: the ready market table with its safety column, or ' +
      'MarketFeedStatus reporting a failed or rate-limited read with no table drawn. A rule id pinned here ' +
      'has to hold for both. The tab strips, the safety filter and sort controls, the safety inspector and ' +
      'the quick-buy panel render either way. The "Venue pairs" tab is absent by design (VITE_INDEXER_URL ' +
      'unset, lib/terminal/feedSources.ts) and its PairTable is covered by unit tests. ' +
      BOTH_BRANCHES_MEASURED +
      'Here the ready DOM is a drawn table (3 rows from the captures, 20 from a live read, ~2.1k chars of ' +
      'main) and the degraded DOM has no <table> element at all (~1.6k chars) — and both violate nothing.',
    knownViolations: [],
  },
  {
    path: '/chart',
    voice: 'venue',
    owner: 'components/chart/ChartPage.tsx',
    tabOf: 'TrustPage · chart',
    gate: null,
    why:
      'Audited on the registry\'s default market with no wallet. The pool picker is a REGISTRY read, not a ' +
      'network one, so it renders every island market as a 44px pressed/unpressed button under its network ' +
      'heading whether or not any host answers, and the timeframe buttons render beside it. The candles ' +
      'come from api.geckoterminal.com live and keyless with nothing stubbing them, so the plot — and the ' +
      'candles-as-a-table view inside it — is drawn when that read lands, and ChartStatus prints the ' +
      'not-a-zero sentence with no SVG when it does not. A rule id pinned here has to hold for both. The ' +
      'gap columns, the open-bucket marker and the coverage lines are pinned against a stubbed envelope in ' +
      'the unit tests. ' +
      BOTH_BRANCHES_MEASURED +
      'Here the ready DOM adds an <svg> plot AND a 117-row candles-as-a-table view that the degraded DOM ' +
      'does not have at all (~1.97k chars of main vs ~1.29k) — and neither draws a finding.',
    knownViolations: [],
  },
  {
    path: '/alerts',
    voice: 'venue',
    owner: 'pages/AlertsPage.tsx',
    tabOf: 'TrustPage · alerts',
    gate: null,
    why:
      'Audited with no wallet, which is now the LIVE branch rather than a gate: the rule store is this ' +
      'browser\'s localStorage, so the builder is enabled and empty, the inbox says nothing is being ' +
      'watched, and the delivery panel reports the channels this build actually has. No network call is ' +
      'made in this state — the evaluation loop parks itself while no rule is stored ' +
      '(hooks/useAlertsEvaluation.ts). The unwritable-storage branch needs a quota failure this sweep ' +
      'cannot produce and is covered by unit tests.',
    knownViolations: [],
  },
  {
    path: '/referrals',
    voice: null,
    owner: 'App.tsx',
    gate: 'redirect',
    why: 'Referrals left the Earn tabs on 2026-10-14 (owner); the claim and share box stays on the TOWELI room dashboard.',
    redirectsTo: '/earn',
    knownViolations: [],
  },
  {
    path: '/checkout',
    voice: 'venue',
    owner: 'pages/CheckoutPage.tsx',
    tabOf: 'EarnPage · checkout',
    gate: null,
    why:
      'Audited on the "Get paid" tab with no wallet, no ?invoice= and no #i= fragment, which is where a ' +
      'merchant arriving cold lands: the invoice form renders with its validation reasons, the ' +
      'settlement-asset select is populated from the verified settle-token table, and "Sign the invoice" is ' +
      'disabled because there is no connected wallet to name as payee. The link states — unreadable, ' +
      'verifying, verified, forged, unverifiable and the two-invoices refusal — each need a real signature, ' +
      'a real RPC or a crafted fragment, and are covered by CheckoutWidget.test, CheckoutPage.test, ' +
      'usePaymentLink.test and lib/commerce/paymentLink.test instead. The two states a stranger CAN force ' +
      'with no wallet at all (#i=garbage, and ?invoice= together with #i=) have their own spec at ' +
      'e2e/checkout-link.spec.ts. The buyer-side surfaces — the pre-sign disclosure, every refusal in ' +
      'buildSettlementPlan, the settle-token re-read and the receipt judge — need a published or signed ' +
      'invoice and a live quote this sweep cannot produce.',
    knownViolations: [],
  },
  {
    path: '/tax',
    voice: 'venue',
    owner: 'pages/TaxPage.tsx',
    tabOf: 'StatsPage · tax',
    gate: null,
    why:
      'Audited with no wallet, which is the resting state: the ledger card reads idle, the report renders ' +
      'its INCOMPLETE standing line with the whole requested period as a declared not-read gap, and no ' +
      'disposal or income table. With a wallet the page reads Ethereum mainnet history through ' +
      '/api/etherscan and prices trades from both legs of the same transaction (unit-tested in ' +
      'lib/txHistory, lib/tax/ledger and hooks/useWalletLedger); a keyless proxy renders the operator step ' +
      'and a whole-period explorer-unavailable gap (pages/TaxPage.test.tsx). The pasted lot sheet, the ' +
      'matched lots, the per-method totals and the three exports need input this sweep does not supply.',
    knownViolations: [],
  },
  { path: '/developers', voice: 'venue', owner: 'pages/DeveloperPage.tsx', gate: null, knownViolations: [] },
  {
    path: '/nakamigos',
    voice: 'venue',
    owner: 'nakamigos/App.jsx',
    gate: null,
    why:
      'Renders OUTSIDE AppLayout — own header/footer/background, so no main#main-content; the ' +
      'sweep scopes to its own `main` instead. Only the landing surface is audited here; the ' +
      "sub-app's own tab matrix has its own specs under src/nakamigos/.",
    knownViolations: ['aria-valid-attr-value'],
  },
  {
    path: '/art-studio',
    voice: null,
    owner: 'App.tsx',
    gate: 'dev-only',
    why:
      'R002 tree-shakes the studio chunk out of production builds and the route redirects to / ' +
      'there. The e2e suite runs against `vite build` output, so there is nothing to audit — ' +
      'auditing it would report the home page filed under this path.',
    redirectsTo: '/',
    knownViolations: [],
  },
  {
    path: '/bayla-studio',
    voice: null,
    owner: 'App.tsx',
    gate: 'unlisted',
    why:
      'ISLAND ORDER 2026-08-31 split this from /art-studio: it is UNLISTED in production rather ' +
      'than redirected — reachable by URL, export-only, with no write path, because the save ' +
      'middleware is a `apply: "serve"` vite plugin that production never serves. It is not ' +
      'audited because it is an internal authoring tool, not a visitor surface; if it is ever ' +
      'linked from a nav it stops being unlisted and must move to the audited bucket.',
    knownViolations: [],
  },
  {
    path: '/bungalow-studio/:bungalowId',
    voice: null,
    owner: 'App.tsx',
    gate: 'unlisted',
    why:
      'The generic per-resident leg of the same authoring tool (WO-1): any registry id aims it ' +
      'at that bungalow’s art pool. Unlisted in production alongside /bayla-studio, on the same ' +
      'export-only footing. Only an UNKNOWN bungalow id redirects (App.tsx guards the id against ' +
      'the registry); a known id such as /bungalow-studio/bayla renders, which is why this cannot ' +
      'claim a redirect.',
    knownViolations: [],
  },
  {
    path: '/door-studio',
    // Authoring tool, not a room the island speaks in — same as the other
    // studios, which all declare a null voice.
    voice: null,
    owner: 'App.tsx',
    gate: 'unlisted',
    why:
      'The island’s FRONT-PAGE authoring tool (2026-09-13): the thirteen door tiles in ' +
      'VenueDoors and the rows in BungalowPicker, which no studio could reach while `thumb` ' +
      'was hand-written on the registry entry. Draws from every resident’s pool at once, ' +
      'because a door is a shop window rather than a surface owned by the resident behind it. ' +
      'Unlisted in production on the same export-only footing as the surface studios; it takes ' +
      'no params, so there is no unknown-id leg to redirect.',
    knownViolations: [],
  },
  {
    path: '/*',
    voice: 'venue',
    owner: 'App.tsx · NotFoundPage',
    gate: null,
    why: 'Navigated as a path no route matches.',
    knownViolations: [],
  },
] as const;

/**
 * Shared chrome — TopNav, footer, skip-link, anything AppLayout renders outside
 * `main`. Audited once, on `/`, with `main` excluded. Without this the footer's
 * heading levels would be reported on all forty routes and each route's own
 * defect would be buried under a duplicate.
 *
 * EMPTY SINCE 2026-09-09, AND THE VIOLATION WAS NEVER THE CHROME'S FAULT.
 *
 * This carried `heading-order` for as long as the list has existed, filed
 * against `components/layout/` because that is where the flagged node lives:
 * the footer's first `<h4>`. The footer was innocent. `heading-order` judges a
 * heading against the PREVIOUS one in document order, and the previous one was
 * whatever the arrival's last section left behind — inside `main`, which this
 * audit excludes from reporting but cannot exclude from the document.
 *
 * The arrival used to end on the FAQ teaser's `<h2>`, so the real sequence was
 * h1 → h2 → h3 × 3 → **h2** → h4: a jump from h2 straight to h4, skipping h3,
 * and the footer wore it. Wave seven's element C gated that teaser to /toweli,
 * and the arrival now reads h1 → h2 (the hall) → h3 × 3 (the three paths)
 * → h4 (the footer). No skip, nothing to declare.
 *
 * Measured, not deduced: the heading list above was read off the rendered page
 * before and after. Kept as an empty list rather than deleted so the next
 * regression still lands here with this note attached.
 */
export const CHROME_KNOWN_VIOLATIONS: readonly string[] = [];

/** Routes that render a page and are audited. */
export const AUDITABLE_ROUTES = ROUTES.filter((r) => r.gate === null);

/** Routes that only assert where the router lands. */
export const REDIRECT_ROUTES = ROUTES.filter((r) => r.gate === 'redirect');

/** Routes deliberately not audited, each carrying the reason. */
export const GATED_ROUTES = ROUTES.filter((r) => r.gate !== null && r.gate !== 'redirect');

/** Routes audited a second time with the wallet mock connected. */
export const CONNECTED_AUDIT_ROUTES = ROUTES.filter((r) => r.connectedViolations !== undefined);

/** The concrete URL to navigate for a route whose path carries a param or a wildcard. */
export function navigablePath(route: RouteSpec): string {
  if (route.path === '/*') return '/this-path-matches-no-route-a11y-sweep';
  if (route.path === '/launch/:token') return '/launch/0x0000000000000000000000000000000000000000';
  // TOWELI's pool: the classic farm, and the pool whose measurements /farm carried.
  if (route.path === '/earn/:poolId') return '/earn/toweli';
  // Any registry id works; in the built app this leg redirects to / anyway.
  if (route.path === '/bungalow-studio/:bungalowId') return '/bungalow-studio/bayla';
  // Zero address: every launcher probe fails -> the page's honest not-found
  // state, which still renders the h1 the sweep asserts.
  if (route.path === '/eth-curve/:token') return '/eth-curve/0x0000000000000000000000000000000000000000';
  // Any well-formed address works: this leg only redirects to /?heat=<address>,
  // and the instrument's own invalid-address state is covered by HeatCard's suite.
  if (route.path === '/read/:address') return '/read/0x0000000000000000000000000000000000000000';
  // A signature's shape that no chain holds: the page says no buy was found, and keeps its heading.
  if (route.path === '/call/:signature') return `/call/${'1'.repeat(64)}`;
  // Any well-formed base58 key: with writes off the page never reads the chain for it.
  if (route.path === '/curve-launch/:mint') return '/curve-launch/So11111111111111111111111111111111111111112';
  return route.path;
}
