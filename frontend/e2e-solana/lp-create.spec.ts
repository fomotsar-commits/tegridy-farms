// "Open a pool" on /pools, end to end, against the mainnet cp-swap binary on the local
// validator (SPEC_S2_CREATE 5.5, P1-P19). Fee tier 1 is seeded with mainnet's own bytes
// (CapqvAA9…, byte-checked by global-setup.ts before any spec runs).
//
// As in lp-write.spec.ts, the page is the thing under test: what the review should say is
// worked out HERE from fresh reads (the tier, live rents, isqrt of the typed amounts, the
// stub's market price worked out the way the page works it out), what was signed is read
// from the test wallet's records (its guard decoded the exact bytes), and what moved is read
// from the chain afterwards. Every button pressed is checked with elementFromPoint, and
// every scenario ends with the RPC guard's violations empty.
//
// Every pool here is paired with SOL. Pools paired with USDC or BAYLA are in
// lp-coins.spec.ts. Owner ruling 2026-10-04 (any token may have a pool): P10 and P11 hold
// the page to warnings where it used to refuse, each to an opening that lands. Owner
// ruling 2026-11-01 (one pool per pair and fee tier): P1, P5 and P16 hold the form to
// naming the pool that takes the SOL pair and keeping Review off; P4 and P18 open at a
// one-off address, because the pool at the standard address there takes no deposits.
//
// Group A runs on chromium AND mobile-chrome against one chain, so each project makes its
// own tokens in its own beforeAll. Group B is chromium only.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction } from '@solana/spl-token';
import {
  WSOL, accountDataLength, accountOwner, ata, chain, fundedKeypair, lamportDelta, lamports, landedTx, metadataFacts, mintFacts, poolFacts, poolsFor, sol, tokenAmount, txAccountKeys,
  wrapSol, CP_SWAP_PROGRAM, METAPLEX,
} from './fixtures/chain';
import {
  CREATE_POOL_FEE_RECEIVER, createClassicToken, createLaunchTierPool, createSolPool, createToken2022MetadataOnly, createTransferHookToken, freshPricedToken, squatStandard,
  transferTokens, type CreatedPool, type JupiterStub,
} from './fixtures/lp';
import {
  actor, closeAll, connect, ensureConnected, openPools, openRemove, pendingNotes, poolCard, positionRow, press, pressable, reviewDeposit, reviewRows,
  shareRow, signConfirmed, signedSol, solExact, SOL, tok, units, withdrawPlan, openAdd, type Actor, type Prices,
} from './fixtures/lpPage';
import { ui, expectHeldSign, expectNoWord, expectPressableAtSizes, expectTold, expectWarningsInView, guardText, holdToSign, openShare, tapHeldSign, tokensToInput } from './fixtures/ui';
import { formatSol, parseDecimalToBaseUnits } from '../src/lib/launcher/solana/curve/format';
import { initializeIx, withdrawIx } from '../src/lib/solana/cpswap/ix';
import {
  AMM_CONFIG_OFFSETS, decodeAmmConfig, deriveAmmConfig, deriveLpMint, derivePool, deriveVault, publicTierConfig, sortMints, type AmmConfigView,
} from '../src/lib/solana/cpswap/program';
import { CREATOR_FEE_SWITCH, feeSplit } from '../src/lib/solana/cpswap/venue';
import { formatSolPrice, tradeCostText } from '../src/lib/solana/lp/format';
import { feeReserveFor, isqrt, planCreate, spendableSol } from '../src/lib/solana/lp/liquidityMath';
import { SOL_COIN } from './fixtures/coins';
// The market sums are worked out by hand in fixtures/market.ts, never imported from
// src/lib/solana/lp/opening.ts: that file does not load in Node (see market.ts).
import { gapOf, lossAtMarketUp, matchAtMarket, priceOf, stubMid } from './fixtures/market';

const DEC = 6;
const UNIT = 10n ** BigInt(DEC);
/** Every priced token is quoted at 1 SOL per million tokens unless said. */
const FAIR = 1e-6;
const TEN_YEARS = 10 * 365 * 86_400;
/** A pair that has its pool: no boxes and no Review, so no second pool can be opened; one press goes to that pool's own form. */
async function expectTakenNotAForm(p: Page, symbol: string, o: { offMarket?: boolean } = {}) {
  const panel = ui.lp.create.panel(p);
  const add = panel.getByRole('button', { name: `Add to the ${symbol} pool`, exact: true });
  // A pool priced off the market is named, and this form sends nobody into it (CreatePoolCard.tsx `offMarketLine`).
  if (o.offMarket) {
    await expect(panel.getByTestId('lp-create-taken').locator('.tell-short')).toHaveText(`The ${symbol} pool is already open, but its price is off the market`, { timeout: 30_000 });
    await expect(add).toHaveCount(0);
  } else await expect(add).toBeVisible({ timeout: 30_000 });
  await expect(ui.lp.create.review(p)).toHaveCount(0);
  await expect(panel.getByRole('textbox')).toHaveCount(0);
}

/** The locked shares, as the page writes them (shares show in 9 decimals; see panelKit.ts LOCKED_SHARES_TEXT). */
const LOCKED_SHARES = '0.0000001 pool shares (100 of the smallest unit)';
/** The same on the review, which has the count alone. */
const LOCKED_ON_REVIEW = '0.0000001 pool shares';
const MONEY = 'Jupiter does not send trades to our pools';
const TIER1 = publicTierConfig(CP_SWAP_PROGRAM);

/** A price book a fixture can register a fresh token in before any browser exists. */
const bookOf = (prices: Prices): Pick<JupiterStub, 'setPrice'> => ({
  setPrice: (mint, solPerToken, decimals) => void prices.set(mint, { solPerToken, decimals: decimals ?? DEC }),
});

// ── what the page works out, worked out here ───────────────────────────────────

/**
 * The market price the page reads from the Jupiter stub, in SOL per token: the stub's two
 * quotes turned into a price the way the page does it (fixtures/market.ts `stubMid`).
 */
const stubMarket = (solPerToken: number, decimals = DEC): number => stubMid(solPerToken, decimals);
/** The other side of a SOL opening at `market`: keep the SOL typed and work out the tokens, or the other way round. */
const matchSol = (keep: 'coin' | 'token', amount: bigint, market: number, decimals = DEC): bigint =>
  matchAtMarket({ keep, amount, pricePerToken: market, tokenDecimals: decimals, coin: SOL_COIN });

async function tierView(index: 0 | 1): Promise<AmmConfigView> {
  const address = deriveAmmConfig(CP_SWAP_PROGRAM, index);
  const a = await chain().getAccountInfo(address, 'confirmed');
  const v = a ? decodeAmmConfig(address.toBase58(), a.data) : null;
  if (!v) throw new Error(`fee tier ${index} is not on the validator`);
  return v;
}
const tierText = (c: AmmConfigView) =>
  // A pool this site opens goes through `initialize`, which switches its creator fee off.
  `Tier ${c.index}: traders pay ${tradeCostText(c, CREATOR_FEE_SWITCH.publicOpen)}; LPs keep ${feeSplit(c).lpKeepsPct.toFixed(3)}% of each trade, the venue ${feeSplit(c).venueTakesPct.toFixed(3)}%`;

/**
 * What Metaplex keeps for making a record, on top of its rent: a flat 0.01 SOL, measured on
 * mainnet by simulation and on the validator's clone of it (NOTES 2026-10-06). Every landed
 * record below is held to its rent plus exactly this.
 */
const METAPLEX_CREATE_FEE = 10_000_000n;
/** The share's name record as the pool program writes it: Metaplex MetadataV1, padded to 607 bytes. */
const NAME_RECORD_BYTES = 607;
const VAULT = 'GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd';
interface Rents { r0: bigint; r165: bigint; neverRefunded: bigint; nameRecord: bigint }
/**
 * Live rents: the pool (637), its price record (4075), its share mint (82) and its two 165-byte
 * vaults never come back; nor does the share's name record (607 bytes, plus Metaplex's fee).
 */
async function liveRents(): Promise<Rents> {
  const [r0, r82, r165, r637, r4075, r607] = (await Promise.all([0, 82, 165, 637, 4075, NAME_RECORD_BYTES].map((n) => chain().getMinimumBalanceForRentExemption(n)))).map(BigInt) as [bigint, bigint, bigint, bigint, bigint, bigint];
  return { r0, r165, neverRefunded: r637 + r4075 + r82 + r165 + r165, nameRecord: r607 + METAPLEX_CREATE_FEE };
}

const standardOf = (mint: PublicKey) => {
  const { token0, token1 } = sortMints(WSOL, mint);
  return derivePool(CP_SWAP_PROGRAM, TIER1, token0, token1);
};

/** The opening the review should show, from the typed amounts and fresh reads. */
async function expectedOpening(mint: PublicKey, solIn: bigint, tokenIn: bigint, decimals = DEC) {
  const { token0 } = sortMints(WSOL, mint);
  const plan = planCreate({ quoteIsToken0: token0.equals(WSOL), quote: solIn, token: tokenIn, availableQuote: null, availableToken: null });
  if ('problem' in plan) throw new Error(`opening plan: ${plan.problem}`);
  expect(plan.supply).toBe(isqrt(solIn * tokenIn));
  expect(plan.lp).toBe(plan.supply - 100n);
  return { plan, tier: await tierView(1), rents: await liveRents(), decimals };
}

/**
 * Every 4.4 row, checked against Node's numbers. Returns the pool address the review names.
 * `market`: the market price the review should compare with, or null when Jupiter has no
 * route for the token. `gap`: how far off the opening is ("4.8% below") when it is more
 * than 3% from the market; left out, the opening is at the market.
 */
