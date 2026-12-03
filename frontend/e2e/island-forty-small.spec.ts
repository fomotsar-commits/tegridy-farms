// The island's answer forty §7, the two small ones, on the production build.
// F: /read/<address> lands a stranger on the home with the sharer's reading in it. The card says
// whose it is above the number and asks for the visitor's own wallet (owner: "take it").
// E: on the marketplace, the seven island collections that count toward heat each carry one mark,
// "Counts toward your heat.", on their own page (owner: yes to the words). Heat reads are stubbed.
import { test, expect, type Page } from '@playwright/test';
import { gotoNakamigos } from './fixtures/routes';

const SHARER = '0x71be63f3384f5fb98995898a86b02fb2426c5788';
const MARK = 'Counts toward your heat.';

async function stubHeat(page: Page): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await page.route('**/api/aggregator**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('resource') !== 'heat') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        address: SHARER, degrees: 823.9, tier: 'Elder', is_cold: false,
        held_since_unix: now - 3_600 - 949 * 86_400, as_of_unix: now - 3_600, token_count: 1,
        breakdown: [{ token_address: '0x420698CFdEDdEa6bc78D59bC17798113ad278F9D', chain: 'ethereum', name: 'Towelie', symbol: 'TOWELI', heat_degrees: 823.9, first_seen_at_unix: now - 949 * 86_400, last_transfer_at_unix: now - 30 * 86_400 }],
      }),
    });
  });
}

test('a shared read says whose reading it is, and asks for the visitor’s own wallet', async ({ page }) => {
  await stubHeat(page);
  await page.goto(`/read/${SHARER}?h=823.90`);
  await expect(page).toHaveURL(new RegExp(`/\\?heat=${SHARER}$`));
  const main = page.locator('main#main-content');
  const whose = main.getByRole('heading', { name: "0x71be63...6c5788's reading" });
  await expect(whose).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText('Not yours?')).toBeVisible();
  // The first words on the screen are Bayla's: she keeps her landing words, never the sharer's number.
  await expect(page.getByTestId('bayla-line')).toContainText('Your held time already has a number.');
  await expect(page.getByTestId('bayla-line')).not.toContainText('823.9');
  // Whose it is sits above the number it names.
  const days = main.getByText('949', { exact: true }).first();
  await expect(days).toBeVisible();
  expect((await whose.boundingBox())!.y).toBeLessThan((await days.boundingBox())!.y);

  // The only one-press road to the visitor's own number takes a thumb: 44 px tall, as drawn ~19.
  // Measured edge to edge by hit-testing; a 42 px control proves the measure can say no. Polled:
  // a loaded run once caught the card mid-render (0 px), and 43.5 px never reaches 44.
  const ask = main.getByRole('button', { name: 'Read your own wallet' });
  await ask.scrollIntoViewIfNeeded();
  const measure = () => page.evaluate((name) => {
    const tall = (el: Element): number => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hits = (at: number) => document.elementFromPoint(x, at)?.closest('button') === el;
      let up = 0;
      let down = 0;
      while (up < 80 && hits(y - up - 0.25)) up += 0.25;
      while (down < 80 && hits(y + down + 0.25)) down += 0.25;
      return up + down;
    };
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
    const probe = document.createElement('button');
    probe.style.cssText = 'position:fixed;left:8px;top:300px;width:120px;height:42px;z-index:2147483647';
    document.body.append(probe);
    const small = tall(probe);
    probe.remove();
    return [tall(button), small] as const;
  }, 'Read your own wallet');
  const [, control] = await measure();
  expect(control, 'the measure cannot see a 42 px button').toBeGreaterThan(40);
  expect(control).toBeLessThan(44);
  await expect.poll(async () => (await measure())[0], { message: 'the press is under 44 px tall', timeout: 10_000 }).toBeGreaterThanOrEqual(44);

  await ask.click();
  const field = main.getByRole('textbox', { name: /Wallet address to read Heat for/ });
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await expect(whose).toHaveCount(0);
  await expect(main.getByText('949', { exact: true })).toHaveCount(0);
});

test('the marketplace: one mark on each of the seven collections’ own pages, none on the others', async ({ page }) => {
  test.slow(); // ten pages in one test
  await gotoNakamigos(page);
  // The landing's cards stay as they are: /nakamigos is at its word ceiling (word-budget.spec.ts).
  await expect(page.locator('main').getByText(MARK, { exact: true })).toHaveCount(0);
  const seven = ['gnssart', 'junglebaygoldcards', 'junglebaymemes', 'memeticseeds', 'junglets', 'bojungles', 'raretowelie'];
  for (const [slug, marks] of [...seven.map((s) => [s, 1] as const), ['junglebay', 0], ['nakamigos', 0]] as const) {
    await page.goto(`/nakamigos/${slug}`);
    await expect(page.locator('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('main').getByText(MARK, { exact: true }), slug).toHaveCount(marks);
  }
});
