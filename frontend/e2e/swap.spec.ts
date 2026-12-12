/**
 * AUDIT R081 — Happy-path swap E2E (HIGH priority gap from agent 088).
 *
 * Coverage gap closed: prior swap surface only had a tab-toggle visibility
 * check (`trade-page.spec.ts`). This spec drives the full flow:
 *   connect wallet → swap tab → enter amount → quote refresh → approve gate →
 *   review → execute → tx receipt confirmation.
 *
 * Backend mode:
 *   - DEFAULT: mock wallet (e2e/fixtures/wallet.ts). The wallet handshake is
 *     REAL — the mock announces itself over EIP-6963, so wagmi genuinely
 *     connects — but chain reads still go to public mainnet, where the test
 *     account holds nothing. So the CTA sits disabled and we assert the
 *     structure of the surface, not a trade.
 *   - ANVIL: with ANVIL_RPC_URL set, the fixture ALSO redirects the app's own
 *     RPC transports at the fork (see routeAppReadsToAnvil), the account is
 *     funded with anvil_setBalance, and the state-changing leg below runs.
 *
 * ⚠ SKIP PLACEMENT. The `test.skip(!onAnvil, …)` that used to sit here sat in
 * DESCRIBE scope, where Playwright applies it to every test in the group — so
 * all four tests in this file, including the three that need no chain at all,
 * ran in no pipeline. Same bug in stake/liquidity/lending/claim-rewards: 20
 * tests x 2 projects = the 40 skips. Gate inside the test that needs the gate.
 */
import {
  test, expect,
  anvilRpc, blindReceiptReads, expectMinedSuccessfully, expectUnconfirmedToast, forkTxCount, recordToasts, forkTxHash,
} from './fixtures/wallet';

const onAnvil = !!process.env.ANVIL_RPC_URL;