async function checkCreateReview(
  p: Page,
  rows: Record<string, string>,
  o: { mint: PublicKey; sol: bigint; token: bigint; origin: 'standard' | 'other'; market: number | null; decimals?: number; gap?: string },
): Promise<PublicKey> {
  const d = o.decimals ?? DEC;
  const { plan, tier, rents } = await expectedOpening(o.mint, o.sol, o.token, d);
  const pool = new PublicKey(rows['Pool']!);
  if (o.origin === 'standard') {
    expect(pool.equals(standardOf(o.mint)), 'the standard tier-1 address').toBe(true);
    expect(rows['Pool kind']).toBe('Standard address for fee tier 1');
  } else {
    expect(pool.equals(standardOf(o.mint)), 'not the standard address').toBe(false);
    expect(rows['Pool kind']).toBe('Its own address: the standard address is taken, so this pool gets a new address made in this browser');
    await expect(ui.review(p)).toContainText("Your wallet will show that this transaction needs a second signature. That is the new pool's own address: this page signs it after you, then forgets the key.");
  }
  expect(rows['Token (mint)']).toBe(o.mint.toBase58());
  expect(rows['Paired with']).toBe('SOL');
  expect(rows['Fee tier']).toBe(tierText(tier));
  expect(rows['You put in']).toBe(`${solExact(o.sol)} and ${units(o.token, d)} tokens`);
  const opening = `1 token = ${formatSolPrice(priceOf(o.sol, o.token, d, SOL_COIN))} SOL`;
  // The market's own price is a row of its own, and is not there when Jupiter has none.
  expect(rows['Market price']).toBe(o.market === null ? undefined : `${formatSolPrice(o.market)} SOL (Jupiter, read just now)`);
  if (o.market === null) {
    // Jupiter ANSWERED that it has no route: the opener sets the price, and the row says so.
    expect(rows['Opening price']).toBe(`${opening}. No market price: you set it`);
    expect(rows['Estimated cost of that gap'], 'no estimated loss with nothing to compare with').toBeUndefined();
  } else if (o.gap) {
    // More than 3% from the market: built anyway, said in the row, and its estimated cost has a row of its own.
    expect(rows['Opening price']).toBe(`${opening}, ${o.gap} the market. That is off by more than 3%.`);
    const loss = lossAtMarketUp({ coinAmount: o.sol, tokenAmount: o.token, tokenDecimals: d, marketPricePerToken: o.market, coin: SOL_COIN });
    expect(rows['Estimated cost of that gap']).toBe(`up to about ${solExact(loss)} of what you put in`);
  } else {
    expect(rows['Opening price']).toMatch(new RegExp(`^${esc(`${opening}, `)}\\d+\\.\\d% (above|below) the market$`));
    expect(rows['Estimated cost of that gap'], 'no estimated loss on an opening at the market').toBeUndefined();
  }
  expect(rows['Opens for trading']).toBe('At once (one second after it lands)');
  expect(rows['Fee to open the pool']).toBe(`${solExact(tier.createPoolFee)}, to the team's vault, not refundable`);
  expect(rows["Fee account of the team's vault"]).toBe(CREATE_POOL_FEE_RECEIVER.toBase58());
  expect(rows['Account deposits that never come back']).toBe(solExact(rents.neverRefunded));
  expect(rows['Name record of the pool share']).toBe(
    `${solExact(rents.nameRecord)}, never returned (${solExact(METAPLEX_CREATE_FEE)} is Metaplex's fee)`,
  );
  expect(rows['Your pool-share account']).toBe(`${solExact(rents.r165)}, back if you close it later`);
  expect(rows['You get']).toBe(`${units(plan.lp, 9)} pool shares`);
  expect(rows['Locked in the pool forever']).toBe(`${LOCKED_ON_REVIEW}, worth about ${SOL(plan.locked.quote)} and ${tok(plan.locked.token, d)} tokens`);
  const share = Number((plan.lp * 1_000_000n) / plan.supply) / 10_000;
  expect(rows['Your share of the pool']).toBe(share < 0.01 ? '<0.01%' : `${share.toFixed(2)}%`);
  expect(rows["Test run: the team's vault gains, in SOL (the fee, plus any already there)"]).toBe(`+${tok(tier.createPoolFee, 9)}`);
  await expect(ui.review(p).getByTestId('lp-review-disclosure')).toContainText(MONEY);
  return pool;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── the create card and panel ──────────────────────────────────────────────────

const createCard = (p: Page) => ui.lp.create.card(p);

/** The card says `offer`; open the panel and wait for the wallet's balances (Max SOL). */
async function openCreate(p: Page): Promise<Locator> {
  await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
  await press(ui.lp.create.openButton(p), 'Open a pool');
  const panel = ui.lp.create.panel(p);
  await expect(panel).toBeVisible();
  await expect(ui.lp.create.maxSol(p)).toBeVisible({ timeout: 30_000 });
  return panel;
}

/** Type `solText` SOL, press Match the market price, and read back the token box the page set. */
async function solThenMatch(p: Page, solText: string, decimals = DEC): Promise<{ sol: bigint; token: bigint }> {
  await ui.lp.create.solToPut(p).fill(solText);
  await press(ui.lp.create.match(p), 'Match the market price');
  await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'agrees');
  await expect(ui.lp.create.tokensToPut(p)).not.toHaveValue('');
  const solIn = parseDecimalToBaseUnits(solText, 9)!;
  const token = parseDecimalToBaseUnits(await ui.lp.create.tokensToPut(p).inputValue(), decimals)!;
  return { sol: solIn, token };
}

async function reviewCreate(p: Page): Promise<Record<string, string>> {
  await expect(ui.lp.create.review(p)).toBeEnabled({ timeout: 30_000 });
  await press(ui.lp.create.review(p), 'Review: open the pool');
  const rows = await reviewRows(p);
  await expectHeldSign(p);
  return rows;
}

/** Read again until the pool is open by the WALL clock (the browser quotes on its own clock; see chain.ts waitForPoolOpenByWallClock). */
async function waitPoolOpen(pool: PublicKey, maxMs = 5 * 60_000): Promise<void> {
  const open = Number((await poolFacts(pool)).pool.openTime);
  const waitMs = Math.max(0, (open + 2) * 1000 - Date.now());
  if (waitMs > maxMs) throw new Error(`the pool opens ${Math.round(waitMs / 1000)} s from now by the wall clock: the validator clock has drifted too far, restart it`);
  await new Promise((r) => setTimeout(r, waitMs));
}

/** What a pool opened by the site holds, read in Node. */
async function checkOpenedPool(o: {
  pool: PublicKey; mint: PublicKey; owner: PublicKey; sol: bigint; token: bigint; tokenProgram?: PublicKey;
  signature: string; feeBefore: bigint; tokenBefore: bigint; fee: bigint;
}): Promise<void> {
  const f = await poolFacts(o.pool);
  const supply = isqrt(o.sol * o.token);
  expect(f.pool.ammConfig, 'the pool is on fee tier 1').toBe(TIER1.toBase58());
  expect(f.pool.lpSupply).toBe(supply);
  const t = await landedTx(o.signature);
  expect(Number(f.pool.openTime) <= (t.blockTime ?? 0) + 1, `open_time ${f.pool.openTime} ≤ landing ${t.blockTime} + 1`).toBe(true);
  const tokenProgram = o.tokenProgram ?? TOKEN_PROGRAM_ID;
  const solVault = deriveVault(CP_SWAP_PROGRAM, o.pool, WSOL);
  const tokenVault = deriveVault(CP_SWAP_PROGRAM, o.pool, o.mint);
  expect(await tokenAmount(solVault)).toBe(o.sol);
  expect(await tokenAmount(tokenVault)).toBe(o.token);
  expect(await accountDataLength(solVault)).toBe(165);
  expect(await accountDataLength(tokenVault)).toBe(165);
  expect(await accountOwner(solVault)).toEqual(TOKEN_PROGRAM_ID);
  expect(await accountOwner(tokenVault)).toEqual(tokenProgram);
  const lpAccount = ata(deriveLpMint(CP_SWAP_PROGRAM, o.pool), o.owner);
  expect(await accountOwner(lpAccount), 'the pool-share account is classic').toEqual(TOKEN_PROGRAM_ID);
  expect(await tokenAmount(lpAccount)).toBe(supply - 100n);
  expect(o.tokenBefore - ((await tokenAmount(ata(o.mint, o.owner, tokenProgram))) ?? 0n), 'the tokens left by exactly the typed amount').toBe(o.token);
  expect((await tokenAmount(CREATE_POOL_FEE_RECEIVER))! - o.feeBefore, 'the fee account received exactly the fee').toBe(o.fee);
  await checkShareNamed(o.pool);
}

/**
 * The opening named its share in the same transaction: Metaplex's record for the share mint
 * holds the pool program's own words and link, the vault as its editor, and exactly its rent
 * plus Metaplex's fee (read here from the chain, never from the site).
 */
async function checkShareNamed(pool: PublicKey): Promise<void> {
  const lpMint = deriveLpMint(CP_SWAP_PROGRAM, pool);
  const m = await metadataFacts(lpMint);
  expect(m, 'the share has its name record').not.toBeNull();
  expect(m!.owner.equals(METAPLEX), "the record is Metaplex's").toBe(true);
  expect(m!.mint.equals(lpMint), 'the record is for the share mint').toBe(true);
  expect([m!.name, m!.symbol, m!.uri]).toEqual(['Memetics Pool Share', 'MEM-LP', `https://memetics.finance/mint/${lpMint.toBase58()}.json`]);
  expect(m!.updateAuthority.toBase58(), 'the vault edits the name').toBe(VAULT);
  expect(m!.isMutable, 'the vault can give it the pair name later').toBe(true);
  expect(m!.size).toBe(NAME_RECORD_BYTES);
  expect(m!.lamports, "its rent plus Metaplex's fee").toBe(BigInt(await chain().getMinimumBalanceForRentExemption(NAME_RECORD_BYTES)) + METAPLEX_CREATE_FEE);
}

/**
 * The opener's SOL change, worked out in Node from fresh reads (SPEC_S2_CREATE 3.3, 5.5):
 * what went in, tier 1's fee, the pool's never-refunded deposits, the pool-share account's
 * rent and the landed network fee. A wrapped-SOL account the opening makes is closed in
 * the same transaction, and one the wallet already held ends as it began, so neither
 * moves SOL. Not the review's own test-run line: that comes from the same simulation the
 * page shows, so a change that took more SOL would show on both sides.
 */
async function checkOpenerSol(t: Awaited<ReturnType<typeof landedTx>>, owner: PublicKey, solIn: bigint, emptyWsolClosed = 0n): Promise<void> {
  const [tier, rents] = await Promise.all([tierView(1), liveRents()]);
  const networkFee = BigInt(t.meta!.fee);
  // `emptyWsolClosed`: the lamports of a wrapped-SOL account the opener already had,
  // empty, before the opening. The opening closes it (wsol.ts) and those come back.
  expect(lamportDelta(t, owner), "the opener's SOL change, worked out in Node").toBe(
    -(solIn + tier.createPoolFee + rents.neverRefunded + rents.nameRecord + rents.r165 + networkFee) + emptyWsolClosed,
  );
}

/** What the wallet signed for an opening: one initialize, open_time 0, the fee account and tier 1 in their slots, then the share's name. */
function checkSignedOpening(a: Actor, pool: PublicKey, origin: 'standard' | 'co-signer') {
  const opens = a.wallet.lastSigned().instructions.filter((i) => i.program === 'cp-swap');
  expect(opens.map((i) => i.name)).toEqual(['initialize', 'create_lp_metadata']);
  expect(opens[1]!.accounts.pool_state).toBe(pool.toBase58());
  expect(opens[1]!.accounts.update_authority).toBe(VAULT);
  const init = opens[0]!;
  expect(init.args.openTime).toBe('0');
  expect(init.args.origin).toBe(origin);
  expect(init.accounts.create_pool_fee).toBe('2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa');
  expect(init.accounts.amm_config).toBe(TIER1.toBase58());
  expect(init.accounts.pool_state).toBe(pool.toBase58());
  return init;
}

