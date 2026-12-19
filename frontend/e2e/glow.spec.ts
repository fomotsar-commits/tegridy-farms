// THE GLOW, end to end (the island, the owner's word 11-20): the first time the venue reads the connected
// wallet past a line, the glow card rises over the page; the title is the line crossed, the reading under it,
// and the green button posts the headline word for word. A line that landed never rises again in this browser.
// Never for a stranger with no wallet, and never below 30°. Every heat read is stubbed at
// /api/aggregator?resource=heat (heat-gate.spec.ts says why a stub that failed collapses to nothing here).
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/wallet';

/** Mirrors the fixture's DEFAULT_ACCOUNT: the wallet the mock connects. */
const WALLET = '0x71be63f3384f5fb98995898a86b02fb2426c5788';
const DAY = 86_400;

function heatPayload({ degrees = 823.9, tier = 'Elder', days = 949 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    address: WALLET, degrees, tier, is_cold: false, held_since_unix: now - 3_600 - days * DAY, as_of_unix: now - 3_600, token_count: 7,
    breakdown: [{ token_address: '0x420698CFdEDdEa6bc78D59bC17798113ad278F9D', chain: 'ethereum', name: 'Towelie', symbol: 'TOWELI', heat_degrees: degrees, first_seen_at_unix: now - days * DAY, last_transfer_at_unix: now - 30 * DAY }],
  };
}
async function stubHeat(page: Page, body: unknown): Promise<void> {
  await page.route('**/api/aggregator**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('resource') !== 'heat') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}
const card = (page: Page) => page.getByTestId('glow-card');

test('an Elder connects: the glow rises once, the line is the title, the post is the headline word for word', async ({ page, walletMock }) => {
  await stubHeat(page, heatPayload());
  await walletMock.connect();
  await page.goto('/');
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('glow-title')).toHaveText('800°. Elder.');
  await expect(page.getByTestId('glow-under')).toHaveText('You read 823.9° · 949 days held');
  const text = `800°. Elder on Jungle Bay Island.\n949 days held. Nobody can buy a day. https://memetics.wtf/card/${WALLET}`;
  await expect(page.getByTestId('glow-share')).toHaveAttribute('href', `https://x.com/intent/post?text=${encodeURIComponent(text)}`);
  // The top line lights the card, and the landing marks the line seen.
  await expect(card(page)).toHaveAttribute('data-glow', 'lit', { timeout: 10_000 });
  await expect.poll(() => page.evaluate((w) => localStorage.getItem(`memetics.glow.${w}`), WALLET), { timeout: 10_000 }).toBe('800');
  await page.getByTestId('glow-back').click();
  await expect(card(page)).toHaveCount(0);
  // The next visit reads the same line: nothing rises.
  await page.reload();
  // The review of #1395: no fixed wait. Bayla's line reads the same store the card does, so once it carries the
  // reading the card has made its choice in that same render.
  await expect(page.getByTestId('bayla-line')).toContainText('823.9', { timeout: 30_000 });
  await expect(card(page)).toHaveCount(0);
});

test('a stranger with no wallet never meets it, even reading a wallet past a line', async ({ page, walletMock: _w }) => {
  await stubHeat(page, heatPayload());
  // The shared read (`/read/<address>` lands here): the reading is a pasted wallet's, never the visitor's own.
  await page.goto(`/?heat=${WALLET}`);
  // The barrier is the reading on the heat card: a stranger's shared read never reaches Bayla's line
  // (owner, 12-02; island-forty-small.spec.ts), so her line no longer carries the number.
  await expect(page.locator('main#main-content').getByText('949', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card(page)).toHaveCount(0);
});

test('below 30° there is no line to cross', async ({ page, walletMock }) => {
  await stubHeat(page, heatPayload({ degrees: 12.4, tier: 'Drifter', days: 9 }));
  await walletMock.connect();
  await page.goto('/');
  await expect(page.getByTestId('bayla-line')).toContainText('12.4', { timeout: 30_000 });
  await expect(card(page)).toHaveCount(0);
});

// The post carries the moment (answer forty-one): on a phone, Share on X hands the share sheet the glow's GIF from the
// island's maker (kind "glow"), asked by the wallet and the line crossed, with the post's words. The island's answer is
// stubbed here (a 1 by 1 GIF); a computer saves the GIF and opens X's composer (GlowCard.test.tsx).
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
test('a phone shares the glow’s GIF with the post', async ({ page, walletMock, isMobile }) => {
  test.skip(!isMobile, 'a phone’s share sheet');
  await stubHeat(page, heatPayload());
  const asked: string[] = [];
  await page.route('**/share/moment/glow-*.gif', async (route) => {
    asked.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 200, contentType: 'image/gif', body: GIF });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __shared: { text?: string; names: string[]; types: string[] }[] };
    w.__shared = [];
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      value: async (d: ShareData) => {
        w.__shared.push({ text: d.text, names: (d.files ?? []).map((f) => f.name), types: (d.files ?? []).map((f) => f.type) });
      },
      configurable: true,
    });
  });
  await walletMock.connect();
  await page.goto('/');
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => asked, { timeout: 10_000 }).toEqual([`/share/moment/glow-${WALLET}-800.gif`]);
  await page.getByTestId('glow-share').click();
  const text = `800°. Elder on Jungle Bay Island.\n949 days held. Nobody can buy a day. https://memetics.wtf/card/${WALLET}`;
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared), { timeout: 10_000 })
    .toEqual([{ text, names: ['memetics-finance-glow-elder.gif'], types: ['image/gif'] }]);
});

