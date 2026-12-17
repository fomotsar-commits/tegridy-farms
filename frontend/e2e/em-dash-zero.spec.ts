import { test, expect, type Page } from '@playwright/test';
import {
  gotoRoute,
  waitForQuiescence,
  gotoNakamigos,
  ROUTES,
  navigablePath,
  GECKO_EDGE_GLOB,
} from './fixtures/routes';
import { BAYLA_LADDER_RECORDING } from './fixtures/baylaLadderPool';
import { MAINNET_VENUE_RECORDING } from '../src/lib/solana/cpswap/mainnetVenue.fixture';

// Element I: zero em dashes in venue-voice prose, and an exact count per route until then.
// A text node that contains U+2014 and whose trimmed content is not exactly U+2014 is prose
// and counts; a node that is exactly U+2014 is the placeholder a failed read renders, and
// passes by construction. Text nodes, never innerText, which glues a placeholder to the
// prose beside it. Each count holds both ways: a new dash fails its route, and so does a
// fixed one until the number comes down.

// A CI measurement under `vite preview`: no /api function (a few /api paths proxy live, per
// vite.config.ts), no VITE_INDEXER_URL and no push keys, so production renders branches this
// table never walks. The chart's own branches are guarded in src/components/chart/chartCopyDashes.test.ts.

/** Venue-voice routes, counted on the desktop production build. At 0 a route is finished
 *  and fails on its first prose node, naming the copy. */
const VENUE_VOICE_DEBT: Record<string, number> = {
  '/': 0,
  // The 404 catch-all, reached by a path that matches no route (navigablePath).
  '/this-path-matches-no-route-a11y-sweep': 0,
  '/faq': 0,
  '/history': 0,
  '/start': 0,
  '/admin': 0,
  '/launch/0x0000000000000000000000000000000000000000': 0,
  '/earn': 0,
  '/island': 0,
  '/exposure': 0,
  '/chart': 0,
  '/checkout': 0,
  '/dashboard': 0,
  '/deployer': 0,
  '/scan': 0,
  '/swap': 0,
  '/eth-curve/0x0000000000000000000000000000000000000000': 0,
  '/gallery': 0,
  '/security': 0,
  '/range-pools': 0,
  // Records: the record subtree is skipped by structure, and the chrome around it is held at 0.
  '/changelog': 0,
  '/contracts': 0,
  '/nakamigos': 1,
  '/terms': 3,
  '/terminal': 2,
  '/solana': 1,
  '/launch-simulator': 2,
  '/community': 0,
  // The primer's three paragraphs. The table and the risk line that carried the other two are gone.
  '/liquidity': 3,
  '/privacy': 6,
  '/trust': 5,
  '/pools': 0,
  '/nft-finance': 5,
  '/developers': 8,
  '/risks': 3,
  '/copy-trading': 10,
  '/tax': 13,
  '/curve-launch': 0,
  '/eth-curve': 6,
  '/alerts': 12,
  // Measured with Ethereum mainnet sealed (ETH_RPC_SEALED_ROUTES): the branch that read the chain carried 21.
  '/yield': 14,
  '/launch': 0,
  // The lore tab of LearnPage. The census gives it TOWELI's voice (it is the TOWELI room's own story),
  // but its prose is held to the venue's law all the same: see TOWELI_PAGES_HELD_AT_ZERO below.
  '/lore': 0,
};

/** TOWELI-room pages that this table may name, but only at 0. The census (e2e/fixtures/routes.ts)
 *  gives them TOWELI's voice; the owner holds their prose to law 1 anyway. */
const TOWELI_PAGES_HELD_AT_ZERO = new Set(['/lore']);

/** The three GeckoTerminal routes, read with the feed aborted, so the degraded branch is
 *  what is pinned. The abort needs serviceWorkers: 'block' in playwright.config and a glob
 *  that matches the same-origin edge: import GECKO_EDGE_GLOB, never a literal. A dead stub
 *  fails nothing; it measures the SPA fallback's parse failure instead. */
const FEED_ROUTES = new Set(['/terminal', '/chart', '/copy-trading']);

