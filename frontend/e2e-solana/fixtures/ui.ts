// Every selector the /curve-launch e2e uses, in one place.
//
// They follow set U's components (src/components/solana/curve/*, pages/CurveLaunchDetailPage.tsx):
// Card test ids, the inputs' visible labels, and the buttons' visible words. If U renames
// one, this file is the only one to change. Buttons are always found by their words
// (what a person reads), never by a class.
//
// "Visible" is not "clickable" (this repo paid for that lesson): every button a spec
// presses goes through expectClickable, which asks the browser what is actually on top
// at the button's centre.
import { expect, type Locator, type Page } from '@playwright/test';
import { TEST_WALLET_NAME } from './testWallet';
import { HOLD_MS } from '../../src/lib/hold';

/** The words under the /curve-launch door, written out (venueLaunchCopy.ts holds the source). */
export const PLANT_LINE = 'A plant is 100,000 $BAYLA, half burned.';
export const VENUE_LINE = 'This is a venue launch.';

export const ui = {
  gateBanner: (p: Page) => p.getByTestId('write-gate-banner'),
  /** The heat door ("Who may plant"). The create form opens below it only while it is open. */
  door: (p: Page) => p.getByRole('region', { name: 'Who may plant' }),
  /** The lines under the door: on /curve-launch the plant line, then the venue line. */
  venueLines: (p: Page) => p.getByTestId('venue-launch-lines'),
  plantLine: (p: Page) => ui.venueLines(p).getByText(PLANT_LINE, { exact: true }),
  venueLine: (p: Page) => ui.venueLines(p).getByText(VENUE_LINE, { exact: true }),
  createForm: (p: Page) => p.getByTestId('launch-create-form'),
  /** The create form's plant rows ("Plant", "Your $BAYLA") and its reason Review is off. */
  plantTerms: (p: Page) => p.getByTestId('plant-terms'),
  reviewMissing: (p: Page) => p.getByTestId('review-missing'),
  /** A launch page's maker block: create-buy, wallet, lock, plant. */
  makerCreateBuy: (p: Page) => p.getByTestId('maker-create-buy'),
  publicForever: (p: Page) => p.getByTestId('public-forever'),
  review: (p: Page) => p.getByTestId('tx-review'),
  /** The warnings at the top of a review: said again from the builder's own fresh reads. */
  reviewWarnings: (p: Page) => p.getByTestId('tx-review').getByTestId('tx-review-warnings'),
  outcome: (p: Page) => p.getByTestId('tx-outcome'),
  /** Signed and on its way: the wait for the network, with the signature. */
  sent: (p: Page) => p.getByTestId('tx-sent'),
  /** Launches this browser sent before, on the create form. */
  earlierLaunch: (p: Page) => p.getByTestId('earlier-launch'),
  list: (p: Page) => p.getByTestId('launch-list'),
  listRows: (p: Page) => p.getByTestId('launch-row'),
  tradePanel: (p: Page) => p.getByTestId('curve-trade-panel'),
  graduationPanel: (p: Page) => p.getByTestId('graduation-panel'),
  poolPanel: (p: Page) => p.getByTestId('pool-swap-panel'),
  creatorStake: (p: Page) => p.getByTestId('creator-stake'),
  pendingLaunch: (p: Page) => p.getByTestId('pending-launch'),
  /** A trade sent from this tab before a reload that the chain has not answered for yet. */
  pendingTrade: (p: Page) => p.getByTestId('pending-trade'),
  beforeYouTrade: (p: Page) => p.getByTestId('before-you-trade'),
  /** The Launch hub's tab for this page (RouteTabs renders a tablist). */
  navTab: (p: Page) => p.getByRole('tab', { name: /Solana Curve/ }).first(),
  connectButton: (scope: Page | Locator) => scope.getByRole('button', { name: 'Connect Solana Wallet' }).first(),
  walletModal: (p: Page) => p.getByRole('dialog'),
  signButton: (p: Page) => p.getByRole('button', { name: 'Sign in wallet' }),
  /** A review's Sign where it is held (THE HOLD: the Buy sheet's buy through our own pool, opening a pool, adding liquidity). */
  heldSign: (p: Page) => p.getByTestId('tx-sign-hold'),
  form: {
    // Each field is named by its visible label (WCAG 2.5.3), so these are the words on screen.
    name: (p: Page) => p.getByLabel('Name', { exact: true }),
    symbol: (p: Page) => p.getByLabel('Symbol', { exact: true }),
    picture: (p: Page) => p.getByLabel('Picture', { exact: true }),
    description: (p: Page) => p.getByLabel('Description (optional)', { exact: true }),
    openingBuyToggle: (p: Page) => p.getByLabel(/Your opening buy \(optional\)/),
    openingBuy: (p: Page) => p.getByLabel('Opening buy (SOL)', { exact: true }),
    reviewButton: (p: Page) => p.getByRole('button', { name: 'Review launch' }),
  },
  trade: {
    side: (p: Page, side: 'buy' | 'sell') => ui.tradePanel(p).getByRole('group', { name: 'Buy or sell' }).getByRole('button', { name: side }),
    amount: (p: Page, side: 'buy' | 'sell') =>
      ui.tradePanel(p).getByLabel(side === 'buy' ? 'Spend at most (SOL)' : /^Sell \((tokens|token base units)\)$/),
    reviewButton: (p: Page, side: 'buy' | 'sell') => ui.tradePanel(p).getByRole('button', { name: `Review ${side}` }),
  },
  pool: {
    side: (p: Page, side: 'buy' | 'sell') => ui.poolPanel(p).getByRole('group', { name: 'Buy or sell in the pool' }).getByRole('button', { name: side }),
    amount: (p: Page, side: 'buy' | 'sell') =>
      ui.poolPanel(p).getByLabel(side === 'buy' ? 'Pay (SOL)' : /^Sell \((tokens|token base units)\)$/),
    reviewButton: (p: Page, side: 'buy' | 'sell') => ui.poolPanel(p).getByRole('button', { name: `Review pool ${side}` }),
  },
  /** The LP section on /pools (src/components/solana/lp/*). */
  lp: {
    section: (p: Page) => p.getByTestId('lp-section'),
    disclosure: (p: Page) => p.getByTestId('lp-disclosure'),
    finder: (p: Page) => p.getByTestId('lp-finder'),
    mintInput: (p: Page) => p.getByLabel('Token mint address', { exact: true }),
    findButton: (p: Page) => p.getByRole('button', { name: 'Find pools', exact: true }),
    safety: (p: Page) => p.getByTestId('token-safety'),
    pools: (p: Page) => p.getByTestId('lp-pool'),
    noPools: (p: Page) => p.getByTestId('lp-no-pools'),
    indexNote: (p: Page) => p.getByTestId('lp-index-note'),
    status: (p: Page) => p.getByTestId('lp-status'),
    feeTiers: (p: Page) => p.getByTestId('fee-tier'),
    positions: (p: Page) => p.getByTestId('lp-positions'),
    position: (p: Page) => p.getByTestId('lp-position'),
    // ── stage 2: adding and removing (src/components/solana/lp/*Panel.tsx). Each takes
    // a page, or a pool card / position row to stay inside it.
    addButton: (s: Page | Locator) => s.getByRole('button', { name: 'Add liquidity', exact: true }),
    addPanel: (s: Page | Locator) => s.getByTestId('lp-add-panel'),
    solToAdd: (s: Page | Locator) => s.getByLabel('SOL to add', { exact: true }),
    /** The coin's box on an Add form, named after the pool's own coin: "SOL to add", "USDC to add", "BAYLA to add". */
    coinToAdd: (s: Page | Locator, symbol: string) => s.getByLabel(`${symbol} to add`, { exact: true }),
    /** The token's box, after the coin's: under its ticker ("EWRA to add"; "Tokens to add" with no name read), "(base units)" when its decimals are unread. */
    tokensToAdd: (s: Page | Locator) => s.getByTestId('lp-amount-pair').getByRole('textbox', { name: /^.+ to add( \(base units\))?$/ }).nth(1),
    maxSol: (s: Page | Locator) => s.getByRole('button', { name: 'Max SOL', exact: true }),
    /** The coin's Max button: "Max SOL", "Max USDC", "Max BAYLA". */
    maxCoin: (s: Page | Locator, symbol: string) => s.getByRole('button', { name: `Max ${symbol}`, exact: true }),
    /** "Add more liquidity" on a position row: it ends in that pool's own Add form. */
    addMore: (s: Page | Locator) => s.getByRole('button', { name: 'Add more liquidity', exact: true }),
    /** What a pool's checks warn of: on its card, and above Review on its Add form. */
    poolWarnings: (s: Page | Locator) => s.getByTestId('lp-pool-warnings'),
    addWarnings: (s: Page | Locator) => s.getByTestId('lp-add-warnings'),
    maxTokens: (s: Page | Locator) => s.getByRole('button', { name: 'Max tokens', exact: true }),
    reviewAdd: (s: Page | Locator) => s.getByRole('button', { name: 'Review: add liquidity', exact: true }),
    removeButton: (s: Page | Locator) => s.getByRole('button', { name: 'Remove liquidity', exact: true }),
    removePanel: (s: Page | Locator) => s.getByTestId('lp-remove-panel'),
    /** 25%, 50%, 75% or All, inside the group "How much to take out". */
    percent: (s: Page | Locator, label: '25%' | '50%' | '75%' | 'All') =>
      s.getByRole('group', { name: 'How much to take out' }).getByRole('button', { name: label, exact: true }),
    otherPercent: (s: Page | Locator) => s.getByLabel('Other percent', { exact: true }),
    reviewRemove: (s: Page | Locator) => s.getByRole('button', { name: 'Review: remove liquidity', exact: true }),
    findOnChain: (s: Page | Locator) => s.getByRole('button', { name: "Find this share's pool on the chain", exact: true }),
    /** The LP note sent from this tab before a reload, not answered yet. */
    pending: (p: Page) => p.getByTestId('lp-pending'),
    /** "Open a pool" (CreatePoolCard / CreatePoolPanel). Everything after `openButton` is inside the panel. */
    create: {
      card: (p: Page) => p.getByTestId('lp-create'),
      openButton: (p: Page) => p.getByTestId('lp-create').getByRole('button', { name: 'Open a pool', exact: true }),
      panel: (p: Page) => p.getByTestId('lp-create-panel'),
      solToPut: (p: Page) => p.getByTestId('lp-create-panel').getByLabel('SOL to put in', { exact: true }),
      /** The coin's box, named after the coin chosen under "Pair with": "USDC to put in", "BAYLA to put in". */
      coinToPut: (p: Page, symbol: string) => p.getByTestId('lp-create-panel').getByLabel(`${symbol} to put in`, { exact: true }),
      /** The token's box, after the coin's: under its ticker, "EF1231 to put in", "fake USDC to put in" for a copy. */
      tokensToPut: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-amount-pair').getByRole('textbox', { name: /^.+ to put in( \(base units\))?$/ }).nth(1),
      maxSol: (p: Page) => p.getByTestId('lp-create-panel').getByRole('button', { name: 'Max SOL', exact: true }),
      maxCoin: (p: Page, symbol: string) => p.getByTestId('lp-create-panel').getByRole('button', { name: `Max ${symbol}`, exact: true }),
      /** The "Pair with" choice: a radio group, drawn only when the token can be paired with more than one coin. */
      pair: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-create-pair'),
      pairWith: (p: Page, symbol: string) => p.getByTestId('lp-create-panel').getByTestId('lp-create-pair').getByRole('radio', { name: symbol, exact: true }),
      /** The warnings before the card's buttons, and the ones above Review in the form. Neither takes a button away. */
      cautions: (p: Page) => p.getByTestId('lp-create').getByTestId('lp-create-cautions'),
      warnings: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-create-warnings'),
      maxTokens: (p: Page) => p.getByTestId('lp-create-panel').getByRole('button', { name: 'Max tokens', exact: true }),
      match: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-create-match'),
      /** The button under Match (the problems line can carry a second one with the same words, later in the panel). */
      mostBoth: (p: Page) => p.getByTestId('lp-create-panel').getByRole('button', { name: 'Use the most both balances allow', exact: true }).first(),
      review: (p: Page) => p.getByTestId('lp-create-panel').getByRole('button', { name: 'Review: open the pool', exact: true }),
      price: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-create-price'),
      market: (p: Page) => p.getByTestId('lp-create-panel').getByTestId('lp-create-market'),
    },
  },
  graduate: (p: Page) => p.getByRole('button', { name: 'Review: finish graduation' }),
  checkAgain: (p: Page) => p.getByRole('button', { name: 'Check again' }),
};

