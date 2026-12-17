import { test, expect, type Page, type Route } from '@playwright/test';

// A TAB LEFT OPEN ACROSS A DEPLOY runs a build the host no longer serves: the next file
// it loads on demand is answered with the app's HTML page and status 200, which the
// browser refuses as a script. lib/staleBuild.ts reloads the tab once when the host's
// own page names another build. The deploy is played with stubs: the lazy file answers
// as a missing asset does, and the host's page names an entry this tab is not running.

test.use({ serviceWorkers: 'block' });

/** What the host answers for an asset name it no longer has (frontend/vercel.json's last rewrite). */
const MISSING_ASSET = {
  status: 200,
  contentType: 'text/html; charset=utf-8',
  body: '<!doctype html><html><head><title>memetics.finance</title></head><body><div id="root"></div></body></html>',
};
/** The host's page after a deploy: it names an entry script this tab is not running. */
const NEXT_BUILD_PAGE = {
  status: 200,
  contentType: 'text/html; charset=utf-8',
  body: '<!doctype html><html><head><script type="module" crossorigin src="/assets/index-NEXTBUILD.js"></script></head><body><div id="root"></div></body></html>',
};

const POOLS_CHUNK = '**/assets/PoolsPage-*.js';
const HOST_PAGE = '**/index.html';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('tegridy-onboarding-seen', '1');
      localStorage.setItem('tegridy_telemetry_consent', 'denied');
    } catch { /* private mode */ }
  });
});

/** Counts document loads: 1 after goto, one more for every reload. A tab press is not one. */
function countLoads(page: Page) {
  const seen = { loads: 0 };
  page.on('load', () => {
    seen.loads += 1;
  });
  return seen;
}

/**
 * The Ethereum form, and the press that opens the /pools page from it: since 2026-10-15
 * that is the Pools network drop-down, then Solana (the strip lists one network's tabs). Either
 * way it is an in-app route change that lazy-loads PoolsPage.
 */
async function openLiquidity(page: Page) {
  await page.goto('/liquidity');
  const network = page.getByRole('button', { name: /^Pools network: / });
  await expect(network).toBeVisible({ timeout: 30_000 });
  return {
    click: async () => {
      await network.click();
      await page.getByRole('option', { name: /Solana/ }).click();
    },
  };
}

/** Where this tab's build keeps its files: the host's own files under names the next build never uses. */
const OLD_BUILD = '/assets/old/';
const runningEntry = (page: Page) =>
  page.evaluate(() => document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null);

test('the tab reloads once to the address it was going to, and the page is there', async ({ page }) => {
  // The reloaded page must ask for names the tab never held, as after a real deploy: WebKit
  // gives a reloaded page what it already holds for a name, so one name cannot fail, then load.
  // The tab's first page names its files under OLD_BUILD; the host's real page names /assets/.
  await page.route('**/liquidity', async (route: Route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const served = await route.fetch();
    const headers = { ...served.headers() };
    delete headers['content-length'];
    const body = (await served.text()).replace(/(src|href)="\/assets\//g, `$1="${OLD_BUILD}`);
    return route.fulfill({ response: served, headers, body });
  });
  await page.route(`**${OLD_BUILD}**`, async (route: Route) => {
    const url = route.request().url();
    if (/\/PoolsPage-[^/]*\.js$/.test(url)) return route.fulfill(MISSING_ASSET);
    return route.fulfill({ response: await route.fetch({ url: url.replace(OLD_BUILD, '/assets/') }) });
  });
  const seen = countLoads(page);
  const tab = await openLiquidity(page);
  expect(seen.loads).toBe(1);
  expect(await runningEntry(page)).toMatch(/^\/assets\/old\/index-/);

  await tab.click();
  // The reload first: every network's pools page has this same heading, so the page being left shows it too.
  await expect.poll(() => seen.loads, { timeout: 30_000 }).toBe(2);

  // The page's own heading, drawn by the app: the reloaded page's HTML already shows the same words
  // (e2e/pools-first-frame.spec.ts), before it has finished loading and before the app has run.
  const drawn = page.locator('main#main-content:not(:has([aria-busy="true"]))');
  await expect(drawn.getByRole('heading', { level: 1, name: 'Liquidity pools.' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/pools$/);
  expect(seen.loads).toBe(2);
  expect(await runningEntry(page)).toMatch(/^\/assets\/index-/);
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});

test('a reload that lands on the same build is not tried again: a notice and a Refresh button', async ({ page }) => {
  await page.route(POOLS_CHUNK, (route: Route) => route.fulfill(MISSING_ASSET));
  await page.route(HOST_PAGE, (route: Route) => route.fulfill(NEXT_BUILD_PAGE));
  const seen = countLoads(page);
  const tab = await openLiquidity(page);

  await tab.click();

  const notice = page.getByRole('alert').filter({ hasText: 'The site was updated' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText('Refresh the page to load the new version.');
  await expect(page).toHaveURL(/\/pools$/);
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  // One reload by itself, and no more however long the tab sits there.
  expect(seen.loads).toBe(2);
  await page.waitForTimeout(2_000);
  expect(seen.loads).toBe(2);

  // The button is the visitor's own reload. Still on the old build, it ends at the notice again.
  await notice.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => seen.loads, { timeout: 30_000 }).toBe(3);
  await expect(page.getByRole('alert').filter({ hasText: 'The site was updated' })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  expect(seen.loads).toBe(3);
});

test('a lazy load that fails while the host still serves this build is not called an update', async ({ page }) => {
  // Only the file fails. /index.html is the real one and names the entry this tab runs.
  await page.route(POOLS_CHUNK, (route: Route) => route.fulfill(MISSING_ASSET));
  const seen = countLoads(page);
  const tab = await openLiquidity(page);

  await tab.click();

  await expect(page.getByText('Something went wrong')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('The site was updated')).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(seen.loads).toBe(1);
});

test('a part outside the page area that fails to load gets the same notice', async ({ page, viewport }) => {
  // The route-change glitch loads on the first press between two pages off the LP road,
  // outside AppLayout's boundary, so App.tsx's own boundary catches it and replaces the
  // whole app area. A phone never loads it (owner, 2026-10-25), so nothing fails there.
  test.skip((viewport?.width ?? 1280) < 768, 'no route glitch on a phone');
  await page.route('**/assets/GlitchTransition-*.js', (route: Route) => route.fulfill(MISSING_ASSET));
  await page.route(HOST_PAGE, (route: Route) => route.fulfill(NEXT_BUILD_PAGE));
  const seen = countLoads(page);
  await page.goto('/island');
  // The bar's Earn word, /island to /earn: neither is on the LP road.
  const lock = page.locator('nav[aria-label="Main navigation"]:visible a', { hasText: /^Earn$/ }).first();
  await expect(lock).toHaveAttribute('href', '/earn', { timeout: 30_000 });
  const tab = { click: () => lock.click() };
  // This tab has already reloaded itself away from this build once.
  await page.evaluate(() => {
    const running = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute('src');
    sessionStorage.setItem('tegridy-stale-build-reload', JSON.stringify({ from: running, at: Date.now() }));
  });

  await tab.click();

  const notice = page.getByRole('alert').filter({ hasText: 'The site was updated' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  expect(seen.loads).toBe(1);
});