/** The routes that ask /api/solrpc, which the preview proxies to Solana mainnet: what the
 *  chain answers picks the branch (/curve-launch's write mode, /pools' live AMM card), so
 *  the count moved with the network. Sealed, each is the branch that cannot read the chain,
 *  on every machine. A route that starts asking the RPC belongs here. /pools' live branch,
 *  read from a recording, is held in its own block below (POOLS_LIVE_DEBT). */
const SOLRPC_SEALED_ROUTES = new Set(['/solana', '/pools', '/range-pools', '/curve-launch']);

/** The routes that read Ethereum mainnet straight from public RPCs (src/lib/chains/viemChains.ts,
 *  publicnode then drpc), not through the preview. Under a busy run those answer late or 408, and
 *  /yield's count moved with them: 21 alone, 14 inside the whole spec, on the same build
 *  (2026-11-15). Sealed, each is the branch that cannot reach the chain, on every machine: every
 *  cross-origin JSON-RPC POST is aborted, whatever its host, so a new endpoint is sealed too. */
const ETH_RPC_SEALED_ROUTES = new Set(['/yield']);

/** `/nakamigos` opens on a full-viewport splash with no `main` behind it, so it
 *  needs the fixture's own driver rather than the standard mount probe. */
const NAKAMIGOS = '/nakamigos';

interface ProseHit {
  text: string;
  owner: string;
}

/** Every prose em-dash text node on the page, in document order. */
async function proseDashes(page: Page): Promise<ProseHit[]> {
  return page.evaluate(() => {
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
    const hits: { text: string; owner: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const data = node.textContent ?? '';
      if (!data.includes('—')) continue;
      const el = node.parentElement;
      if (!el) continue;
      // Never rendered, or hidden from everyone: not copy anybody reads.
      if (SKIP.has(el.tagName)) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      // A record keeps its words; src/pages/recordSurfaces.test.ts pins who may declare one.
      if (el.closest('[data-record]')) continue;
      // TOWELI's voice (a toweli data-voice section or data-room band), not the venue's.
      if (el.closest('[data-voice="toweli"]') || el.closest('[data-room="toweli"]')) continue;
      // A report of failed reads (data-unread-ledger) is assembled from what the network
      // answered, so it is not copy and its length is not this repo's.
      if (el.closest('[data-unread-ledger]')) continue;
      // THE DISCRIMINATOR. Exactly U+2014 is the unreadable placeholder.
      if (data.trim() === '—') continue;
      hits.push({ text: data.trim().slice(0, 90), owner: el.tagName });
    }
    return hits;
  });
}

/** Mount the route and let the whileInView sections arrive before reading. */
async function settle(page: Page, path: string) {
  if (path === NAKAMIGOS) await gotoNakamigos(page);
  else await gotoRoute(page, path);
  // Three passes down: one scrollTo lands before the sections it reveals have
  // mounted, and each newly mounted section makes the page taller.
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(500);
  }
  // The repo's settle, not a fixed sleep, which under-reported findings on /farm.
  await waitForQuiescence(page, { quietMs: 600, timeout: 12_000 });
}