/**
 * A position on /pools is one row, its long card one tap in (island answer forty, §3 piece 2): tap the row open,
 * as a person does, before anything inside it is pressed or counted. A closed fold hides its controls from
 * getByRole, so they can be neither found nor counted until it opens. Nothing for a row with no fold (a share
 * not placed in a pool), or one already open.
 */
export async function openShare(row: Locator): Promise<void> {
  const fold = row.getByTestId('lp-position-fold');
  await expect(row).toBeAttached();
  if ((await fold.count()) === 0) return;
  if (await fold.evaluate((d) => (d as HTMLDetailsElement).open)) return;
  await row.getByTestId('lp-position-row').click();
  await expect(fold).toHaveAttribute('open', '');
}

/**
 * The element at the centre of `loc` must be `loc` or inside it. Returns nothing; fails
 * naming what covers it.
 */
export async function expectClickable(loc: Locator, what = 'element'): Promise<void> {
  // Visible first (bounded by the expect timeout): a read of a missing element would wait
  // out the whole test.
  await expect(loc, `${what} should be visible`).toBeVisible();
  // Scrolled into view, then asked what is on top at its centre, and asked AGAIN until it
  // holds. Those are two moments: a page that is still loading (a card landing above this
  // one after a reload) moves the control off the screen in between, and the answer was
  // "nothing at (640, 1798)" for a button that was never covered (outcomes.spec.ts, 1 run
  // in 3). So one look is not the answer: the next one scrolls again. A control that IS
  // covered stays covered, and this still fails for it, naming what covers it.
  //
  // The scroll stays the browser's own scroll-if-needed. It knows the page's scroll
  // padding (the fixed bar at the top, the tab bar at the foot of a phone), so a control
  // that sits under one of those is moved out from under it, as a person would move it.
  const hit = async () => {
    // Both bounded: a read with no timeout of its own waits out the whole test when the element goes.
    await loc.scrollIntoViewIfNeeded({ timeout: 5_000 });
    return loc.evaluate(
      (el) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const top = document.elementFromPoint(x, y);
        if (!top) return `nothing at (${x.toFixed(0)}, ${y.toFixed(0)})`;
        if (top === el || el.contains(top)) return null;
        const d = top as HTMLElement;
        return `<${d.tagName.toLowerCase()} class="${d.className}"> "${(d.textContent ?? '').trim().slice(0, 60)}" covers it at (${x.toFixed(0)}, ${y.toFixed(0)})`;
      },
      undefined,
      { timeout: 5_000 },
    );
  };
  await expect.poll(hit, { message: `${what} is visible but not clickable`, timeout: 10_000 }).toBeNull();
}