// ── secrets in storage ─────────────────────────────────────────────────────────

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function fromBase58(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('not base58');
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
/** Where, if anywhere, a stored value holds a 64-byte secret key whose public half is `pool`. */
function secretFor(values: string[], pool: PublicKey): string | null {
  const pk = Buffer.from(pool.toBytes());
  const isIt = (b: Uint8Array) => b.length === 64 && Buffer.from(b.subarray(32)).equals(pk);
  for (const v of values) {
    for (const m of v.matchAll(/\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){63}\s*\]/g)) if (isIt(Uint8Array.from(JSON.parse(m[0]) as number[]))) return 'a number array';
    for (const m of v.matchAll(/[0-9a-fA-F]{128}/g)) if (isIt(Buffer.from(m[0], 'hex'))) return 'hex';
    for (const m of v.matchAll(/[A-Za-z0-9+/_-]{85,88}={0,2}/g)) if (isIt(Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64'))) return 'base64';
    for (const m of v.matchAll(/[1-9A-HJ-NP-Za-km-z]{80,90}/g)) if (isIt(fromBase58(m[0]))) return 'base58';
  }
  return null;
}
const storageValues = (p: Page) =>
  p.evaluate(() => {
    const out: string[] = [];
    for (const s of [sessionStorage, localStorage]) for (let i = 0; i < s.length; i++) { const k = s.key(i)!; out.push(k, s.getItem(k) ?? ''); }
    return out;
  });

// ════════════════════════════════════════════════════════════════════════════
// GROUP A: chromium AND mobile-chrome. Each project mints its own tokens.
// ════════════════════════════════════════════════════════════════════════════

const A = {} as { prices: Prices; opener: Keypair; t1: PublicKey; creator: Keypair; t2: PublicKey; t3: PublicKey; ta: PublicKey; poolA: CreatedPool };

test.describe('group A (chromium and mobile-chrome)', () => {
  test.beforeAll(async () => {
    test.setTimeout(8 * 60_000);
    A.prices = new Map();
    const book = bookOf(A.prices);
    [A.opener, A.creator] = await Promise.all([fundedKeypair(10), fundedKeypair(30)]);
    await Promise.all([
      (async () => { A.t1 = await freshPricedToken(A.opener, book); })(),
      (async () => {
        A.t2 = await freshPricedToken(A.creator, book);
        A.t3 = await freshPricedToken(A.creator, book);
      })(),
      (async () => {
        // Another token with a passing tier-1 pool, where the creator holds a share.
        A.ta = await freshPricedToken(A.creator, book);
        A.poolA = await createSolPool(A.creator, A.ta, { configIndex: 1, sol: sol(1), tokens: 1_000_000n * UNIT, at: 'standard' });
      })(),
    ]);
  });

  test('P1: opening on fee tier 1 at the standard address: the card offers, Match sets the market, the review is the opening, and the chain holds exactly that', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    expect(TIER1.toBase58(), 'tier 1 derives to mainnet\'s address').toBe('CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy');
    const a = await actor(browser, A.opener, { prices: A.prices });
    const p = a.page;
    await openPools(p, A.t1);
    await connect(p);
    const tier = await tierView(1);
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(createCard(p)).toContainText(
      `No pool for this token yet. You can open the first one on the public fee tier (read just now): ${tradeCostText(tier, CREATOR_FEE_SWITCH.publicOpen)}.`,
    );
    // The fee to open is said once, in the cost line right above the button: the whole cost as a number, its parts one press away.
    await expect(createCard(p).getByTestId('lp-create-cost').locator('.fig-value')).toHaveText(/^~0\.\d+ SOL$/);
    await expect(createCard(p).getByTestId('lp-create-cost')).toContainText(`Opening a pool costs ${formatSol(tier.createPoolFee, 9)} SOL to the venue plus about `);
    await expect(createCard(p)).toContainText(MONEY);
    await openCreate(p);
    const market = stubMarket(FAIR);
    const { sol: solIn, token } = await solThenMatch(p, '1');
    expect(token, 'the token box is the SOL typed, at the page\'s market price').toBe(matchSol('coin', solIn, market));
    await expect(ui.lp.create.panel(p)).toContainText(LOCKED_SHARES);
    await expect(ui.lp.create.panel(p)).toContainText(MONEY);
    // The card's own board and button are put away while its form is open.
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);
    await expectPressableAtSizes(p, 'P1 panel', [
      [ui.lp.create.match(p), 'Match the market price'],
      [ui.lp.create.maxSol(p), 'Max SOL'],
      [ui.lp.create.review(p), 'Review: open the pool'],
    ]);

    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint: A.t1, sol: solIn, token, origin: 'standard', market });
    await expectPressableAtSizes(p, 'P1 review', [[ui.heldSign(p), 'Hold to open the pool']]);
    await tapHeldSign(p);
    expect(a.wallet.records, 'a tap asked the wallet for nothing').toEqual([]);
    const testRunSol = rows['Test run: your SOL changes by'];
    const feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    const tokenBefore = (await tokenAmount(ata(A.t1, A.opener.publicKey)))!;
    expect(await tokenAmount(ata(WSOL, A.opener.publicKey)), 'no wrapped-SOL account before').toBeNull();

    const { signature, t } = await signConfirmed(a);
    await expect(ui.lp.create.panel(p)).toContainText(`Your pool is open at ${pool.toBase58()}. Swaps can start one second after it landed.`);
    checkSignedOpening(a, pool, 'standard');
    await checkOpenedPool({ pool, mint: A.t1, owner: A.opener.publicKey, sol: solIn, token, signature, feeBefore, tokenBefore, fee: tier.createPoolFee });
    expect(signedSol(lamportDelta(t, A.opener.publicKey)), 'the SOL change is the test run line').toBe(testRunSol);
    await checkOpenerSol(t, A.opener.publicKey, solIn);
    expect(await accountOwner(ata(WSOL, A.opener.publicKey)), 'no wrapped-SOL account left').toBeNull();

    // The outcome's Close goes back to the panel's form. The amounts it opened with are
    // gone, so a stray press of Review opens nothing. The pool just opened now takes the
    // SOL pair (one pool per pair and fee tier, owner ruling 2026-11-01): the form names
    // it and has nothing to fill in; the card says so and still offers a USDC or BAYLA pool.
    await press(ui.outcome(p).getByRole('button', { name: 'Close' }), 'close the outcome');
    await expect(createCard(p)).toHaveAttribute('data-advice', 'opened-here', { timeout: 60_000 });
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer');
    // The page read the pool the moment the opening confirmed, which can be the second
    // before it opens ("Deposits wait until then", train 3's run, 2026-11-08): the finder
    // then reads it again as it opens, with nothing pressed, and only then it takes the pair.
    await expect(poolCard(p, pool)).toHaveAttribute('data-deposits', 'allowed', { timeout: 60_000 });
    await expect(ui.lp.create.panel(p).getByTestId('lp-create-taken')).toContainText(
      `This token already has a SOL pool on the public fee tier that passes the checks: ${pool.toBase58()}. One pool per pair and fee tier, so a second is not opened here: add to that pool instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ.`,
    );
    await expectTakenNotAForm(p, 'SOL');
    // A pair that is still free has its form, and the amounts of the opening that landed are gone from it.
    await press(ui.lp.create.pairWith(p, 'USDC'), 'Pair with USDC');
    await expect(ui.lp.create.tokensToPut(p)).toHaveValue('');
    await expect(ui.lp.create.review(p)).toBeDisabled();
    expect(a.wallet.signed()).toHaveLength(1);
    await closeAll(p, ui.lp.create.panel(p));
    await expect(poolCard(p, pool)).toContainText("You opened this pool just now. Your share is under 'Your positions'.", { timeout: 60_000 });
    await expect(createCard(p)).toHaveAttribute('data-advice', 'opened-here', { timeout: 60_000 });
    await expect(createCard(p).getByTestId('lp-create-opened')).toContainText(`You opened a pool for this token just now (${pool.toBase58()}). Your share is under 'Your positions'.`);
    await expect(createCard(p).getByTestId('lp-create-still')).toHaveText(
      `One pool per pair and fee tier: a second SOL pool is not opened here, so add to that one instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ on the public fee tier, at ${tradeCostText(tier, CREATOR_FEE_SWITCH.publicOpen)}.`,
    );
    await expect(ui.lp.create.openButton(p)).toHaveCount(1);
    await expect(positionRow(p, pool)).toHaveAttribute('data-remove', 'offer', { timeout: 60_000 });
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P2: a reload while an opening is unconfirmed never makes a second pool: Create is held on every token, Add and Remove are not, and Check again settles it', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const a = await actor(browser, A.creator, { prices: A.prices });
    const p = a.page;
    await openPools(p, A.t2);
    await connect(p);
    await openCreate(p);
    const { sol: solIn, token } = await solThenMatch(p, '0.5');
    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint: A.t2, sol: solIn, token, origin: 'standard', market: stubMarket(FAIR) });

    // From the moment it is signed, no status can be read until released.
    a.rpc.fail('getSignatureStatuses', 500, 10 * 60_000);
    await holdToSign(p);
    const out = ui.outcome(p);
    await expect(out).toBeVisible({ timeout: 5 * 60_000 });
    await expect(out).toHaveAttribute('data-status', 'unknown');
    const signature = a.wallet.lastSigned().signature!;
    await expect(out).toContainText(signature);
    await expect(out).toContainText('It may still land. Opening a pool again now could open a second pool and pay the fee to open twice.');
    await expectNoWord(out, /fail/i);
    // It did land: the chain holds the pool. Asked of the pool itself, not of the
    // signature. By now the opening is over a minute old, and under a full run's load the
    // local validator keeps only a few hundred slots of transaction history (chain.ts
    // landedTx): looked up by signature, an opening that landed read "did not land".
    await expect.poll(async () => (await accountOwner(pool))?.toBase58() ?? null, { message: 'the opening landed: its pool is on chain', timeout: 30_000 }).toBe(CP_SWAP_PROGRAM.toBase58());

    await p.reload();
    const pending = ui.lp.pending(p);
    await expect(pending).toBeVisible({ timeout: 60_000 });
    await expect(pending).toContainText(signature);
    await expect(pending).toContainText('opening a pool. Opening another pool stays off until this is checked.');
    await expectNoWord(pending, /fail/i);
    expect(await pendingNotes(p)).toContain(signature);
    await expect(createCard(p)).toHaveAttribute('data-create', 'held', { timeout: 60_000 });
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);

    // Another token: Create is held there too; its pool's Add and the creator's Remove are not.
    await openPools(p, A.ta);
    await expect(createCard(p)).toHaveAttribute('data-create', 'held', { timeout: 60_000 });
    await expect(poolCard(p, A.poolA.address)).toHaveAttribute('data-add', 'offer', { timeout: 60_000 });
    await pressable(ui.lp.addButton(poolCard(p, A.poolA.address)), 'Add liquidity on another pool');
    await ensureConnected(p);
    await expect(positionRow(p, A.poolA.address)).toHaveAttribute('data-remove', 'offer', { timeout: 60_000 });
    await openShare(positionRow(p, A.poolA.address));
    await pressable(ui.lp.removeButton(positionRow(p, A.poolA.address)), 'Remove liquidity on an existing position');

    // Check again while the status still cannot be read: still unknown, still held.
    const failedBefore = a.rpc.failedCount('getSignatureStatuses');
    await press(pending.getByRole('button', { name: 'Check again' }), 'Check again');
    await expect.poll(() => a.rpc.failedCount('getSignatureStatuses'), { timeout: 60_000 }).toBeGreaterThan(failedBefore);
    await expect(pending.getByRole('button', { name: 'Check again' })).toBeEnabled({ timeout: 60_000 });
    await expect(pending).toBeVisible();
    await expectNoWord(pending, /fail/i);
    expect(await pendingNotes(p)).toContain(signature);
    await expect(createCard(p)).toHaveAttribute('data-create', 'held');

    // Released: Check again settles it, and the tab now knows the pool it opened. The load
    // checks the note once on its own; released before that check is refused, it settles
    // the note and the card leaves before Check again can be pressed.
    const loadBefore = a.rpc.failedCount('getSignatureStatuses');
    await openPools(p, A.t2);
    await expect.poll(() => a.rpc.failedCount('getSignatureStatuses'), { timeout: 60_000 }).toBeGreaterThan(loadBefore);
    a.rpc.release('getSignatureStatuses');
    await press(ui.lp.pending(p).getByRole('button', { name: 'Check again' }), 'Check again');
    await expect(ui.lp.pending(p)).toHaveCount(0, { timeout: 60_000 });
    expect(await pendingNotes(p)).toBeNull();
    await expect(createCard(p)).toHaveAttribute('data-advice', 'opened-here', { timeout: 60_000 });
    await expect(createCard(p)).toContainText(pool.toBase58());
    expect(await poolsFor(A.t2, A.creator.publicKey), 'exactly one pool for the pair by this creator').toEqual([pool]);
    expect(a.wallet.signed()).toHaveLength(1);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P3: a link carrying create, amounts and a price opens nothing, fills nothing and signs nothing', async ({ browser }) => {
    const a = await actor(browser, A.creator, { prices: A.prices });
    const p = a.page;
    await openPools(p, A.t3, '&create=1&sol=5&tokens=9&price=1');
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(ui.lp.create.panel(p)).toHaveCount(0);
    await press(ui.lp.create.openButton(p), 'Open a pool');
    await expect(ui.lp.create.panel(p)).toBeVisible();
    await expect(ui.lp.create.solToPut(p)).toHaveValue('');
    await expect(ui.lp.create.tokensToPut(p)).toHaveValue('');
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'empty');
    // No wallet is connected, so the last press is Connect and there is no Review to press.
    await expect(ui.lp.create.review(p)).toHaveCount(0);
    await expect(ui.connectButton(ui.lp.create.panel(p))).toBeVisible();
    expect(a.wallet.records).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// GROUP B: chromium only.
// ════════════════════════════════════════════════════════════════════════════

const B = {} as {
  prices: Prices;
  stranger: Keypair;
  c4: Keypair; t4: PublicKey; squat4: CreatedPool;
  c5: Keypair; t5: PublicKey;
  c6: Keypair; t6: PublicKey; p6: CreatedPool;
  c8: Keypair; t8: PublicKey;
  c9: Keypair; t9: PublicKey;
  c10: Keypair; freezable: PublicKey; hooked: PublicKey; usdcCopy: PublicKey; boboCopy: PublicKey;
  c11: Keypair; t11: PublicKey; t11u: PublicKey; t11d: PublicKey;
  c12: Keypair; t12: PublicKey; b12: Keypair;
  c13: Keypair; t13: PublicKey; r13: Keypair; r13Spendable: bigint;
  c14: Keypair; t14: PublicKey; t14n: PublicKey;
  w15: Keypair; t15: PublicKey;
  c16: Keypair; t16: PublicKey; p16: CreatedPool;
  c17: Keypair; t17: PublicKey;
  c18: Keypair; t18: PublicKey; squat18: CreatedPool;
  c19: Keypair; t19: PublicKey;
};
/** P14's token is priced at one lamport per base unit, so tiny amounts can agree with the market. */
const FAIR14 = 1e-3;
/** Wallet R's spendable SOL (P13), exactly. */
const R13_SPENDABLE = sol(0.3);