test.describe('Swap happy path', () => {
  test('disconnected → connect wallet CTA visible on swap surface', async ({ page, walletMock: _w }) => {
    await page.goto('/swap');
    await expect(page.locator('h1')).toContainText(/swap/i);
    await expect(page.getByTestId('evm-swap-connect')).toBeVisible();
  });

  test('connect → the app actually authorizes the wallet and swaps the gate for a CTA', async ({ page, walletMock }) => {
    // This is the handshake regression guard. Before the EIP-6963 announcement
    // landed in the fixture the app never called the mock ONCE
    // (`__walletMock.getCalls()` came back empty), so "connected" assertions
    // were really disconnected-surface assertions and passed for the wrong
    // reason. Asserting that the connect GATE is gone is what pins that.
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await walletMock.connect();
    await page.goto('/swap');

    await expect(page.getByRole('tab', { name: 'Swap', exact: true })).toBeVisible();
    await expect(page.getByTestId('evm-swap-connect')).toBeHidden();
    await expect(page.getByRole('button', { name: /^swap$/i })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('input amount is typeable and surfaces an output / approve / swap CTA', async ({ page, walletMock }) => {
    await walletMock.connect();
    await page.goto('/swap');

    const amountInput = page.getByRole('spinbutton', { name: /amount of .* to pay/i });
    await expect(amountInput).toBeVisible();
    await amountInput.fill('0.01');
    await expect(amountInput).toHaveValue('0.01');

    // The action CTA is one of: "Approve TOKEN", "Swap", "Wrong network", or
    // "Insufficient balance" depending on read state. All are valid renders of
    // the swap card; assert SOMETHING coherent is the CTA rather than pinning
    // one, which is what balance-dependent copy makes unstable.
    const cta = page.locator('button', {
      hasText: /(swap|approve|insufficient|wrong network|enter an amount)/i,
    }).first();
    await expect(cta).toBeVisible();
  });

  test('execute ETH → TOWELI swap and confirm receipt (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');

    // ISOLATED WALLET — see the note in stake.spec.ts. This leg spends ETH and leaves a
    // TOWELI balance behind on the shared fork; that residue was enough to turn this
    // very test red when it ran after the other money specs, while it passed alone.
    const account = await walletMock.useIsolatedForkAccount();
    await walletMock.connect(account);
    await page.goto('/swap');

    const amountInput = page.getByRole('spinbutton', { name: /amount of .* to pay/i });
    await amountInput.fill('0.01');

    // PRECONDITION, and this is the one leg a BARE fork satisfies: the ETH→
    // TOWELI direction needs only ETH, which anvil_setBalance provides at
    // bridge-install time, and the app reads through the fork. The other four
    // anvil legs need seeded token / NFT / reward state the fixture does not
    // create yet — each says so at its own assertion.
    const swap = page.getByRole('button', { name: /^swap$/i });
    await expect(
      swap,
      'swap CTA never enabled on a funded fork account — check that the fixture RPC redirect is in effect (the app reads through its own transports, not the wallet).',
    ).toBeEnabled({ timeout: 20_000 });
    await swap.click();

    // Receipt: a confirmation surfaces a link to THIS transaction.
    //
    // ⚠ This assertion used to be
    //     page.locator('a[href*="etherscan"], a[href*="explorer"]').first()
    // which is a false green. Measured on /swap with no wallet and no transaction:
    // one such link is already present and visible — the static TOWELI token link
    // (`etherscan.io/token/0x420698…`, "Etherscan ↗"). So the receipt leg asserted
    // nothing, which is why the whole spec finished in 4s against a mainnet fork.
    //
    // A tx receipt link points at /tx/0x<64 hex>. Scoping to that shape means the
    // assertion can only pass on a link that did not exist before the click.
    const receiptLink = page.locator('a[href*="/tx/0x"]');
    await expect(
      receiptLink.first(),
      'no explorer link to a transaction hash appeared after the swap — a receipt link must point at /tx/0x…, not at the static token link that is on the page before any swap',
    ).toBeVisible({ timeout: 30_000 });
    // Pin the shape too: a 66-char 0x-prefixed hash, so a placeholder href cannot pass.
    await expect(receiptLink.first()).toHaveAttribute('href', /\/tx\/0x[0-9a-fA-F]{64}/);
  });

  test('a swap whose receipt cannot be read is not reported as a failure (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    // ⚠ THIS BRANCH HAD NO HANDLER AT ALL. wagmi's `isError` — here, "we could not
    // READ the receipt" — fed the returned `isTxError` and nothing else, so
    // a swap whose receipt never came back went completely silent: no toast, no
    // receipt line, and `isPendingRef` latched true forever, which silently killed
    // the Swap button for the rest of the session. See useSwap.ts for both.
    test.setTimeout(180_000);

    const account = await walletMock.useIsolatedForkAccount();
    await walletMock.connect(account);
    await page.goto('/swap');

    await page.getByRole('spinbutton', { name: /amount of .* to pay/i }).fill('0.01');
    const swap = page.getByRole('button', { name: /^swap$/i });
    await expect(
      swap,
      'swap CTA never enabled on a funded fork account — see the happy-path leg above.',
    ).toBeEnabled({ timeout: 20_000 });

    const blind = await blindReceiptReads(page);
    const toasts = await recordToasts(page);
    const sent = forkTxCount(page);
    await swap.click();

    // FIRST, WHAT HAPPENED ON CHAIN: the swap succeeded. Read off the node, not the DOM.
    const hash = await expectMinedSuccessfully(page, 'swap', sent);
    await expect
      .poll(() => blind.receiptsAskedFor().map((h) => h.toLowerCase()).includes(hash), {
        timeout: 30_000,
        message: 'the app never asked for THIS transaction\'s receipt, so nothing was blinded and this leg proves nothing.',
      })
      .toBe(true);

    await expectUnconfirmedToast(page, toasts, 'swap with an unreadable receipt');

    // SWAP IS HELD, and the page says why: the first swap is not confirmed as far as the
    // app can tell, so a second one could trade twice (owner, 2026-12-03).
    const held = page.getByRole('button', { name: /waiting for your earlier swap/i });
    await expect(page.getByText('Your earlier swap is not confirmed yet')).toBeVisible({ timeout: 30_000 });
    await expect(held).toBeDisabled();

    // AND THE WAY OUT WORKS. `isPendingRef` is released only by the terminal receipt
    // effects; without one for this outcome it stayed latched and every later
    // `executeSwap` returned at its first line. A REF does not re-render, so the button
    // stays ENABLED while dead — `toBeEnabled` cannot see this. Only a click that
    // reaches the fork can.
    const again = forkTxCount(page);
    await page.getByRole('button', { name: /i checked my wallet/i }).click();
    await expect(swap, 'the Swap CTA did not come back after the wallet was checked.')
      .toBeEnabled({ timeout: 30_000 });
    await swap.click();
    await expect
      .poll(() => forkTxCount(page), {
        timeout: 30_000,
        message:
          'clicking Swap again sent NOTHING. The in-flight latch was never released, so this ' +
          'wallet cannot swap again without reloading the page.',
      })
      .toBeGreaterThan(again);
  });

  test('a swap still pending holds Swap after leaving and coming back (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset — needs the fork job (npm run e2e)');
    // Walked before the fix: send, leave the page, come back, press Swap again, and a
    // second swap went out. Both landed.
    test.setTimeout(180_000);

    const account = await walletMock.useIsolatedForkAccount();
    await walletMock.connect(account);
    await page.goto('/swap');

    const amount = page.getByRole('spinbutton', { name: /amount of .* to pay/i });
    await amount.fill('0.01');
    const swap = page.getByRole('button', { name: /^swap$/i });
    await expect(swap).toBeEnabled({ timeout: 20_000 });

    // Nothing mines until this leg says so, so the swap is truly pending. Mining is put
    // back in `finally`: the other specs share this node.
    await anvilRpc('evm_setAutomine', [false]);
    try {
      const sent = forkTxCount(page);
      await swap.click();
      await expect.poll(() => forkTxCount(page), { timeout: 30_000 }).toBe(sent + 1);
      // The count rises when the fixture sends; the page writes its note when the hash reaches it.
      const hash = forkTxHash(page, sent) as string;
      await expect
        .poll(() => page.evaluate((h) => Object.entries(localStorage).some(([k, v]) => k.startsWith('tegridy:swap-pending:v1:1:') && String(v).includes(h)), hash))
        .toBe(true);

      // A fresh load, as a reload or a return from another page.
      await page.goto('/swap');
      await expect(page.getByText('Your earlier swap is not confirmed yet')).toBeVisible({ timeout: 30_000 });
      await amount.fill('0.01');
      await expect(page.getByRole('button', { name: /waiting for your earlier swap/i })).toBeDisabled();
      expect(forkTxCount(page)).toBe(sent + 1);

      // It lands: the page says so and Swap comes back without a press.
      const toasts = await recordToasts(page);
      await anvilRpc('evm_mine', []);
      await expect
        .poll(() => toasts.seen().some((t) => t.includes('Your earlier swap went through')), { timeout: 45_000 })
        .toBe(true);
      await expect(page.getByText('Your earlier swap is not confirmed yet')).toBeHidden();
      await expect(swap).toBeEnabled({ timeout: 30_000 });
    } finally {
      await anvilRpc('evm_setAutomine', [true]);
      await anvilRpc('evm_mine', []);
    }
  });

  test('a wallet request that times out holds Swap, though the wallet sends it afterwards (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset: needs the fork job (npm run e2e)');
    // Walked before the fix (the read of #1462, F1): the request fails with "Request expired",
    // the wallet sends it anyway, and Swap was live for a second press. Both swaps landed.
    test.setTimeout(180_000);

    const account = await walletMock.useIsolatedForkAccount();
    await walletMock.connect(account);

    // A wallet whose request runs out of time on the page's side. It answers the second name viem
    // tries (`wallet_sendTransaction`) as wallets do: no such method.
    const asked: Array<Record<string, string>> = [];
    await page.exposeFunction('__e2eAsked', (json: string) => { asked.push((JSON.parse(json) as Array<Record<string, string>>)[0]!); });
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown> & {
        ethereum?: { request: (a: { method: string; params?: unknown }) => Promise<unknown>; __e2eExpires?: boolean };
      };
      const eth = w.ethereum;
      if (!eth || eth.__e2eExpires) return;
      eth.__e2eExpires = true;
      const orig = eth.request.bind(eth);
      eth.request = async (args) => {
        if (!w.__e2eExpire) return orig(args);
        if (args.method === 'wallet_sendTransaction') throw Object.assign(new Error('Method not found'), { code: -32601 });
        if (args.method !== 'eth_sendTransaction') return orig(args);
        await (w.__e2eAsked as (j: string) => Promise<void>)(JSON.stringify(args.params));
        throw Object.assign(new Error('Request expired. Please try again.'), { code: -32000 });
      };
    });

    await page.goto('/swap');
    const amount = page.getByRole('spinbutton', { name: /amount of .* to pay/i });
    await amount.fill('0.01');
    const swap = page.getByRole('button', { name: /^swap$/i });
    await expect(swap).toBeEnabled({ timeout: 20_000 });
    await page.evaluate(() => { (window as unknown as Record<string, unknown>).__e2eExpire = true; });

    await anvilRpc('evm_setAutomine', [false]);
    try {
      const toasts = await recordToasts(page);
      await swap.click();
      await expect(page.getByText('Your wallet may have an earlier swap waiting')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('swap-pending')).toContainText('does not say whether the swap was sent');
      await expect.poll(() => toasts.seen().some((t) => t.includes('Your wallet did not give a clear answer'))).toBe(true);
      expect(asked).toHaveLength(1);

      // The request the page gave up on is approved in the wallet and broadcast.
      await anvilRpc('anvil_impersonateAccount', [account]);
      const first = (await anvilRpc('eth_sendTransaction', [{ ...asked[0], gas: asked[0]!.gas ?? '0x7a120' }])) as string;

      const held = page.getByRole('button', { name: /check your wallet first/i });
      await expect(held).toBeDisabled();
      const sent = forkTxCount(page);
      await held.click({ force: true });
      await page.waitForTimeout(2_500);
      expect(forkTxCount(page), 'a second swap went out').toBe(sent);
      expect(asked, 'the wallet was asked a second time').toHaveLength(1);

      // The way out: they check the wallet, see the swap land, and say so.
      await anvilRpc('evm_mine', []);
      const receipt = (await anvilRpc('eth_getTransactionReceipt', [first])) as { status: string } | null;
      expect(receipt?.status).toBe('0x1');
      await page.getByRole('button', { name: /i checked my wallet/i }).click();
      await expect(page.getByTestId('swap-pending')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /check your wallet first/i })).toHaveCount(0);
    } finally {
      await anvilRpc('evm_setAutomine', [true]);
      await anvilRpc('evm_mine', []);
    }
  });

  test('a reload while the wallet is still asking holds Swap, and the button lets it go (Anvil only)', async ({ page, walletMock }) => {
    test.skip(!onAnvil, 'ANVIL_RPC_URL unset: needs the fork job (npm run e2e)');
    // Walked before the fix (the read of #1429, F1): press Swap, reload while the wallet
    // still asks, say yes in the wallet, press Swap again. Both swaps landed. Nothing was
    // noted until the wallet gave back a hash, and the answer went to a page that was gone.
    test.setTimeout(180_000);

    const account = await walletMock.useIsolatedForkAccount();
    await walletMock.connect(account);

    // A wallet whose prompt stays open until this test answers it: nothing reaches the node.
    const asked: Array<Record<string, string>> = [];
    await page.exposeFunction('__e2eAsked', (json: string) => { asked.push((JSON.parse(json) as Array<Record<string, string>>)[0]!); });
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown> & {
        ethereum?: { request: (a: { method: string; params?: unknown }) => Promise<unknown>; __e2eHeld?: boolean };
      };
      const eth = w.ethereum;
      if (!eth || eth.__e2eHeld) return;
      eth.__e2eHeld = true;
      const orig = eth.request.bind(eth);
      eth.request = (args) => {
        if (args.method !== 'eth_sendTransaction' || !w.__e2eHold) return orig(args);
        void (w.__e2eAsked as (j: string) => Promise<void>)(JSON.stringify(args.params));
        return new Promise(() => {});
      };
    });

    await page.goto('/swap');
    const amount = page.getByRole('spinbutton', { name: /amount of .* to pay/i });
    await amount.fill('0.01');
    const swap = page.getByRole('button', { name: /^swap$/i });
    await expect(swap).toBeEnabled({ timeout: 20_000 });
    await page.evaluate(() => { (window as unknown as Record<string, unknown>).__e2eHold = true; });

    await anvilRpc('evm_setAutomine', [false]);
    try {
      await swap.click();
      await expect.poll(() => asked.length, { timeout: 30_000 }).toBe(1);
      // The mark is in storage while the wallet is asking, and the page draws no notice of its own prompt.
      expect(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('tegridy:swap-asking:v1:1:')))).toBe(true);
      await expect(page.getByTestId('swap-pending')).toHaveCount(0);

      // The phone drops the tab while the person is in the wallet app. They say yes there:
      // the swap is broadcast and waits for a block. The page that comes back never heard.
      await page.reload();
      await anvilRpc('anvil_impersonateAccount', [account]);
      const first = (await anvilRpc('eth_sendTransaction', [{ ...asked[0], gas: asked[0]!.gas ?? '0x7a120' }])) as string;

      await expect(page.getByText('Your wallet may have an earlier swap waiting')).toBeVisible({ timeout: 30_000 });
      await amount.fill('0.01');
      // The quote is in (the Min. Received row has a number), so the button is off for the hold alone.
      await expect(page.getByText(/[1-9][\d,]*\.\d{4} TOWELI/).first()).toBeVisible({ timeout: 30_000 });
      const held = page.getByRole('button', { name: /check your wallet first/i });
      await expect(held).toBeDisabled();
      const sent = forkTxCount(page);
      await held.click({ force: true });
      await page.waitForTimeout(2_500);
      expect(forkTxCount(page), 'a second swap went out while the first was still being asked').toBe(sent);

      // The way out: they check the wallet, see the first swap land, and say so.
      await anvilRpc('evm_mine', []);
      const receipt = (await anvilRpc('eth_getTransactionReceipt', [first])) as { status: string } | null;
      expect(receipt?.status).toBe('0x1');
      await page.getByRole('button', { name: /i checked my wallet/i }).click();
      await expect(page.getByTestId('swap-pending')).toHaveCount(0);
      await expect(swap).toBeEnabled({ timeout: 30_000 });
      await anvilRpc('evm_setAutomine', [true]);
      await swap.click();
      await expect.poll(() => forkTxCount(page), { timeout: 30_000, message: 'Swap did not send after "I checked my wallet".' }).toBeGreaterThan(sent);
    } finally {
      await anvilRpc('evm_setAutomine', [true]);
      await anvilRpc('evm_mine', []);
    }
  });
});
