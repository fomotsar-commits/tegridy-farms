/**
 * AUDIT R081 — Stake / claim / unstake happy path (only h1 regex before).
 *
 * /farm hosts: TOWELI staking and LP farming. TOWELI staking v1 is closing (owner,
 * 2026-10-30): the site takes no new stakes into it, so the Anvil legs open their
 * position on the fork (openToweliStakeOnFork) and drive what the site still does
 * with one: show it, claim, and exit (an early exit here, the lock still running).
 *
 * Mock-mode covers UI structure (gate, inputs, CTAs). Anvil-mode covers the
 * full state-changing flow. See swap.spec.ts for why the anvil gate lives
 * INSIDE the test rather than in describe scope.
 */
import {
  test, expect, expectTxReceipt, anvilRpc, openToweliStakeOnFork,
  blindReceiptReads, expectMinedSuccessfully, expectUnconfirmedToast, forkTxCount, recordToasts,
} from './fixtures/wallet';
import { PENALTY_COPY } from '../src/lib/copy';
import { getChainLabel } from '../src/lib/explorer';

const onAnvil = !!process.env.ANVIL_RPC_URL;

/** 100 TOWELI for 90 days: a running lock, so the exit the card offers is the early one. */
const STAKE_WEI = 100n * 10n ** 18n;
const LOCK_90D = 90 * 86_400;

