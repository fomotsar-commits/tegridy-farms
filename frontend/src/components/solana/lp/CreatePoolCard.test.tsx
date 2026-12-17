// "Open a pool" (SPEC_S2_CREATE K4, 4.2): the card's one line for each createOffer
// answer, the button only for `offer`, which inputs it reads again, and how a confirmed
// opening is remembered by this tab. The write layer is a fake; nothing touches a chain.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { LpInner, type LpWritesOverrides } from './SolanaLpSection';
import type { LpReaders } from './readers';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { SOL_QUOTE, USDC_QUOTE } from '../../../lib/solana/lp/quotes';
import { FORECAST_WORDS } from '../../../lib/solana/lp/format';
import { TOKEN_2022_NATIVE_MINT } from '../../../lib/solana/lp/opening';
import { isCreatedPool, rememberCreatedPool, type PoolSearchRead, type PoolView } from '../../../lib/solana/lp/poolFinder';
import { decodeAmmConfig, decodePoolState } from '../../../lib/solana/cpswap/program';
import type { WalletFacts } from '../../../lib/solana/lp/walletFacts';
import { buildPool, key, observationBytes } from '../../../lib/solana/lp/testkit.fixture';
import { decodeObservationState } from '../../../lib/solana/lp/ownPrice';
import { isqrt } from '../../../lib/solana/lp/liquidityMath';
import { LP_PENDING_SCOPE, readPendingTrades, savePendingTrade } from '../curve/pendingTrade';
import { GATE_RETRY_MS } from '../curve/useWriteGate';
import type { CreateFacts, LpWriteApi } from '../curve/ports';
import { TIER1_ADDRESS, fakeLpApi, lpOpenGate, LP_PROGRAM, notOpenFacts, readyFacts, tier1Config, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { realToken, reasonText } from './anyToken.fixture';
import { expectTold, figure } from '../../../test/tell';
import { expectTaken } from '../../../test/takenPair';

// web3's address derivation cannot run under jsdom (a cross-realm Uint8Array check): the
// public tier's address is the fixture's fixed key, as `readyFacts()` reports it.
vi.mock('../../../lib/solana/cpswap/program', async (orig) => {
  const { PublicKey: Key } = await import('@solana/web3.js');
  return { ...(await orig<typeof import('../../../lib/solana/cpswap/program')>()), publicTierConfig: () => new Key(new Uint8Array(32).fill(41)) };
});

const OWNER = key();
const wallet = vi.hoisted(() => ({
  publicKey: null as null | PublicKey,
  signTransaction: undefined as undefined | ((t: unknown) => Promise<unknown>),
  signMessage: undefined,
  connecting: false,
  wallet: null,
}));
const conn = vi.hoisted(() => ({ connection: { rpcEndpoint: 'fake' } }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => wallet, useConnection: () => conn }));
vi.mock('../SolanaConnectButton', () => ({ SolanaConnectButton: () => <button type="button">Connect Solana Wallet</button> }));

const MINT = key();
const M = MINT.toBase58();
const SIG = '4'.repeat(88);

/**
 * A TOKEN/SOL pool for MINT: 10 SOL and 1,000 tokens (0.01 SOL a token) unless `sol` says
 * otherwise. `tier1` puts it on the public tier; otherwise its tier is a stranger key (index 0).
 */
function view(o: { tier1?: boolean; openTime?: bigint; address?: PublicKey; sol?: bigint } = {}): PoolView {
  const s = o.sol ?? 10n * 10n ** 9n;
  const t = 1_000n * 10n ** 6n;
  // The shares the pool program opens these reserves with, so a launch pool nobody traded reads as one.
  const b = buildPool({ plain: true, mint: MINT, address: o.address, configIndex: 1, quoteReserve: s, tokenReserve: t, openTime: o.openTime ?? 1n, lpSupply: isqrt(s * t) });
  const raw = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
  const pool = { ...raw, ammConfig: o.tier1 ? TIER1_ADDRESS.toBase58() : raw.ammConfig };
  const decoded = decodeAmmConfig(b.config.toBase58(), b.accounts[b.config.toBase58()]!.data)!;
  const config = { ...decoded, index: o.tier1 ? 1 : 0 };
  const quoteIsToken0 = pool.token0Mint.startsWith('So111');
  return {
    address: b.address.toBase58(),
    origin: 'other',
    snapshot: { pool, vault0Amount: quoteIsToken0 ? s : t, vault1Amount: quoteIsToken0 ? t : s, reserve0: quoteIsToken0 ? s : t, reserve1: quoteIsToken0 ? t : s },
    config,
    tokenMint: M,
    quote: SOL_QUOTE,
    quoteIsToken0,
    quoteReserve: s,
    tokenReserve: t,
    vaultsFrozen: false,
    launchTierWithoutLaunch: false,
    history: { kind: 'not-read' },
  };
}

const okToken: TokenSafety = {
  kind: 'read', mint: M, verdict: 'ok', blocks: [], warnings: [], name: 'Corn', symbol: 'CORN', metadataSource: 'metaplex',
  facts: { program: 'spl-token', mintAuthority: null, freezeAuthority: null, supply: 1n, decimals: 6, isInitialized: true, extensions: [], metadataPointer: null, tokenMetadata: null },
};

const STANDARD_1 = key().toBase58();
function search(views: PoolView[], extra: Partial<Extract<PoolSearchRead, { kind: 'ok' }>['search']> = {}): PoolSearchRead {
  return {
    kind: 'ok',
    search: {
      mint: M,
      known: { launchPool: key().toBase58(), standard: [{ index: 1, config: TIER1_ADDRESS.toBase58(), address: STANDARD_1, quote: SOL_QUOTE.mint }] },
      index: { kind: 'ok', pools: views.map((v) => v.address), truncated: false },
      pools: views.map((v) => ({ kind: 'pool' as const, view: v })),
      otherPairs: 0,
      launchTierPools: [],
      knownState: { [STANDARD_1]: 'absent' },
      chainNow: 1_000n,
      ...extra,
    },
  };
}

const facts = (): WalletFacts => ({
  kind: 'ok',
  lamports: 5n * 10n ** 9n,
  token: { address: key().toBase58(), amount: 500n * 10n ** 6n },
  wsol: { exists: false, amount: 0n },
  coin: null,
  lpAccountExists: false,
  rents: { walletFloor: 890_880n, tokenAccount165: 2_039_280n, neverRefunded: 40_000_000n, nameRecord: 13_733_800n },
});

function readers(o: Partial<LpReaders> = {}): LpReaders {
  return {
    programId: LP_PROGRAM,
    safety: vi.fn(async () => new Map([[M, okToken]])),
    findPools: vi.fn(async () => search([])),
    outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 0.01, source: 'Jupiter' as const })),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => facts()),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
    ...o,
  };
}

function mount(r: LpReaders, o: { mode?: LpWritesOverrides['mode']; api?: LpWriteApi; createFacts?: CreateFacts; mint?: string } = {}) {
  const api = o.api ?? fakeLpApi({ readCreateFacts: vi.fn(async () => o.createFacts ?? readyFacts()) });
  const load = vi.fn(async () => api);
  render(
    <MemoryRouter initialEntries={[`/pools?mint=${o.mint ?? M}`]}>
      <LpInner readers={r} writes={{ mode: o.mode ?? 'on', load, gateRpc: unusedGateRpc }} />
    </MemoryRouter>,
  );
  return { api, load };
}

const createCard = () => screen.findByTestId('lp-create');
async function settled(state: string) {
  const c = await createCard();
  await waitFor(() => expect(c).toHaveAttribute('data-create', state));
  return c;
}
/** What an element says, as one line: for a sentence that must be exactly these words and no more. */
const said = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
/** The board's tile for a coin whose pool this card sends a visitor to: its press goes to that pool ("Add to the SOL pool"). */
const GO_TO = /Add ?to the .+ pool$/;
const goTile = (c: HTMLElement) => within(within(c).getByTestId('lp-create-board')).findByRole('button', { name: GO_TO });
const tile = (c: HTMLElement, symbol: string) => within(c).getByTestId('lp-create-board').querySelector<HTMLElement>(`.pair-tile[data-coin="${symbol}"]`)!;
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
/** One pool's own card, by the pool's address. */
const poolCard = (address: string) => screen.getAllByTestId('lp-pool').find((c) => c.getAttribute('data-pool') === address)!;

beforeEach(() => {
  sessionStorage.clear();
  wallet.publicKey = OWNER;
  wallet.signTransaction = async (t) => t;
});

