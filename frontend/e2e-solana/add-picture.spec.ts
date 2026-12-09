// An add's own picture, end to end (the island's answer forty-two). A real add on the local validator raises the card;
// the island's answer for add-<pool>-<wallet>.gif is a route here, as the island's other clips are in
// receipt-moments.spec.ts (the preview server has no road to memetics.wtf). Three answers:
//
//   the picture at once:  once its ask has ended, Share on X hands over the add's picture, the band across its top.
//   202 for ever:         a tap hands the flash at once, with the band, as today.
//   503:                  the flash goes, as today.
//
// In each, the picture's name is asked twice, once as the wallet signs and once after the card is on the page, and
// every ask is made with `cache: 'reload'`: vercel.json lets the browser keep anything under /share/ a week. (Routing
// turns this browser's HTTP cache off, so the page's own fetch is read for that, not the request.)
// The brick's read (api/_lib/brick.js) is asked of the same validator before and after the first add: dark, then lit
// with its day proven.
//
// The share sheet is this browser's own stand-in, put on the page only for the tap: a touch screen whose sheet takes a
// GIF, which keeps the file it is handed. Before the tap the page is a computer's, as in receipt-moments.spec.ts.
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';
import { PublicKey, type Keypair } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RECEIPT_WORDS } from '../src/lib/arrival';
import { readGif } from '../src/lib/gifBand';
import { fundedKeypair, sol } from './fixtures/chain';
import { createSolPool, createToken2022MetadataOnly, transferTokens, type CreatedPool } from './fixtures/lp';
import { actor, addAndReview, connect, openPools, press, type Actor } from './fixtures/lpPage';
import { ui, clickReal } from './fixtures/ui';
// @ts-expect-error: the server's plain JS, read here against the same validator.
import { readFloor } from '../api/_lib/brick.js';

const UNIT = 1_000_000n;
const SYMBOL = 'PICTURE';
const POOL_PRICE = 1e-5;
const PHONE = { width: 390, height: 560 };
const LOCALNET = process.env.E2E_SOLANA_RPC ?? 'http://127.0.0.1:8899';
/** The flash: the Pillow-made GIF of lib/__fixtures__/gifBand, three frames. */
const FLASH = readFileSync(join(process.cwd(), 'src/lib/__fixtures__/gifBand/pillow-noise.gif'));
/** The add's picture: E2E_ADD_GIF (the island's own, as its maker serves it), else the flash a frame short. */
const PICTURE = process.env.E2E_ADD_GIF
  ? readFileSync(process.env.E2E_ADD_GIF)
  : Buffer.concat([FLASH.subarray(0, readGif(FLASH)!.frames.at(-2)!.end), Buffer.from([0x3b])]);
/** vercel.json's header for every answer under /share/. */
const KEPT_A_WEEK = { 'cache-control': 'public, max-age=604800' };

let creator: Keypair;
let mint: PublicKey;
let pool: CreatedPool;

const card = (p: Page) => p.getByTestId('receipt-card');
const size = (b: Buffer) => {
  const g = readGif(new Uint8Array(b))!;
  return { width: g.width, height: g.height, frames: g.frames.length };
};
/** A GIF with the band across its top: as wide, a tenth of its width taller, every frame kept. */
const banded = (b: Buffer) => ({ ...size(b), height: size(b).height + Math.round(size(b).width / 10) });

type Island = 'gif' | 'making' | 'unread';
interface Ask { at: number }

