/**
 * Between a phone and a computer, every pool row on /earn and in the home page's list shows its
 * whole coin, and no words in a row paint over others. An iPad mini held upright is 768px: there
 * BRAINLET was cut to "BRAINL…" on both lists, and on /earn its chain ran under the terms (and
 * TOWELI's under "Closing: claim only"). At 1024px, an iPad Pro held upright, the home list sits
 * beside the big frame and every word read as one letter ("B."); at 1133px, an iPad mini on its
 * side, BRAINLET and btrumpet were still cut. Call to Arms's row, in its own frame, is held to the
 * same. Measured from rendered boxes, as
 * e2e/tab-label-fit.spec.ts measures tabs, so a new coin with a longer ticker is caught here too.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  test.skip(!['chromium', 'ipad-safari'].includes(test.info().project.name), 'widths between a phone and a computer, in Chrome and in Safari on an iPad');
  await page.addInitScript(() => {
    try {
      localStorage.setItem('tegridy-onboarding-seen', '1');
      localStorage.setItem('tegridy_telemetry_consent', 'denied');
    } catch { /* private mode */ }
  });
});

/** Sub-pixel rounding between two boxes is not paint-over. */
const TOLERANCE_PX = 0.5;

/**
 * Per row: every visible text cut short by its own box, and every two visible things (texts, and
 * drawings such as the ladder's wedge) that paint over each other. Visually hidden text
 * (display:none, or a 1px clipped sr-only box) is not seen, so not counted.
 */
function measureRows(rows: Element[], tolerance: number) {
  const seen = (from: Element | null, row: Element) => {
    for (let el = from; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const box = el.getBoundingClientRect();
      if (cs.overflow === 'hidden' && box.width <= 1 && box.height <= 1) return false;
      if (el === row) break;
    }
    return true;
  };
  const meet = (a: DOMRect, b: DOMRect, t: number) =>
    a.left < b.right - t && b.left < a.right - t && a.top < b.bottom - t && b.top < a.bottom - t;
  return rows.map((row) => {
    // A text that wraps is measured line by line: one box around "Call to / Arms" would cover the
    // "Open" before it on the first line.
    const texts: { text: string; boxes: DOMRect[] }[] = [];
    const cut: string[] = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim();
      const parent = n.parentElement;
      if (!text || !parent || !seen(parent, row)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      texts.push({ text, boxes: [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0) });
      if (getComputedStyle(parent).overflowX !== 'visible' && parent.scrollWidth > parent.clientWidth) cut.push(text);
    }
    const words = texts.map((t) => t.text).join(' ');
    // A drawing paints too: the chain ran under the terms' wedge before it reached their words.
    for (const svg of row.querySelectorAll('svg')) {
      if (seen(svg, row)) texts.push({ text: 'a drawing', boxes: [svg.getBoundingClientRect()] });
    }
    const over: string[] = [];
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        if (texts[i]!.boxes.some((a) => texts[j]!.boxes.some((b) => meet(a, b, tolerance)))) {
          over.push(`"${texts[i]!.text}" over "${texts[j]!.text}"`);
        }
      }
    }
    return { row: words, cut, over };
  });
}

async function expectRowsFit(page: Page, rows: Locator) {
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  const measured = await rows.evaluateAll(measureRows, TOLERANCE_PX);
  expect(measured.length).toBeGreaterThan(0);
  // Every row's faults at once, so one cut word does not hide the next row's overlap.
  const faults = measured.flatMap((m) => [
    ...m.cut.map((t) => `${m.row} — "${t}" is cut short`),
    ...m.over.map((o) => `${m.row} — ${o}`),
  ]);
  expect(faults).toEqual([]);
}

for (const width of [768, 800, 1000, 1024, 1133]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 1024 } });

    // The island's rows, and the venue's own (Call to Arms), drawn with the same row in a frame of
    // their own outside the island's list ([data-venue-pool-block]).
    test('/earn: every pool row shows its whole coin, and nothing in it paints over the rest', async ({ page }) => {
      await page.goto('/earn');
      const island = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Terms' }) }).locator('tbody > tr');
      await expectRowsFit(page, island.or(page.locator('[data-venue-pool-block] tbody > tr')));
    });

    test("the home page's pools: every row shows its whole coin, and nothing in it paints over the rest", async ({ page }) => {
      await page.goto('/');
      const summary = page.locator('summary', { hasText: /pools on the island/i });
      await expect(summary).toBeVisible({ timeout: 30_000 });
      await summary.click();
      const island = page.getByRole('list', { name: 'Pools on the island' }).locator(':scope > li > a');
      await expectRowsFit(page, island.or(page.locator('[data-venue-pool-block] ol > li > a')));
    });
  });
}