/** The early exit, opened and confirmed. Its confirm auto-dismisses after 5 s. */
async function earlyExit(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${PENALTY_COPY.earlyExitLabel} \\(25%\\)$`, 'i') }).click();
  await page.getByRole('button', { name: new RegExp(`^pay the ${PENALTY_COPY.earlyExitLabel}$`, 'i') }).click();
}

test.describe('Stake surface', () => {
  test('disconnected /farm shows the connect prompt', async ({ page, walletMock: _w }) => {
    await page.goto('/earn/toweli');
    // Disconnected, /farm renders no page h1 at all — the whole surface is
    // replaced by the ConnectPrompt region. The old assertion here read
    // `h1` for /farm|stake/ and would have failed the moment it was allowed
    // to run.
    await expect(page.getByRole('region', { name: /wallet connection required/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /connect wallet/i }).first()).toBeVisible();
  });

  test('connected /farm renders staking + LP farming surfaces', async ({ page, walletMock }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await walletMock.connect();
    await page.goto('/earn/toweli');
    await expect(page.locator('h1')).toContainText(/farm/i);
    await expect(page.getByRole('heading', { name: /toweli staking v1/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /lp farming/i })).toBeVisible();
    // The connect gate must be GONE — see the handshake note in swap.spec.ts.
    await expect(page.getByRole('region', { name: /wallet connection required/i })).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test('v1 takes no new stakes: the card says why and has no amount field', async ({ page, walletMock }) => {
    await walletMock.connect();
    await page.goto('/earn/toweli');

    await expect(page.getByRole('heading', { name: /^beta is over$/i })).toBeVisible();
    await expect(page.getByTestId('staking-v1-closed')).toContainText(/takes no new stakes/i);
    await expect(page.getByRole('textbox', { name: /amount of toweli to stake/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(stake & lock|approve toweli)/i })).toHaveCount(0);
  });

  test('a v1 position shows Claim and its exit, and no way to add to it (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    test.setTimeout(120_000);

    // ISOLATED WALLET. A position is exactly what breaks the /farm render specs (the
    // card swaps its closed line for "Your Position"), so this spends from an account
    // only this test uses.
    const account = await walletMock.useIsolatedForkAccount();
    await openToweliStakeOnFork(account, STAKE_WEI, LOCK_90D);
    await walletMock.connect(account);
    await page.goto('/earn/toweli');

    // The card's heading flips to "Your Position" on `pos.hasPosition`, read from the chain.
    await expect(
      page.getByRole('heading', { name: /^Your Position$/i }),
      'a position was opened on the fork but the staking card does not show it.',
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: /^beta is over$/i })).toBeVisible();

    // Claim and the exit stay; nothing that adds to a v1 position does.
    await expect(page.getByRole('button', { name: /^claim rewards$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(PENALTY_COPY.earlyExitLabel, 'i') })).toBeVisible();
    await expect(page.getByRole('button', { name: /extend lock/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /enable auto-max lock/i })).toHaveCount(0);
  });

  test('an exit whose receipt cannot be read is not reported as a failure (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    // `useFarmActions` once said "Transaction failed" with no description for an
    // unreadable receipt. Telling someone their exit failed when it landed invites a
    // second one. This was the stake leg; the site takes no v1 stakes now, so it rides
    // the exit, which shares the same receipt path.
    test.setTimeout(180_000);

    const account = await walletMock.useIsolatedForkAccount();
    await openToweliStakeOnFork(account, STAKE_WEI, LOCK_90D);
    await walletMock.connect(account);
    await page.goto('/earn/toweli');
    await expect(page.getByRole('heading', { name: /^Your Position$/i })).toBeVisible({ timeout: 30_000 });

    const blind = await blindReceiptReads(page);
    const toasts = await recordToasts(page);
    const sent = forkTxCount(page);
    await earlyExit(page);

    // FIRST, WHAT HAPPENED ON CHAIN: the exit succeeded. Read off the node, not the DOM.
    const hash = await expectMinedSuccessfully(page, 'early exit', sent);
    await expect
      .poll(() => blind.receiptsAskedFor().map((h) => h.toLowerCase()).includes(hash), {
        timeout: 30_000,
        message: 'the app never asked for THIS transaction\'s receipt, so nothing was blinded and this leg proves nothing.',
      })
      .toBe(true);

    await expectUnconfirmedToast(page, toasts, 'early exit with an unreadable receipt');

    // And the exit really did land: the position is gone, read through reads that were
    // never blinded, and the card is back to the closed line.
    await expect(
      page.getByRole('heading', { name: /toweli staking v1/i }),
      'the exit was mined successfully but the card still shows a position — ' +
        'then the transaction under test was not the exit.',
    ).toBeVisible({ timeout: 60_000 });
  });

  test('an exit receipt shares as the receipt, with its card image on the clipboard (Anvil only)', async ({ page, walletMock, context }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    // The card image is drawn by html2canvas in a REAL browser, which no unit test can
    // run: jsdom has no canvas and computes no Tailwind CSS. html2canvas 1.4 threw on
    // the oklab()/lab() colors Tailwind v4 computes for the status badge, so the image
    // never rendered and Copy Image quietly fell back to text. This leg is the only
    // place that failure shows.
    test.setTimeout(150_000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    // The X window is answered locally: this leg reads what was sent, not x.com.
    // Anchored to the exact intent the receipt opens (CodeQL js/regex/missing-regexp-anchor).
    const intents: string[] = [];
    await context.route(/^https:\/\/twitter\.com\/intent\/tweet\?/, (route) => {
      intents.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' });
    });

    // This was the stake receipt; the site takes no v1 stakes now, so it is the exit's.
    const account = await walletMock.useIsolatedForkAccount();
    await openToweliStakeOnFork(account, STAKE_WEI, LOCK_90D);
    await walletMock.connect(account);
    await page.goto('/earn/toweli');
    await expect(page.getByRole('heading', { name: /^Your Position$/i })).toBeVisible({ timeout: 30_000 });
    await earlyExit(page);
    await expectTxReceipt(page, 'early exit');

    // The receipt waits for two confirmations; the fork mines only on a transaction.
    const receipt = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /share to x/i }) });
    await anvilRpc('evm_mine');
    await anvilRpc('evm_mine');
    await expect(receipt.getByText('Confirmed', { exact: true })).toBeVisible({ timeout: 30_000 });

    await receipt.getByRole('button', { name: /share to x/i }).click();
    await expect.poll(() => intents.length, { timeout: 15_000, message: 'Share to X opened no X window' }).toBeGreaterThan(0);
    const text = new URL(intents[0] ?? '').searchParams.get('text') ?? '';
    expect(text).toContain('MEMETICS.FINANCE');
    // What came BACK, read off the EarlyWithdrawn log: 100 staked, 25 to the treasury.
    expect(text).toMatch(/^Withdrawn: 75\.0000 TOWELI$/m);
    expect(text).toMatch(/^Tx: https?:\/\/\S+\/tx\/0x[0-9a-f]{64}$/m);
    // The mention and the room's tag close the post; /earn/toweli is the TOWELI room.
    expect(text.split('\n').at(-1)).toBe('@JungleBayAC #TOWELI');

    await expect(
      receipt.getByTestId('receipt-share-hint'),
      'the card image did not reach the clipboard: the render failed in a real browser',
    ).toContainText(/Receipt image copied/i, { timeout: 15_000 });
    const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => i.types));
    expect(types).toContain('image/png');
  });
});

// THE RECEIPT SCREENS ON A PHONE. A box is measured, not a class name read: what these
// pin is what a thumb and an eye get at 390 CSS px.
const PHONE = { width: 390, height: 844 };
/** The repo's touch floor (see tab-target-size.spec.ts). */
const TOUCH_FLOOR = 44;
/** Every word the receipt card's status chip can print. */
const STATUS_WORDS = ['Confirming', 'Confirmed', 'Unconfirmed', 'Reverted', 'Replaced'];

/** A v1 position on its own wallet, open on /earn/toweli at 390, ready to exit. */
async function openPositionOnAPhone(
  page: import('@playwright/test').Page,
  walletMock: { useIsolatedForkAccount: () => Promise<string>; connect: (a: string) => Promise<void> },
): Promise<void> {
  await page.setViewportSize(PHONE);
  const account = await walletMock.useIsolatedForkAccount();
  await openToweliStakeOnFork(account, STAKE_WEI, LOCK_90D);
  await walletMock.connect(account);
  await page.goto('/earn/toweli');
  await expect(page.getByRole('heading', { name: /^Your Position$/i })).toBeVisible({ timeout: 30_000 });
}

/** An exit whose receipt is never answered, up to the toast that says so. */
async function unconfirmedToastOnAPhone(...args: Parameters<typeof openPositionOnAPhone>) {
  const [page] = args;
  await openPositionOnAPhone(...args);
  await blindReceiptReads(page);
  await earlyExit(page);
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: /couldn.t confirm this transaction/i });
  await expect(toast).toBeVisible({ timeout: 90_000 });
  return toast;
}

test.describe('Receipt screens on a phone', () => {
  test('the receipt card prints its chain and its status word whole (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    test.setTimeout(150_000);

    await openPositionOnAPhone(page, walletMock);
    await earlyExit(page);
    await expectTxReceipt(page, 'early exit');

    const receipt = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /share to x/i }) });
    const chip = receipt.getByRole('status');
    const chain = receipt.getByText(getChainLabel(1), { exact: true });
    await expect(chain).toBeVisible();
    /** How far past the card's own edges the chain badge and the status chip reach, in px. */
    const spill = async () => {
      const card = (await receipt.boundingBox())!;
      const boxes = [(await chain.boundingBox())!, (await chip.boundingBox())!];
      return Math.max(0, ...boxes.flatMap((b) => [b.x + b.width - (card.x + card.width), card.x - b.x]));
    };

    // The two states this leg reaches for real. The card waits for two confirmations.
    await expect(chip).toHaveText('Confirming');
    await expect.poll(spill, { message: 'the "Confirming" chip runs off the receipt card' }).toBe(0);
    await anvilRpc('evm_mine');
    await anvilRpc('evm_mine');
    await expect(chip).toHaveText('Confirmed', { timeout: 30_000 });
    await expect.poll(spill, { message: 'the "Confirmed" chip runs off the receipt card' }).toBe(0);

    // Every word the chip can print, measured in the card's own header. The text node is
    // rewritten in place, so React still owns it.
    for (const word of STATUS_WORDS) {
      await chip.evaluate((el, w) => { el.firstChild!.nodeValue = w; }, word);
      expect(await spill(), `the "${word}" chip runs off the receipt card`).toBe(0);
    }
  });

  test('the "couldn\'t confirm" toast leaves the header clear (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    test.setTimeout(180_000);

    await unconfirmedToastOnAPhone(page, walletMock);

    // The header holds the wallet button, so no toast may rest over any of it.
    await expect
      .poll(async () => {
        const header = (await page.locator('header').first().boundingBox())!;
        const tops = await page.locator('[data-sonner-toast][data-visible="true"]')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
        return Math.min(...tops) - (header.y + header.height);
      }, { message: 'a toast rests over the header: negative px is how far into it' })
      .toBeGreaterThanOrEqual(0);
  });

  test('a toast also leaves the wrong-network banner clear, upright and on its side (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    test.setTimeout(180_000);

    const toast = await unconfirmedToastOnAPhone(page, walletMock);
    // The wallet moves to a chain the venue does not use (Polygon): the banner, and its
    // switch, open under the header while the 60-second warning is still up.
    await walletMock.switchChain(137);
    const banner = page.getByText(/^You are connected to/i);
    await expect(banner, 'the wrong-network banner never opened, so this leg proves nothing').toBeVisible();
    expect((await banner.boundingBox())!.height).toBeGreaterThan(0);

    /** px from the lower of the header's and the banner's bottoms to the highest toast's top. */
    const clearance = async () => {
      const header = (await page.locator('header').first().boundingBox())!;
      const alert = (await banner.boundingBox())!;
      const tops = await page.locator('[data-sonner-toast][data-visible="true"]')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      return Math.min(...tops) - Math.max(header.y + header.height, alert.y + alert.height);
    };
    await expect
      .poll(clearance, { message: 'upright: a toast rests over the banner, negative px is how far into it' })
      .toBeGreaterThanOrEqual(0);

    // A phone on its side is wider than 600px, where sonner reads its other offset.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect
      .poll(clearance, { message: 'on its side: a toast rests over the header or the banner' })
      .toBeGreaterThanOrEqual(0);
    const explorer = (await toast.getByRole('button', { name: 'Check on Explorer' }).boundingBox())!;
    expect(explorer.height, 'on its side: "Check on Explorer" is shorter than a thumb').toBeGreaterThanOrEqual(TOUCH_FLOOR);
  });

  test('the "couldn\'t confirm" toast\'s explorer button takes a thumb (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    test.setTimeout(180_000);

    const toast = await unconfirmedToastOnAPhone(page, walletMock);

    const explorer = (await toast.getByRole('button', { name: 'Check on Explorer' }).boundingBox())!;
    expect(explorer.height, '"Check on Explorer" is shorter than a thumb').toBeGreaterThanOrEqual(TOUCH_FLOOR);
    expect(explorer.width).toBeGreaterThanOrEqual(TOUCH_FLOOR);
  });
});