/** One person, the island's routes, and every ask of the add's picture with when it left. */
async function person(browser: Browser, kp: Keypair, island: Island): Promise<{ a: Actor; asks: Ask[] }> {
  const a = await actor(browser, kp, { prices: new Map([[mint.toBase58(), { solPerToken: POOL_PRICE * 1.2, decimals: 6 }]]) });
  await a.ctx.route('**/api/jupiter/tokens/v2/search?*', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: mint.toBase58(), symbol: SYMBOL, name: 'Picture Test', decimals: 6, isVerified: true, tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58() }]) }),
  );
  const addFile = `add-${pool.address.toBase58()}-${kp.publicKey.toBase58()}.gif`;
  const asks: Ask[] = [];
  await a.ctx.route('**/share/moment/**', (route: Route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop()!;
    if (file !== addFile) return route.fulfill({ status: 200, headers: { ...KEPT_A_WEEK, 'content-type': 'image/gif' }, body: FLASH });
    asks.push({ at: Date.now() });
    if (island === 'gif') return route.fulfill({ status: 200, headers: { ...KEPT_A_WEEK, 'content-type': 'image/gif' }, body: PICTURE });
    if (island === 'making') return route.fulfill({ status: 202, headers: { ...KEPT_A_WEEK, 'content-type': 'text/plain', 'retry-after': '2' }, body: 'making it' });
    return route.fulfill({ status: 503, headers: { ...KEPT_A_WEEK, 'content-type': 'text/plain' }, body: 'the floor could not be read' });
  });
  await a.page.addInitScript((file: string) => {
    const w = window as unknown as { addAsks?: (string | null)[] };
    w.addAsks = [];
    const real = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/${file}`)) w.addAsks!.push(init?.cache ?? null);
      return real(input, init);
    };
  }, addFile);
  await a.page.addInitScript(() => {
    new MutationObserver(() => {
      const w = window as unknown as { cardAt?: number };
      if (w.cardAt === undefined && document.querySelector('[data-testid="receipt-card"]')) w.cardAt = Date.now();
    }).observe(document, { childList: true, subtree: true });
  });
  await a.page.setViewportSize(PHONE);
  return { a, asks };
}

/** Add 0.2 SOL's worth, sign, and wait for the card. */
async function addToCard(a: Actor): Promise<void> {
  const p = a.page;
  await openPools(p, mint);
  await connect(p);
  const { panel } = await addAndReview(a, pool.address, '0.2');
  await press(ui.lp.reviewAdd(panel), 'Review: add liquidity');
  await expect(ui.review(p)).toBeVisible({ timeout: 60_000 });
  await clickReal(ui.signButton(p), 'Sign in wallet');
  await expect.poll(() => a.wallet.signed().length, { timeout: 90_000 }).toBe(1);
  await expect(card(p)).toBeVisible({ timeout: 90_000 });
  // What went in is read from the add's own transaction: the band waits for it.
  await expect(card(p).getByTestId('receipt-rows')).not.toContainText('Reading the fee', { timeout: 30_000 });
}

/** Tap Share on X on a phone whose sheet takes a GIF; the file it was handed. A tap with no file in hand waits, as today. */
async function tapShare(p: Page): Promise<{ name: string; text: string; bytes: Buffer }> {
  await p.evaluate(() => {
    const w = window as unknown as { handed?: unknown };
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => (q === '(pointer: coarse)' ? ({ matches: true, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) : real(q))) as typeof window.matchMedia;
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => {
        const f = data.files![0]!;
        const b = new Uint8Array(await f.arrayBuffer());
        let s = '';
        for (const x of b) s += String.fromCharCode(x);
        w.handed = { name: f.name, text: data.text, b64: btoa(s) };
      },
    });
  });
  const share = card(p).getByTestId('receipt-share');
  await share.click();
  if (await card(p).getByText(RECEIPT_WORDS.momentGetting).isVisible()) {
    await expect(card(p).getByText(RECEIPT_WORDS.momentReady)).toBeVisible({ timeout: 60_000 });
    await share.click();
  }
  await expect.poll(() => p.evaluate(() => !!(window as unknown as { handed?: unknown }).handed)).toBe(true);
  const h = await p.evaluate(() => (window as unknown as { handed: { name: string; text: string; b64: string } }).handed);
  return { name: h.name, text: h.text, bytes: Buffer.from(h.b64, 'base64') };
}

/** The picture's name was asked once as the wallet signed and again after the card rose, each time of the network. */
async function askedTwice(p: Page, asks: Ask[]): Promise<void> {
  const cardAt = await p.evaluate(() => (window as unknown as { cardAt?: number }).cardAt ?? null);
  expect(cardAt, 'the card was put on the page').not.toBeNull();
  test.info().annotations.push({ type: 'asks', description: JSON.stringify({ cardAt, asks }) });
  expect(asks.filter((x) => x.at < cardAt!), 'asked once as the wallet signed').toHaveLength(1);
  expect(asks.filter((x) => x.at >= cardAt!).length, 'asked again once the card rose').toBeGreaterThanOrEqual(1);
  // Each ask the page made goes to the network, never to the browser's week-old copy.
  const made = await p.evaluate(() => (window as unknown as { addAsks: (string | null)[] }).addAsks);
  test.info().annotations.push({ type: 'fetch cache', description: JSON.stringify(made) });
  expect(made.length).toBe(asks.length);
  for (const c of made) expect(c, 'asked past the browser cache').toBe('reload');
}

async function readBrick(wallet: PublicKey): Promise<Record<string, unknown>> {
  process.env.SOLANA_RPC_URL = LOCALNET;
  return (await readFloor(pool.address.toBase58(), wallet.toBase58())) as Record<string, unknown>;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  creator = await fundedKeypair(40);
  mint = await createToken2022MetadataOnly(creator, { name: 'Picture Test', symbol: SYMBOL, supply: 10_000_000n * UNIT });
  pool = await createSolPool(creator, mint, { configIndex: 1, sol: sol(10), tokens: 1_000_000n * UNIT, at: 'standard', tokenProgram: TOKEN_2022_PROGRAM_ID });
});

test('the island has the picture: once its ask has ended, Share on X hands it over with the band; the read is dark, then lit on day 1', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const me = await fundedKeypair(5);
  await transferTokens(creator, me.publicKey, mint, 100_000n * UNIT);
  const before = await readBrick(me.publicKey);
  await test.info().attach('brick-read-before.json', { body: JSON.stringify(before), contentType: 'application/json' });
  expect(before).toMatchObject({ pool: pool.address.toBase58(), wallet: me.publicKey.toBase58(), coin: mint.toBase58(), lit: false, lit_since_unix: null, trades: null });

  const { a, asks } = await person(browser, me, 'gif');
  const p = a.page;
  await addToCard(a);
  await p.screenshot({ path: test.info().outputPath('receipt-picture-1-risen.png') });
  await expect.poll(() => asks.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await askedTwice(p, asks);

  const after = await readBrick(me.publicKey);
  await test.info().attach('brick-read-after.json', { body: JSON.stringify(after), contentType: 'application/json' });
  expect(after).toMatchObject({ lit: true, trades: null, coin: mint.toBase58() });
  expect(after.lit_since_unix, 'the day is proven').toEqual(expect.any(Number));
  expect(Math.floor(((after.as_of_unix as number) - (after.lit_since_unix as number)) / 86_400) + 1, 'day 1').toBe(1);

  const handed = await tapShare(p);
  await p.screenshot({ path: test.info().outputPath('receipt-picture-2-shared.png') });
  await test.info().attach('handed.gif', { body: handed.bytes, contentType: 'image/gif' });
  expect(handed.text).toBe(`${RECEIPT_WORDS.lpPost(SYMBOL)} ${RECEIPT_WORDS.lpLink(mint.toBase58())}`);
  expect(handed.name).toBe(`memetics-finance-add-${SYMBOL.toLowerCase()}.gif`);
  expect(size(handed.bytes), 'the add’s picture, with the band across its top').toEqual(banded(PICTURE));
  expect(a.rpc.violations).toEqual([]);
  await a.ctx.close();
});

test('the island is still making it (202 for ever): a tap hands the flash at once, with the band, as today', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const me = await fundedKeypair(5);
  await transferTokens(creator, me.publicKey, mint, 100_000n * UNIT);
  const { a, asks } = await person(browser, me, 'making');
  const p = a.page;
  await addToCard(a);
  await expect.poll(() => asks.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await askedTwice(p, asks);
  const handed = await tapShare(p);
  await p.screenshot({ path: test.info().outputPath('receipt-making-shared.png') });
  await expect(card(p).getByText(RECEIPT_WORDS.momentGetting)).toHaveCount(0);
  expect(handed.name).toBe(`memetics-finance-flash-${SYMBOL.toLowerCase()}.gif`);
  expect(size(handed.bytes), 'the flash, with the band across its top').toEqual(banded(FLASH));
  expect(a.rpc.violations).toEqual([]);
  await a.ctx.close();
});

test('the island answers 503: the flash goes, as today', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const me = await fundedKeypair(5);
  await transferTokens(creator, me.publicKey, mint, 100_000n * UNIT);
  const { a, asks } = await person(browser, me, 'unread');
  const p = a.page;
  await addToCard(a);
  // Asked at signing, then once and twice more after 3 s each.
  await expect.poll(() => asks.length, { timeout: 30_000 }).toBe(4);
  await askedTwice(p, asks);
  const handed = await tapShare(p);
  await p.screenshot({ path: test.info().outputPath('receipt-unread-shared.png') });
  expect(size(handed.bytes), 'the flash, with the band across its top').toEqual(banded(FLASH));
  expect(a.rpc.violations).toEqual([]);
  await a.ctx.close();
});