export async function clickReal(loc: Locator, what: string): Promise<void> {
  await expectClickable(loc, what);
  // Fail with the reason, rather than let click() wait out the whole test on a disabled button.
  await expect(loc, `${what} is not enabled`).toBeEnabled({ timeout: 30_000 });
  await loc.click();
}

/**
 * THE HOLD (the island, answer forty; components/HoldButton.tsx): the button that opens the wallet is held one second,
 * never tapped. A real press on the middle of the button, held past the second by the clock, then let go.
 */
export async function holdReal(loc: Locator, what: string, ms = 1_200): Promise<void> {
  await expectClickable(loc, what);
  await expect(loc, `${what} is not enabled`).toBeEnabled({ timeout: 30_000 });
  const box = await loc.boundingBox();
  if (!box) throw new Error(`${what} has no box to hold`);
  const p = loc.page();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.down();
  await p.waitForTimeout(ms);
  await p.mouse.up();
}

/**
 * The last press of opening a pool and of adding liquidity (TxFlowView.tsx `hold`): held for its second, never
 * tapped. The review then has no Sign in wallet to tap.
 */
export async function holdToSign(p: Page): Promise<void> {
  const sign = await expectHeldSign(p);
  await sign.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await holdReal(sign, 'the last press, held', HOLD_MS + 200);
}