describe("mode 'off'", () => {
  it('shows no create card and loads no write code', async () => {
    const { load } = mount(readers(), { mode: 'off' });
    expect(await screen.findByTestId('token-safety')).toBeInTheDocument();
    expect(screen.queryByTestId('lp-create')).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});

describe('each answer has its own line, and only `offer` has the button', () => {
  it('offer, no pool at all: the live tier terms, the money note and Open a pool', async () => {
    const r = readers();
    mount(r);
    const c = await settled('offer');
    expectTold(c, 'No pool yet: yours is the first', 'No pool for this token yet. You can open the first one on the public fee tier (read just now): 1% a trade.');
    // How an LP earns and what the venue keeps: numbers in view.
    expect(figure(c, 'LPs earn')).toBe('0.84% of a trade');
    expect(figure(c, 'Venue keeps')).toBe('0.16% of a trade');
    expect(tile(c, 'SOL')).toHaveTextContent(/^SOLFreeOpen a SOL pool$/);
    expect(c).toHaveTextContent("Jupiter does not send trades to our pools. This site's own swap sends a trade to a pool only when that pool pays the trader at least as much as Jupiter does.");
    // The routes that exist, and no word on who will trade or how often: every fee-paying
    // trade so far came through this site's own swap, so "mostly bots" was a guess.
    expect(c).toHaveTextContent('Any other trade has to come from someone using our pool program directly.');
    expect(c).not.toHaveTextContent(/\bbots?\b|arbitrage|mostly/i);
    // The swap has sent trades to our pools since it began executing its own route.
    expect(c).not.toHaveTextContent(/not built yet|Trades on this site go through Jupiter/);
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
    expect(c).not.toHaveTextContent(FORECAST_WORDS);
    // N20: Jupiter is asked even with no pool, once, so an opening price can be checked.
    expect(r.outsidePrice).toHaveBeenCalledTimes(1);
  });

  it('offer, only failing pools: a separate pool, and a passing pool on another tier is named but does not block', async () => {
    const failing = view({ tier1: true, openTime: 10n ** 12n });
    const otherTier = view({ address: key() });
    mount(readers({ findPools: vi.fn(async () => search([failing, otherTier])) }));
    const c = await settled('offer');
    expectTold(c, 'No open pool passes the checks', "None of this token's pools on the public fee tier passes the checks above. You can open a new one on the public fee tier, at 1% a trade. It will be a separate pool: it does not fix or join the others.");
    expect(c).toHaveTextContent('This token also has a pool on fee tier 0 that passes the checks. A new pool will not share its liquidity or fees.');
  });

  // ATK-3 (audit 2026-10-03): anyone can open enough junk pools to make the index answer
  // "truncated" for good. A cut list is not an unread one: the button stays, the card
  // says the list was cut, and a new pool is never called "the first".
  it.each<[string, () => PoolView[]]>([
    ['with failing pools read', () => [view({ tier1: true, openTime: 10n ** 12n }), view({ address: key(), openTime: 10n ** 12n })]],
    ['with no pool read at all', () => []],
  ])('offer, a truncated index %s: the cut is said, and never "the first" pool or "no pool yet"', async (_l, pools) => {
    const views = pools();
    mount(readers({ findPools: vi.fn(async () => search(views, { index: { kind: 'ok', pools: views.map((v) => v.address), truncated: true } })) }));
    const c = await settled('offer');
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
    expect(c).toHaveTextContent(/This token has more pools than our pool index lists/);
    expect(c).toHaveTextContent(/were not read or checked here/);
    expectTold(c, 'No pool found passes the checks', /None of the pools read for this token/);
    // Its tiles say the same: none found (or none that passes), never "Free".
    expect(tile(c, 'SOL')).toHaveTextContent(views.length > 0 ? 'None passes' : 'None found');
    expect(within(c).getByTestId('lp-create-board')).not.toHaveTextContent('Free');
    expect(c).not.toHaveTextContent(/first|No pool for this token|None of this token's pools/i);
  });

  // Owner ruling 2026-11-01 (replacing 2026-10-03's "as many pools as people open"): one
  // pool per pair and fee tier. A passing pool on the public tier is pointed to first and
  // takes its pair; the button stays for the coins still free.
  it('a passing pool on the public tier: the card points to it, its pair is taken, and the button stays for the other coins', async () => {
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])) }));
    const c = await settled('offer');
    expect(c).toHaveAttribute('data-advice', 'exists');
    expect(within(c).getByTestId('lp-create-refer')).toHaveTextContent(
      `This token already has a pool on the public fee tier that passes the checks (above). The biggest is ${theirs.address}, holding 10 SOL. We suggest adding to it: liquidity in one place gives traders a better price.`,
    );
    expect(within(c).getByTestId('lp-create-still')).toHaveTextContent(
      'One pool per pair and fee tier: a second SOL pool is not opened here, so add to that one instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ on the public fee tier, at 1% a trade.',
    );
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
    // In view: SOL's tile is taken, says what its pool holds and goes to it; the next coin's is free.
    expect(tile(c, 'SOL')).toHaveAttribute('data-taken');
    expect(tile(c, 'SOL')).toHaveTextContent('10 SOL');
    expect(tile(c, 'USDC')).not.toHaveAttribute('data-taken');
    expect(tile(c, 'USDC')).toHaveTextContent('Free');
    expect(within(c).getByText('One pool per pair: why')).toBeVisible();
    expect(c).not.toHaveTextContent(/separate pool|first one|No pool for this token/);
  });

  it('a pool that takes no deposits (not open yet) does not take its pair: the button stays, and its form opens on SOL', async () => {
    const theirs = view({ tier1: true, openTime: 10n ** 12n });
    mount(readers({ findPools: vi.fn(async () => search([theirs])) }));
    const c = await settled('offer');
    expect(c).not.toHaveTextContent('One pool per pair');
    fireEvent.click(within(c).getByRole('button', { name: 'Open a pool' }));
    const form = await screen.findByTestId('lp-create-panel');
    expect(within(form).getByTestId('lp-create-pair')).toHaveAttribute('data-coin', 'SOL');
    expect(within(form).queryByTestId('lp-create-taken')).toBeNull();
  });

  it('several passing pools: the one holding the most SOL is the one named', async () => {
    const small = view({ tier1: true });
    const big: PoolView = { ...view({ tier1: true, address: key() }), quoteReserve: 250n * 10n ** 9n };
    // Listed smallest first, so the answer does not lean on the list's order.
    mount(readers({ findPools: vi.fn(async () => search([small, big])) }));
    const c = await settled('offer');
    const refer = within(c).getByTestId('lp-create-refer');
    expect(refer).toHaveTextContent(`The biggest is ${big.address}, holding 250 SOL.`);
    expect(refer).not.toHaveTextContent(small.address);
  });

  it("a pool this tab opened, even while it reads 'not open yet': pointed to, its card says so too, and the button stays", async () => {
    const mine = view({ tier1: true, openTime: 10n ** 12n });
    rememberCreatedPool(mine.address);
    mount(readers({ findPools: vi.fn(async () => search([mine])) }));
    const c = await settled('offer');
    expect(c).toHaveAttribute('data-advice', 'opened-here');
    expect(c).toHaveTextContent(`You opened a pool for this token just now (${mine.address}). Your share is under 'Your positions'. Adding to it keeps your liquidity in one place.`);
    expect(within(c).getByTestId('lp-create-still')).toHaveTextContent(
      'You can still open another on the public fee tier, at 1% a trade. It will be a separate pool, and the fee to open is paid again.',
    );
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
    expect(within(screen.getByTestId('lp-pool')).getByTestId('lp-opened-here')).toHaveTextContent("You opened this pool just now. Your share is under 'Your positions'.");
  });

  it('a stopped card names no pool to add to: the stop has its own line', async () => {
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])), outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' })) }));
    const c = await settled('price-unread');
    expect(c).toHaveAttribute('data-advice', 'none');
    expect(within(c).queryByTestId('lp-create-refer')).toBeNull();
    expect(within(c).queryByRole('button', { name: 'Open a pool' })).toBeNull();
    // A stop is not a warning: the card has no list of warnings beside it.
    expect(within(c).queryByTestId('lp-create-cautions')).toBeNull();
  });

  // Owner ruling 2026-10-04: a pool whose price is off the market takes deposits, with a
  // warning. The card still names it, but never says "we suggest adding to it" of a pool
  // that a deposit would lose money in, and puts no Add button of its own for it.
  it('a pool whose price is off the market is named, but adding to it is not suggested', async () => {
    const theirs = view({ tier1: true });
    // The pool holds 10 SOL and 1,000 tokens (0.01 SOL a token). Jupiter says 0.02.
    mount(readers({ findPools: vi.fn(async () => search([theirs])), outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 0.02, source: 'Jupiter' as const })) }));
    const c = await settled('offer');
    expect(c).toHaveAttribute('data-advice', 'exists');
    const refer = within(c).getByTestId('lp-create-refer');
    expect(refer).toHaveTextContent(
      `This token already has a pool on the public fee tier that takes deposits, with a warning (above). The biggest is ${theirs.address}, holding 10 SOL. Its price is 50.0% below the price it is checked against (its card above shows both), so we do not suggest adding to it now: a deposit there would pay for that gap.`,
    );
    expect(refer).not.toHaveTextContent('We suggest adding to it');
    expect(refer).not.toHaveTextContent('passes the checks');
    // The pool's own card still offers adding: the warning takes no button away there.
    await waitFor(() => expect(screen.getByTestId('lp-pool')).toHaveAttribute('data-add', 'offer'));
    // Its tile says why in view, and is not a press: this card sends nobody to a pool it does not suggest.
    expect(tile(c, 'SOL')).toHaveTextContent('Price 50.0% below market');
    expect(tile(c, 'SOL')).toHaveAttribute('data-warned');
    expect(tile(c, 'SOL').tagName).toBe('DIV');
    expect(within(c).queryByRole('button', { name: GO_TO })).toBeNull();
    // With nothing suggested beside it, Open a pool is the first choice, and looks it.
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toHaveClass('btn-primary');
  });

  it('a pool this tab opened whose price is off the market: named as yours, and adding to it is not suggested either', async () => {
    const mine = view({ tier1: true });
    rememberCreatedPool(mine.address);
    // 0.01 SOL a token in the pool; Jupiter says 0.005: the pool is 100% above it.
    mount(readers({ findPools: vi.fn(async () => search([mine])), outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 0.005, source: 'Jupiter' as const })) }));
    const c = await settled('offer');
    expect(c).toHaveAttribute('data-advice', 'opened-here');
    const opened = within(c).getByTestId('lp-create-opened');
    expect(opened).toHaveTextContent(
      `You opened a pool for this token just now (${mine.address}). Your share is under 'Your positions'. Its price is 100.0% above the price it is checked against (its card above shows both), so we do not suggest adding to it now: a deposit there would pay for that gap.`,
    );
    expect(opened).not.toHaveTextContent('Adding to it keeps your liquidity in one place');
    await waitFor(() => expect(screen.getByTestId('lp-pool')).toHaveAttribute('data-add', 'offer'));
    expect(tile(c, 'SOL')).toHaveTextContent('Price 100.0% above market');
    expect(within(c).queryByRole('button', { name: GO_TO })).toBeNull();
  });

  it('…and at the market price it is suggested: its tile goes to it, above Open a pool, with no warning on it', async () => {
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])) }));
    const c = await settled('offer');
    expect(within(c).getByTestId('lp-create-refer')).toHaveTextContent('We suggest adding to it: liquidity in one place gives traders a better price.');
    const go = await goTile(c);
    expect(go).toBe(tile(c, 'SOL'));
    expect(go).toHaveTextContent('10 SOL');
    expect(go).not.toHaveAttribute('data-warned');
    expect(before(go, within(c).getByRole('button', { name: 'Open a pool' }))).toBe(true);
  });

  // Review 2026-10-04 (C1). A pool at a wrong price takes deposits now, so it used to be
  // "the biggest passing pool": the card named it, did not suggest it, and never showed the
  // smaller pool at the market or a way into it.
  it('a big pool at a wrong price beside a smaller one at the market: the card suggests the pool at the market, and its tile opens THAT pool’s form', async () => {
    const atMarket = view({ tier1: true });
    // 40 SOL against the same 1,000 tokens: 0.04 SOL a token, 300% above Jupiter's 0.01.
    const off = view({ tier1: true, address: key(), sol: 40n * 10n ** 9n });
    // Listed biggest first, as the real lookup lists them.
    mount(readers({ findPools: vi.fn(async () => search([off, atMarket])) }));
    const c = await settled('offer');
    await waitFor(() => expect(poolCard(off.address)).toHaveAttribute('data-price', 'disagrees'));
    expect(poolCard(off.address)).toHaveAttribute('data-deposits', 'allowed');
    expect(poolCard(atMarket.address)).toHaveAttribute('data-price', 'agrees');
    expect(said(within(c).getByTestId('lp-create-refer'))).toBe(
      `This token already has a pool on the public fee tier that passes the checks (above). The biggest is ${atMarket.address}, holding 10 SOL. We suggest adding to it: liquidity in one place gives traders a better price.`,
    );
    // The off-price pool is not the one this card sends anyone to.
    expect(c).not.toHaveTextContent(off.address);
    expect(c).not.toHaveTextContent('40 SOL');
    expect(c).not.toHaveTextContent('we do not suggest adding to it');
    // One tile goes to a pool, and it is the at-market pool's.
    const add = await goTile(c);
    expect(within(c).getAllByRole('button', { name: GO_TO })).toHaveLength(1);
    expect(add).toHaveTextContent('10 SOL');
    fireEvent.click(add);
    const panel = await screen.findByTestId('lp-add-panel');
    expect(poolCard(atMarket.address)).toContainElement(panel);
    expect(poolCard(off.address)).not.toContainElement(panel);
    expect(within(panel).getByText('Pool', { exact: true }).nextElementSibling).toHaveTextContent(atMarket.address);
    // It goes there: the form is that pool card's own Add (its Add button says it is open),
    // and its heading takes focus. No second Add form of the Open card's own.
    expect(within(poolCard(atMarket.address)).getByRole('button', { name: 'Add liquidity', expanded: true })).toBeInTheDocument();
    expect(panel.querySelector('h4')).toHaveFocus();
    expect(c).not.toContainElement(panel);
  }, 20_000);

  // Whole-change review 2026-10-04 (L3). The first screen's Add liquidity asks for no pool
  // by name, and went to the first pool in the list that takes deposits. The list is
  // deepest first, and a pool at a wrong price takes deposits now, so the site itself put
  // the visitor in the pool a deposit loses money in, while this card suggested the other.
  const addTask = () => fireEvent.click(within(screen.getByTestId('lp-tasks')).getByRole('button', { name: 'Add liquidity' }));
  const addFormPool = async () => {
    const panel = await screen.findByTestId('lp-add-panel');
    return screen.getAllByTestId('lp-pool').find((card) => card.contains(panel))?.getAttribute('data-pool');
  };

  it('Add liquidity on the first screen, a big pool at a wrong price listed above one at the market: the form opens in the pool at the market, the one this card suggests', async () => {
    const atMarket = view({ tier1: true });
    const off = view({ tier1: true, address: key(), sol: 40n * 10n ** 9n });
    mount(readers({ findPools: vi.fn(async () => search([off, atMarket])) }));
    const c = await settled('offer');
    // Both take deposits; only the deeper one carries a price warning.
    await waitFor(() => expect(poolCard(atMarket.address)).toHaveAttribute('data-add', 'offer'));
    expect(poolCard(off.address)).toHaveAttribute('data-add', 'offer');
    expect(poolCard(off.address)).toHaveAttribute('data-price', 'disagrees');
    addTask();
    expect(await addFormPool()).toBe(atMarket.address);
    // The pool this card suggests, and the pool its own Add button opens, are that same pool.
    expect(within(c).getByTestId('lp-create-refer')).toHaveTextContent(`The biggest is ${atMarket.address}, holding 10 SOL. We suggest adding to it`);
    expect(screen.getAllByTestId('lp-add-panel')).toHaveLength(1);
  }, 20_000);

  it('…two pools at the market: still the deepest, as it always was', async () => {
    const small = view({ tier1: true });
    const big = view({ tier1: true, address: key(), sol: 40n * 10n ** 9n });
    // Jupiter says 0.04 for the big one's sake: then the small one is the pool that is off.
    mount(readers({ findPools: vi.fn(async () => search([big, small])), outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 0.04, source: 'Jupiter' as const })) }));
    await settled('offer');
    await waitFor(() => expect(poolCard(big.address)).toHaveAttribute('data-add', 'offer'));
    expect(poolCard(big.address)).toHaveAttribute('data-price', 'agrees');
    addTask();
    expect(await addFormPool()).toBe(big.address);
  }, 20_000);

  // A warning never takes the form away: when every pool that takes deposits carries a
  // price warning, the first of them still opens, and its form says the warning.
  it('…and when the only pool is at a wrong price, its form still opens, with the warning in it', async () => {
    const off = view({ tier1: true, sol: 40n * 10n ** 9n });
    mount(readers({ findPools: vi.fn(async () => search([off])) }));
    await settled('offer');
    await waitFor(() => expect(poolCard(off.address)).toHaveAttribute('data-add', 'offer'));
    addTask();
    expect(await addFormPool()).toBe(off.address);
    expect(within(screen.getByTestId('lp-add-panel')).getByTestId('lp-add-warnings')).toHaveTextContent('Its price is 300.0% above the outside price.');
  }, 20_000);

  // The fallback is the FIRST warned pool in list order (the deepest), which is also the
  // one this card names. With a single pool, as above, "first" and "last" are the same
  // pool, so nothing held the rule until this test (review of the fixes, 2026-10-04).
  it('…and with two pools at wrong prices, the form opens in the first one listed, the pool this card names', async () => {
    const deeper = view({ tier1: true, address: key(), sol: 40n * 10n ** 9n });
    const shallower = view({ tier1: true, address: key(), sol: 20n * 10n ** 9n });
    mount(readers({ findPools: vi.fn(async () => search([deeper, shallower])) }));
    const c = await settled('offer');
    await waitFor(() => expect(poolCard(shallower.address)).toHaveAttribute('data-add', 'offer'));
    for (const v of [deeper, shallower]) expect(poolCard(v.address)).toHaveAttribute('data-price', 'disagrees');
    addTask();
    expect(await addFormPool()).toBe(deeper.address);
    expect(within(c).getByTestId('lp-create-refer')).toHaveTextContent(`The biggest is ${deeper.address}, holding 40 SOL.`);
    expect(screen.getAllByTestId('lp-add-panel')).toHaveLength(1);
  }, 20_000);

  // A launch pool that passed its own check is listed below a deeper pool anyone could
  // open. With no market price that pool is checked against the launch pool's price
  // (poolHealth.ts): at four times it, it carries the price warning, and is passed over.
  it('…a token with no market price: a deeper pool anyone could open, off the launch pool’s price, is passed over for the launch pool', async () => {
    const stranger = view({ tier1: true, sol: 40n * 10n ** 9n });
    const neverTraded = { initialized: false, index: 0, poolId: new Uint8Array(32), observations: [], lastUpdate: 0n };
    const launch: PoolView = { ...view({ address: key() }), origin: 'launch-pool', history: { kind: 'ok', obs: neverTraded } };
    mount(readers({ findPools: vi.fn(async () => search([stranger, launch])), outsidePrice: vi.fn(async () => ({ kind: 'no-route' as const, detail: 'Jupiter has no route for this token' })) }));
    await settled('offer');
    await waitFor(() => expect(poolCard(launch.address)).toHaveAttribute('data-add', 'offer'));
    expect(poolCard(stranger.address)).toHaveAttribute('data-add', 'offer');
    expect(poolCard(stranger.address)).toHaveAttribute('data-price', 'disagrees');
    expect(within(poolCard(stranger.address)).getByTestId('lp-pool-warnings')).toHaveTextContent('Its price is 300.0% above the launch pool’s price.');
    expect(poolCard(launch.address)).toHaveAttribute('data-price', 'no-trades-yet');
    addTask();
    expect(await addFormPool()).toBe(launch.address);
  }, 20_000);

  // "No market price" is a price warning too (offers.ts `priceWarned`): the pool's price was
  // compared with nothing. The launch pool is now the reference for a token with no market
  // price (the test above), so the case left is a pool paired with a coin Jupiter has no
  // route for (owner ruling 2026-10-07). Listed first, it is still passed over. The test
  // above held this rule until it was rewritten for the launch-pool reference; a review
  // (2026-10-08) took the rule out of the page and every test still passed.
  it('…a deeper pool in a coin Jupiter has no price for, listed above a pool at the market: it is passed over for the pool at the market', async () => {
    const atMarket = view({ tier1: true });
    // 4,000 USDC against 1,000 tokens.
    const q = 4_000n * 10n ** 6n;
    const t = 1_000n * 10n ** 6n;
    const b = buildPool({ plain: true, mint: MINT, quote: USDC_QUOTE, configIndex: 1, quoteReserve: q, tokenReserve: t, openTime: 1n });
    const pool = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
    const quoteIsToken0 = pool.token0Mint === USDC_QUOTE.mint;
    const inUsdc: PoolView = {
      ...view({}),
      address: b.address.toBase58(),
      snapshot: { pool, vault0Amount: quoteIsToken0 ? q : t, vault1Amount: quoteIsToken0 ? t : q, reserve0: quoteIsToken0 ? q : t, reserve1: quoteIsToken0 ? t : q },
      quote: USDC_QUOTE,
      quoteIsToken0,
      quoteReserve: q,
      tokenReserve: t,
    };
    const outsidePrice = vi.fn(async (mint: string) =>
      mint === USDC_QUOTE.mint ? { kind: 'no-route' as const, detail: 'Jupiter has no route for this token' } : { kind: 'ok' as const, solPerToken: 0.01, source: 'Jupiter' as const },
    );
    mount(readers({ findPools: vi.fn(async () => search([inUsdc, atMarket])), outsidePrice }));
    await settled('offer');
    await waitFor(() => expect(poolCard(atMarket.address)).toHaveAttribute('data-add', 'offer'));
    expect(poolCard(inUsdc.address)).toHaveAttribute('data-add', 'offer');
    expect(poolCard(inUsdc.address)).toHaveAttribute('data-price', 'no-market');
    expect(poolCard(atMarket.address)).toHaveAttribute('data-price', 'agrees');
    addTask();
    expect(await addFormPool()).toBe(atMarket.address);
  }, 20_000);

  // Review 2026-10-04 (C2). What the card says of the pool it points to, by what the
  // price check found. Only a price that AGREES is "passes the checks" and "we suggest".
  // No market price: nothing was compared, so neither is said, and its Add button stays
  // (for a token with no market the pool that exists may be the right place). Off its
  // reference: neither is said, and this card puts no Add button for it.
  const NO_ROUTE = { kind: 'no-route' as const, detail: 'Jupiter has no route for this token' };
  const jupiter = (solPerToken: number) => ({ kind: 'ok' as const, solPerToken, source: 'Jupiter' as const });
  const PASSES = 'that passes the checks (above)';
  const WARNED = 'that takes deposits, with a warning (above)';
  it.each([
    {
      name: 'its price agrees',
      outside: jupiter(0.01),
      state: 'agrees',
      how: PASSES,
      line: 'We suggest adding to it: liquidity in one place gives traders a better price.',
      add: true,
      says: '10 SOL',
    },
    {
      name: 'the token has no market price',
      outside: NO_ROUTE,
      state: 'no-market',
      how: WARNED,
      line: 'Jupiter has no market price for this token, so that pool’s price was not checked against anything. Adding to it keeps liquidity in one place; a pool of your own starts at the price you set.',
      add: true,
      says: 'No market price to check against',
    },
    {
      name: 'its price is off',
      outside: jupiter(0.02),
      state: 'disagrees',
      how: WARNED,
      line: 'Its price is 50.0% below the price it is checked against (its card above shows both), so we do not suggest adding to it now: a deposit there would pay for that gap.',
      add: false,
      says: 'Price 50.0% below market',
    },
  ])('what the card says of the pool it points to, when $name (price check: $state)', async ({ outside, state, how, line, add, says }) => {
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])), outsidePrice: vi.fn(async () => outside) }));
    const c = await settled('offer');
    const pool = screen.getByTestId('lp-pool');
    await waitFor(() => expect(pool).toHaveAttribute('data-add', 'offer'));
    expect(pool).toHaveAttribute('data-price', state);
    const refer = within(c).getByTestId('lp-create-refer');
    expect(said(refer)).toBe(`This token already has a pool on the public fee tier ${how}. The biggest is ${theirs.address}, holding 10 SOL. ${line}`);
    // Only a price that agrees is called passing, and only that pool is suggested.
    expect(refer.textContent?.includes('passes the checks')).toBe(state === 'agrees');
    expect(refer.textContent?.includes('We suggest adding to it')).toBe(state === 'agrees');
    // In view, on the pool's tile: what it holds when its price agrees, else what is wrong with its price.
    expect(tile(c, 'SOL').querySelector('.pair-tile-say')).toHaveTextContent(says);
    expect(tile(c, 'SOL').hasAttribute('data-warned')).toBe(state !== 'agrees');
    const addButtons = within(c).queryAllByRole('button', { name: GO_TO });
    expect(addButtons).toHaveLength(add ? 1 : 0);
    if (add) expect(addButtons[0]).toBeEnabled();
    // Whatever the card says of that pool, it takes its pair (owner ruling 2026-11-01): the
    // form starts on a coin still free. On SOL it says of that pool what the card says (it
    // never "passes the checks" there when the card, one line above, says it takes deposits
    // with a warning), and there is no Review to press.
    fireEvent.click(within(c).getByRole('button', { name: 'Open a pool' }));
    const form = await screen.findByTestId('lp-create-panel');
    expect(within(form).getByTestId('lp-create-pair')).toHaveAttribute('data-coin', 'USDC');
    expect(within(form).queryByTestId('lp-create-taken')).toBeNull();
    fireEvent.click(within(form).getByRole('radio', { name: 'SOL' }));
    const inForm = how === PASSES ? 'that passes the checks' : 'that takes deposits, with a warning';
    // Where the card does not suggest adding, the form does not either: no press, and no "add to it".
    const go = expectTaken(form, {
      symbol: 'SOL',
      says: `This token already has a SOL pool on the public fee tier ${inForm}: ${theirs.address}. One pool per pair and fee tier, so a second is not opened here${state === 'disagrees' ? `. ${line}` : ': add to that pool instead.'} You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ.`,
      goes: add,
      off: state === 'disagrees',
    });
    // The form's press, where there is one, opens that pool's own form.
    if (add) {
      fireEvent.click(go!);
      expect(pool).toContainElement(await screen.findByTestId('lp-add-panel'));
    }
  }, 20_000);

  // The read after an opening lands while a person is at the form (e2e-solana closeAll, run 49796269723):
  // Close was drawn anew with the taken pair, so a press under way and the keyboard's focus were lost.
  it('a pair taken while the form is open keeps the same Close, and the focus on it; Review is gone, not turned into Add', async () => {
    const theirs = view({ tier1: true });
    let views: PoolView[] = [];
    mount(readers({ findPools: vi.fn(async () => search(views)) }));
    const c = await settled('offer');
    fireEvent.click(within(c).getByRole('button', { name: 'Open a pool' }));
    const form = await screen.findByTestId('lp-create-panel');
    expect(within(form).getByTestId('lp-create-pair')).toHaveAttribute('data-coin', 'SOL');
    const close = within(form).getByRole('button', { name: 'Close' });
    const review = within(form).getByRole('button', { name: 'Review: open the pool' });
    close.focus();
    views = [theirs];
    fireEvent.click(screen.getByRole('button', { name: 'Find pools' }));
    const add = await within(form).findByRole('button', { name: 'Add to the SOL pool' });
    expect(within(form).getByRole('button', { name: 'Close' })).toBe(close);
    expect(document.activeElement).toBe(close);
    expect(add).not.toBe(review);
    expect(review.isConnected).toBe(false);
  }, 20_000);

  // Review 2026-10-04 (leave/L2). A token with a launch pool and no Jupiter route: a pool a
  // stranger opened on the public tier, at any price, read as "no market", and this card's
  // first button was Add liquidity to it. The launch pool the same lookup read is its reference.
  describe('a token with a launch pool and no route: a stranger’s pool on the public tier', () => {
    /** The launch pool: 10 SOL and 1,000 tokens (0.01 SOL a token), on the launch tier, never traded. */
    const launchPool = (): PoolView => {
      const v = view({ address: key() });
      return { ...v, origin: 'launch-pool', history: { kind: 'ok', obs: decodeObservationState(observationBytes({ pool: new PublicKey(v.address), initialized: false }))! } };
    };
    const lookUp = (views: PoolView[]) => mount(readers({ findPools: vi.fn(async () => search(views)), outsidePrice: vi.fn(async () => NO_ROUTE) }));
    const row = (c: HTMLElement, label: string) => within(c).getByText(label).nextElementSibling?.textContent;

    it('at ten times the launch price: its card says the gap against the launch pool, and this card sends nobody to it', async () => {
      const launch = launchPool();
      // 100 SOL against the same 1,000 tokens: 0.1 SOL a token.
      const theirs = view({ tier1: true, address: key(), sol: 100n * 10n ** 9n });
      // Listed biggest first, as the real lookup lists them.
      lookUp([theirs, launch]);
      const c = await settled('offer');
      await waitFor(() => expect(poolCard(theirs.address)).toHaveAttribute('data-add', 'offer'));
      const card = poolCard(theirs.address);
      expect(card).toHaveAttribute('data-price', 'disagrees');
      expect(card).toHaveAttribute('data-deposits', 'allowed');
      expect(within(card).getByText('Deposits: the checks pass, with warnings')).toBeInTheDocument();
      expect(within(card).getByTestId('lp-pool-warnings')).toHaveTextContent(
        'Its price is 900.0% above the launch pool’s price. If you add now, whoever trades it back takes up to about 42.5% of what you add (about $42.50 per $100).',
      );
      expect(row(card, 'Price here')).toBe('1 CORN = 0.1 SOL');
      expect(row(card, 'The launch pool’s price')).toBe('1 CORN = 0.01 SOL');
      expect(row(card, 'Difference')).toBe('900.0% above the launch pool’s price');
      // Nothing on it says its price was compared with nothing.
      expect(card).not.toHaveTextContent('Jupiter has no market price');
      // The launch pool keeps its own check.
      expect(poolCard(launch.address)).toHaveAttribute('data-price', 'no-trades-yet');

      expect(c).toHaveAttribute('data-advice', 'exists');
      expect(said(within(c).getByTestId('lp-create-refer'))).toBe(
        `This token already has a pool on the public fee tier that takes deposits, with a warning (above). The biggest is ${theirs.address}, holding 100 SOL. Its price is 900.0% above the price it is checked against (its card above shows both), so we do not suggest adding to it now: a deposit there would pay for that gap.`,
      );
      expect(tile(c, 'SOL')).toHaveTextContent('Price 900.0% above the launch pool');
      expect(within(c).queryByRole('button', { name: GO_TO })).toBeNull();
      expect(within(c).getByRole('button', { name: 'Open a pool' })).toHaveClass('btn-primary');
    }, 20_000);

    it('at the launch price: it passes the checks against the launch pool, and is the pool this card suggests', async () => {
      const launch = launchPool();
      const theirs = view({ tier1: true, address: key() });
      lookUp([launch, theirs]);
      const c = await settled('offer');
      await waitFor(() => expect(poolCard(theirs.address)).toHaveAttribute('data-add', 'offer'));
      const card = poolCard(theirs.address);
      expect(card).toHaveAttribute('data-price', 'agrees');
      expect(within(card).getByText('Deposits: the checks pass')).toBeInTheDocument();
      expect(row(card, 'The launch pool’s price')).toBe('1 CORN = 0.01 SOL');
      expect(within(c).getByTestId('lp-create-refer')).toHaveTextContent('We suggest adding to it: liquidity in one place gives traders a better price.');
      fireEvent.click(await goTile(c));
      expect(card).toContainElement(await screen.findByTestId('lp-add-panel'));
    }, 20_000);
  });

  // Owner ruling 2026-10-07: a launch pool Jupiter has no route for, with under 24 minutes
  // of trading, takes deposits with a warning. A card that points to such a pool says what
  // its price was not checked against, in that pool's own words, never "passes the checks"
  // or "we suggest", and keeps its Add button, as for a token with no market price.
  it('what the card says of the pool it points to, when that pool is a launch pool that has traded for under 24 minutes (price check: too-new)', async () => {
    const base = view({ tier1: true });
    // A price record whose first trade was 100 seconds before the search's clock (1,000).
    const obs = decodeObservationState(observationBytes({ pool: new PublicKey(base.address), index: 1, lastUpdate: 990n, obs: [[0, 900n, 0n, 0n], [1, 990n, 1n, 1n]] }))!;
    const young: PoolView = { ...base, origin: 'launch-pool', history: { kind: 'ok', obs } };
    mount(readers({ findPools: vi.fn(async () => search([young])), outsidePrice: vi.fn(async () => NO_ROUTE) }));
    const c = await settled('offer');
    const pool = screen.getByTestId('lp-pool');
    await waitFor(() => expect(pool).toHaveAttribute('data-add', 'offer'));
    expect(pool).toHaveAttribute('data-price', 'too-new');
    expect(said(within(c).getByTestId('lp-create-refer'))).toBe(
      `This token already has a pool on the public fee tier ${WARNED}. The biggest is ${young.address}, holding 10 SOL. That pool has traded for under 24 minutes and Jupiter has no price for this token, so its price was checked against nothing. Adding to it keeps liquidity in one place; a pool of your own starts at the price you set.`,
    );
    expect(c).not.toHaveTextContent(/passes the checks|We suggest adding to it/);
    expect(tile(c, 'SOL')).toHaveTextContent('Too new to check its price');
    expect(await goTile(c)).toBeEnabled();
  }, 20_000);

  // M-1009-6: the same for a launch pool whose price may have moved without a trade. Nobody
  // has traded it, yet it holds more than its shares account for. It read as passing the checks.
  it('what the card says of the pool it points to, when that pool is a launch pool topped up by a transfer before anyone traded (price check: reserves-moved)', async () => {
    const base = view({ tier1: true });
    const neverTraded = decodeObservationState(observationBytes({ pool: new PublicKey(base.address), initialized: false }))!;
    // Opened at 10 SOL and 500 tokens; 500 more tokens were then sent straight into its vault.
    const toppedUp: PoolView = { ...base, origin: 'launch-pool', history: { kind: 'ok', obs: neverTraded }, snapshot: { ...base.snapshot, pool: { ...base.snapshot.pool, lpSupply: 2_236_067_977n } } };
    mount(readers({ findPools: vi.fn(async () => search([toppedUp])), outsidePrice: vi.fn(async () => NO_ROUTE) }));
    const c = await settled('offer');
    const pool = screen.getByTestId('lp-pool');
    await waitFor(() => expect(pool).toHaveAttribute('data-add', 'offer'));
    expect(pool).toHaveAttribute('data-price', 'reserves-moved');
    expect(said(within(c).getByTestId('lp-create-refer'))).toBe(
      `This token already has a pool on the public fee tier ${WARNED}. The biggest is ${toppedUp.address}, holding 10 SOL. Nobody has traded in that pool, yet it holds more than its shares account for, and Jupiter has no price for this token, so its price was checked against nothing. Adding to it keeps liquidity in one place; a pool of your own starts at the price you set.`,
    );
    expect(c).not.toHaveTextContent(/passes the checks|We suggest adding to it/);
    expect(tile(c, 'SOL')).toHaveTextContent('Untraded, yet holds extra');
  }, 20_000);

  // Whole-change review 2026-10-04 (W3). "Passes the checks" was decided by the PRICE
  // alone, and on the other-tier line by nothing at all. So the Open card said it of pools
  // whose own card, on the same screen, was headed "the checks pass, with warnings". It is
  // now said only of a pool with no warning of any kind, by the test that heading uses.
  // Whether adding is SUGGESTED, and whether the card puts an Add button, is still about
  // the price alone: a token warning applies just as much to a pool the visitor opens.
  it('a pool on another fee tier whose price is off: the card does not say it "passes the checks"', async () => {
    const otherTier = view({});
    // 0.01 SOL a token in the pool; Jupiter says 0.0125: the pool is 20% below it.
    mount(readers({ findPools: vi.fn(async () => search([otherTier])), outsidePrice: vi.fn(async () => jupiter(0.0125)) }));
    const c = await settled('offer');
    await waitFor(() => expect(poolCard(otherTier.address)).toHaveAttribute('data-price', 'disagrees'));
    // That pool's own card: allowed, and headed "with warnings".
    expect(poolCard(otherTier.address)).toHaveAttribute('data-deposits', 'allowed');
    expect(within(poolCard(otherTier.address)).getByText('Deposits: the checks pass, with warnings')).toBeInTheDocument();
    expect(c).toHaveTextContent('This token also has a pool on fee tier 0 that takes deposits, with a warning. A new pool will not share its liquidity or fees.');
    expect(c).not.toHaveTextContent('that passes the checks');
  });

  it('…one clean and one warned pool on other tiers: each is said as what it is', async () => {
    const clean = view({});
    // The same tier 0, at a price 300% above the market: only this one carries a warning.
    const warned = view({ address: key(), sol: 40n * 10n ** 9n });
    mount(readers({ findPools: vi.fn(async () => search([warned, clean])) }));
    const c = await settled('offer');
    await waitFor(() => expect(poolCard(warned.address)).toHaveAttribute('data-price', 'disagrees'));
    // A tier that has a pool with no warning is said to have one that passes, and only that.
    expect(c).toHaveTextContent('This token also has a pool on fee tier 0 that passes the checks. A new pool will not share its liquidity or fees.');
    expect(c).not.toHaveTextContent('takes deposits, with a warning');
  });

  // The other-tier line goes by ANY warning, not by the price: a pool at the market whose
  // token can be frozen is headed "with warnings" on its own card, so this line must not
  // say it passes (review of the fixes, 2026-10-04: the two tests above only move the price).
  it('a pool on another fee tier at the market, for a token its creator can freeze: not said to pass the checks', async () => {
    const freezable = realToken(MINT, { freeze: key() });
    const otherTier = view({});
    mount(readers({ findPools: vi.fn(async () => search([otherTier])), safety: vi.fn(async () => new Map([[M, freezable]])) }));
    const c = await settled('offer');
    await waitFor(() => expect(poolCard(otherTier.address)).toHaveAttribute('data-deposits', 'allowed'));
    expect(poolCard(otherTier.address)).toHaveAttribute('data-price', 'agrees');
    expect(within(poolCard(otherTier.address)).getByText('Deposits: the checks pass, with warnings')).toBeInTheDocument();
    expect(c).toHaveTextContent('This token also has a pool on fee tier 0 that takes deposits, with a warning. A new pool will not share its liquidity or fees.');
    expect(c).not.toHaveTextContent('that passes the checks');
  });

  it('a pool at the market for a token its creator can freeze: "takes deposits, with a warning", and adding to it is still suggested, with its button', async () => {
    const freezable = realToken(MINT, { freeze: key() });
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])), safety: vi.fn(async () => new Map([[M, freezable]])) }));
    const c = await settled('offer');
    const pool = screen.getByTestId('lp-pool');
    await waitFor(() => expect(pool).toHaveAttribute('data-add', 'offer'));
    // At the market, and its card is headed "with warnings": the token can be frozen.
    expect(pool).toHaveAttribute('data-price', 'agrees');
    expect(within(pool).getByText('Deposits: the checks pass, with warnings')).toBeInTheDocument();
    const refer = within(c).getByTestId('lp-create-refer');
    expect(said(refer)).toBe(
      `This token already has a pool on the public fee tier that takes deposits, with a warning (above). The biggest is ${theirs.address}, holding 10 SOL. We suggest adding to it: liquidity in one place gives traders a better price.`,
    );
    expect(c).not.toHaveTextContent('passes the checks (above)');
    // Not suggested against: the price is right, and its tile goes to it.
    expect(await goTile(c)).toHaveTextContent('10 SOL');
    // What is wrong with the token itself is said in view on this card too.
    expectTold(within(c).getByTestId('lp-create-cautions'), 'Creator can freeze it', reasonText(freezable, 'freeze-authority'));
    // The form says of that pool what the card says, on the pair it takes.
    fireEvent.click(within(c).getByRole('button', { name: 'Open a pool' }));
    const form = await screen.findByTestId('lp-create-panel');
    fireEvent.click(within(form).getByRole('radio', { name: 'SOL' }));
    expectTaken(form, {
      symbol: 'SOL',
      says: `This token already has a SOL pool on the public fee tier that takes deposits, with a warning: ${theirs.address}. One pool per pair and fee tier, so a second is not opened here: add to that pool instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ.`,
    });
  }, 20_000);

  it('pools-unread: an index outage; Refresh searches again', async () => {
    const r = readers({ findPools: vi.fn(async () => search([], { index: { kind: 'unread', detail: 'HTTP 502' } })) });
    mount(r);
    const c = await settled('pools-unread');
    expectTold(c, 'Not every pool was read: opening is off', 'We could not read every pool for this token (our pool index could not be read: HTTP 502), so we cannot tell whether one you could add to already exists. Opening a pool is off until we can.');
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(r.findPools).toHaveBeenCalledTimes(2));
  });

  // Owner ruling 2026-10-04: any token may have a pool. Jupiter ANSWERING that it has no
  // route used to stop the card. It is offered now, and said as a warning before the button.
  it('no market price (Jupiter answered that it has no route): offered, and said before the button', async () => {
    mount(readers({ outsidePrice: vi.fn(async () => ({ kind: 'no-route' as const, detail: 'Jupiter has no route for this token' })) }));
    const c = await settled('offer');
    const cautions = within(c).getByTestId('lp-create-cautions');
    expectTold(
      cautions,
      'No market price to check against',
      'Jupiter has no market price for this token, so there is nothing to compare an opening price with. If you open a pool, you set its first price yourself.',
    );
    const button = within(c).getByRole('button', { name: 'Open a pool' });
    expect(button).toBeEnabled();
    expect(cautions.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Nothing says this site refuses it any more.
    expect(c).not.toHaveTextContent(/opens pools only for tokens|does not open pools/);
  });

  it('a clean token at a market price has no list of warnings on the card', async () => {
    mount(readers());
    const c = await settled('offer');
    expect(within(c).queryByTestId('lp-create-cautions')).toBeNull();
    expect(c.querySelector('.tell[data-tone="warn"], .tell[data-tone="bad"]')).toBeNull();
  });

  it('price-unread says the detail and reads again', async () => {
    const r = readers({ outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' })) });
    mount(r);
    const c = await settled('price-unread');
    expectTold(c, 'Market price not read: opening is off', "We could not get this token's market price from Jupiter just now (Jupiter did not give a price (HTTP 502)), so we cannot check an opening price.");
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(r.outsidePrice).toHaveBeenCalledTimes(2));
  });

  // A copy of a well-known name used to be refused here. It is offered now, and the card
  // says the copy warning in full before the button: it names the real token's mint.
  it('a token that copies a well-known name: offered, with the copy warning in full before the button', async () => {
    const copy = realToken(MINT, { name: 'BOBO', symbol: 'BOBO' });
    mount(readers({ safety: vi.fn(async () => new Map([[M, copy]])) }));
    const c = await settled('offer');
    const cautions = within(c).getByTestId('lp-create-cautions');
    const warning = reasonText(copy, 'copies-known-name');
    expect(warning).toContain('NOT the real BOBO (whose mint is 4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump)');
    expectTold(cautions, 'Copies a well-known name', warning);
    const button = within(c).getByRole('button', { name: 'Open a pool' });
    expect(button).toBeEnabled();
    expect(cautions.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(c).not.toHaveTextContent(/does not open pools/);
  });

  it('a token its creator can freeze: offered, with the freeze warning before the button', async () => {
    const authority = key();
    const freezable = realToken(MINT, { freeze: authority });
    mount(readers({ safety: vi.fn(async () => new Map([[M, freezable]])) }));
    const c = await settled('offer');
    const warning = reasonText(freezable, 'freeze-authority');
    expect(warning).toContain(`freeze authority ${authority.toBase58()}`);
    expect(warning).toContain('nobody can take liquidity out of that pool');
    expectTold(within(c).getByTestId('lp-create-cautions'), 'Creator can freeze it', warning);
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
  });

  // What stays refused is refused in the check's own words. A transfer hook: the pool
  // program itself rejects it, and the block says so.
  it('token-refused: a token whose transfers run a hook, in the words of the check that blocked it', async () => {
    const hookToken = realToken(MINT, { transferHook: true });
    const block = reasonText(hookToken, 'extension');
    expect(block).toContain('The pool program does not accept tokens with it.');
    mount(readers({ safety: vi.fn(async () => new Map([[M, hookToken]])) }));
    const c = await settled('token-refused');
    expectTold(c, 'No pool can be opened for this token', `This site does not open pools for this token: ${block}`);
    expect(within(c).queryByRole('button', { name: 'Open a pool' })).toBeNull();
    expect(within(c).queryByTestId('lp-create-cautions')).toBeNull();
  });

  it('token-refused: a freezable copy that ALSO runs a hook is refused for the hook; the warnings lift nothing', async () => {
    const hookToken = realToken(MINT, { transferHook: true, freeze: key(), name: 'BOBO', symbol: 'BOBO' });
    mount(readers({ safety: vi.fn(async () => new Map([[M, hookToken]])) }));
    const c = await settled('token-refused');
    expect(c).toHaveTextContent(`This site does not open pools for this token: ${reasonText(hookToken, 'extension')}`);
    expect(within(c).queryByRole('button', { name: 'Open a pool' })).toBeNull();
    // A refusal has no button to warn before: its warnings stay on the token's own card.
    expect(reasonText(hookToken, 'copies-known-name')).toContain('NOT the real BOBO');
    expect(within(c).queryByTestId('lp-create-cautions')).toBeNull();
    expect(c).not.toHaveTextContent('NOT the real BOBO');
  });

  // A fee AND a hook: the hook refuses it, and the fee, a warning, adds no second block.
  it('token-refused: a token with a transfer fee and a hook is refused for the hook alone', async () => {
    const both = realToken(MINT, { transferFee: true, transferHook: true });
    const hook = reasonText(both, 'extension');
    expect(hook).toContain('a transfer hook');
    expect(both.kind === 'read' && both.blocks.map((b) => b.code)).toEqual(['extension']);
    mount(readers({ safety: vi.fn(async () => new Map([[M, both]])) }));
    expect(await settled('token-refused')).toHaveTextContent(`This site does not open pools for this token: ${hook}`);
  });

  it('token-refused: an address with no account behind it', async () => {
    mount(readers({ safety: vi.fn(async () => new Map([[M, { kind: 'absent' as const, mint: M }]])) }));
    expectTold(await settled('token-refused'), 'Token does not exist', 'This site does not open pools for this token: The token does not exist.');
  });

  // The one refusal that is neither a block nor a missing token: its mint reads as a clean one.
  it('token-refused: SOL under the newer token program, in its own words', async () => {
    const native: TokenSafety = { ...okToken, mint: TOKEN_2022_NATIVE_MINT } as TokenSafety;
    mount(readers({ safety: vi.fn(async () => new Map([[TOKEN_2022_NATIVE_MINT, native]])) }), { mint: TOKEN_2022_NATIVE_MINT });
    expect(await settled('token-refused')).toHaveTextContent(
      'This site does not open pools for this token: This is SOL under the newer token program. To pair a coin with SOL, look up that coin and pick SOL.',
    );
  });

  it('token-unread', async () => {
    mount(readers({ safety: vi.fn(async () => new Map([[M, { kind: 'unread' as const, mint: M, detail: 'HTTP 429' }]])) }));
    const c = await settled('token-unread');
    expectTold(c, 'Token not read: opening is off', 'We could not read this token just now, so opening a pool is off until we can.');
    expect(within(c).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it.each<[string, CreateFacts, string, string]>([
    ['tier-not-open', notOpenFacts(), 'The public fee tier is not live yet', "New pools from this site go on the public fee tier (tier 1), and that tier has not been created on the network yet. When the team's vault creates it, the Open a pool button appears here."],
    ['tier-off', { tier: { kind: 'switched-off', address: TIER1_ADDRESS, config: tier1Config({ disableCreatePool: true }) }, feeAccount: { kind: 'ready' } }, "Opening is switched off by the team's vault", "Opening new pools on the public fee tier is switched off right now by the pool program's admin (the team's vault)."],
    ['tier-fee-too-high', { tier: { kind: 'fee-too-high', address: TIER1_ADDRESS, config: tier1Config({ createPoolFee: 2_000_000_000n }), limit: 1_000_000_000n }, feeAccount: { kind: 'ready' } }, 'Fee to open is above our limit', "The fee to open a pool on the public fee tier is set to 2 SOL, above this site's limit of 1 SOL, so this site will not open one."],
    ['tier-bad', { tier: { kind: 'not-a-tier', address: TIER1_ADDRESS, detail: 'it is fee tier 0, not 1' }, feeAccount: { kind: 'ready' } }, 'Fee tier not recognised: opening is off', "The public fee tier's account is not what this site expects (it is fee tier 0, not 1), so opening a pool is off."],
    ['fee-account', { tier: readyFacts().tier, feeAccount: { kind: 'missing' } }, 'Fee account not set up: opening is off', "The account that receives the fee to open a pool is not set up (there is no account at its address), so opening a pool would fail. Nothing can be opened until the team's vault sets it up."],
  ])('%s', async (state, createFacts, short, text) => {
    mount(readers({ findPools: vi.fn(async () => search([view()])) }), { createFacts });
    const c = await settled(state);
    expectTold(c, short, text);
    expect(within(c).queryByRole('button', { name: 'Open a pool' })).toBeNull();
    // Create facts never touch the gate: the pool's Add is still offered.
    await waitFor(() => expect(screen.getByTestId('lp-pool')).toHaveAttribute('data-add', 'offer'));
  });

  it('tier-unread and fee-account-unread read the create facts again, never the gate', async () => {
    const readCreateFacts = vi
      .fn()
      .mockResolvedValueOnce({ tier: { kind: 'unread', address: TIER1_ADDRESS, detail: 'HTTP 503' }, feeAccount: { kind: 'ready' } })
      .mockResolvedValueOnce({ tier: readyFacts().tier, feeAccount: { kind: 'unread', detail: 'HTTP 504' } })
      .mockResolvedValue(readyFacts());
    const { api } = mount(readers(), { api: fakeLpApi({ readCreateFacts }) });
    const c = await settled('tier-unread');
    expectTold(c, 'Fee tier not read: opening is off', 'We could not read the public fee tier just now (HTTP 503), so opening a pool is off until we can.');
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(c).toHaveAttribute('data-create', 'fee-account-unread'));
    expectTold(c, 'Fee account not read: opening is off', 'We could not read the account that receives the fee to open a pool (HTTP 504), so opening a pool is off until we can.');
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(c).toHaveAttribute('data-create', 'offer'));
    expect(readCreateFacts).toHaveBeenCalledTimes(3);
    expect(api.readLpGate).toHaveBeenCalledTimes(1);
  });

  it('checking: while the create facts are on their way', async () => {
    mount(readers(), { api: fakeLpApi({ readCreateFacts: vi.fn(() => new Promise<CreateFacts>(() => {})) }) });
    const c = await settled('checking');
    expect(c).toHaveTextContent('Checking whether new pools can be opened…');
  });

  it("paused-here ('withdraw-only') and gate", async () => {
    const { api } = mount(readers(), { mode: 'withdraw-only', api: fakeLpApi({ gate: lpOpenGate({ mode: 'withdraw-only' }), readCreateFacts: vi.fn(async () => readyFacts()) }) });
    const c = await settled('paused-here');
    expectTold(c, 'Opening is paused. Removing still works', 'Opening pools and adding liquidity from this site are paused right now. Removing liquidity still works.');
    // Paused: the create facts are not even read.
    expect(api.readCreateFacts).not.toHaveBeenCalled();
  });

  it('gate: the pool program cannot be reached', async () => {
    mount(readers(), { api: fakeLpApi({ gate: { kind: 'blocked', reason: 'unreadable', detail: 'x' } }) });
    expectTold(await settled('gate'), 'Pool program out of reach', 'Opening a pool needs this page to reach the pool program, and it cannot right now');
  });
});

describe('a pending opening', () => {
  it('holds Create on every token, never Add; the pending card names it', async () => {
    const a = view();
    savePendingTrade(LP_PENDING_SCOPE, { kind: 'lp-create', signature: SIG, lastValidBlockHeight: 50, pool: key().toBase58() });
    const api = fakeLpApi({ readCreateFacts: vi.fn(async () => readyFacts()), recheckOutcome: vi.fn(async () => ({ status: 'unknown' as const, signature: SIG, message: 'Not found yet.' })) });
    mount(readers({ findPools: vi.fn(async () => search([a])) }), { api });
    const c = await settled('held');
    expectTold(c, 'Your last pool is still landing', 'A pool you opened is not confirmed yet (see the top of this section). Opening another now could open two pools and pay the fee twice.');
    await waitFor(() => expect(screen.getByTestId('lp-pool')).toHaveAttribute('data-add', 'offer'));
    const pending = await screen.findByTestId('lp-pending');
    expect(pending).toHaveTextContent('opening a pool. Opening another pool stays off until this is checked.');
    await waitFor(() => expect(api.recheckOutcome).toHaveBeenCalledWith(conn.connection, SIG, expect.objectContaining({ kind: 'lp-create' })));
  });

  it("confirmed on its check: the tab remembers the note's pool, so the card points to it as opened here", async () => {
    const mine = view({ tier1: true });
    savePendingTrade(LP_PENDING_SCOPE, { kind: 'lp-create', signature: SIG, lastValidBlockHeight: 50, pool: mine.address });
    const findPools = vi.fn().mockResolvedValueOnce(search([])).mockResolvedValue(search([mine]));
    const api = fakeLpApi({ readCreateFacts: vi.fn(async () => readyFacts()), recheckOutcome: vi.fn(async () => ({ status: 'confirmed' as const, signature: SIG, slot: 7 })) });
    expect(isCreatedPool(mine.address)).toBe(false);
    mount(readers({ findPools }), { api });
    await waitFor(() => expect(isCreatedPool(mine.address)).toBe(true));
    await act(async () => {});
    expect(readPendingTrades(LP_PENDING_SCOPE)).toEqual([]);
    // The answer bumps the section's re-read: the pool is listed, and is this tab's.
    const c = await settled('offer');
    await waitFor(() => expect(c).toHaveAttribute('data-advice', 'opened-here'));
  });
});

// B review person-3: a Read again that comes back with the same answer is not silence.
describe('Refresh says it is reading, and what it found', () => {
  it('price-unread: busy while it reads, then "the same answer" when Jupiter fails again', async () => {
    const unread = { kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' };
    const r = readers({ outsidePrice: vi.fn(async () => unread) });
    mount(r);
    const c = await settled('price-unread');
    expect(c).toHaveAttribute('aria-busy', 'false');
    let release!: () => void;
    (r.outsidePrice as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((res) => (release = () => res(unread))));
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(c).toHaveAttribute('aria-busy', 'true'));
    const status = within(c).getByTestId('lp-create-reread');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('Refreshing…');
    const button = within(c).getByRole('button', { name: 'Refresh' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    // A second press while it reads asks nothing more.
    fireEvent.click(button);
    await act(async () => release());
    await waitFor(() => expect(status).toHaveTextContent('Refreshed just now: the same answer.'));
    expect(c).toHaveAttribute('aria-busy', 'false');
    expect(r.outsidePrice).toHaveBeenCalledTimes(2);
  });

  it('tier-unread: a fee-tier read that answers differently says the answer is new', async () => {
    const readCreateFacts = vi
      .fn()
      .mockResolvedValueOnce({ tier: { kind: 'unread', address: TIER1_ADDRESS, detail: 'HTTP 503' }, feeAccount: { kind: 'ready' } })
      .mockResolvedValue(readyFacts());
    mount(readers(), { api: fakeLpApi({ readCreateFacts }) });
    const c = await settled('tier-unread');
    fireEvent.click(within(c).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(c).toHaveAttribute('data-create', 'offer'));
    expect(within(c).getByTestId('lp-create-reread')).toHaveTextContent('Refreshed just now: the answer above is new.');
  });
});

// One failed answer to the gate's read at page load left this card on "it cannot right
// now" until Read again was pressed in the banner far above it. The gate is asked again.
describe('a gate that could not be read when the page loaded', () => {
  it('the card leaves "it cannot right now" for the button, with nothing pressed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeLpApi({ readCreateFacts: vi.fn(async () => readyFacts()) });
      vi.mocked(api.readLpGate).mockResolvedValueOnce({ kind: 'blocked', reason: 'unreadable', detail: 'getAccountInfo: HTTP 503' });
      mount(readers(), { api });
      expect(await screen.findByTestId('lp-gate-banner')).toHaveTextContent('We could not check the network just now');
      const c = await settled('gate');
      expect(c).toHaveTextContent('Opening a pool needs this page to reach the pool program, and it cannot right now');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(GATE_RETRY_MS);
      });
      await settled('offer');
      expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
      expect(screen.queryByTestId('lp-gate-banner')).toBeNull();
      expect(api.readLpGate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// A pool opened here opens one second after it lands, and the page reads it the moment the
// opening confirms. Read in that second it is "not open yet": it takes no deposits, so its
// pair reads as free and the card offered a second pool for the pool just opened (CI on the
// 2026-11-08 train). The finder reads once more when such a pool opens, with nothing pressed.
describe('a pool that opens moments after it was read', () => {
  it('is read again when it opens, and then takes its pair', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pool = view({ tier1: true, openTime: 1_002n });
      const findPools = vi
        .fn()
        .mockResolvedValueOnce(search([pool], { chainNow: 1_000n }))
        .mockResolvedValue(search([pool], { chainNow: 1_003n }));
      mount(readers({ findPools }));
      const c = await settled('offer');
      expect(c).toHaveTextContent("None of this token's pools passes the checks above.");
      expect(findPools).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      await waitFor(() => expect(c).toHaveAttribute('data-advice', 'exists'));
      expect(findPools).toHaveBeenCalledTimes(2);
      expect(within(c).getByTestId('lp-create-still')).toHaveTextContent('One pool per pair and fee tier: a second SOL pool is not opened here');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a pool opening ten minutes on is not waited for: the visitor reads again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const findPools = vi.fn(async () => search([view({ tier1: true, openTime: 1_600n })], { chainNow: 1_000n }));
      mount(readers({ findPools }));
      const c = await settled('offer');
      expect(c).toHaveTextContent("None of this token's pools passes the checks above.");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(601_000);
      });
      expect(findPools).toHaveBeenCalledTimes(1);
      expect(c).not.toHaveAttribute('data-advice', 'exists');
    } finally {
      vi.useRealTimers();
    }
  });
});

// One name and the whole cost (2026-10-16). The card was "Open a new pool" under a finder
// button called "Create a pool", and said only the fee ("0.15 SOL to open"): the account
// setup the new pool's accounts keep for good was said only inside the form.
describe('Open a pool: one name, and the whole cost above its button', () => {
  /** The opening's never-refunded account deposits at mainnet rent: the five accounts' sizes, (n + 128) × 6,960 each. */
  const DEPOSITS = 40_117_440n;
  /** The new share's name record at the same rent: 607 bytes, plus Metaplex's flat 0.01 SOL for making it. */
  const NAME = BigInt((607 + 128) * 6_960) + 10_000_000n;
  const tiers = (openingDeposits: bigint | null) => vi.fn(async () => ({ kind: 'ok' as const, openingDeposits, tiers: [] }));
  const named = (cost: bigint | null = NAME) => ({ nameRecordCost: vi.fn(async () => cost) });
  const READ = "Opening a pool costs 0.15 SOL to the venue plus about 0.0553 SOL you do not get back: account setup and the pool share's name record.";
  const UNREAD = "Opening a pool costs 0.15 SOL to the venue plus account setup and the pool share's name record, which you do not get back (amount not read).";
  const cost = (c: HTMLElement) => within(c).getByTestId('lp-create-cost');
  /** The whole sentence, in the number's own drop-down. */
  const costSaid = (c: HTMLElement) => said(cost(c).querySelector<HTMLElement>('.fig-full')!);

  it('the card is called Open a pool, as the finder button that leads to it is', async () => {
    mount(readers());
    const c = await settled('offer');
    expect(within(c).getByRole('heading', { level: 3 })).toHaveTextContent(/^Open a pool$/);
    expect(within(screen.getByTestId('lp-tasks')).getAllByRole('button').map((b) => b.textContent)).toContain('Open a pool');
    expect(screen.getByTestId('lp-section')).not.toHaveTextContent(/Create a pool|Open a new pool/);
  });

  it('read: the whole of it as one number above the button, and what is in it one press away', async () => {
    mount(readers({ feeTiers: tiers(DEPOSITS), ...named() }));
    const c = await settled('offer');
    await waitFor(() => expect(costSaid(c)).toBe(READ));
    // 0.15 and about 0.0553, rounded up: never the fee alone as if it were the cost.
    expect(figure(c, 'To open')).toBe('~0.2053 SOL');
    expect(before(cost(c), within(c).getByRole('button', { name: 'Open a pool' }))).toBe(true);
    // Said once: the line above no longer carries the fee as well.
    expect(c.textContent?.split('0.15 SOL').length).toBe(2);
    expect(c).not.toHaveTextContent('SOL to open');
    expect(c).toHaveTextContent('No pool for this token yet. You can open the first one on the public fee tier (read just now): 1% a trade.');
  });

  it.each<[string, Partial<LpReaders>]>([
    ['answered without the deposits', { feeTiers: tiers(null), ...named() }],
    ['not read at all', { feeTiers: vi.fn(async () => ({ kind: 'unread' as const, detail: 'HTTP 503' })), ...named() }],
    ['a read that threw', { feeTiers: vi.fn(async () => Promise.reject(new Error('HTTP 503'))), ...named() }],
    ['read, but not the name record', { feeTiers: tiers(DEPOSITS), ...named(null) }],
    ['read, but the name record read threw', { feeTiers: tiers(DEPOSITS), nameRecordCost: vi.fn(async () => Promise.reject(new Error('HTTP 503'))) }],
    ['read, with no reader for the name record', { feeTiers: tiers(DEPOSITS) }],
  ])('the setup %s: "amount not read", never 0', async (_l, over) => {
    mount(readers(over));
    const c = await settled('offer');
    await waitFor(() => expect(costSaid(c)).toBe(UNREAD));
    // In view: the fee that was read, and more. Never the fee as the whole cost.
    expect(figure(c, 'To open')).toBe('0.15+ SOL');
    expect(cost(c)).not.toHaveTextContent(/\b0 SOL|about 0\b/);
    expect(within(c).getByRole('button', { name: 'Open a pool' })).toBeEnabled();
  });

  it.each<[string, Partial<LpReaders>]>([
    ['the fee tier read', { feeTiers: vi.fn(() => new Promise<never>(() => {})), ...named() }],
    ['the name record', { feeTiers: tiers(DEPOSITS), nameRecordCost: vi.fn(() => new Promise<never>(() => {})) }],
  ])('while %s is still being read, it says so', async (_l, over) => {
    mount(readers(over));
    const c = await settled('offer');
    expect(figure(c, 'To open')).toBe('0.15+ SOL');
    expect(costSaid(c)).toBe("Opening a pool costs 0.15 SOL to the venue plus account setup and the pool share's name record, which you do not get back (reading the amount…).");
  });

  it('a tier with no fee to open says nothing goes to the venue, and still says the setup', async () => {
    mount(readers({ feeTiers: tiers(DEPOSITS), ...named() }), { createFacts: readyFacts({ createPoolFee: 0n }) });
    const c = await settled('offer');
    await waitFor(() => expect(costSaid(c)).toBe("Opening a pool costs nothing to the venue plus about 0.0553 SOL you do not get back: account setup and the pool share's name record."));
    expect(figure(c, 'To open')).toBe('~0.0553 SOL');
    expect(cost(c)).not.toHaveTextContent(/\b0 SOL/);
  });

  it('beside a pool to add to, the cost belongs to Open a pool alone: the tile that goes to that pool comes first', async () => {
    const theirs = view({ tier1: true });
    mount(readers({ findPools: vi.fn(async () => search([theirs])), feeTiers: tiers(DEPOSITS), ...named() }));
    const c = await settled('offer');
    const go = await goTile(c);
    const open = within(c).getByRole('button', { name: 'Open a pool' });
    expect(before(go, cost(c))).toBe(true);
    expect(before(cost(c), open)).toBe(true);
    // The number and its words name what costs ("To open"): going to a pool costs nothing.
    await waitFor(() => expect(costSaid(c)).toBe(READ));
    expect(figure(c, 'To open')).toBe('~0.2053 SOL');
    expect(go).not.toHaveTextContent('0.2053');
    expect(within(c).getByTestId('lp-create-still')).toHaveTextContent(
      'One pool per pair and fee tier: a second SOL pool is not opened here, so add to that one instead. You can still open one paired with USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ on the public fee tier, at 1% a trade.',
    );
    // No Add form of the Open card's own: the one Add is on the pool's card, and the tile goes there.
    expect(within(c).getAllByRole('button', { name: /Add/ })).toEqual([go]);
    fireEvent.click(go);
    expect(screen.getByTestId('lp-pool')).toContainElement(await screen.findByTestId('lp-add-panel'));
  });

  it('a stopped card says no cost: there is no button to pay it with', async () => {
    mount(readers({ outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' })) }));
    const c = await settled('price-unread');
    expect(within(c).queryByTestId('lp-create-cost')).toBeNull();
    expect(within(c).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Read again' })).toBeNull();
  });
});