test.describe('element I: em dashes in venue-voice prose', () => {
  // Desktop project only, matched by name: mobile-chrome is chromium too, and a phone width
  // renders a different set of components. Copy only a narrow viewport renders (BottomNav,
  // the drawer) is not walked and not claimed.

  for (const [path, budget] of Object.entries(VENUE_VOICE_DEBT)) {
    test(`${path} carries ${budget} prose em dash${budget === 1 ? '' : 'es'}`, async ({ page }) => {
      test.skip(test.info().project.name !== 'chromium', 'the debt here is a desktop measurement');
      test.slow();
      await page.addInitScript(() => {
        try {
          localStorage.setItem('tegridy-onboarding-seen', '1');
          localStorage.setItem('tegridy_telemetry_consent', 'denied');
          // 'venue', not the wallet fixture's 'toweli': an active bungalow puts a dashed
          // footer node (Footer.tsx) on every route.
          localStorage.setItem('tegridy-bungalow', 'venue');
        } catch { /* private mode */ }
      });
      if (FEED_ROUTES.has(path)) {
        await page.route(GECKO_EDGE_GLOB, (r) => r.abort());
      }
      let solrpcSealed = 0;
      if (SOLRPC_SEALED_ROUTES.has(path)) {
        await page.route('**/api/solrpc', (r) => {
          solrpcSealed++;
          return r.abort();
        });
      }

      let ethRpcSealed = 0;
      if (ETH_RPC_SEALED_ROUTES.has(path)) {
        // The preview is http://localhost, so https:// is every other origin.
        await page.route(/^https:\/\//, (r) => {
          const req = r.request();
          if (req.method() === 'POST' && (req.postData() ?? '').includes('"jsonrpc"')) {
            ethRpcSealed++;
            return r.abort();
          }
          return r.fallback();
        });
      }

      await settle(page, path);
      // A seal that catches nothing measures nothing: the route must still ask the RPC.
      if (SOLRPC_SEALED_ROUTES.has(path)) {
        expect(solrpcSealed, `${path} no longer asks /api/solrpc: take it out of SOLRPC_SEALED_ROUTES`).toBeGreaterThan(0);
      }
      if (ETH_RPC_SEALED_ROUTES.has(path)) {
        expect(ethRpcSealed, `${path} no longer asks an Ethereum RPC: take it out of ETH_RPC_SEALED_ROUTES`).toBeGreaterThan(0);
      }

      const hits = await proseDashes(page);
      const shown = hits.slice(0, 8).map((h) => `  ${h.owner}: ${h.text}`).join('\n');

      if (budget === 0) {
        // Finished: fail on the first prose node, and name the copy.
        expect(hits.length, `${path} is at zero and gained prose em dashes:\n${shown}`).toBe(0);
        return;
      }

      // Both ways: fewer than the number here is a fix, and it fails until the number follows.
      expect(
        hits.length,
        hits.length > budget
          ? `${path} gained prose em dashes (${budget} -> ${hits.length}). First few:\n${shown}`
          : `${path} is DOWN to ${hits.length} from ${budget}. Good: lower the number in VENUE_VOICE_DEBT to ${hits.length} (or delete the entry if it is 0).`,
      ).toBe(budget);
    });
  }

  // A skipped record is honest only while it renders, labeled as the venue's, and still
  // holds the dashes it was written with; a record that reads clean was swept.
  for (const path of ['/changelog', '/contracts']) {
    test(`${path} keeps its record, labeled as the venue's`, async ({ page }) => {
      test.skip(test.info().project.name !== 'chromium', 'measured on the desktop project only');
      test.slow();
      await page.addInitScript(() => {
        try {
          localStorage.setItem('tegridy-onboarding-seen', '1');
          localStorage.setItem('tegridy_telemetry_consent', 'denied');
          localStorage.setItem('tegridy-bungalow', 'venue');
        } catch { /* private mode */ }
      });
      await settle(page, path);

      const record = page.locator('[data-record]');
      await expect(record).toHaveCount(1);
      await expect(
        page.getByText(/^The venue's record\. Entries keep the words they were written in\.$/),
      ).toBeVisible();
      const recordText = await record.evaluate((el) => el.textContent ?? '');
      expect(recordText.length, `${path}'s record rendered empty`).toBeGreaterThan(500);
      expect(recordText, `${path}'s record reads clean of dashes, so it was swept`).toContain('—');
    });
  }

  // The venue table walks venue-voice routes only, by the route census.
  test('the debt table walks only routes the census gives the venue', () => {
    for (const path of Object.keys(VENUE_VOICE_DEBT)) {
      const route = ROUTES.find((r) => navigablePath(r) === path);
      expect(route, `${path} is not in the route fixture`).toBeTruthy();
      const voices: (string | null | undefined)[] = ['venue', 'record', 'legal'];
      if (TOWELI_PAGES_HELD_AT_ZERO.has(path) && VENUE_VOICE_DEBT[path] === 0) voices.push('toweli');
      expect(voices, `${path} has census voice ${route?.voice}`).toContain(route?.voice);
    }
  });
});