/** The review ends on a held press, and on no button that a tap would sign with. Returns the held one. */
export async function expectHeldSign(p: Page): Promise<Locator> {
  const sign = ui.heldSign(p);
  await expect(sign, 'the last press is a held one').toBeVisible({ timeout: 60_000 });
  await expect(ui.signButton(p), 'nothing here signs on a tap').toHaveCount(0);
  return sign;
}

/** A tap on the held press: refused in words, and the review is still there. The caller checks that the wallet was not asked. */
export async function tapHeldSign(p: Page): Promise<void> {
  await clickReal(await expectHeldSign(p), 'the last press, tapped');
  await expect(p.getByTestId('tx-sign-hold-hint')).toContainText('Nothing was sent.');
  // Past the second a hold takes: a tap that had started one would have signed by now.
  await p.waitForTimeout(HOLD_MS + 500);
  await expect(ui.review(p)).toBeVisible();
}

/**
 * A line folded under its few words (components/ui/Tell.tsx): the few words are on screen with the drop-down
 * closed, and the whole line is in the page, one press away. `whole` is the whole of it, not a part.
 */
export async function expectTold(scope: Locator, short: string | RegExp, whole: string): Promise<void> {
  const tell = scope.locator('.tell').filter({ has: scope.page().locator('.tell-short', { hasText: short }) });
  await expect(tell.locator('.tell-short')).toBeVisible();
  await expect(tell.locator('.tell-full')).toHaveText(whole);
}