test.describe('group B (chromium only)', () => {
  test.beforeAll(async () => {
    test.skip(test.info().project.name !== 'chromium', 'Group B is chain-heavy and runs on chromium only; group A covers its layout on the phone');
    test.setTimeout(15 * 60_000);
    B.prices = new Map();
    const book = bookOf(B.prices);
    const unpriced = bookOf(new Map());
    B.stranger = await fundedKeypair(30);
    await Promise.all([
      (async () => {
        B.c4 = await fundedKeypair(5);
        B.t4 = await freshPricedToken(B.c4, book);
        await transferTokens(B.c4, B.stranger.publicKey, B.t4, 1_000_000n * UNIT);
        B.squat4 = await squatStandard(B.stranger, B.t4, { priceX: 10, openTimeFromNow: TEN_YEARS });
      })(),
      (async () => {
        B.c5 = await fundedKeypair(5);
        B.t5 = await freshPricedToken(B.c5, book);
        await transferTokens(B.c5, B.stranger.publicKey, B.t5, 1_000_000n * UNIT);
      })(),
      (async () => {
        B.c6 = await fundedKeypair(5);
        B.t6 = await freshPricedToken(B.c6, book);
        // On tier 0, so P6 can take tier 1 out of the page's reads and this pool's own tier stays.
        B.p6 = await createLaunchTierPool(B.c6, B.t6, { sol: sol(1), tokens: 1_000_000n * UNIT });
      })(),
      (async () => {
        B.c8 = await fundedKeypair(5);
        B.t8 = await freshPricedToken(B.c8, book);
      })(),
      (async () => {
        B.c9 = await fundedKeypair(3);
        B.t9 = await createToken2022MetadataOnly(B.c9, { name: 'E2E Meta Only 2022', symbol: 'EMETA22', supply: 100_000n * UNIT });
        book.setPrice(B.t9.toBase58(), FAIR, DEC);
      })(),
      (async () => {
        // One wallet holds all four, so it can open a pool for any of them. The three the
        // site now allows are priced, so each shows its own warning and no other.
        B.c10 = await fundedKeypair(3);
        B.freezable = await createClassicToken(B.c10, { supply: 1_000_000n * UNIT, name: { name: 'E2E Create Freeze', symbol: 'ECFZ' }, freezable: true });
        B.hooked = await createTransferHookToken(B.c10);
        B.usdcCopy = await createClassicToken(B.c10, { supply: 1_000_000n * UNIT, name: { name: 'USD Coin', symbol: 'USDC' } });
        B.boboCopy = await createClassicToken(B.c10, { supply: 1_000_000n * UNIT, name: { name: 'BOBO', symbol: 'BOBO' } });
        for (const m of [B.freezable, B.usdcCopy, B.boboCopy]) book.setPrice(m.toBase58(), FAIR, DEC);
      })(),
      (async () => {
        B.c11 = await fundedKeypair(5);
        B.t11 = await freshPricedToken(B.c11, book);
        B.t11u = await freshPricedToken(B.c11, unpriced);
        B.t11d = await freshPricedToken(B.c11, book);
      })(),
      (async () => {
        B.c12 = await fundedKeypair(5);
        B.b12 = await fundedKeypair(3);
        B.t12 = await freshPricedToken(B.c12, book);
        await transferTokens(B.c12, B.b12.publicKey, B.t12, 1_000_000n * UNIT);
      })(),
      (async () => {
        B.c13 = await fundedKeypair(3);
        B.t13 = await freshPricedToken(B.c13, book);
        // Wallet R: funded to the lamport, so that what it can put in is exactly R13_SPENDABLE.
        const [tier, rents] = await Promise.all([tierView(1), liveRents()]);
        const hold = rents.r165 > rents.r0 ? rents.r165 : rents.r0;
        const need = R13_SPENDABLE + feeReserveFor(2) + rents.r165 + tier.createPoolFee + rents.neverRefunded + rents.nameRecord + hold;
        B.r13 = await fundedKeypair(Number(need) / 1e9);
        await transferTokens(B.c13, B.r13.publicKey, B.t13, 1_000_000n * UNIT);
      })(),
      (async () => {
        B.c14 = await fundedKeypair(3);
        B.t14 = await freshPricedToken(B.c14, book, { solPerToken: FAIR14 });
        B.t14n = await freshPricedToken(B.c14, unpriced);
      })(),
      (async () => {
        B.w15 = await fundedKeypair(3);
        B.t15 = await freshPricedToken(B.w15, book);
        await wrapSol(B.w15, sol(0.5));
      })(),
      (async () => {
        B.c16 = await fundedKeypair(5);
        B.t16 = await freshPricedToken(B.c16, book);
        B.p16 = await createSolPool(B.c16, B.t16, { configIndex: 1, sol: sol(1), tokens: 1_000_000n * UNIT, at: 'standard' });
      })(),
      (async () => {
        B.c17 = await fundedKeypair(5);
        B.t17 = await freshPricedToken(B.c17, book);
      })(),
      (async () => {
        B.c18 = await fundedKeypair(5);
        B.t18 = await freshPricedToken(B.c18, book);
        await transferTokens(B.c18, B.stranger.publicKey, B.t18, 1_000_000n * UNIT);
        B.squat18 = await squatStandard(B.stranger, B.t18, { priceX: 10, openTimeFromNow: TEN_YEARS });
      })(),
      (async () => {
        B.c19 = await fundedKeypair(3);
        B.t19 = await freshPricedToken(B.c19, book);
      })(),
    ]);
  });

  test('P4: a squatted standard address: the opening goes to a one-off key that signs after the wallet, and the key is never stored', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const omit = new Set<string>();
    const a = await actor(browser, B.c4, { prices: B.prices, indexOmit: omit });
    const p = a.page;
    expect(B.squat4.standard).toBe(true);
    const squatBytes = (await chain().getAccountInfo(B.squat4.address, 'confirmed'))!.data;
    await openPools(p, B.t4);
    await connect(p);
    await expect(poolCard(p, B.squat4.address)).toHaveAttribute('data-deposits', 'refused', { timeout: 60_000 });
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(createCard(p)).toContainText("None of this token's pools passes the checks above.");
    const panel = await openCreate(p);
    await expect(panel).toContainText('a new address of its own (the standard address is already taken)');
    const { sol: solIn, token } = await solThenMatch(p, '0.2');
    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint: B.t4, sol: solIn, token, origin: 'other', market: stubMarket(FAIR) });
    // From here the index answers without the new pool: the page must still list it.
    omit.add(pool.toBase58());
    const feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    const tokenBefore = (await tokenAmount(ata(B.t4, B.c4.publicKey)))!;
    const { signature, t } = await signConfirmed(a);
    checkSignedOpening(a, pool, 'co-signer');
    // Two required signatures: the wallet's, then the new pool's own.
    const message = t.transaction.message as unknown as { header: { numRequiredSignatures: number } };
    expect(message.header.numRequiredSignatures).toBe(2);
    expect(txAccountKeys(t).slice(0, 2).map((k) => k.toBase58())).toEqual([B.c4.publicKey.toBase58(), pool.toBase58()]);
    await checkOpenedPool({ pool, mint: B.t4, owner: B.c4.publicKey, sol: solIn, token, signature, feeBefore, tokenBefore, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(t, B.c4.publicKey, solIn);
    expect(Buffer.from((await chain().getAccountInfo(B.squat4.address, 'confirmed'))!.data).equals(Buffer.from(squatBytes)), "the squat pool's bytes are unchanged").toBe(true);

    await closeAll(p, ui.lp.create.panel(p));
    await expect(poolCard(p, pool)).toContainText("You opened this pool just now. Your share is under 'Your positions'.", { timeout: 60_000 });
    expect(a.index.calls.some((c) => c.includes(B.t4.toBase58())), 'the index was asked (and answered without the new pool)').toBe(true);
    await expect(createCard(p)).toHaveAttribute('data-advice', 'opened-here');
    const where = secretFor(await storageValues(p), pool);
    expect(where, `the pool's secret key is in storage (${where})`).toBeNull();
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P5: a front-run at the standard address after the review is turned away before running; Start over finds their pool takes the pair, and opens nothing', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const a = await actor(browser, B.c5, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t5);
    await connect(p);
    await openCreate(p);
    const { sol: solIn, token } = await solThenMatch(p, '0.2');
    const rows = await reviewCreate(p);
    await checkCreateReview(p, rows, { mint: B.t5, sol: solIn, token, origin: 'standard', market: stubMarket(FAIR) });
    // While the review is on screen, someone opens the standard tier-1 pool first.
    const squat = await squatStandard(B.stranger, B.t5, { priceX: 10, openTimeFromNow: 0 });
    expect(squat.address.equals(standardOf(B.t5))).toBe(true);
    await holdToSign(p);
    const out = ui.outcome(p);
    await expect(out).toHaveAttribute('data-status', 'not-sent', { timeout: 120_000 });
    await expect(out).toContainText('Not sent. The network turned it away before running it.');
    await expect(out).toContainText('Someone opened a pool at this address first. Nothing was opened. Start over: if their pool takes deposits, add to it instead; if not, yours gets a new address.');
    await expect(out).toContainText('Nothing was sent.');
    expect(await pendingNotes(p)).toBeNull();

    // Start over reads the pools again. Theirs takes deposits (at ten times the market: a
    // warning, not a refusal), so it takes the SOL pair (one pool per pair and fee tier):
    // the form stays on SOL, names it, says why not to add to it, and has no Review, whatever was typed.
    // P4 and P18 open at a one-off address, where the pool there takes no deposits.
    await press(out.getByRole('button', { name: 'Start over' }), 'Start over');
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(ui.lp.create.pair(p)).toHaveAttribute('data-coin', 'SOL');
    await expect(ui.lp.create.panel(p).getByTestId('lp-create-taken')).toContainText(
      new RegExp(`This token already has a SOL pool on the public fee tier that takes deposits, with a warning: ${squat.address.toBase58()}\\. One pool per pair and fee tier, so a second is not opened here\\. Its price is [\\d.,]+% above the price it is checked against \\(its card above shows both\\), so we do not suggest adding to it now: a deposit there would pay for that gap\\. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ\\.`),
      { timeout: 60_000 },
    );
    await expectTakenNotAForm(p, 'SOL', { offMarket: true });
    await expect(ui.lp.create.panel(p).getByTestId('lp-review-why')).toHaveCount(0);
    await expect(poolCard(p, squat.address)).toHaveAttribute('data-deposits', 'allowed', { timeout: 60_000 });
    expect(await poolsFor(B.t5, B.c5.publicKey), 'no pool by this creator').toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P6: with fee tier 1 missing from the page\'s reads, Create says "not created yet"; a launch-tier pool no launch made is not listed or added to, and its Remove lands (create facts never touch the gate)', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const a = await actor(browser, B.c6, { prices: B.prices });
    const p = a.page;
    a.rpc.rewriteAccount(TIER1.toBase58(), () => null);
    await openPools(p, B.t6);
    await connect(p);
    const tier1Row = ui.lp.feeTiers(p).and(p.locator('[data-index="1"]'));
    await expect(tier1Row).toHaveAttribute('data-state', 'absent', { timeout: 60_000 });
    // The Rates card names a tier by its kind of pool (RatesAndRoutes.tsx tierName).
    await expect(tier1Row).toContainText('Public pools');
    await expect(tier1Row).toContainText('not created yet');
    await expect(createCard(p)).toHaveAttribute('data-create', 'tier-not-open', { timeout: 60_000 });
    await expect(createCard(p)).toContainText(
      "New pools from this site go on the public fee tier (tier 1), and that tier has not been created on the network yet. When the team's vault creates it, the Open a pool button appears here.",
    );
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);
    // The token's one pool is on the launch tier and no launch made it: never listed, swapped
    // in or added to (owner, 2026-10-24). Its holder can still take it out, below.
    await expect(ui.lp.finder(p)).toContainText('1 pool of this token was opened on the launch fee tier without a launch. This site does not list it, swap in it or add to it.', { timeout: 60_000 });
    await expect(poolCard(p, B.p6.address)).toHaveCount(0);

    const row = positionRow(p, B.p6.address);
    const lpAcc = ata(B.p6.lpMint, B.c6.publicKey);
    const held = (await tokenAmount(lpAcc))!;
    const panel = await openRemove(row);
    await press(ui.lp.percent(panel, '25%'), '25%');
    await press(ui.lp.reviewRemove(panel), 'Review: remove liquidity');
    await reviewRows(p);
    const plan = withdrawPlan(await poolFacts(B.p6.address), held, 2_500n);
    await signConfirmed(a);
    expect(a.wallet.lastIx('withdraw').args.lpTokenAmount).toBe(String(plan.lp));
    expect(await tokenAmount(lpAcc)).toBe(held - plan.lp);
    expect(a.rpc.rewrittenCount(TIER1.toBase58())).toBeGreaterThan(0);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P7: the tier switched off, its fee above the limit, the fee account missing: each says why, offers no button, and Remove stays', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const a = await actor(browser, B.c6, { prices: B.prices });
    const p = a.page;
    const tier1 = TIER1.toBase58();
    const edit = (f: (b: Buffer) => void) => (d: Uint8Array | null) => {
      if (!d) return null;
      const b = Buffer.from(d);
      f(b);
      return Uint8Array.from(b);
    };
    const cases: { name: string; set: () => void; offer: string; text: string }[] = [
      {
        name: 'switched off',
        set: () => a.rpc.rewriteAccount(tier1, edit((b) => { b[AMM_CONFIG_OFFSETS.disableCreatePool] = 1; })),
        offer: 'tier-off',
        text: "Opening new pools on the public fee tier is switched off right now by the pool program's admin (the team's vault).",
      },
      {
        name: 'fee too high',
        set: () => a.rpc.rewriteAccount(tier1, edit((b) => { b.writeBigUInt64LE(sol(2), AMM_CONFIG_OFFSETS.createPoolFee); })),
        offer: 'tier-fee-too-high',
        text: `The fee to open a pool on the public fee tier is set to ${formatSol(sol(2), 9)} SOL, above this site's limit of ${formatSol(sol(1), 9)} SOL, so this site will not open one.`,
      },
      {
        name: 'fee account missing',
        set: () => { a.rpc.clearRewrites(); a.rpc.rewriteAccount(CREATE_POOL_FEE_RECEIVER.toBase58(), () => null); },
        offer: 'fee-account',
        text: 'The account that receives the fee to open a pool is not set up (there is no account at its address), so opening a pool would fail.',
      },
    ];
    for (const c of cases) {
      c.set();
      await openPools(p, B.t6);
      if (c === cases[0]) await connect(p);
      else await ensureConnected(p);
      await expect(createCard(p), c.name).toHaveAttribute('data-create', c.offer, { timeout: 60_000 });
      await expect(createCard(p)).toContainText(c.text);
      await expect(ui.lp.create.openButton(p)).toHaveCount(0);
      await expect(positionRow(p, B.p6.address)).toHaveAttribute('data-remove', 'offer', { timeout: 60_000 });
      await openShare(positionRow(p, B.p6.address));
      await pressable(ui.lp.removeButton(positionRow(p, B.p6.address)), `Remove liquidity (${c.name})`);
    }
    expect(a.wallet.records).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P8: a tier read that lies about the fee (0.30 SOL against the chain\'s 0.15) is blocked at the test run, before any signature', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.c8, { prices: B.prices });
    const p = a.page;
    const lie = sol(0.3);
    const real = (await tierView(1)).createPoolFee;
    expect(real).not.toBe(lie);
    a.rpc.rewriteAccount(TIER1.toBase58(), (d) => {
      if (!d) return null;
      const b = Buffer.from(d);
      b.writeBigUInt64LE(lie, AMM_CONFIG_OFFSETS.createPoolFee);
      return Uint8Array.from(b);
    });
    await openPools(p, B.t8);
    await connect(p);
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(createCard(p).getByTestId('lp-create-cost')).toContainText(`Opening a pool costs ${formatSol(lie, 9)} SOL to the venue`);
    const panel = await openCreate(p);
    await expect(panel).toContainText(`${formatSol(lie, 9)} SOL, to the team's vault (not refundable)`);
    await solThenMatch(p, '0.2');
    await expect(panel.getByTestId('lp-create-preview')).toContainText(`${formatSol(lie, 9)} SOL, to the team's vault (not refundable)`);
    await press(ui.lp.create.review(p), 'Review: open the pool');
    const out = ui.outcome(p);
    await expect(out).toHaveAttribute('data-status', 'not-sent', { timeout: 120_000 });
    await expect(out).toContainText('Not sent. A test run of this transaction was refused, so we did not ask your wallet to sign it.');
    await expect(out).toContainText('Blocked: the simulation shows a different token amount than this screen says.');
    expect(a.wallet.records).toEqual([]);
    expect(await poolsFor(B.t8), 'no pool').toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P9: a Token-2022 metadata-only token: Max tokens then Match sets the SOL; the vaults are 165 bytes under each program, the share account classic', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.c9, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t9);
    await expect(ui.lp.safety(p)).toHaveAttribute('data-verdict', 'ok');
    await connect(p);
    const t22 = ata(B.t9, B.c9.publicKey, TOKEN_2022_PROGRAM_ID);
    const balance = (await tokenAmount(t22))!;
    await openCreate(p);
    await press(ui.lp.create.maxTokens(p), 'Max tokens');
    expect(parseDecimalToBaseUnits(await ui.lp.create.tokensToPut(p).inputValue(), DEC)).toBe(balance);
    await press(ui.lp.create.match(p), 'Match the market price');
    // Match kept the token box (typed last, by Max) and set the SOL box.
    expect(parseDecimalToBaseUnits(await ui.lp.create.tokensToPut(p).inputValue(), DEC)).toBe(balance);
    const solIn = parseDecimalToBaseUnits(await ui.lp.create.solToPut(p).inputValue(), 9)!;
    expect(solIn).toBe(matchSol('token', balance, stubMarket(FAIR)));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'agrees');
    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint: B.t9, sol: solIn, token: balance, origin: 'standard', market: stubMarket(FAIR) });
    const feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    const { signature, t } = await signConfirmed(a);
    await checkOpenedPool({ pool, mint: B.t9, owner: B.c9.publicKey, sol: solIn, token: balance, tokenProgram: TOKEN_2022_PROGRAM_ID, signature, feeBefore, tokenBefore: balance, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(t, B.c9.publicKey, solIn);
    expect(a.wallet.signed().flatMap((r) => r.instructions).some((i) => i.program === 'token-2022'), 'no top-level Token-2022 instruction').toBe(false);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  // Owner ruling 2026-10-04: any token may have a pool. A token its creator can freeze and
  // a copy of a well-known name were refused here; each is now offered with its warning,
  // on the card, in the form and on the review. A transfer hook is still refused: the pool
  // program itself rejects it, so an opening would fail on chain.
  test('P10: a freezable token and copies of well-known names get the button with their warnings, and a "USDC" copy opens on chain; a transfer hook still gets no button', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const a = await actor(browser, B.c10, { prices: B.prices });
    const p = a.page;
    const owner = B.c10.publicKey;
    const copyOf = (label: string, real: string) => `It calls itself ${label}, but it is NOT the real ${label} (whose mint is ${real}). It is a different token that copied the name.`;
    const usdcCopyLine = copyOf('USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    // What each warning means for the pool being opened: said above Review, and again on the review.
    const copyOnOpening = 'It calls itself by a well-known token’s name but has a different mint, so it is not that token. If the copy turns out to be worth nothing, so is your share of the pool you open.';
    const freezeOnOpening = 'Its creator can freeze it inside the pool you open, and while it is frozen nobody can take liquidity out, you included. They can also freeze your own account for the token.';
    const allowed: [PublicKey, string, string][] = [
      [
        B.freezable,
        `Its creator can freeze any account that holds it (freeze authority ${owner.toBase58()}), a pool’s own and yours included. While a pool’s account for it is frozen, nobody can take liquidity out of that pool.`,
        freezeOnOpening,
      ],
      [B.usdcCopy, usdcCopyLine, copyOnOpening],
      [B.boboCopy, copyOf('BOBO', '4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump'), copyOnOpening],
    ];
    for (const [mint, onToken, onOpening] of allowed) {
      await openPools(p, mint);
      if (mint === B.freezable) await connect(p);
      else await ensureConnected(p);
      // Allowed, with warnings: on the token, and on the card before its button.
      await expect(ui.lp.safety(p)).toHaveAttribute('data-verdict', 'warn');
      await expect(ui.lp.safety(p)).toContainText(onToken);
      await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
      await expect(createCard(p)).not.toContainText('This site does not open pools for this token');
      await expectWarningsInView(ui.lp.create.cautions(p));
      await expect(ui.lp.create.cautions(p)).toContainText(onToken);
      // In the form, above Review. The only thing Review waits for is the amounts.
      const panel = await openCreate(p);
      await expect(ui.lp.create.warnings(p)).toContainText(onOpening);
      await expect(panel.getByTestId('lp-review-why')).toHaveText('Type both amounts to review.');
      await press(panel.getByRole('button', { name: 'Close', exact: true }), 'close the panel');
      await expect(panel).toHaveCount(0);
    }

    // The transfer hook is still refused, in the words of the check that blocks it: no button, and no warning in its place.
    await openPools(p, B.hooked);
    await expect(ui.lp.safety(p)).toHaveAttribute('data-verdict', 'blocked');
    await expect(createCard(p)).toHaveAttribute('data-create', 'token-refused', { timeout: 60_000 });
    await expect(createCard(p)).toContainText(
      'This site does not open pools for this token: It uses a transfer hook, a program that runs on every transfer and can refuse or redirect it. The pool program does not accept tokens with it.',
    );
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);
    await expect(ui.lp.create.cautions(p)).toHaveCount(0);
    expect(a.wallet.records).toEqual([]);

    // The "USDC" copy, all the way to the chain: the warning is first on the review, and the pool opens.
    await openPools(p, B.usdcCopy);
    await ensureConnected(p);
    await openCreate(p);
    const { sol: solIn, token } = await solThenMatch(p, '0.2');
    await expect(ui.lp.create.warnings(p)).toContainText(copyOnOpening);
    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint: B.usdcCopy, sol: solIn, token, origin: 'standard', market: stubMarket(FAIR) });
    await expectWarningsInView(ui.reviewWarnings(p));
    await expect(ui.reviewWarnings(p)).toContainText(copyOnOpening);
    await expect(ui.review(p)).toContainText(usdcCopyLine);
    const feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    const tokenBefore = (await tokenAmount(ata(B.usdcCopy, owner)))!;
    const { signature, t } = await signConfirmed(a);
    checkSignedOpening(a, pool, 'standard');
    await checkOpenedPool({ pool, mint: B.usdcCopy, owner, sol: solIn, token, signature, feeBefore, tokenBefore, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(t, owner, solIn);
    expect(await poolsFor(B.usdcCopy, owner), 'the copy has its pool').toEqual([pool]);
    expect(await poolsFor(B.hooked), 'the transfer-hook token has none').toEqual([]);
    expect(a.wallet.signed()).toHaveLength(1);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  // Owner ruling 2026-10-04: an opening price more than 3% from the market, and a token
  // Jupiter has no route for, were refusals. Each is now a warning (with the estimated loss
  // for a price that is off), said in the form and again on the review, and the pool opens.
  // Jupiter FAILING to answer is still not "no route": that stays off.
  test('P11: an opening price far from Jupiter\'s is a warning with its estimated loss, on screen and after the market moves, and it lands; no route opens with a warning; Jupiter down stays off', async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const a = await actor(browser, B.c11, { prices: B.prices });
    const p = a.page;
    const owner = B.c11.publicKey;
    const offMarket = (gap: string) => `Your opening price is ${gap} the market price (Jupiter). The first trades would move it to the market price, at your cost.`;
    const lossLine = (lamports: bigint) => `At these amounts, a move back to the market price would take up to about ${solExact(lamports)} of what you put in. That is an estimate.`;
    await openPools(p, B.t11);
    await connect(p);
    const panel = await openCreate(p);
    const market = stubMarket(FAIR);
    const warnings = ui.lp.create.warnings(p);

    // (a) 1.5x the market: 1 SOL against the tokens 1 SOL buys at 1.5x the price. A warning
    // with what it may cost, and nothing that stops it: Review stays on.
    const high = matchSol('coin', sol(1), market * 1.5);
    await ui.lp.create.solToPut(p).fill('1');
    await ui.lp.create.tokensToPut(p).fill(tokensToInput(high));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'disagrees');
    const highGap = gapOf(priceOf(sol(1), high, DEC, SOL_COIN), market);
    expect(highGap).toBe('50.0% above');
    await expect(warnings).toContainText(offMarket(highGap));
    await expect(warnings).toContainText(lossLine(lossAtMarketUp({ coinAmount: sol(1), tokenAmount: high, tokenDecimals: DEC, marketPricePerToken: market, coin: SOL_COIN })));
    await expect(panel.getByRole('alert')).toHaveText('');
    await expect(ui.lp.create.review(p)).toBeEnabled({ timeout: 30_000 });

    // (b) Match: the tokens were typed last, so they stay and the SOL is set. It agrees, and the warning goes.
    await press(ui.lp.create.match(p), 'Match the market price');
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'agrees');
    await expect(warnings).toHaveCount(0);
    const solIn = parseDecimalToBaseUnits(await ui.lp.create.solToPut(p).inputValue(), 9)!;
    expect(solIn).toBe(matchSol('token', high, market));
    await expect(ui.lp.create.review(p)).toBeEnabled({ timeout: 30_000 });

    // (c) The market moves up 5% before Review. The form still says "agrees"; the review
    // reads the price again, says the opening is now off, what that may cost, and is still
    // offered to sign. It lands at the price typed.
    a.jup.setPrice(B.t11.toBase58(), FAIR * 1.05);
    const moved = stubMarket(FAIR * 1.05);
    const gap = gapOf(priceOf(solIn, high, DEC, SOL_COIN), moved);
    expect(gap).toBe('4.8% below');
    await press(ui.lp.create.review(p), 'Review: open the pool');
    const rows = await reviewRows(p);
    const pool = await checkCreateReview(p, rows, { mint: B.t11, sol: solIn, token: high, origin: 'standard', market: moved, gap });
    await expectWarningsInView(ui.reviewWarnings(p));
    await expect(ui.reviewWarnings(p)).toContainText(offMarket(gap));
    await expect(ui.reviewWarnings(p)).toContainText(lossLine(lossAtMarketUp({ coinAmount: solIn, tokenAmount: high, tokenDecimals: DEC, marketPricePerToken: moved, coin: SOL_COIN })));
    let feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    let tokenBefore = (await tokenAmount(ata(B.t11, owner)))!;
    const first = await signConfirmed(a);
    checkSignedOpening(a, pool, 'standard');
    await checkOpenedPool({ pool, mint: B.t11, owner, sol: solIn, token: high, signature: first.signature, feeBefore, tokenBefore, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(first.t, owner, solIn);

    // (d) A token Jupiter has no route for: offered, with the warning that there is no
    // market price. There is nothing to match, the opener types both sides, and it opens.
    const noMarket =
      'Jupiter has no market price for this token, so there is nothing to compare your opening price with. You are setting the price yourself: if it is off, the first trades take the difference out of what you put in.';
    await openPools(p, B.t11u);
    await ensureConnected(p);
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(ui.lp.create.cautions(p)).toContainText(
      'Jupiter has no market price for this token, so there is nothing to compare an opening price with. If you open a pool, you set its first price yourself.',
    );
    await openCreate(p);
    await expect(ui.lp.create.market(p)).toContainText('there is none for this token. You are setting this pool’s first price yourself.');
    await expect(ui.lp.create.match(p)).toHaveCount(0);
    const ownSol = sol(0.2);
    const ownTokens = 150_000n * UNIT;
    await ui.lp.create.solToPut(p).fill('0.2');
    await ui.lp.create.tokensToPut(p).fill(tokensToInput(ownTokens));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'no-market');
    // Nothing to compare with: no needle, the price being set in view, and why in a few words over the whole line.
    const ownPrice = formatSolPrice(priceOf(ownSol, ownTokens, DEC, SOL_COIN));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-blank', '');
    await expect(ui.lp.create.price(p).locator('.needle-price')).toHaveText(new RegExp(`^1 .+ = ${esc(ownPrice)} SOL$`));
    await expect(ui.lp.create.price(p).locator('.tell-short')).toHaveText('No market price: you set the first price');
    await expect(ui.lp.create.price(p)).toContainText(`Your opening price: 1 token = ${ownPrice} SOL. There is no market price to compare it with.`);
    await expect(ui.lp.create.warnings(p)).toContainText(noMarket);
    const rows2 = await reviewCreate(p);
    const pool2 = await checkCreateReview(p, rows2, { mint: B.t11u, sol: ownSol, token: ownTokens, origin: 'standard', market: null });
    await expectWarningsInView(ui.reviewWarnings(p));
    await expect(ui.reviewWarnings(p)).toContainText(noMarket);
    feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    tokenBefore = (await tokenAmount(ata(B.t11u, owner)))!;
    const second = await signConfirmed(a);
    checkSignedOpening(a, pool2, 'standard');
    await checkOpenedPool({ pool: pool2, mint: B.t11u, owner, sol: ownSol, token: ownTokens, signature: second.signature, feeBefore, tokenBefore, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(second.t, owner, ownSol);

    // (e) Jupiter down for a priced token is NOT "no route": it could not be read, so there is no button and no warning in its place.
    a.jup.setDown(B.t11d.toBase58(), true);
    await openPools(p, B.t11d);
    await expect(createCard(p)).toHaveAttribute('data-create', 'price-unread', { timeout: 60_000 });
    await expect(createCard(p)).toContainText('HTTP 502');
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);
    await expect(ui.lp.create.cautions(p)).toHaveCount(0);

    expect(a.wallet.signed()).toHaveLength(2);
    expect(await poolsFor(B.t11, owner)).toEqual([pool]);
    expect(await poolsFor(B.t11u, owner)).toEqual([pool2]);
    expect(await poolsFor(B.t11d)).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P12: a pool opened through the site then takes another wallet\'s Add, and the opener\'s Remove', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const c = await actor(browser, B.c12, { prices: B.prices });
    await openPools(c.page, B.t12);
    await connect(c.page);
    await openCreate(c.page);
    const { sol: solIn, token } = await solThenMatch(c.page, '1');
    const rows = await reviewCreate(c.page);
    const pool = await checkCreateReview(c.page, rows, { mint: B.t12, sol: solIn, token, origin: 'standard', market: stubMarket(FAIR) });
    await signConfirmed(c);
    await closeAll(c.page, ui.lp.create.panel(c.page));
    await waitPoolOpen(pool);

    const b = await actor(browser, B.b12, { prices: B.prices });
    await openPools(b.page, B.t12);
    await connect(b.page);
    const lpMint = deriveLpMint(CP_SWAP_PROGRAM, pool);
    const { panel } = await openAdd(b.page, pool);
    await ui.lp.solToAdd(panel).fill('0.05');
    await expect(ui.lp.reviewAdd(panel)).toBeEnabled({ timeout: 30_000 });
    const { plan } = await reviewDeposit(b, panel, pool, 'sol', sol(0.05));
    await signConfirmed(b);
    expect(b.wallet.lastIx('deposit').args.lpTokenAmount).toBe(String(plan.lp));
    expect(await tokenAmount(ata(lpMint, B.b12.publicKey)), "wallet B's shares are exactly the review's").toBe(plan.lp);
    expect(b.rpc.violations).toEqual([]);
    await b.ctx.close();

    // The opener takes half out.
    await openPools(c.page);
    await ensureConnected(c.page);
    const lpAcc = ata(lpMint, B.c12.publicKey);
    const held = (await tokenAmount(lpAcc))!;
    expect(held).toBe(isqrt(solIn * token) - 100n);
    const rpanel = await openRemove(positionRow(c.page, pool));
    await press(ui.lp.percent(rpanel, '50%'), '50%');
    await press(ui.lp.reviewRemove(rpanel), 'Review: remove liquidity');
    await reviewRows(c.page);
    const f = await poolFacts(pool);
    const wplan = withdrawPlan(f, held, 5_000n);
    const tokenBefore = (await tokenAmount(ata(B.t12, B.c12.publicKey))) ?? 0n;
    const solVault = deriveVault(CP_SWAP_PROGRAM, pool, WSOL);
    const solVaultBefore = (await tokenAmount(solVault))!;
    await signConfirmed(c);
    expect(c.wallet.lastIx('withdraw').args.lpTokenAmount).toBe(String(wplan.lp));
    expect(held - (await tokenAmount(lpAcc))!, 'the shares burned are exactly the plan').toBe(wplan.lp);
    expect(((await tokenAmount(ata(B.t12, B.c12.publicKey))) ?? 0n) - tokenBefore >= wplan.minTok).toBe(true);
    expect(solVaultBefore - (await tokenAmount(solVault))! >= wplan.minSol).toBe(true);
    expect(c.rpc.violations).toEqual([]);
    await c.ctx.close();
  });

  test('P13: the rent band: Max SOL is exactly what can go in after the fee, the deposits and two signatures; it lands; a little more is refused on screen', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.r13, { prices: B.prices });
    const p = a.page;
    const [tier, rents] = await Promise.all([tierView(1), liveRents()]);
    const have = await lamports(B.r13.publicKey);
    const spendable = spendableSol({
      lamports: have, walletFloor: rents.r0, feeReserve: feeReserveFor(2), lpAccountRent: rents.r165, wsolCreateRent: rents.r165,
      alsoPaid: tier.createPoolFee + rents.neverRefunded + rents.nameRecord,
    });
    expect(spendable).toBe(R13_SPENDABLE);
    expect(await tokenAmount(ata(WSOL, B.r13.publicKey)), 'wallet R holds no wrapped-SOL account').toBeNull();
    await openPools(p, B.t13);
    await connect(p);
    await openCreate(p);
    await press(ui.lp.create.maxSol(p), 'Max SOL');
    expect(parseDecimalToBaseUnits(await ui.lp.create.solToPut(p).inputValue(), 9)).toBe(spendable);
    await press(ui.lp.create.match(p), 'Match the market price');
    await expect(ui.lp.create.review(p)).toBeEnabled({ timeout: 30_000 });
    // 0.001 SOL more: the rent-band line, and no Review.
    await ui.lp.create.solToPut(p).fill(formatSol(spendable + sol(0.001), 9));
    await expect(ui.lp.create.panel(p).getByRole('alert')).toContainText(
      `That would leave your wallet with too little SOL to pay the fee to open, the account deposits and the share's name record, and stay open on the network. The most you can put in from this wallet is ${solExact(spendable)}.`,
    );
    await expect(ui.lp.create.review(p)).toBeDisabled();
    // Max again, Match, and it lands.
    await press(ui.lp.create.maxSol(p), 'Max SOL');
    await press(ui.lp.create.match(p), 'Match the market price');
    const token = parseDecimalToBaseUnits(await ui.lp.create.tokensToPut(p).inputValue(), DEC)!;
    const rows = await reviewCreate(p);
    await checkCreateReview(p, rows, { mint: B.t13, sol: spendable, token, origin: 'standard', market: stubMarket(FAIR) });
    const { t } = await signConfirmed(a);
    await checkOpenerSol(t, B.r13.publicKey, spendable);
    expect((await lamports(B.r13.publicKey)) >= rents.r0, 'wallet R keeps at least the rent floor').toBe(true);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P14: too small, and the program\'s own trap: isqrt 100 and 50,000 are refused on screen; in Node, 99 fails with 6009 and exactly 100 lands with no shares', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.c14, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t14);
    await connect(p);
    await openCreate(p);
    const alert = ui.lp.create.panel(p).getByRole('alert');
    // 100 lamports against 100 base units: isqrt 100, at the market price (1 lamport a unit).
    expect(isqrt(100n * 100n)).toBe(100n);
    await ui.lp.create.solToPut(p).fill(formatSol(100n, 9));
    await ui.lp.create.tokensToPut(p).fill(tokensToInput(100n));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'agrees');
    await expectTold(alert, 'Too small to open', `Too small: the pool program keeps ${LOCKED_SHARES} in every new pool forever, and this opening would not cover them. Put in more of either side.`);
    await expect(ui.lp.create.review(p)).toBeDisabled();
    // 50,000 each: isqrt 50,000, so the locked 100 would be 0.2% of the pool.
    await ui.lp.create.solToPut(p).fill(formatSol(50_000n, 9));
    await ui.lp.create.tokensToPut(p).fill(tokensToInput(50_000n));
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'agrees');
    await expectTold(alert, 'Too small: 0.2% of it would be locked forever', `Too small to be worth it: the ${LOCKED_SHARES} the pool program keeps forever would be 0.2% of this pool. Put in more, so that part is 0.1% or less.`);
    await expect(ui.lp.create.review(p)).toBeDisabled();
    expect(a.wallet.records).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();

    // The program itself, in Node: below 100 it refuses with InitLpAmountTooLess (6009)…
    const creator = B.c14;
    const mint = B.t14n;
    const { token0, token1, flipped } = sortMints(WSOL, mint);
    const solIs0 = !flipped;
    const wsolAta = ata(WSOL, creator.publicKey);
    const tokenAta = ata(mint, creator.publicKey);
    const opening = (amount: bigint) => {
      const pool = derivePool(CP_SWAP_PROGRAM, TIER1, token0, token1);
      const tx = new Transaction().add(
        createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, wsolAta, creator.publicKey, WSOL),
        SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: wsolAta, lamports: amount }),
        createSyncNativeInstruction(wsolAta),
        initializeIx({
          programId: CP_SWAP_PROGRAM, creator: creator.publicKey, ammConfig: TIER1, token0Mint: token0, token1Mint: token1,
          creatorToken0: solIs0 ? wsolAta : tokenAta, creatorToken1: solIs0 ? tokenAta : wsolAta,
          creatorLpToken: ata(deriveLpMint(CP_SWAP_PROGRAM, pool), creator.publicKey),
          token0Program: TOKEN_PROGRAM_ID, token1Program: TOKEN_PROGRAM_ID, createPoolFee: CREATE_POOL_FEE_RECEIVER,
          initAmount0: amount, initAmount1: amount, openTime: 0n,
        }),
      );
      tx.feePayer = creator.publicKey;
      return { tx, pool };
    };
    const below = opening(99n);
    below.tx.recentBlockhash = (await chain().getLatestBlockhash('confirmed')).blockhash;
    const sim = await chain().simulateTransaction(new VersionedTransaction(below.tx.compileMessage()), { sigVerify: false, commitment: 'confirmed' });
    expect(sim.value.err, (sim.value.logs ?? []).join('\n')).toEqual({ InstructionError: [3, { Custom: 6009 }] });
    // …and at exactly 100 it LANDS and mints its creator nothing: why the site needs more.
    const exact = await createSolPool(creator, mint, { configIndex: 1, sol: 100n, tokens: 100n, at: 'standard' });
    expect(exact.address.equals(below.pool)).toBe(true);
    expect((await poolFacts(exact.address)).pool.lpSupply).toBe(100n);
    expect(await tokenAmount(ata(exact.lpMint, creator.publicKey)), 'the creator got no pool shares').toBe(0n);
  });

  test('P15: wrapped SOL the wallet already held is left exactly as it was', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.w15, { prices: B.prices });
    const p = a.page;
    const wsolAcc = ata(WSOL, B.w15.publicKey);
    expect(await tokenAmount(wsolAcc)).toBe(sol(0.5));
    await openPools(p, B.t15);
    await connect(p);
    const panel = await openCreate(p);
    await expect(panel).toContainText(`You already hold ${units(sol(0.5), 9)} wrapped SOL. None of it is spent.`, { timeout: 30_000 });
    const { sol: solIn, token } = await solThenMatch(p, '0.2');
    const rows = await reviewCreate(p);
    await checkCreateReview(p, rows, { mint: B.t15, sol: solIn, token, origin: 'standard', market: stubMarket(FAIR) });
    await expect(ui.review(p)).toContainText(`You already hold ${formatSol(sol(0.5), 9)} wrapped SOL. None of it is spent.`);
    const { t } = await signConfirmed(a);
    await checkOpenerSol(t, B.w15.publicKey, solIn);
    expect(await tokenAmount(wsolAcc), 'exactly the 0.5 SOL it held').toBe(sol(0.5));
    expect(a.wallet.signed().flatMap((r) => r.instructions).some((i) => i.name === 'close-wsol'), 'never unwrapped').toBe(false);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  // One pool per pair and fee tier (owner ruling 2026-11-01, replacing 2026-10-03's "as
  // many pools as people open"): the card points to the pool and says a second SOL pool
  // is not opened here. The form opens on a pair still free (USDC); switched to SOL, it
  // names the pool and Review stays off whatever is typed. P4 and P18 open at a one-off
  // address, where the pool at the standard address takes no deposits.
  test('P16: a passing tier-1 pool already exists: the card points to it, its Add is offered, and a second SOL pool is not opened here', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const a = await actor(browser, B.c16, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t16);
    await connect(p);
    const terms = tradeCostText(await tierView(1), CREATOR_FEE_SWITCH.publicOpen);
    await expect(poolCard(p, B.p16.address)).toHaveAttribute('data-deposits', 'allowed', { timeout: 60_000 });
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(createCard(p)).toHaveAttribute('data-advice', 'exists');
    await expect(createCard(p)).toContainText(
      `This token already has a pool on the public fee tier that passes the checks (above). The biggest is ${B.p16.address.toBase58()}, holding 1 SOL. We suggest adding to it: liquidity in one place gives traders a better price.`,
    );
    await expect(createCard(p).getByTestId('lp-create-still')).toHaveText(
      `One pool per pair and fee tier: a second SOL pool is not opened here, so add to that one instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ on the public fee tier, at ${terms}.`,
    );
    await expect(poolCard(p, B.p16.address)).toHaveAttribute('data-add', 'offer');
    await pressable(ui.lp.addButton(poolCard(p, B.p16.address)), 'Add liquidity');
    expect(a.wallet.records).toEqual([]);

    // The form opens on the first pair that is free, USDC, where this would be the first pool.
    const firstBytes = (await chain().getAccountInfo(B.p16.address, 'confirmed'))!.data;
    await press(ui.lp.create.openButton(p), 'Open a pool');
    const panel = ui.lp.create.panel(p);
    await expect(panel).toBeVisible();
    await expect(ui.lp.create.pair(p)).toHaveAttribute('data-coin', 'USDC');
    await expectTold(panel.getByTestId('lp-create-first'), 'First USDC pool for this token', 'No pool pairs this token with USDC yet. Yours would be the first.');
    await expect(panel.getByTestId('lp-create-taken')).toHaveCount(0);

    // Switched to SOL: the pair is taken, so the form names the pool and goes to it: no boxes,
    // no Review. Nothing is signed, and the first pool is untouched.
    await press(ui.lp.create.pairWith(p, 'SOL'), 'Pair with SOL');
    await expect(ui.lp.create.pair(p)).toHaveAttribute('data-coin', 'SOL');
    await expect(panel.getByTestId('lp-create-taken')).toContainText(
      `This token already has a SOL pool on the public fee tier that passes the checks: ${B.p16.address.toBase58()}. One pool per pair and fee tier, so a second is not opened here: add to that pool instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ.`,
    );
    await expect(panel.getByTestId('lp-create-first')).toHaveCount(0);
    await expectTakenNotAForm(p, 'SOL');
    await expect(panel.getByTestId('lp-review-why')).toHaveCount(0);
    expect(a.wallet.records).toEqual([]);
    expect(await poolsFor(B.t16), 'the one pool, opened from Node').toEqual([B.p16.address]);
    expect(Buffer.from((await chain().getAccountInfo(B.p16.address, 'confirmed'))!.data).equals(Buffer.from(firstBytes)), "the first pool's bytes are unchanged").toBe(true);
    await closeAll(p, ui.lp.create.panel(p));
    await expect(poolCard(p, B.p16.address)).toHaveAttribute('data-deposits', 'allowed');
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P17: with the pool index down, Create is off ("pools unread"); a position found on the chain still offers Remove', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    // Made here, not in beforeAll: the share is found from its own recent history.
    const pool = await createSolPool(B.c17, B.t17, { configIndex: 1, sol: sol(1), tokens: 1_000_000n * UNIT, at: 'standard' });
    const a = await actor(browser, B.c17, { prices: B.prices, indexDown: true });
    const p = a.page;
    await openPools(p, B.t17);
    await expect(createCard(p)).toHaveAttribute('data-create', 'pools-unread', { timeout: 60_000 });
    await expect(createCard(p)).toContainText('We could not read every pool for this token (our pool index could not be read');
    await expect(createCard(p)).toContainText('Opening a pool is off until we can.');
    await expect(ui.lp.create.openButton(p)).toHaveCount(0);
    await connect(p);
    // A share cannot be placed from the index while it is down (lp-write E11): placed from the chain here.
    const row = shareRow(p, pool.lpMint);
    await expect(row).toHaveAttribute('data-placement', 'index-unread', { timeout: 60_000 });
    await press(ui.lp.findOnChain(row), "Find this share's pool on the chain");
    await expect(row).toHaveAttribute('data-placement', 'chain', { timeout: 60_000 });
    await expect(row).toHaveAttribute('data-remove', 'offer', { timeout: 60_000 });
    // Placed, the share is a row now (island answer forty): its card one tap in.
    await openShare(row);
    await pressable(ui.lp.removeButton(row), 'Remove liquidity');
    await expect(createCard(p)).toHaveAttribute('data-create', 'pools-unread');
    expect(a.wallet.records).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P18: declined, then retried, on the one-off path: nothing the first time, and a fresh key the second', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const a = await actor(browser, B.c18, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t18);
    await connect(p);
    await openCreate(p);
    const { sol: solIn, token } = await solThenMatch(p, '0.2');
    const first = await checkCreateReview(p, await reviewCreate(p), { mint: B.t18, sol: solIn, token, origin: 'other', market: stubMarket(FAIR) });
    a.wallet.setMode('decline');
    await holdToSign(p);
    const out = ui.outcome(p);
    await expect(out).toHaveAttribute('data-status', 'not-sent', { timeout: 30_000 });
    await expect(out).toContainText('Not sent. Your wallet did not sign it.');
    expect(a.wallet.records.map((r) => r.outcome)).toEqual(['declined']);
    expect(await pendingNotes(p)).toBeNull();
    expect(await poolsFor(B.t18, B.c18.publicKey)).toEqual([]);
    expect(await accountOwner(first), 'no pool at the first key').toBeNull();

    a.wallet.setMode('approve');
    await press(out.getByRole('button', { name: 'Start over' }), 'Start over');
    const second = await checkCreateReview(p, await reviewCreate(p), { mint: B.t18, sol: solIn, token, origin: 'other', market: stubMarket(FAIR) });
    expect(second.equals(first), 'a fresh key for each Review').toBe(false);
    await signConfirmed(a);
    checkSignedOpening(a, second, 'co-signer');
    expect(await poolsFor(B.t18, B.c18.publicKey), 'exactly one pool by this creator, at the second key').toEqual([second]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  test('P19: copy guards: no yield claims, the money note on the card, the panel and the review, the page copy for "on", and tier 1\'s live rates on the review', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const a = await actor(browser, B.c19, { prices: B.prices });
    const p = a.page;
    await openPools(p, B.t19);
    await connect(p);
    await expect(createCard(p)).toHaveAttribute('data-create', 'offer', { timeout: 60_000 });
    await expect(createCard(p)).toContainText(MONEY);
    // The page's lines for "on" sit in small print (the status card's Details, the Swap
    // routes card's How it works): textContent reads them folded. The status card is under
    // the LP section, so its line says "above". The hero's own line went with that hero.
    const body = ((await p.locator('main').textContent()) ?? '').replace(/\s+/g, ' ');
    expect(body).toContain('This site can add and remove liquidity, and open new pools on the public fee tier (the pools section above says whether it can right now).');
    // Whether tier 1 exists is said only by the create card's live read, never by fixed page copy.
    expect(body).not.toMatch(/once (the public fee tier|that tier) exists/);
    expect(body).toContain('to our pool when ours pays at least as much as Jupiter, and through Jupiter when it does not.');
    expect(body).not.toContain('still goes through Jupiter');
    const panel = await openCreate(p);
    await expect(panel.getByTestId('lp-before-you-open')).toContainText(MONEY);
    await solThenMatch(p, '0.1');
    await press(ui.lp.create.review(p), 'Review: open the pool');
    const rows = await reviewRows(p);
    const [t0, t1] = await Promise.all([tierView(0), tierView(1)]);
    expect(rows['Fee tier']).toBe(tierText(t1));
    expect(tierText(t1)).not.toBe(tierText(t0));
    await expect(ui.review(p).getByTestId('lp-review-disclosure')).toContainText(MONEY);
    // No "yield" anywhere in the section, small print included: what a pool or a position
    // earned is said as a measure from the chain (the Risks sentence says so), never as a
    // forecast. Whole words, read without the addresses (guardText): a random base58
    // address can spell "apr" or "apy", or start with "yieLd".
    const section = ((await ui.lp.section(p).textContent()) ?? '').replace(/\s+/g, ' ');
    expect(await guardText(ui.lp.section(p))).not.toMatch(/\bAPR\b|\bAPY\b|\byield/i);
    expect(section).toContain('What this page says a pool or a position earned is measured from the chain, and is never a forecast.');
    expect(section).not.toMatch(/earn fees on every trade/i);
    await press(p.getByRole('button', { name: 'Cancel', exact: true }), 'Cancel');
    expect(a.wallet.records).toEqual([]);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();
  });

  // The leave rule (whole-change review, 2026-10-04): nobody is let in who cannot be let out.
  // The pool program refuses a withdrawal that pays 0 on a side, so an opening whose own
  // shares, taken out whole, would pay 0 on a side is refused on screen. That is an opening
  // with ONE smallest unit on a side: here 1 token of a token with no decimals. With 2 it
  // opens, and the opener's whole share then leaves through the site's own Remove.
  // The token and its wallet are made here, not in beforeAll: nothing else uses them.
  test('P20: the leave rule: 1 token with no decimals against 10 SOL is refused on screen, because its own share could never be taken out; 2 tokens open, and Remove All of that share lands; in Node, the program takes the 1-token opening and then refuses its withdrawal (6006)', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const opener = await fundedKeypair(25);
    const owner = opener.publicKey;
    // No decimals: one token is one smallest unit. Not priced: the stub says "no route", so
    // the opener sets the price and there is no market price to be off.
    const mint = await createClassicToken(opener, { decimals: 0, supply: 1_000n, name: { name: 'E2E Whole Units', symbol: 'EWHOLE' } });
    expect((await mintFacts(mint)).decimals).toBe(0);
    const tenSol = sol(10);
    // The sums, by hand. 1 token: 100,000 shares, so the locked 100 are exactly 0.1% and the
    // older rule lets it through; the opener's 99,900 would pay floor(99,900 x 1 / 100,000) = 0 tokens.
    expect(isqrt(tenSol * 1n)).toBe(100_000n);
    expect((99_900n * 1n) / 100_000n).toBe(0n);
    // 2 tokens: 141,421 shares; the opener's 141,321 pay floor(141,321 x 2 / 141,421) = 1 token.
    const supply = isqrt(tenSol * 2n);
    expect(supply).toBe(141_421n);
    expect(((supply - 100n) * 2n) / supply).toBe(1n);
    // What stays behind for good on each side, by hand: what went in, less what the opener's
    // own shares pay out, rounded down the pool program's way. So it rounds UP: 1 of the 2
    // tokens stays, and 7,071,086 lamports. The older figure, floor(100 x put / supply),
    // said 0 tokens and 7,071,085 lamports. Worked out here, never by the page's own function.
    const staysTok = 2n - ((supply - 100n) * 2n) / supply;
    const staysSol = tenSol - ((supply - 100n) * tenSol) / supply;
    expect(staysTok).toBe(1n);
    expect(staysSol).toBe(7_071_086n);
    expect([(100n * 2n) / supply, (100n * tenSol) / supply], 'the older figure, for the record').toEqual([0n, 7_071_085n]);

    const a = await actor(browser, opener, { prices: B.prices });
    const p = a.page;
    await openPools(p, mint);
    await connect(p);
    const panel = await openCreate(p);
    await expect(ui.lp.create.match(p), 'no market price, so nothing to match').toHaveCount(0);
    await expect(panel.getByText('You have 1,000', { exact: true })).toBeVisible({ timeout: 30_000 });
    const alert = panel.getByRole('alert');

    // 1 token against 10 SOL: refused on screen, in the rule's own words, and Review is off.
    await ui.lp.create.solToPut(p).fill('10');
    await ui.lp.create.tokensToPut(p).fill('1');
    await expectTold(alert, 'Too small: your share could never be taken out', 'Too small: your own share of this pool could never be taken out, because it would pay out less than one unit of the token. Put in more of it.');
    await expect(ui.lp.create.review(p)).toBeDisabled();
    expect(a.wallet.records).toEqual([]);

    // 2 tokens: the line goes, Review comes on, and the opening lands with exactly these amounts.
    await ui.lp.create.tokensToPut(p).fill('2');
    await expect(alert).toHaveText('');
    await expect(ui.lp.create.price(p)).toHaveAttribute('data-price', 'no-market');
    // The form says what stays behind, to the lamport and to the token: 1 token, never "0 tokens".
    const preview = panel.getByTestId('lp-create-preview');
    await expect(preview).toContainText(`${LOCKED_SHARES}, worth about ${solExact(staysSol)} and ${units(staysTok, 0)} tokens`);
    // And what leaves the wallet in all names the tokens too, not the SOL alone.
    const [tier, rents] = await Promise.all([tierView(1), liveRents()]);
    await expect(preview).toContainText(`about ${formatSol(tenSol + tier.createPoolFee + rents.neverRefunded + rents.nameRecord + rents.r165, 4, { up: true })} SOL and 2 tokens, plus the network fee`);
    const rows = await reviewCreate(p);
    const pool = await checkCreateReview(p, rows, { mint, sol: tenSol, token: 2n, origin: 'standard', market: null, decimals: 0 });
    expect(rows['You get']).toBe(`${units(supply - 100n, 9)} pool shares`);
    // The review says the same, "about": the hand-worked figure, not the page's own plan.
    expect(rows['Locked in the pool forever']).toBe(`${LOCKED_ON_REVIEW}, worth about ${SOL(staysSol)} and ${tok(staysTok, 0)} tokens`);
    const feeBefore = (await tokenAmount(CREATE_POOL_FEE_RECEIVER))!;
    const tokenBefore = (await tokenAmount(ata(mint, owner)))!;
    expect(tokenBefore).toBe(1_000n);
    const opened = await signConfirmed(a);
    checkSignedOpening(a, pool, 'standard');
    await checkOpenedPool({ pool, mint, owner, sol: tenSol, token: 2n, signature: opened.signature, feeBefore, tokenBefore, fee: (await tierView(1)).createPoolFee });
    await checkOpenerSol(opened.t, owner, tenSol);

    // Remove All: the whole share the opening gave, through the site's own form.
    await closeAll(p, ui.lp.create.panel(p));
    const lpAcc = ata(deriveLpMint(CP_SWAP_PROGRAM, pool), owner);
    const held = (await tokenAmount(lpAcc))!;
    expect(held).toBe(supply - 100n);
    const rpanel = await openRemove(positionRow(p, pool));
    await press(ui.lp.percent(rpanel, 'All'), 'All');
    await expect(ui.lp.reviewRemove(rpanel)).toBeEnabled({ timeout: 30_000 });
    await press(ui.lp.reviewRemove(rpanel), 'Review: remove liquidity');
    const rrows = await reviewRows(p);
    const wplan = withdrawPlan(await poolFacts(pool), held, 10_000n);
    // By hand: every share it holds, paying 1 token and the same part of the SOL, rounded down.
    expect(wplan.lp).toBe(held);
    expect(wplan.outTok).toBe(1n);
    expect(wplan.outSol).toBe((held * tenSol) / supply);
    expect(wplan.minTok, 'the minimum is never below 1').toBe(1n);
    expect(rrows['Pool']).toBe(pool.toBase58());
    expect(rrows['You get at least']).toBe(`${solExact(wplan.minSol)} and ${units(wplan.minTok, 0)} tokens`);
    expect(rrows['You keep']).toBe('none in this pool');
    await expect(ui.review(p)).toContainText('This is all of your share in this pool.');
    const solVault = deriveVault(CP_SWAP_PROGRAM, pool, WSOL);
    const tokenVault = deriveVault(CP_SWAP_PROGRAM, pool, mint);
    const tokenHeld = (await tokenAmount(ata(mint, owner)))!;
    await signConfirmed(a);
    const w = a.wallet.lastIx('withdraw');
    expect(w.accounts.pool_state).toBe(pool.toBase58());
    expect(w.args.lpTokenAmount).toBe(String(held));
    // What moved, read from the chain: every share burned, 1 token and the SOL paid out.
    expect((await tokenAmount(lpAcc)) ?? 0n, 'no share left').toBe(0n);
    expect((await tokenAmount(ata(mint, owner)))! - tokenHeld, 'the token side paid exactly 1 token').toBe(1n);
    expect(await tokenAmount(tokenVault), 'the other token stays with the locked shares').toBe(1n);
    expect(await tokenAmount(solVault), 'the SOL the locked shares keep').toBe(tenSol - wplan.outSol);
    // What the chain keeps is what the form and the review said stays behind: 1 token, and the SOL to the lamport.
    expect([await tokenAmount(tokenVault), await tokenAmount(solVault)], 'the chain keeps exactly the "Locked in the pool forever" figure').toEqual([staysTok, staysSol]);
    expect((await poolFacts(pool)).pool.lpSupply, 'only the locked shares are left').toBe(100n);
    expect(a.wallet.signed()).toHaveLength(2);
    expect(a.rpc.violations).toEqual([]);
    await a.ctx.close();

    // The pool program itself, in Node: it TAKES the 1-token opening the site refuses…
    const trap = await createSolPool(opener, mint, { configIndex: 1, sol: tenSol, tokens: 1n, at: 'fresh' });
    const tf = await poolFacts(trap.address);
    expect(tf.pool.lpSupply).toBe(100_000n);
    const stuck = (await tokenAmount(ata(trap.lpMint, owner)))!;
    expect(stuck, 'the opener holds every share but the locked 100').toBe(99_900n);
    // …and then refuses to pay its opener's whole share back out: ZeroTradingTokens (6006).
    const m0 = new PublicKey(tf.pool.token0Mint);
    const m1 = new PublicKey(tf.pool.token1Mint);
    const tx = new Transaction().add(
      withdrawIx({
        programId: CP_SWAP_PROGRAM, owner, poolState: trap.address, ownerLpToken: ata(trap.lpMint, owner),
        token0Account: ata(m0, owner), token1Account: ata(m1, owner),
        token0Vault: new PublicKey(tf.pool.token0Vault), token1Vault: new PublicKey(tf.pool.token1Vault),
        vault0Mint: m0, vault1Mint: m1, lpMint: trap.lpMint,
        lpTokenAmount: stuck, minimumToken0Amount: 0n, minimumToken1Amount: 0n,
      }),
    );
    tx.feePayer = owner;
    tx.recentBlockhash = (await chain().getLatestBlockhash('confirmed')).blockhash;
    const sim = await chain().simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: 'confirmed' });
    expect(sim.value.err, (sim.value.logs ?? []).join('\n')).toEqual({ InstructionError: [0, { Custom: 6006 }] });
  });
});
