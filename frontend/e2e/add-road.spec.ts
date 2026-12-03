// THE ADD ROAD (island answer forty, §3 piece 2 and §6 A). The owner, 11-28, after he tapped Add on his
// phone: "when going to add liquidity, the way it displays current positions makes it not intuitive to find
// the actual pools to add to". A wallet that holds an island coin taps Add in the bottom bar and lands on
// that coin's floor: its room with the Add sheet open, Bayla's line in it saying the brick there is dark.
// A stranger's Add still opens /pools.
//
// Every read is fixed. The heat answer is the island's reading of the test wallet: one row, $BAYLA held.
// /api/solrpc answers the wallet's share in her pool with none (getTokenAccountsByOwner by its share
// token), the ladder from its recording, and aborts the rest.
//
// MUTATION CHECK: in src/lib/navConfig.ts drop `heldTo: addRoute,` from Add: the first test fails, its
// Add staying /pools. In src/lib/baylaLine.ts make the dark-brick line's `i.brick === 'dark'` false: it
// fails at her line.
import { test, expect, type Page } from '@playwright/test';
import { BAYLA_LADDER_RECORDING } from './fixtures/baylaLadderPool';
import { CONNECT_ONLY_WALLET_ADDRESS, CONNECT_ONLY_WALLET_NAME, installConnectOnlySolanaWallet } from './fixtures/solanaConnectOnlyWallet';

test.use({ serviceWorkers: 'block' });

const BAYLA_MINT = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const DAY = 86_400;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('tegridy-onboarding-seen', '1');
      localStorage.setItem('tegridy_telemetry_consent', 'denied');
    } catch { /* private mode */ }
  });
});

/** The island's reading of the test wallet: 12.50°, a Drifter, under THE GLOW's first line (Observer, 30°) so no card rises; one row, $BAYLA held for a month. */
function heatPayload() {
  const now = Math.floor(Date.now() / 1000);
  return {
    address: CONNECT_ONLY_WALLET_ADDRESS, degrees: 12.5, tier: 'Drifter', is_cold: false,
    held_since_unix: now - 30 * DAY, as_of_unix: now - 3_600, token_count: 1,
    breakdown: [{ token_address: BAYLA_MINT, chain: 'solana', name: 'Bayla', symbol: 'BAYLA', heat_degrees: 12.5, first_seen_at_unix: now - 30 * DAY, last_transfer_at_unix: now - 30 * DAY }],
  };
}

type Call = { id?: unknown; method?: unknown; params?: unknown[] };

/** Returns how many times the wallet's share in a pool was asked for. */
async function fixReads(page: Page): Promise<{ shareReads: () => number }> {
  let shareReads = 0;
  await page.route('**/api/aggregator**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('resource') !== 'heat') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(heatPayload()) });
  });
  const recorded: Record<string, unknown> = BAYLA_LADDER_RECORDING.answers;
  await page.route('**/api/solrpc', (route) => {
    let body: unknown = null;
    try { body = route.request().postDataJSON(); } catch { /* not JSON: unanswered */ }
    const calls = (Array.isArray(body) ? body : [body]) as Call[];
    const results: unknown[] = [];
    for (const c of calls) {
      const filter = c?.params?.[1] as { mint?: unknown } | undefined;
      if (c?.method === 'getTokenAccountsByOwner' && c.params?.[0] === CONNECT_ONLY_WALLET_ADDRESS && typeof filter?.mint === 'string') {
        shareReads += 1;
        results.push({ context: { slot: 1 }, value: [] });
        continue;
      }
      const key = `${String(c?.method)}:${String(c?.params?.[0])}`;
      if (!(key in recorded)) return route.abort();
      results.push(recorded[key]);
    }
    const replies = calls.map((c, i) => ({ jsonrpc: '2.0', id: c.id, result: results[i] }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Array.isArray(body) ? replies : replies[0]) });
  });
  return { shareReads: () => shareReads };
}

const topBarConnect = (page: Page) => page.getByRole('banner').getByRole('button', { name: 'Connect wallet' });
const solanaRow = (page: Page) => page.getByRole('dialog').getByRole('button', { name: /^Solana/ });
const solanaList = (page: Page) => page.getByRole('dialog', { name: /on Solana to continue/ });
const barAdd = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Add', exact: true });

test.describe('the add road at 390', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a wallet that holds $BAYLA: Add opens her floor with the Add sheet up, and her line says the brick is dark', async ({ page, context }) => {
    test.slow();
    await installConnectOnlySolanaWallet(context);
    const reads = await fixReads(page);
    await page.goto('/');
    await expect(topBarConnect(page)).toBeVisible({ timeout: 30_000 });
    // A stranger's Add, before the wallet: the pools list.
    await expect(barAdd(page)).toHaveAttribute('href', '/pools');
    await topBarConnect(page).click();
    await solanaRow(page).click();
    await solanaList(page).getByRole('button', { name: new RegExp(CONNECT_ONLY_WALLET_NAME) }).click();
    // The reading lands in Bayla's line, and the bar's Add follows it.
    await expect(page.getByTestId('bayla-line-text')).toContainText('12.50°', { timeout: 30_000 });
    await expect(barAdd(page)).toHaveAttribute('href', '/bayla?sheet=add');

    await barAdd(page).click();
    await expect(page).toHaveURL(/\/bayla\?sheet=add$/);
    await expect(page.getByTestId('action-sheet')).toBeVisible({ timeout: 30_000 });
    // Her line over the room the sheet rose on. The sheet quotes the same line once its form has read the pool
    // (unit tests: BaylaLine.brick.test.tsx; the pool's reads are refused here).
    await expect(page.getByTestId('bayla-line-text')).toHaveText("Your brick in $BAYLA's floor is dark.", { timeout: 30_000 });
    expect(reads.shareReads()).toBeGreaterThanOrEqual(1);
  });

  test('a stranger’s Add opens the pools list, and nothing asks for a share', async ({ page }) => {
    const reads = await fixReads(page);
    await page.goto('/');
    await expect(barAdd(page)).toHaveAttribute('href', '/pools', { timeout: 30_000 });
    await barAdd(page).click();
    await expect(page).toHaveURL(/\/pools$/);
    expect(reads.shareReads()).toBe(0);
  });
});