// Element I in the rooms: a second table, owed by different people. Fourteen doors, the
// thirteen registry ids plus the /towelie alias. On /toweli and /towelie TOWELI's protocol
// copy counts, because in its own room it is that room's prose.
// The reads are sealed, as on the farms below: TOWELI's home has cards that show or drop a
// dashed line on what Ethereum answers ("Don't trust, verify" shows only once a read lands;
// the fixed-supply card leaves when four live stats fill the row), so unsealed the count
// moved with the runner's RPC: 13 on most CI runs, 12 on three PRs on 2026-10-14 that never
// touch the page. Sealed, it is 12 on every machine.
const ROOM_VOICE_DEBT: Record<string, number> = {
  // The settled rooms are at 0 and fail on their first prose dash (roomProse.test.tsx guards
  // the same sources on every push). The TOWELI-skin doors carry the protocol cluster.
  // 11 -> 9 on 2026-11-08: NFT lending's move to Gondi rewrote copy TOWELI's room shows.
  // 9 -> 8 on 2026-11-16: the swap fee copy, rewritten for the treasury Safe, carries none.
  // 8 -> 7 on 2026-11-28: the closed farm's APR note ("Rewards have stopped") carries none.
  '/toweli': 7,
  '/towelie': 7,
  '/bayla': 0,
  '/pepe': 0,
  '/mfer': 0,
  '/bnkr': 0,
  '/drb': 0,
  '/bobo': 0,
  '/jbm': 0,
  '/soy': 0,
  '/brainlet': 0,
  '/rizz': 0,
  '/nb1': 0,
};

test.describe('element I: em dashes in the rooms', () => {
  for (const [path, budget] of Object.entries(ROOM_VOICE_DEBT)) {
    test(`${path} carries ${budget} prose em dash${budget === 1 ? '' : 'es'}`, async ({ page }) => {
      test.skip(test.info().project.name !== 'chromium', 'the debt here is a desktop measurement');
      test.slow();
      await page.addInitScript(() => {
        try {
          localStorage.setItem('tegridy-onboarding-seen', '1');
          localStorage.setItem('tegridy_telemetry_consent', 'denied');
          // The door sets its own skin; this is the sentinel a stranger carries in.
          localStorage.setItem('tegridy-bungalow', 'venue');
        } catch { /* private mode */ }
      });
      await page.route('**/api/**', (r) => r.abort());
      await page.route((url) => url.hostname !== 'localhost', (r) => r.abort());
      await settle(page, path);

      const hits = await proseDashes(page);
      const shown = hits.slice(0, 8).map((h) => `  ${h.owner}: ${h.text}`).join('\n');

      if (budget === 0) {
        expect(hits.length, `${path} is at zero and gained prose em dashes:\n${shown}`).toBe(0);
        return;
      }
      expect(
        hits.length,
        hits.length > budget
          ? `${path} gained prose em dashes (${budget} -> ${hits.length}). First few:\n${shown}`
          : `${path} is DOWN to ${hits.length} from ${budget}. Good: lower the number in ROOM_VOICE_DEBT to ${hits.length}.`,
      ).toBe(budget);
    });
  }

  // Every door the app routes, and only doors: a door is the home page under a resident's
  // skin, which leaves out TOWELI's protocol rooms (counted above, under the census).
  test('the room table walks every door the app routes, and only doors', () => {
    const doors = ROUTES
      .filter((r) => r.owner === 'pages/HomePage.tsx' && r.voice !== 'venue')
      .map(navigablePath);
    expect(doors.length, 'the app routes thirteen doors, twelve ids plus the towelie alias').toBe(13);
    expect(Object.keys(ROOM_VOICE_DEBT).sort()).toEqual([...doors].sort());
  });
});

// Element I on each room's farm, /earn/<id>, keyed by registry id. The reads are
// sealed (every /api path and every host but localhost aborted), so each pool card renders
// its unread branch and the count holds from run to run. The BAYLA ladder card's read
// branch is walked in the next block. toweli's farm is its own room's prose, and nb1, not
// yet live, goes to the venue's list.
const ROOM_FARM_DEBT: Record<string, number> = {
  // 4 -> 1 on 2026-11-16: the "Where swap fees go" panel (was "Real Yield") carries none.
  toweli: 1,
  bayla: 0,
  bobo: 0,
  soy: 0,
  brainlet: 0,
  rizz: 0,
  // The five EVM ladders: their unread line lost its dash on 2026-10-14 (fewer-words pass).
  pepe: 0,
  mfer: 0,
  bnkr: 0,
  drb: 0,
  jbm: 0,
  nb1: 0,
};