// THE FIT (answer forty-one). Green's walk of 11-29: on an iPhone 15 the Elder's card ran a little past the screen, so
// "Back to the room" sat just below the fold and the card scrolled. The whole card and its Back stand inside the screen
// on every device this suite walks: at rest, and on a phone with the line under Share on X ("Getting your GIF…") while the
// island is still making the GIF. Once as the suite runs (reduced motion, as the owner's phone asks) and once with motion.
for (const motion of ['reduce', 'no-preference'] as const) {
  test.describe(`motion: ${motion}`, () => {
    test.use({ contextOptions: { reducedMotion: motion } });
    test('the whole card and its Back stand inside the screen', async ({ page, walletMock, isMobile }) => {
      await stubHeat(page, heatPayload());
      // The island is still making the GIF: its answer never comes here, so a tap on a phone shows the line under the button.
      await page.route('**/share/moment/glow-*.gif', () => {});
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
        Object.defineProperty(navigator, 'share', { value: async () => undefined, configurable: true });
      });
      await walletMock.connect();
      await page.goto('/');
      await expect(card(page)).toHaveAttribute('data-glow', 'lit', { timeout: 30_000 });
      const foot = async () => {
        const vh = page.viewportSize()!.height;
        const c = (await card(page).boundingBox())!;
        const back = (await page.getByTestId('glow-back').boundingBox())!;
        return { top: Math.round(c.y), card: Math.round(c.y + c.height), back: Math.round(back.y + back.height), vh };
      };
      const rest = await foot();
      expect(rest.top, 'the card’s top').toBeGreaterThanOrEqual(0);
      expect(rest.card, `the card’s foot on a ${rest.vh} px screen`).toBeLessThanOrEqual(rest.vh);
      if (!isMobile) return; // a computer saves the GIF and opens X's composer; the line under the button is a phone's
      await page.getByTestId('glow-share').click();
      await expect(page.getByTestId('glow-moment-note')).toHaveText('Getting your GIF…');
      const noted = await foot();
      expect(noted.card, `the card’s foot with the line under the button, on a ${noted.vh} px screen`).toBeLessThanOrEqual(noted.vh);
      expect(noted.back, 'Back to the room').toBeLessThanOrEqual(noted.vh);
    });
  });
}
