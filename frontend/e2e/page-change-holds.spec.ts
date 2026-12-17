// Island answer forty §6 D (the owner, 2026-11-12: "still has glitch"). From the home, a tap on Add showed the
// bars over an empty dark screen, then a strip over a loading ring, while the next page's code arrived. The old
// page now stays on screen until the next one's code is all here. Production build, a phone; the code is held
// half a second, as a phone's fetch.
import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const CHUNK = /\/assets\/.*\.(js|css)(\?.*)?$/;

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(!['mobile-chrome', 'iphone-safari'].includes(testInfo.project.name), 'the phone bar: phones only');
  // Nothing outside answers, and /api says so at once: the page change is what is under test.
  await page.context().route((url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.context().route('**/api/**', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.addInitScript(() => {
    try {
      localStorage.setItem('tegridy-onboarding-seen', '1');
    } catch {
      /* private mode */
    }
  });
});

test('a tap on Add keeps the home on screen until the pools page is here, with nothing drawn between', async ({ page }) => {
  await page.goto('/');
  const add = page.locator('nav[aria-label="Main navigation"]').getByRole('link', { name: 'Add' });
  await add.waitFor({ timeout: 30_000 });
  await expect(page.locator('#main-content [data-route-loading]')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('#main-content h1').first()).toBeVisible();

  await page.route(CHUNK, async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  // Every commit is seen before it is painted: an observer's callback runs in the microtask after it.
  await page.evaluate(() => {
    const main = document.querySelector('#main-content') as HTMLElement;
    const w = window as unknown as { __shown: string[] };
    w.__shown = [];
    const look = () => {
      const now = main.querySelector('#pools-panel')
        ? main.querySelector('[data-route-loading]') ? 'pools page loading' : 'pools'
        : main.querySelector('[data-route-loading]')
          ? 'fallback'
          : main.innerText.trim().length < 20
            ? 'empty'
            : 'home';
      if (w.__shown[w.__shown.length - 1] !== now) w.__shown.push(now);
    };
    look();
    new MutationObserver(look).observe(main, { childList: true, subtree: true, characterData: true });
  });

  await add.click();
  // The press shows at once: its word is lit over the home, which stays until the pools page is here.
  await expect(add).toHaveAttribute('aria-current', 'page', { timeout: 300 });
  await expect(page.locator('#main-content h1').first()).toHaveText(/MEMETICS\.FINANCE/i);
  await expect(page).toHaveURL(/\/pools$/);
  await expect(page.locator('#pools-panel').getByRole('heading', { name: 'Liquidity pools.' })).toBeVisible({ timeout: 30_000 });
  const shown = await page.evaluate(() => (window as unknown as { __shown: string[] }).__shown);
  expect(shown).toEqual(['home', 'pools']);
});

// Review of #1416: the router writes the change's history entry at the press. Taking it back by replacing that
// entry left two of this page, and the next Back seemed to do nothing.
test('the page’s own word takes back a change on its way, and Back then leaves the page', async ({ page }) => {
  await page.goto('/');
  const bar = page.locator('nav[aria-label="Main navigation"]');
  const earn = bar.getByRole('link', { name: 'Earn' });
  await earn.waitFor({ timeout: 30_000 });
  await earn.click();
  // The address changes at the press; the page on screen is Earn only once its heading is drawn.
  const heading = page.locator('#main-content h1').first();
  await expect(heading).toHaveText(/^Earn/, { timeout: 30_000 });

  // The pools page's code is held until Earn has been pressed, so that press always comes while the change is on
  // its way. A fixed delay raced the press: a phone's click waits for two still frames, and on a slow WebKit the
  // code arrived first, which made the press a plain visit to Earn.
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route(CHUNK, async (route) => {
    await Promise.race([held, new Promise((r) => setTimeout(r, 20_000))]);
    await route.continue();
  });
  await bar.getByRole('link', { name: 'Add' }).click();
  await expect(page).toHaveURL(/\/pools$/);
  await expect(heading).toHaveText(/^Earn/);
  await earn.click();
  await expect(page).toHaveURL(/\/earn$/);
  // The pools page's code arrives and changes nothing: the change was taken back.
  release();
  await page.waitForTimeout(2_500);
  await expect(page).toHaveURL(/\/earn$/);
  await expect(page.locator('#pools-panel')).toHaveCount(0);
  await expect(earn).toHaveAttribute('aria-current', 'page');

  await page.goBack();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
});