test.describe("element I: em dashes on each room's farm", () => {
  for (const [id, budget] of Object.entries(ROOM_FARM_DEBT)) {
    const path = `/earn/${id}`;
    test(`${path} carries ${budget} prose em dash${budget === 1 ? '' : 'es'}`, async ({ page }) => {
      test.skip(test.info().project.name !== 'chromium', 'the debt here is a desktop measurement');
      test.slow();
      await page.addInitScript(() => {
        try {
          localStorage.setItem('tegridy-onboarding-seen', '1');
          localStorage.setItem('tegridy_telemetry_consent', 'denied');
          localStorage.setItem('tegridy-bungalow', 'venue');
        } catch { /* private mode */ }
      });
      await page.route('**/api/**', (r) => r.abort());
      await page.route((url) => url.hostname !== 'localhost', (r) => r.abort());
      await settle(page, path);

      const hits = await proseDashes(page);
      const shown = hits.slice(0, 8).map((h) => `  ${h.owner}: ${h.text}`).join('\n');

      if (budget === 0) {
        expect(hits.length, `${path} is at zero and gained prose em dashes:\n${shown}`).toBe(0);
        return;
      }
      expect(
        hits.length,
        hits.length > budget
          ? `${path} gained prose em dashes (${budget} -> ${hits.length}). First few:\n${shown}`
          : `${path} is DOWN to ${hits.length} from ${budget}. Good: lower the number in ROOM_FARM_DEBT to ${hits.length}.`,
      ).toBe(budget);
    });
  }

  test('the farm table walks every registry id the doors route, once', () => {
    const ids = ROUTES
      .filter((r) => r.owner === 'pages/HomePage.tsx' && r.voice !== 'venue')
      .map((r) => navigablePath(r).slice(1))
      .filter((id) => id !== 'towelie');
    expect(ids.length, 'twelve registry ids').toBe(12);
    expect(Object.keys(ROOM_FARM_DEBT).sort()).toEqual([...ids].sort());
  });
});

// Element I on the BAYLA lock ladder card once its pool reads (answer fifteen, item 8).
// Everything is sealed as above except /api/solrpc, which answers. By default it answers
// from a recording of the live pool (fixtures/baylaLadderPool.ts, written by
// scripts/record-bayla-ladder-fixture.mjs): the gate stays hermetic, so a rate-limited
// public RPC cannot turn it red, and the count holds from run to run. With
// EM_DASH_LIVE_POOL=1 the request goes through the preview's proxy to mainnet, so one run
// reads the pool as it stands. Either way the card must show figures it read, or the test
// fails: a card that never read proves nothing. The build has to carry the ladder
// (VITE_BAYLA_LADDER_PROGRAM and VITE_BAYLA_LADDER_POOL), as production's and CI's do.
const LIVE_POOL = process.env.EM_DASH_LIVE_POOL === '1';
// Answer sixteen, ruling 6: the real pool's ledger says where its rewards came from.
const LADDER_FUNDING_LINE = "2,000,000 of this ladder's rewards came from the island's Workshop on 2026-09-24.";