/** Every warning in `scope` has its few words in view, in the warning colour, with its drop-down closed. */
export async function expectWarningsInView(scope: Locator): Promise<void> {
  const lines = scope.locator('.tell');
  await expect(lines.first()).toBeVisible();
  for (const line of await lines.all()) {
    await expect(line).toHaveAttribute('data-tone', 'warn');
    const short = line.locator('.tell-short');
    await expect(short).toBeVisible();
    await expect(short).not.toHaveText('');
  }
}

/**
 * No horizontal page scroll at this width (the sr-only / wrapper trap). Against `clientWidth`,
 * not `innerWidth`: the phone project widens its window to fit a page that is too wide.
 * Asked again for two seconds: just after `setViewportSize` a page is still styled for the window
 * it left, laid out at the new width (a 1280px heading in a 390px column read 453px wide), and
 * neither two frames nor a media query that matches the new size says when it has restyled.
 */
export async function expectNoSidewaysScroll(p: Page): Promise<void> {
  await expect(async () => {
    const { sw, cw } = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    expect(sw, `page is ${sw}px wide in a ${cw}px window`).toBeLessThanOrEqual(cw);
  }).toPass({ timeout: 2_000 });
}

/** The three sizes the owner checks: desktop, iPhone 14 and iPad (portrait). */
export const SHOT_SIZES = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'iphone14', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
] as const;

/**
 * At each of SHOT_SIZES: no sideways scroll, every `pressable` is on top at its own
 * centre (elementFromPoint), and, when E2E_SHOTS_DIR is set, a full-page screenshot
 * `<label>-<size>.png`. Puts the viewport back afterwards.
 */
export async function checkAtSizes(p: Page, label: string, pressable: Array<[Locator, string]>): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  const original = p.viewportSize();
  for (const s of SHOT_SIZES) {
    await p.setViewportSize({ width: s.width, height: s.height });
    await expectNoSidewaysScroll(p);
    for (const [loc, what] of pressable) await expectClickable(loc, `${what} (${label}, ${s.name} ${s.width}px)`);
    if (dir) await p.screenshot({ path: `${dir.replace(/[\\/]+$/, '')}/${label}-${s.name}.png`, fullPage: true });
  }
  if (original) await p.setViewportSize(original);
}

/** Inputs a person types into: every input but a radio button, a checkbox or a slider (the tank's water levels). */
const TYPED_INPUTS = 'input:not([type="radio"]):not([type="checkbox"]):not([type="range"])';

/**
 * The LP section's layout rule, at a phone (390), an iPad (820) and a desktop (1280):
 * no sideways page scroll; each of `controls` scrolled to the middle of the screen (as a
 * thumb scrolls, so nothing sticky sits over it) and then on top at its own centre
 * (elementFromPoint); every box a person types in, in the LP section, at least 16px (no
 * zoom on focus); every visible button in it, and every radio button's label, at least
 * 44px tall. Puts the viewport back afterwards.
 */
export async function expectPressableAtSizes(p: Page, label: string, controls: Array<[Locator, string]>): Promise<void> {
  const original = p.viewportSize();
  const heights = { 390: 844, 820: 1180, 1280: 900 } as const;
  const section = ui.lp.section(p);
  for (const width of [390, 820, 1280] as const) {
    await p.setViewportSize({ width, height: heights[width] });
    await expectNoSidewaysScroll(p);
    for (const [loc, what] of controls) {
      await expect(loc, `${what} should be visible (${label}, ${width}px)`).toBeVisible();
      await loc.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await expectClickable(loc, `${what} (${label}, ${width}px)`);
    }
    // The 16px rule is about boxes a person TYPES in: a phone zooms the page when a smaller
    // one takes focus. A radio button is not typed in (the "Pair with" choice): its rule is
    // the 44px target, which is its whole label.
    const fields = await section.locator(TYPED_INPUTS).evaluateAll((els) => els.map((e) => ({ n: e.getAttribute('aria-label') ?? e.id, px: parseFloat(getComputedStyle(e).fontSize) })));
    for (const f of fields) expect(f.px, `input "${f.n}" font (${label}, ${width}px)`).toBeGreaterThanOrEqual(16);
    const radios = await section.locator('input[type="radio"]').evaluateAll((els) => els.map((e) => ({ v: (e as HTMLInputElement).value, h: e.closest('label')?.getBoundingClientRect().height ?? 0 })));
    for (const r of radios) expect(r.h, `the label of the "${r.v}" choice (${label}, ${width}px)`).toBeGreaterThanOrEqual(44);
    const buttons = await section.locator('button:visible').evaluateAll((els) => els.map((e) => ({ t: (e.textContent ?? '').trim().slice(0, 30), h: e.getBoundingClientRect().height })));
    for (const b of buttons) expect(b.h, `button "${b.t}" height (${label}, ${width}px)`).toBeGreaterThanOrEqual(44);
  }
  if (original) await p.setViewportSize(original);
}