test.describe('element I: the BAYLA lock ladder card, once its pool reads', () => {
  const path = '/earn/bayla';
  test(`${path} reads ${LIVE_POOL ? 'the live pool' : 'the recorded pool'} and carries 0 prose em dashes`, async ({ page }) => {
    test.skip(test.info().project.name !== 'chromium', 'measured on the desktop project only');
    test.slow();
    await page.addInitScript(() => {
      try {
        localStorage.setItem('tegridy-onboarding-seen', '1');
        localStorage.setItem('tegridy_telemetry_consent', 'denied');
        localStorage.setItem('tegridy-bungalow', 'venue');
      } catch { /* private mode */ }
    });
    await page.route('**/api/**', (r) => r.abort());
    await page.route((url) => url.hostname !== 'localhost', (r) => r.abort());
    // Registered last, so it runs first. A call the recording does not hold is aborted like
    // every other read, and named if the card then fails to read.
    const answers: Record<string, unknown> = BAYLA_LADDER_RECORDING.answers;
    const unanswered: string[] = [];
    await page.route('**/api/solrpc', (route) => {
      if (LIVE_POOL) return route.continue();
      let body: unknown = null;
      try { body = route.request().postDataJSON(); } catch { /* not JSON: unanswered */ }
      const calls = (Array.isArray(body) ? body : [body]) as { id?: unknown; method?: unknown; params?: unknown[] }[];
      const keys = calls.map((c) => `${String(c?.method)}:${String(c?.params?.[0])}`);
      if (!keys.every((k) => k in answers)) {
        unanswered.push(...keys);
        return route.abort();
      }
      const replies = calls.map((c, i) => ({ jsonrpc: '2.0', id: c.id, result: answers[keys[i]!] }));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(Array.isArray(body) ? replies : replies[0]),
      });
    });

    await settle(page, path);

    // A build without the ladder serves the closed Streamflow card here, and no ladder.
    if ((await page.getByText(/The lock ladder is live for BAYLA/).count()) === 0) {
      expect(process.env.CI, 'the CI build sets the ladder, as production does, and this build has none').toBeFalsy();
      test.skip(true, 'this build carries no ladder: build with VITE_BAYLA_LADDER_PROGRAM and VITE_BAYLA_LADDER_POOL set');
    }

    // The ledger draws only from a pool that read and stakes BAYLA's own mint, and each
    // figure is a number it read, never the unread mark.
    const ledger = page.locator('section[data-ledger]');
    const why = unanswered.length ? ` (unanswered: ${unanswered.join(', ')})` : '';
    await expect(ledger, `the ladder card did not read its pool${why}`).toHaveCount(1);
    // ledger.tsx's contract: the label, then the value <p>, whose first child is the figure.
    const figure = (label: string) => ledger.getByText(label, { exact: true })
      .evaluate((el) => el.nextElementSibling?.firstElementChild?.textContent ?? '');
    const locked = await figure('BAYLA locked here');
    const vault = await figure('Reward vault');
    expect(locked, 'BAYLA locked here is a figure it read').toMatch(/\d/);
    expect(vault, 'the reward vault is a figure it read').toMatch(/\d/);
    test.info().annotations.push({
      type: 'pool',
      description: `${LIVE_POOL ? 'live' : `recorded at slot ${BAYLA_LADDER_RECORDING.slot}`}: ${locked} BAYLA locked, reward vault ${vault} BAYLA`,
    });
    await expect(ledger.getByText(LADDER_FUNDING_LINE, { exact: true }), 'the ladder line is drawn once').toHaveCount(1);

    const hits = await proseDashes(page);
    const shown = hits.slice(0, 20).map((h) => `  ${h.owner}: ${h.text}`).join('\n');
    expect(hits.length, `${path}, its ladder read, carries prose em dashes:\n${shown}`).toBe(0);
  });
});

// Element I on /pools once its venue reads. The table above seals /api/solrpc, so it walks
// only the branch that cannot read the chain; the live AMM card, the fee sheet with its
// figures and the fee tiers were never measured. Here everything is sealed as on the farms
// except /api/solrpc, which answers from a recording of what /pools reads on load
// (src/lib/solana/cpswap/mainnetVenue.fixture.ts, written by
// scripts/record-pools-venue-fixture.mjs; the unit tests read the same recording). A call
// it does not hold is aborted like every other read, and fails the test by name: with a
// read unanswered, some card would be on its unread branch and the count would be of a
// mixed page. The count holds both ways, like every budget here, and the page must show
// the figures it read, or the test fails: a sheet that never read proves nothing.
// Zero since 2026-10-14: the last one, in the "Deposit a pair" card's small print (the same one
// the sealed branch carried), became a period when the duplicate fee cards went.
const POOLS_LIVE_DEBT: number = 0;

test.describe('element I: /pools, once its venue reads', () => {
  const path = '/pools';
  test(`${path} reads the recorded venue and carries ${POOLS_LIVE_DEBT} prose em dash${POOLS_LIVE_DEBT === 1 ? '' : 'es'}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'chromium', 'measured on the desktop project only');
    test.slow();
    await page.addInitScript(() => {
      try {
        localStorage.setItem('tegridy-onboarding-seen', '1');
        localStorage.setItem('tegridy_telemetry_consent', 'denied');
        localStorage.setItem('tegridy-bungalow', 'venue');
      } catch { /* private mode */ }
    });
    await page.route('**/api/**', (r) => r.abort());
    await page.route((url) => url.hostname !== 'localhost', (r) => r.abort());
    // Registered last, so it runs first.
    const answers: Record<string, unknown> = MAINNET_VENUE_RECORDING.answers;
    const unanswered: string[] = [];
    await page.route('**/api/solrpc', (route) => {
      let body: unknown = null;
      try { body = route.request().postDataJSON(); } catch { /* not JSON: unanswered */ }
      const calls = (Array.isArray(body) ? body : [body]) as { id?: unknown; method?: unknown; params?: unknown[] }[];
      const keys = calls.map((c) => `${String(c?.method)}:${String(c?.params?.[0])}`);
      if (!keys.every((k) => k in answers)) {
        unanswered.push(...keys);
        return route.abort();
      }
      const replies = calls.map((c, i) => ({ jsonrpc: '2.0', id: c.id, result: answers[keys[i]!] }));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(Array.isArray(body) ? replies : replies[0]),
      });
    });

    await settle(page, path);

    // Every read the page made was answered, so no card is on its unread branch: a page
    // that starts asking the chain for something new fails here until it is recorded too.
    expect(
      [...new Set(unanswered)],
      `${path} asked /api/solrpc for something the recording does not hold: add the call to scripts/record-pools-venue-fixture.mjs and run it again`,
    ).toEqual([]);
    // The live branch, from the recording: the venue card, the sheet's figures and both tiers.
    await expect(page.getByRole('region', { name: 'Venue status' }), 'the venue did not read').toContainText('Pools are open');
    // The one rates card (owner, 2026-10-14: the duplicate fee cards dropped), its small print folded.
    const rates = page.getByRole('region', { name: 'Rates' });
    await expect(rates, 'the rates did not read').toContainText('Read from the chain when this page loads');
    await expect(page.locator('[data-testid="fee-tier"][data-state="live"]'), 'the fee tiers did not read').toHaveCount(2);
    // One row per tier: the public tier first, then the launch tier, each with the trade fee it read.
    const paid = await rates.locator('[data-testid="fee-tier"] td:first-of-type .stat-value').allTextContents();
    expect(paid, 'the rates show the public tier and the launch tier').toHaveLength(2);
    for (const figure of paid) expect(figure, 'the trade fee is a figure it read').toMatch(/^\d+(\.\d+)?%$/);
    const traderPays = paid.join(' on the public tier, ') + ' on the launch tier';
    test.info().annotations.push({ type: 'venue', description: `recorded at slot ${MAINNET_VENUE_RECORDING.slot}: trader pays ${traderPays}` });

    const hits = await proseDashes(page);
    const shown = hits.slice(0, 20).map((h) => `  ${h.owner}: ${h.text}`).join('\n');
    if (POOLS_LIVE_DEBT === 0) {
      expect(hits.length, `${path}, its venue read, is at zero and gained prose em dashes:\n${shown}`).toBe(0);
      return;
    }
    expect(
      hits.length,
      hits.length > POOLS_LIVE_DEBT
        ? `${path}, its venue read, gained prose em dashes (${POOLS_LIVE_DEBT} -> ${hits.length}). First few:\n${shown}`
        : `${path}, its venue read, is DOWN to ${hits.length} from ${POOLS_LIVE_DEBT}. Good: lower POOLS_LIVE_DEBT to ${hits.length}.`,
    ).toBe(POOLS_LIVE_DEBT);
  });
});