/** Connect the injected wallet through the site's own Connect button and wallet list. */
export async function connectWallet(p: Page, scope: Page | Locator = p, walletName = TEST_WALLET_NAME): Promise<void> {
  await clickReal(ui.connectButton(scope), 'Connect Solana Wallet');
  const modal = ui.walletModal(p);
  await expect(modal).toBeVisible();
  await clickReal(modal.getByRole('button', { name: new RegExp(walletName) }), `the "${walletName}" row`);
  await expect(modal).toBeHidden({ timeout: 15_000 });
}

/** The address a panel's "Your wallet" row shows once connected. */
export async function expectConnected(scope: Page | Locator, address: string): Promise<void> {
  await expect(scope.getByText(address).first()).toBeVisible({ timeout: 15_000 });
}

/**
 * Press the review's last button as it asks to be pressed (Sign in wallet tapped, an opening's or an add's held) and
 * wait for the outcome card. Returns its status. Which of the two a review must have is checked where the review is
 * read (expectHeldSign): here either will do.
 */
export async function signAndWait(p: Page, timeout = 120_000): Promise<string> {
  await expect(ui.review(p)).toBeVisible({ timeout: 60_000 });
  if ((await ui.heldSign(p).count()) > 0) await holdToSign(p);
  else await clickReal(ui.signButton(p), 'Sign in wallet');
  const out = ui.outcome(p);
  await expect(out).toBeVisible({ timeout });
  const status = (await out.getAttribute('data-status')) ?? '';
  if (status === 'confirmed') await backToTheRoom(p);
  return status;
}

/**
 * A landed add or swap ends on the receipt card over the page (components/ReceiptCard.tsx),
 * raised in the same render as the confirmed outcome, so a confirmed outcome with no card
 * means none was raised. A person presses Back to the room before anything under it.
 */
export async function backToTheRoom(p: Page): Promise<void> {
  const card = p.getByTestId('receipt-card');
  if ((await card.count()) === 0) return;
  await clickReal(card.getByTestId('receipt-back'), 'Back to the room');
  await expect(p.getByTestId('receipt-layer')).toHaveCount(0);
}

/** Raw token units → the decimal string a person would type (6 decimals). */
export function tokensToInput(raw: bigint, decimals = 6): string {
  const s = raw.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/**
 * The text a word guard reads: textContent, with every whole-word base58 run as long as an
 * address (32-44) or a signature (87-88) taken out. They are random per run, and a
 * case-insensitive guard finds words spelled inside them: "aPy" in
 * 9UaPybzGR1pu5SgwZGwGPZur6vfVdUqRAwtn9ErHULYP failed E19 once, and "faiL" fits in a
 * signature. Taken out text node by text node, because textContent glues neighbours: from
 * "…HULYP" + "APY 12%" one pass over the whole text would take the APY out with the address.
 */
export async function guardText(loc: Locator): Promise<string> {
  const nodes = await loc.evaluate((el) => {
    const out: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(n.nodeValue ?? '');
    return out;
  });
  return nodes.map((t) => t.replace(/\b[1-9A-HJ-NP-Za-km-z]{32,}\b/g, ' ')).join('').replace(/\s+/g, ' ');
}

/** `expect(loc).not.toContainText(word)`, on guardText. As there, a missing element fails it. */
export async function expectNoWord(loc: Locator, word: RegExp): Promise<void> {
  await expect.poll(() => guardText(loc), { message: `no ${word} in the text` }).not.toMatch(word);
}
