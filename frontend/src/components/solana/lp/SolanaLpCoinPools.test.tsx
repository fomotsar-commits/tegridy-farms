// Adding and removing liquidity on a pool paired with USDC or BAYLA (owner ruling
// 2026-10-03). SolanaLpWrites.test.tsx covers SOL pools; this file is the same forms on
// the other two coins.
//
// THE ONE BUG THESE EXIST TO STOP: an amount on the coin's side read or printed with SOL's
// 9 decimals. USDC and BAYLA have 6, so that is a thousand times wrong, in real money. So
// these tests type an amount and check the base units the builder is handed, and read the
// numbers off the form.
//
// The write layer is a fake (fakeLpWriteApi.fixture.ts); the pools, positions and wallet
// are fake readers. Nothing here touches a chain.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { LpInner, type LpWritesOverrides } from './SolanaLpSection';
import { solAbout } from './panelKit';
import type { LpReaders } from './readers';
import { expectTold } from '../../../test/tell';
import { shortCheckLine } from '../../../lib/solana/lp/shortWords';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { BAYLA_QUOTE, SOL_QUOTE, USDC_QUOTE, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import type { PoolSearchRead, PoolView } from '../../../lib/solana/lp/poolFinder';
import { decodeAmmConfig, decodePoolState } from '../../../lib/solana/cpswap/program';
import type { Position } from '../../../lib/solana/lp/positions';
import type { WalletFacts } from '../../../lib/solana/lp/walletFacts';
import { buildPool, key, keyStartingWith } from '../../../lib/solana/lp/testkit.fixture';
import { LP_COPY } from '../../../lib/launcher/solana/write/liquidity';
import type { LpWriteApi } from '../curve/ports';
import { fakeLpApi, lpDepositSummary, LP_PROGRAM, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { realToken } from './anyToken.fixture';
import { isPlanProblem, planDeposit, planWithdraw, poolFeesOf } from '../../../lib/solana/lp/liquidityMath';
import type { TransferFee } from '../../../lib/solana/lp/transferFee';
import { baseUnitsToInput } from '../curve/uiFormat';
import { SummaryRows } from '../curve/TxFlowView';
import { parseDecimalToBaseUnits } from '../../../lib/launcher/solana/curve/format';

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
// web3's address derivation cannot run under jsdom (a cross-realm Uint8Array check), so
// the one derivation a panel makes, the token account a withdrawal opens, is a fixed key.
// The coin's account is never derived by a panel: the wallet read gives its address.
vi.mock('../../../lib/launcher/solana/curve/ix', async (orig) => {
  const { PublicKey: Key } = await import('@solana/web3.js');
  return { ...(await orig<typeof import('../../../lib/launcher/solana/curve/ix')>()), associatedTokenAddress: () => new Key(new Uint8Array(32).fill(77)) };
});
const TOKEN_ATA = new PublicKey(new Uint8Array(32).fill(77)).toBase58();

const COINS = [
  ['USDC', USDC_QUOTE],
  ['BAYLA', BAYLA_QUOTE],
] as const;

/**
 * A pool stores its two mints in byte order, so the coin is the first of them for one
 * token and the second for another. Both are tried: a form that takes the wrong side for
 * the coin gets the units wrong for half of all tokens.
 */
const LOW = keyStartingWith(1);
const HIGH = keyStartingWith(255);
const ORDERS = [
  ['the coin is the pool’s second mint', LOW, false],
  ['the coin is the pool’s first mint', HIGH, true],
] as const;

const FLOOR = 890_880n;
/** A 165-byte account's deposit (USDC, and every classic token), and a 170-byte one's (BAYLA). */
const RENT_165 = 2_039_280n;
const RENT_170 = 2_074_080n;
const coinRent = (coin: QuoteCoin) => (coin.program === TOKEN_2022_PROGRAM ? RENT_170 : RENT_165);
const TOKEN_ACCOUNT = key().toBase58();
const COIN_ACCOUNT = key().toBase58();
const UNIT = 10n ** 6n;

/** 1,000 of the coin against 100,000 tokens: 0.01 of the coin per token. A SOL pool: 10 SOL against 1,000 tokens. */
function view(coin: QuoteCoin, mint: PublicKey, o: { token2022?: boolean; lpSupply?: bigint } = {}): PoolView {
  const q = coin.native ? 10n * 10n ** 9n : 1_000n * UNIT;
  const t = coin.native ? 1_000n * UNIT : 100_000n * UNIT;
  const b = buildPool({ plain: true, mint, quote: coin, configIndex: 1, quoteReserve: q, tokenReserve: t, openTime: 1n, lpSupply: o.lpSupply });
  const read = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
  const config = decodeAmmConfig(b.config.toBase58(), b.accounts[b.config.toBase58()]!.data);
  const quoteIsToken0 = read.token0Mint === coin.mint;
  // `token2022`: the token's side (never the coin's) sits under Token-2022.
  const pool = !o.token2022 ? read : quoteIsToken0 ? { ...read, token1Program: TOKEN_2022_PROGRAM } : { ...read, token0Program: TOKEN_2022_PROGRAM };
  return {
    address: b.address.toBase58(),
    origin: 'other',
    snapshot: { pool, vault0Amount: quoteIsToken0 ? q : t, vault1Amount: quoteIsToken0 ? t : q, reserve0: quoteIsToken0 ? q : t, reserve1: quoteIsToken0 ? t : q },
    config,
    tokenMint: mint.toBase58(),
    quote: coin,
    quoteIsToken0,
    quoteReserve: q,
    tokenReserve: t,
    vaultsFrozen: false,
    launchTierWithoutLaunch: false,
    history: { kind: 'not-read' },
  };
}

const okToken = (mint: string): TokenSafety => ({
  kind: 'read', mint, verdict: 'ok', blocks: [], warnings: [], name: 'Corn', symbol: 'CORN', metadataSource: 'metaplex',
  facts: { program: 'spl-token', mintAuthority: null, freezeAuthority: null, supply: 1n, decimals: 6, isInitialized: true, extensions: [], metadataPointer: null, tokenMetadata: null },
});

function search(v: PoolView): PoolSearchRead {
  return {
    kind: 'ok',
    search: {
      mint: v.tokenMint,
      known: { launchPool: key().toBase58(), standard: [{ index: 1, config: key().toBase58(), address: key().toBase58(), quote: SOL_QUOTE.mint }] },
      index: { kind: 'ok', pools: [v.address], truncated: false },
      pools: [{ kind: 'pool' as const, view: v }],
      otherPairs: 0,
      launchTierPools: [],
      knownState: {},
      chainNow: 1_000n,
    },
  };
}

type OkFacts = Extract<WalletFacts, { kind: 'ok' }>;
/** 5 SOL, 50,000 tokens and 250 of the coin in its own account. No wrapped SOL: these pools read none. */
const walletOf = (coin: QuoteCoin, over: Partial<OkFacts> = {}): WalletFacts => ({
  kind: 'ok',
  lamports: 5n * 10n ** 9n,
  token: { address: TOKEN_ACCOUNT, amount: 50_000n * UNIT },
  wsol: { exists: false, amount: 0n },
  coin: coin.native ? null : { address: COIN_ACCOUNT, exists: true, amount: 250n * UNIT },
  lpAccountExists: false,
  rents: { walletFloor: FLOOR, tokenAccount165: RENT_165, ...(coin.native ? {} : { coinAccount: coinRent(coin) }) },
  ...over,
});
const noCoinAccount = { address: COIN_ACCOUNT, exists: false, amount: 0n };

function position(v: PoolView, over: Partial<Position> = {}): Position {
  // A quarter of the pool: 250 of the coin and 25,000 tokens (2.5 SOL and 250 tokens in a SOL pool).
  const coinWorth = v.quoteReserve / 4n;
  const tokenWorth = v.tokenReserve / 4n;
  return {
    lpMint: v.snapshot.pool.lpMint,
    lpAccount: key().toBase58(),
    lpAmount: 250_000n,
    placement: 'found',
    placementDetail: null,
    pool: { kind: 'pool', view: v },
    value: { token0: v.quoteIsToken0 ? coinWorth : tokenWorth, token1: v.quoteIsToken0 ? tokenWorth : coinWorth, sharePct: 25 },
    tooSmall: false,
    ...over,
  };
}

/** Readers for one pool. The outside prices agree with the pool: 0.01 of its coin per token. */
function readers(v: PoolView, o: Partial<LpReaders> = {}): LpReaders {
  const coin = v.quote;
  return {
    programId: LP_PROGRAM,
    safety: vi.fn(async () => new Map([[v.tokenMint, okToken(v.tokenMint)]])),
    findPools: vi.fn(async () => search(v)),
    // In SOL, as Jupiter answers: the token's price, and the coin's own.
    outsidePrice: vi.fn(async (mint: string) => ({ kind: 'ok' as const, solPerToken: coin.native ? 0.01 : mint === coin.mint ? 0.005 : 0.00005, source: 'Jupiter' as const })),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => walletOf(coin)),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
    ...o,
  };
}

const withPosition = (v: PoolView, p: Position = position(v)) => ({
  positions: vi.fn(async () => ({ kind: 'ok' as const, chainNow: 5n, totalShares: 1, positions: [p] })),
});

function mount(r: LpReaders, o: { api?: LpWriteApi; path: string }) {
  const api = o.api ?? fakeLpApi();
  const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => api), gateRpc: unusedGateRpc };
  render(
    <MemoryRouter initialEntries={[o.path]}>
      <LpInner readers={r} writes={writes} />
    </MemoryRouter>,
  );
  return api;
}

const notSent = () => vi.fn(async () => ({ ok: false as const, outcome: { status: 'not-sent' as const, stage: 'build' as const, message: 'x' } }));

/** Open the Add form of the one pool on the page. */
async function openAdd(v: PoolView, o: { api?: LpWriteApi; readers?: Partial<LpReaders> } = {}) {
  const r = readers(v, o.readers);
  const api = mount(r, { api: o.api, path: `/pools?mint=${v.tokenMint}` });
  fireEvent.click(await within(await screen.findByTestId('lp-pool')).findByRole('button', { name: 'Add liquidity' }));
  const panel = await screen.findByTestId('lp-add-panel');
  const box = (label: string) => within(panel).getByLabelText(label) as HTMLInputElement;
  const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
  const review = () => within(panel).getByRole('button', { name: 'Review: add liquidity' });
  const row = (label: string) => within(panel).getByText(label).nextElementSibling;
  return { r, api, panel, box, type, review, row };
}

/** Open the Remove form of the one position on the page. */
async function openRemove(v: PoolView, o: { api?: LpWriteApi; readers?: Partial<LpReaders>; position?: Position; path?: string } = {}) {
  const p = o.position ?? position(v);
  const r = readers(v, { ...withPosition(v, p), ...o.readers });
  const api = mount(r, { api: o.api, path: o.path ?? '/pools' });
  fireEvent.click(await within(await screen.findByTestId('lp-position')).findByRole('button', { name: 'Remove liquidity' }));
  const panel = await screen.findByTestId('lp-remove-panel');
  const review = () => within(panel).getByRole('button', { name: 'Review: remove liquidity' });
  const row = (label: string) => within(panel).getByText(label).nextElementSibling;
  return { r, api, panel, p, review, row };
}

/** The Remove form's fee number, with what it counts one press away. */
const fee = (panel: HTMLElement) => within(panel).getByTestId('lp-remove-fee');

/** The wallet read has landed once the form says what the wallet holds. */
const walletRead = (panel: HTMLElement) => waitFor(() => expect(panel).not.toHaveTextContent('Reading your wallet…'));

/**
 * The line a form reads out to a screen reader (its `role="status"` paragraph, which is
 * not on screen). A panel has more than one status, so it is found by how it starts.
 */
const statusLine = (panel: HTMLElement, starts: string) =>
  within(panel)
    .getAllByRole('status')
    .map((s) => s.textContent ?? '')
    .find((t) => t.startsWith(starts)) ?? null;

/** One signature's fee and the reserve kept for it (liquidityMath.ts `feeReserveFor(1)`). */
const FEE_RESERVE = 1_005_000n;

beforeEach(() => {
  sessionStorage.clear();
  wallet.publicKey = OWNER;
  wallet.signTransaction = async (t) => t;
});

describe.each(COINS)('Add liquidity to a pool paired with %s', (symbol, coin) => {
  const COIN_BOX = `${symbol} to add`;
  // The pool's token says its own ticker on its box (CORN), never "Tokens".
  const TOKEN_BOX = 'CORN to add';

  it.each(ORDERS)('typing 100 in the coin box hands the builder 100,000,000 base units, never 100,000,000,000 (%s)', async (_n, mint, coinFirst) => {
    const v = view(coin, mint);
    expect(v.quoteIsToken0).toBe(coinFirst);
    const { r, api, panel, box, type, review, row } = await openAdd(v, { api: fakeLpApi({ prepareLpDeposit: notSent() }) });
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    type(COIN_BOX, '100');
    // 100 into 1,000 of the coin / 100,000 tokens / 1,000,000 shares at 1%: 99,009 shares,
    // which cost 99.009 of the coin and 9,900.9 tokens.
    expect(box(TOKEN_BOX)).toHaveValue('9900.9');
    expect(box(COIN_BOX)).toHaveAttribute('data-driving', 'true');
    expect(row('You put in about')).toHaveTextContent(`99.009 ${symbol} and 9,900.9 tokens`);
    expect(row('At most')).toHaveTextContent(`100 ${symbol} and 9,999.909 CORN`);
    expect(row('You get')).toHaveTextContent('0.000099009 pool shares, exactly');
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
    const args = vi.mocked(api.prepareLpDeposit).mock.calls[0]!;
    expect(args[2]).toBe(r);
    expect(args[3]).toEqual({
      owner: OWNER,
      txVersion: 'legacy',
      pool: new PublicKey(v.address),
      tokenMint: mint,
      quoteMint: new PublicKey(coin.mint),
      driving: 'quote',
      maxIn: 100_000_000n,
      slippageBps: 100n,
      // The token side's maximum the preview showed: ceil(9,900,900,000 × 1.01).
      shownOtherMax: 9_999_909_000n,
    });
  }, 20_000);

  it.each(ORDERS)('typing the token side works out the coin side in the coin’s own units (%s)', async (_n, mint) => {
    const v = view(coin, mint);
    const { api, panel, box, type, review, row } = await openAdd(v, { api: fakeLpApi({ prepareLpDeposit: notSent() }) });
    await within(panel).findByRole('button', { name: 'Max tokens' });
    type(TOKEN_BOX, '5000');
    // 5,000 tokens buy 49,504 shares, which cost 49.504 of the coin: 49,504,000 base units.
    expect(box(COIN_BOX)).toHaveValue('49.504');
    expect(box(TOKEN_BOX)).toHaveAttribute('data-driving', 'true');
    // The most that can leave the wallet, both sides, in view; and what the wallet has under each box.
    expect(row('At most')).toHaveTextContent(`49.99904 ${symbol} and 5,000 CORN`);
    expect(row('At most')).toBeVisible();
    expect(within(panel).getByText(`You have 250 ${symbol}.`)).toBeVisible();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(vi.mocked(api.prepareLpDeposit).mock.calls[0]![3]).toEqual({
      owner: OWNER,
      txVersion: 'legacy',
      pool: new PublicKey(v.address),
      tokenMint: mint,
      quoteMint: new PublicKey(coin.mint),
      driving: 'token',
      maxIn: 5_000_000_000n,
      slippageBps: 100n,
      // The coin side's maximum, in the coin's base units: ceil(49,504,000 × 1.01).
      shownOtherMax: 49_999_040n,
    });
  }, 20_000);

  it('the wallet is read for this pool’s coin, and the form says the coin by name', async () => {
    const v = view(coin, LOW);
    const { r, panel } = await openAdd(v);
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    expect(r.wallet).toHaveBeenCalledWith(OWNER, v.tokenMint, TOKEN_PROGRAM, v.snapshot.pool.lpMint, { quote: coin });
    expect(within(panel).getByText(`You have 250 ${symbol}.`)).toBeInTheDocument();
    expect(within(panel).getByText('You have 50,000 tokens.')).toBeInTheDocument();
    // SOL's rules and SOL's words are not this pool's.
    expect(within(panel).queryByLabelText('SOL to add')).toBeNull();
    expect(panel).not.toHaveTextContent('can go in after fees and account deposits');
    expect(panel).not.toHaveTextContent('wrapped into a token account');
    expect(panel).toHaveTextContent(
      `Your ${symbol} is spent straight from your own ${symbol} account. Nothing is wrapped, and what the pool does not use never leaves that account. The network fee and any account deposit are paid in SOL.`,
    );
    expect(within(panel).queryByTestId('lp-add-cannot')).toBeNull();
  });

  it('typing in the coin box says the most the token side can take, in view, beside what the wallet has', async () => {
    const { panel, type, row } = await openAdd(view(coin, LOW));
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    type(COIN_BOX, '100');
    expect(row('At most')).toHaveTextContent(`100 ${symbol} and 9,999.909 CORN`);
    expect(row('At most')).toBeVisible();
    expect(within(panel).getByText('You have 50,000 tokens.')).toBeVisible();
  });

  // The one place the coin amount is said that is not on screen. Printed with SOL's 9
  // decimals a screen-reader user would hear "0.099009 SOL" on this pool.
  it('the line read out to a screen reader says the coin amount in the coin’s own decimals', async () => {
    const { panel, type } = await openAdd(view(coin, LOW));
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    type(COIN_BOX, '100');
    // Read out once typing settles, never on every digit.
    await waitFor(() => expect(statusLine(panel, 'You would add')).toBe(`You would add about 99.009 ${symbol} and 9,900.9 tokens and get 0.000099009 pool shares.`), {
      timeout: 4_000,
    });
  }, 20_000);

  it('Max puts in the whole coin balance when the tokens cover it', async () => {
    const { panel, box, review, row } = await openAdd(view(coin, LOW));
    fireEvent.click(await within(panel).findByRole('button', { name: `Max ${symbol}` }));
    // All 250, not 250 less a SOL fee: the fee is not paid out of the coin.
    expect(box(COIN_BOX)).toHaveValue('250');
    expect(box(COIN_BOX)).toHaveAttribute('data-driving', 'true');
    expect(box(TOKEN_BOX)).toHaveValue('24752.4');
    expect(row('At most')).toHaveTextContent(`250 ${symbol} and`);
    expect(review()).toBeEnabled();
  });

  it('Max when the tokens do not cover it: says so, and the most both balances allow is set in the coin’s decimals', async () => {
    const few = walletOf(coin, { token: { address: TOKEN_ACCOUNT, amount: 1_000n * UNIT } });
    const { panel, box, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => few) } });
    fireEvent.click(await within(panel).findByRole('button', { name: `Max ${symbol}` }));
    await waitFor(
      () => expect(panel).toHaveTextContent(`This needs up to 24,752.4 tokens and your wallet has 1,000 tokens. Lower the ${symbol} amount, or use the most both balances allow.`),
      { timeout: 4_000 },
    );
    expect(review()).toBeDisabled();
    fireEvent.click(within(panel).getByRole('button', { name: 'Use the most both balances allow' }));
    // 1,000 tokens at 100 tokens per coin: 10 of the coin drives, and the plan fits.
    expect(box(COIN_BOX)).toHaveValue('10');
    expect(review()).toBeEnabled();
  }, 20_000);

  it('more of the coin than the wallet holds: said in the coin’s own amounts, and "Use" sets the coin box', async () => {
    const { panel, box, type, review } = await openAdd(view(coin, LOW));
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    type(COIN_BOX, '300');
    await waitFor(() => expect(panel).toHaveTextContent(`This needs up to 300 ${symbol} and your wallet has 250 ${symbol}.`), { timeout: 4_000 });
    expect(panel).not.toHaveTextContent('too little SOL to stay open');
    expect(review()).toBeDisabled();
    fireEvent.click(within(panel).getByRole('button', { name: `Use 250 ${symbol}` }));
    expect(box(COIN_BOX)).toHaveValue('250');
    expect(box(COIN_BOX)).toHaveAttribute('data-driving', 'true');
    expect(review()).toBeEnabled();
  }, 20_000);

  it('tokens that need more of the coin than the wallet holds: the same words, and "Use" makes the coin drive', async () => {
    const { panel, box, type, review } = await openAdd(view(coin, LOW));
    await within(panel).findByRole('button', { name: 'Max tokens' });
    type(TOKEN_BOX, '40000');
    // 40,000 tokens buy 396,039 shares, which cost 396.039 of the coin.
    await waitFor(() => expect(panel).toHaveTextContent(`This needs up to 396.039 ${symbol} and your wallet has 250 ${symbol}.`), { timeout: 4_000 });
    expect(review()).toBeDisabled();
    fireEvent.click(within(panel).getByRole('button', { name: `Use 250 ${symbol}` }));
    expect(box(COIN_BOX)).toHaveValue('250');
    expect(box(COIN_BOX)).toHaveAttribute('data-driving', 'true');
    expect(review()).toBeEnabled();
  }, 20_000);

  it('an amount with more decimals than the coin has is refused in the coin’s words', async () => {
    const { panel, type, review } = await openAdd(view(coin, LOW));
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    // Seven decimals: fine for SOL (9), one too many for a coin with 6.
    type(COIN_BOX, '1.1234567');
    expect(within(panel).getByText(`That is not a ${symbol} amount (at most 6 decimals).`)).toBeInTheDocument();
    expect(review()).toBeDisabled();
    type(COIN_BOX, '1.123456');
    expect(within(panel).queryByText(/That is not a/)).toBeNull();
    expect(review()).toBeEnabled();
  });

  it('the coin balance comes from the coin’s own account, never from wrapped SOL', async () => {
    // A wallet that also holds 7 wrapped SOL. A coin pool's read does not look at that
    // account at all; a form that did would offer 7,000 of the coin.
    const both = walletOf(coin, { wsol: { exists: true, amount: 7n * 10n ** 9n } });
    const { panel, box } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => both) } });
    fireEvent.click(await within(panel).findByRole('button', { name: `Max ${symbol}` }));
    expect(box(COIN_BOX)).toHaveValue('250');
    expect(within(panel).getByText(`You have 250 ${symbol}.`)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent('wrapped SOL');
  });

  it('a wallet with no account for the coin is told so, and Review is off', async () => {
    const none = walletOf(coin, { coin: noCoinAccount });
    const { panel, type, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => none) } });
    const cannot = await within(panel).findByTestId('lp-add-cannot');
    expectTold(cannot, `Holds no ${symbol}`, `This wallet holds no ${symbol}, so it cannot add to this pool yet. A pool needs both ${symbol} and the token.`);
    // The coin is had on the swap, opened on the coin by its address.
    expect(within(cannot).getByRole('link', { name: 'this site’s Solana swap' })).toHaveAttribute('href', `/solana?out=${coin.mint}`);
    expect(within(panel).getByText(`You have no ${symbol}: this wallet has no account for it.`)).toBeInTheDocument();
    expect(review()).toBeDisabled();
    expect(within(panel).getByTestId('lp-review-why')).toHaveTextContent('This wallet is short: see above.');
    // Typing the token side cannot get round it, and no "Use 0" is offered.
    type(TOKEN_BOX, '5000');
    await waitFor(() => expect(panel).toHaveTextContent(`This needs up to 49.504 ${symbol} and your wallet has 0 ${symbol}.`), { timeout: 4_000 });
    expect(within(panel).queryByRole('button', { name: /^Use / })).toBeNull();
    expect(review()).toBeDisabled();
  }, 20_000);

  it('a wallet with an empty account for the coin is told it holds none', async () => {
    const empty = walletOf(coin, { coin: { address: COIN_ACCOUNT, exists: true, amount: 0n } });
    const { panel, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => empty) } });
    expect(await within(panel).findByTestId('lp-add-cannot')).toHaveTextContent(`This wallet holds no ${symbol}, so it cannot add to this pool yet.`);
    expect(within(panel).getByText(`You have 0 ${symbol}.`)).toBeInTheDocument();
    expect(review()).toBeDisabled();
  });

  it('a wallet with the coin but too little SOL for the fee and the share account is told so, and Review is off', async () => {
    const poor = walletOf(coin, { lamports: 3_000_000n });
    const { panel, type, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => poor) } });
    const cannot = await within(panel).findByTestId('lp-add-cannot');
    // (5,000 + 1,000,000) for one signature and the reserve, 2,039,280 for the pool-share
    // account, and 890,880 kept in the wallet: 3,935,160 lamports. No wrapped-SOL account
    // is opened, so none is paid for. What is needed is rounded UP to four decimals.
    expect(cannot).toHaveTextContent(
      'This wallet cannot add to this pool yet. That needs about 0.004 SOL for fees and account deposits, and this wallet has 0.003 SOL. No SOL goes into the pool, but those costs are paid in SOL.',
    );
    expect(cannot).not.toHaveTextContent(`holds no ${symbol}`);
    expect(within(cannot).getByTestId('lp-funding-next')).toHaveTextContent('Send SOL to this wallet, then come back to this tab.');
    // The amounts fit the coin and the token, and it still cannot be paid for.
    type(`${symbol} to add`, '100');
    expect(within(panel).getByTestId('lp-add-preview')).toBeInTheDocument();
    expect(review()).toBeDisabled();
    expect(within(panel).getByTestId('lp-review-why')).toHaveTextContent('This wallet is short: see above.');
  });

  // "needs about 0.0039 SOL ... has 0.00392 SOL" read as enough when it was not (review,
  // 2026-10-04). The figure needed never reads as less than it is.
  it('a wallet just short of the SOL is never told a need smaller than what it has', async () => {
    const nearly = walletOf(coin, { lamports: 3_920_000n });
    const { panel, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => nearly) } });
    const cannot = await within(panel).findByTestId('lp-add-cannot');
    expect(cannot).toHaveTextContent('That needs about 0.004 SOL for fees and account deposits, and this wallet has 0.00392 SOL.');
    expect(cannot).not.toHaveTextContent('0.0039 SOL');
    expect(review()).toBeDisabled();
  });

  it('the SOL it needs is the fee and the share account’s deposit only when that account is missing', async () => {
    // The same 0.003 SOL covers it once the pool-share account exists: 1,005,000 + 890,880.
    const has = walletOf(coin, { lamports: 3_000_000n, lpAccountExists: true });
    const { panel, type, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => has) } });
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    expect(within(panel).queryByTestId('lp-add-cannot')).toBeNull();
    type(`${symbol} to add`, '100');
    expect(review()).toBeEnabled();
  });

  it.each([
    [3_935_160n, true],
    [3_935_159n, false],
  ] as const)('exactly the SOL it needs is enough, one lamport less is not (%s lamports)', async (lamports, enough) => {
    const w = walletOf(coin, { lamports });
    const { panel, type, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => w) } });
    await within(panel).findByRole('button', { name: `Max ${symbol}` });
    type(`${symbol} to add`, '100');
    expect(within(panel).queryByTestId('lp-add-cannot') === null).toBe(enough);
    expect((review() as HTMLButtonElement).disabled).toBe(!enough);
  });

  it('an unread wallet shows no Max and no 0', async () => {
    const { panel, type, review } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'HTTP 502' })) } });
    await waitFor(() => expect(within(panel).getAllByText('You have: could not read (HTTP 502)')).toHaveLength(2));
    expect(within(panel).queryByRole('button', { name: `Max ${symbol}` })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Max tokens' })).toBeNull();
    expect(panel).not.toHaveTextContent(`0 ${symbol}`);
    expect(panel).not.toHaveTextContent(`no ${symbol}`);
    expect(within(panel).queryByTestId('lp-add-cannot')).toBeNull();
    // Nothing is judged from a read that did not happen: the review's own reads decide.
    type(`${symbol} to add`, '100');
    expect(review()).toBeEnabled();
  });

  it('a wallet read that has no answer for the coin shows no Max for it, and never a 0', async () => {
    // The read came back without the coin's account. That is unread, not "none".
    const blank = walletOf(coin, { coin: null });
    const { panel } = await openAdd(view(coin, LOW), { readers: { wallet: vi.fn(async () => blank) } });
    await within(panel).findByRole('button', { name: 'Max tokens' });
    expect(within(panel).queryByRole('button', { name: `Max ${symbol}` })).toBeNull();
    expect(within(panel).getByText(`You have: could not read (this wallet’s ${symbol} was not read)`)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent(`0 ${symbol}`);
    expect(within(panel).queryByTestId('lp-add-cannot')).toBeNull();
  });
});

describe('what the pool’s coin adds to the risks, on the Add form', () => {
  it('USDC: its line is on the form, before Review', async () => {
    const { panel, review } = await openAdd(view(USDC_QUOTE, LOW));
    const risk = within(panel).getByTestId('lp-add-coin-risk');
    expect(USDC_QUOTE.risk).toMatch(/Circle/);
    expectTold(risk, /USDC.*freeze|freeze.*USDC/, USDC_QUOTE.risk!);
    expect(risk.compareDocumentPosition(review()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Whole-change review 2026-10-04 (W5). The pool's own warnings are what Review is
  // described by, so a screen reader says them when focus reaches the button. The coin's
  // risk sat outside that, so on a clean USDC pool Review was described by nothing.
  it('USDC: Review is described by that line, so it is read out when focus reaches the button', async () => {
    const { panel, review } = await openAdd(view(USDC_QUOTE, LOW));
    await walletRead(panel);
    expect(within(panel).queryByTestId('lp-add-warnings')).toBeNull();
    // Its short line in view, then the whole of it.
    expect(review()).toHaveAccessibleDescription(`${shortCheckLine(USDC_QUOTE.risk!)!} ${USDC_QUOTE.risk!}`);
    expect(shortCheckLine(USDC_QUOTE.risk!)).toMatch(/freeze/);
  });

  it.each([
    ['BAYLA', BAYLA_QUOTE],
    ['SOL', SOL_QUOTE],
  ] as const)('%s: no line, because the coin adds none', async (_n, coin) => {
    expect(coin.risk).toBeNull();
    const { panel, review } = await openAdd(view(coin, LOW));
    await walletRead(panel);
    expect(within(panel).queryByTestId('lp-add-coin-risk')).toBeNull();
    expect(panel).not.toHaveTextContent('Circle');
    // A clean pool with a coin that adds no risk: Review is described by nothing, as before.
    expect(review()).not.toHaveAttribute('aria-describedby');
  });
});

describe('a SOL pool’s Add form says what it always said', () => {
  it('SOL’s box, SOL’s rent band, and the note about wrapped SOL', async () => {
    const v = view(SOL_QUOTE, HIGH);
    const { r, panel, type, row } = await openAdd(v);
    await within(panel).findByRole('button', { name: 'Max SOL' });
    // Asked exactly as before the coins: no options at all.
    expect(r.wallet).toHaveBeenCalledWith(OWNER, v.tokenMint, TOKEN_PROGRAM, v.snapshot.pool.lpMint);
    // 5 SOL less (5,000 + 1,000,000), the share account's 2,039,280 and the wrapped-SOL account's 2,039,280.
    expect(within(panel).getByText('You can add up to 4.9949 SOL.')).toBeVisible();
    // Why it is less than the wallet holds, one press away.
    expect(panel).toHaveTextContent('This wallet has 5 SOL. Up to 4.9949 SOL can go in after fees and account deposits.');
    expect(panel).toHaveTextContent(
      'Your SOL is wrapped into a token account for the deposit, and the account is closed at the end, so anything not used comes back as plain SOL.',
    );
    expect(panel).not.toHaveTextContent('Nothing is wrapped');
    type('SOL to add', '1');
    expect(row('At most')).toHaveTextContent('1 SOL and 99.99909 CORN');
    type('SOL to add', '1.1234567891');
    expect(within(panel).getByText('That is not a SOL amount (at most 9 decimals).')).toBeInTheDocument();
  });
});

describe.each(COINS)('Remove liquidity from a pool paired with %s', (symbol, coin) => {
  const ARRIVES = `The ${symbol} arrives in`;

  it.each(ORDERS)('the preview says what comes back in the coin’s own decimals, and Review names the pool’s coin (%s)', async (_n, mint, coinFirst) => {
    const v = view(coin, mint);
    expect(v.quoteIsToken0).toBe(coinFirst);
    const { r, api, panel, p, review, row } = await openRemove(v, { api: fakeLpApi({ prepareLpWithdraw: notSent() }) });
    expect(r.wallet).toHaveBeenCalledWith(OWNER, v.tokenMint, TOKEN_PROGRAM, null, { quote: coin });
    expect(row('You hold')).toHaveTextContent(`25.0000% of the pool, worth about 250 ${symbol} and 25,000 tokens`);
    expect(row('Pool shares you hold')).toHaveTextContent('0.00025');
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    // Half of a quarter of 1,000 of the coin and 100,000 tokens; "at least" is 1% under.
    expect(row('You get about')).toHaveTextContent(`125 ${symbol} and 12,500 tokens`);
    expect(row('You get at least')).toHaveTextContent(`123.75 ${symbol} and 12,375 tokens`);
    expect(panel).not.toHaveTextContent('The SOL arrives');
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.prepareLpWithdraw).mock.calls[0]![2]).toEqual({
      owner: OWNER,
      txVersion: 'legacy',
      pool: new PublicKey(v.address),
      tokenMint: mint,
      quoteMint: new PublicKey(coin.mint),
      lpAccount: new PublicKey(p.lpAccount),
      pctBps: 5_000n,
      slippageBps: 100n,
    });
  }, 20_000);

  it('the coin arrives in the wallet’s own account for it, and nothing is opened when it has one', async () => {
    const { panel, row } = await openRemove(view(coin, LOW));
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row(ARRIVES)).toHaveTextContent(COIN_ACCOUNT));
    expect(row('The tokens arrive in')).toHaveTextContent(TOKEN_ACCOUNT);
    expect(panel).not.toHaveTextContent('Opened for you');
    expect(fee(panel)).toHaveTextContent('Network fee0.000005 SOL');
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
  });

  it('a wallet with no account for the coin: one is opened for it, what that costs is said, and Review stays on', async () => {
    const none = walletOf(coin, { coin: noCoinAccount });
    const { api, panel, review, row } = await openRemove(view(coin, LOW), { api: fakeLpApi({ prepareLpWithdraw: notSent() }), readers: { wallet: vi.fn(async () => none) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row(ARRIVES)).toHaveTextContent(COIN_ACCOUNT));
    // USDC's account is 165 bytes; BAYLA's is 170 and costs more. Never the classic figure for both.
    const deposit = coin === BAYLA_QUOTE ? '0.00207408 SOL' : '0.00203928 SOL';
    // The line right under the coin's row, before the tokens' row.
    expect(row(ARRIVES)!.parentElement!.nextElementSibling).toHaveTextContent(`Opened for you; its deposit of ${deposit} stays in that account.`);
    expect(within(panel).getAllByText(/^Opened for you/)).toHaveLength(1);
    expect(fee(panel)).toHaveTextContent(`Fee and deposit${coin === BAYLA_QUOTE ? '0.00207908 SOL' : '0.00204428 SOL'}`);
    // 5 SOL covers it: no warning.
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('neither account: both are opened, and the deposits are added up', async () => {
    const none = walletOf(coin, { coin: noCoinAccount, token: null });
    const { panel, review, row } = await openRemove(view(coin, LOW), { readers: { wallet: vi.fn(async () => none) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row('The tokens arrive in')).toHaveTextContent(TOKEN_ATA));
    expect(within(panel).getAllByText(/^Opened for you; its deposit of/)).toHaveLength(2);
    // 5,000 for the fee, 2,039,280 for the token account and the coin account's own.
    expect(fee(panel)).toHaveTextContent(`Fee and deposit${coin === BAYLA_QUOTE ? '0.00411836 SOL' : '0.00408356 SOL'}`);
    expect(review()).toBeEnabled();
  });

  it('a deposit that was not read is never a number: a Token-2022 token’s account is sized at the review', async () => {
    const none = walletOf(coin, { coin: noCoinAccount, token: null });
    const { panel, review, row } = await openRemove(view(coin, LOW, { token2022: true }), { readers: { wallet: vi.fn(async () => none) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row(ARRIVES)).toHaveTextContent(COIN_ACCOUNT));
    // The coin's deposit is known and said. The token's is not, so no total is given.
    expect(fee(panel)).toHaveTextContent(`Fee and depositfrom ${solAbout(5_000n)}`);
    expect(fee(panel)).toHaveTextContent(`About ${solAbout(5_000n)}, plus a deposit for the token account and the ${symbol} account it opens (the review shows them).`);
    expect(within(panel).getByText('Opened for you; its deposit stays in that account (the review shows the amount).')).toBeInTheDocument();
    expect(within(panel).getAllByText(/^Opened for you; its deposit of/)).toHaveLength(1);
    expect(review()).toBeEnabled();
  });

  it('too little SOL to open the coin’s account is a warning, and Review stays on', async () => {
    const poor = walletOf(coin, { coin: noCoinAccount, lamports: 1_000_000n });
    const { api, panel, review } = await openRemove(view(coin, LOW), { api: fakeLpApi({ prepareLpWithdraw: notSent() }), readers: { wallet: vi.fn(async () => poor) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    const warn = await within(panel).findByTestId('lp-remove-may-lack-sol');
    const deposit = coin === BAYLA_QUOTE ? '0.00207408 SOL' : '0.00203928 SOL';
    expect(warn).toHaveTextContent(
      `This wallet may be short of SOL for this. It has 0.001 SOL. This withdrawal opens the ${symbol} account, whose deposit is ${deposit}, and pays the network fee. You can still press Review: it test-runs the withdrawal and says for sure.`,
    );
    // The builder and its test run decide, not this form.
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
  }, 20_000);

  // What the warning measures: the deposit, the fee and its reserve, and what a wallet must
  // keep to stay open. Exactly that much is enough; one lamport less may not be.
  it.each([
    ['exactly what it needs: no warning', 0n, false],
    ['one lamport less: the warning', -1n, true],
  ] as const)('the warning counts the deposit, the fee reserve and the wallet’s floor (%s)', async (_n, under, warned) => {
    const w = walletOf(coin, { coin: noCoinAccount, lamports: coinRent(coin) + FEE_RESERVE + FLOOR + under });
    const { panel, review, row } = await openRemove(view(coin, LOW), { readers: { wallet: vi.fn(async () => w) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row(ARRIVES)).toHaveTextContent(COIN_ACCOUNT));
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol') !== null).toBe(warned);
    expect(review()).toBeEnabled();
  });

  it('a poor wallet that opens both accounts is told what the two deposits come to', async () => {
    const poor = walletOf(coin, { coin: noCoinAccount, token: null, lamports: 1_000_000n });
    const { panel, review } = await openRemove(view(coin, LOW), { readers: { wallet: vi.fn(async () => poor) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    const warn = await within(panel).findByTestId('lp-remove-may-lack-sol');
    // The token's classic account (2,039,280) and the coin's own.
    const total = coin === BAYLA_QUOTE ? '0.00411336 SOL' : '0.00407856 SOL';
    expect(warn).toHaveTextContent(
      `This wallet may be short of SOL for this. It has 0.001 SOL. This withdrawal opens the token account and the ${symbol} account, whose deposits come to ${total}, and pays the network fee. You can still press Review: it test-runs the withdrawal and says for sure. If it is refused, send a little SOL to this wallet and try again.`,
    );
    // Both were read, so the figure is exact and says so by not hedging.
    expect(warn).not.toHaveTextContent('at least');
    expect(review()).toBeEnabled();
  });

  // A Token-2022 token's account is sized at the review, so its deposit is not read here.
  // It was counted as 0: the total was half the truth, and some wallets were told nothing.
  // It is counted at the least any token account costs (2,039,280), and the words say so.
  it('a deposit that was not read counts as the least it can be: "at least", and the review has the exact figure', async () => {
    // 4,500,000 lamports covers the coin's deposit alone and would have shown nothing.
    const poor = walletOf(coin, { coin: noCoinAccount, token: null, lamports: 4_500_000n });
    const { api, panel, review } = await openRemove(view(coin, LOW, { token2022: true }), {
      api: fakeLpApi({ prepareLpWithdraw: notSent() }),
      readers: { wallet: vi.fn(async () => poor) },
    });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    const warn = await within(panel).findByTestId('lp-remove-may-lack-sol');
    const atLeast = coin === BAYLA_QUOTE ? '0.00411336 SOL' : '0.00407856 SOL';
    expect(warn).toHaveTextContent(
      `This wallet may be short of SOL for this. It has 0.0045 SOL. This withdrawal opens the token account and the ${symbol} account, whose deposits come to at least ${atLeast} (the review shows the exact figure), and pays the network fee.`,
    );
    // The cost row beside it still gives no total: the two lines agree.
    expect(fee(panel)).toHaveTextContent('plus a deposit for the token account and the');
    // Said, never a stop: the review's own reads and its test run decide.
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
  }, 20_000);

  it.each([
    ['exactly the least it can need: no warning', 0n, false],
    ['one lamport less: the warning', -1n, true],
  ] as const)('only the unread token account is opened: the check uses that same least figure (%s)', async (_n, under, warned) => {
    const w = walletOf(coin, { token: null, lamports: RENT_165 + FEE_RESERVE + FLOOR + under });
    const { panel, review, row } = await openRemove(view(coin, LOW, { token2022: true }), { readers: { wallet: vi.fn(async () => w) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row('The tokens arrive in')).toHaveTextContent(TOKEN_ATA));
    const warn = within(panel).queryByTestId('lp-remove-may-lack-sol');
    expect(warn !== null).toBe(warned);
    if (warn) {
      expect(warn).toHaveTextContent('This withdrawal opens the token account, whose deposit is at least 0.00203928 SOL (the review shows the exact figure), and pays the network fee.');
    }
    expect(review()).toBeEnabled();
  });

  it('the line read out to a screen reader says what comes back in the coin’s own decimals', async () => {
    const { panel } = await openRemove(view(coin, LOW));
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    // 123,750,000 base units: 123.75 of the coin, never 0.12375 SOL.
    await waitFor(
      () => expect(statusLine(panel, 'You would give back')).toBe(`You would give back 0.000125 pool shares and get at least 123.75 ${symbol} and 12,375 tokens.`),
      { timeout: 4_000 },
    );
  }, 20_000);

  it('a wallet with both accounts and almost no SOL is told nothing: nothing is opened', async () => {
    const poor = walletOf(coin, { lamports: 10_000n });
    const { panel, review, row } = await openRemove(view(coin, LOW), { readers: { wallet: vi.fn(async () => poor) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row(ARRIVES)).toHaveTextContent(COIN_ACCOUNT));
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
    expect(review()).toBeEnabled();
  });

  it('an unread wallet: nothing is claimed about the coin’s account, and Review stays on', async () => {
    const { api, panel, review, row } = await openRemove(view(coin, LOW), {
      api: fakeLpApi({ prepareLpWithdraw: notSent() }),
      readers: { wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'HTTP 502' })) },
    });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    expect(row(ARRIVES)).toHaveTextContent(`this wallet’s own ${symbol} account, opened for you if it has none (not read yet; the review will say)`);
    await waitFor(() =>
      expect(fee(panel)).toHaveTextContent(`About ${solAbout(5_000n)}, plus a deposit if your token account or your ${symbol} account is missing`),
    );
    expect(panel).not.toHaveTextContent('Opened for you');
    expect(panel).not.toHaveTextContent(COIN_ACCOUNT);
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
    // What comes back is from the pool, not the wallet, so it is still said.
    expect(row('You get about')).toHaveTextContent(`125 ${symbol} and 12,500 tokens`);
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('a wallet read with no answer for the coin: the same, and Review stays on', async () => {
    const blank = walletOf(coin, { coin: null });
    const { panel, review, row } = await openRemove(view(coin, LOW), { readers: { wallet: vi.fn(async () => blank) } });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    await waitFor(() => expect(row('The tokens arrive in')).toHaveTextContent(TOKEN_ACCOUNT));
    expect(row(ARRIVES)).toHaveTextContent('not read yet; the review will say');
    expect(panel).not.toHaveTextContent('Opened for you');
    expect(review()).toBeEnabled();
  });

  // Answer twenty-seven: an outside price not read is one row, never a gate.
  it('an outside price that cannot be read leaves Add on, and Remove on', async () => {
    // Jupiter gives no price for the coin: one row, and the pool's deposits stay open.
    const v = view(coin, LOW);
    const { review, panel } = await openRemove(v, {
      path: `/pools?mint=${v.tokenMint}`,
      readers: { outsidePrice: vi.fn(async () => ({ kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' })) },
    });
    const card = await screen.findByTestId('lp-pool');
    await waitFor(() => expect(card).toHaveAttribute('data-add', 'offer'));
    expect(card).toHaveAttribute('data-deposits', 'allowed');
    fireEvent.click(within(panel).getByRole('button', { name: 'All' }));
    expect(review()).toBeEnabled();
  });

  // Owner ruling 2026-10-07: the line says what this site does not do. It never says the
  // token is "blocked". The builder's own notice says the same words (LP_COPY.tokenBlockedInform).
  it('a token this site takes no new deposits of can still be taken out, and the line never calls it blocked', async () => {
    const v = view(coin, LOW);
    // A reason that still blocks: the pool program itself does not accept the token.
    const HOOK = 'It uses a transfer hook, a program that runs on every transfer and can refuse or redirect it. The pool program does not accept tokens with it.';
    const blocked: TokenSafety = { ...okToken(v.tokenMint), verdict: 'blocked', blocks: [{ code: 'extension', text: HOOK }] } as TokenSafety;
    const { panel, review } = await openRemove(v, { readers: { safety: vi.fn(async () => new Map([[v.tokenMint, blocked]])) } });
    fireEvent.click(within(panel).getByRole('button', { name: 'All' }));
    expect(panel).toHaveTextContent(`This site does not take new deposits of this token (${HOOK}). You can still take your liquidity out.`);
    expect(panel).toHaveTextContent(LP_COPY.tokenBlockedInform(HOOK));
    expect(panel).not.toHaveTextContent(/blocked on this site|token is blocked/i);
    expect(review()).toBeEnabled();
  });

  // "Any token" (owner ruling 2026-10-04) made four refusals into warnings for ADDING and
  // OPENING. Taking liquidity out is not touched by any of it: no warning, no wait, nothing off.
  it('a freezable copy in a pool 10% off the market: Remove says nothing of it and Review is on at once', async () => {
    const v = view(coin, LOW);
    const risky: TokenSafety = {
      ...okToken(v.tokenMint),
      verdict: 'warn',
      warnings: [
        { code: 'freeze-authority', text: 'Its creator can freeze any account that holds it.' },
        { code: 'copies-known-name', text: 'It calls itself USDC, but it is NOT the real USDC.' },
      ],
    } as TokenSafety;
    const { api, panel, review } = await openRemove(v, {
      api: fakeLpApi({ prepareLpWithdraw: notSent() }),
      path: `/pools?mint=${v.tokenMint}`,
      readers: {
        safety: vi.fn(async () => new Map([[v.tokenMint, risky]])),
        // The token's market price puts the pool 10% above it.
        outsidePrice: vi.fn(async (mint: string) => ({ kind: 'ok' as const, solPerToken: mint === coin.mint ? 0.005 : 0.00005 / 1.1, source: 'Jupiter' as const })),
      },
    });
    // The pool's own card carries the warnings, for someone adding.
    const card = await screen.findByTestId('lp-pool');
    await waitFor(() => expect(within(card).getByTestId('lp-pool-warnings').querySelectorAll(':scope > p, :scope > details')).toHaveLength(3));
    // The Remove form carries none of them.
    fireEvent.click(within(panel).getByRole('button', { name: 'All' }));
    expect(panel).not.toHaveTextContent(/freeze|copied|calls itself by|outside price|arbitrage|warning|blocked on this site|does not take new deposits/i);
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
    expect(review()).toBeEnabled();
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpWithdraw).toHaveBeenCalledTimes(1);
  }, 20_000);
});

describe('a SOL pool’s Remove form says what it always said', () => {
  it('SOL comes back as SOL, and a wallet short of SOL for the token account is told nothing new', async () => {
    const v = view(SOL_QUOTE, HIGH);
    const poor = walletOf(SOL_QUOTE, { token: null, lamports: 1_000_000n });
    const { r, panel, review, row } = await openRemove(v, { readers: { wallet: vi.fn(async () => poor) } });
    expect(r.wallet).toHaveBeenCalledWith(OWNER, v.tokenMint, TOKEN_PROGRAM, null);
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    // Half of a quarter of 10 SOL and 1,000 tokens.
    expect(row('You get about')).toHaveTextContent('1.25 SOL and 125 tokens');
    expect(row('You get at least')).toHaveTextContent('1.2375 SOL and 123.75 tokens');
    await waitFor(() => expect(row('The SOL arrives')).toHaveTextContent('as plain SOL'));
    expect(panel).not.toHaveTextContent('arrives in');
    expect(within(panel).queryByTestId('lp-remove-may-lack-sol')).toBeNull();
    expect(review()).toBeEnabled();
  });
});

// Owner, 2026-10-29: a token with a transfer fee is added to and taken out of. The forms
// count the fee the pool program's way (liquidityMath.ts with the token's fee), so what
// they show, and the maximum the Add form hands the builder, already take it off; and
// "Add with one coin", which has no fee maths, is not offered for it.
describe('a SOL pool whose token keeps back 5% of every transfer', () => {
  const feeToken = realToken(LOW, { transferFee: true });
  const FIVE: TransferFee = { epoch: 0n, maximumFee: (1n << 64n) - 1n, basisPoints: 500 };
  const withFee = { safety: vi.fn(async () => new Map([[LOW.toBase58(), feeToken]])) };

  it('Add: the token box is what leaves with the fee on top, the preview says it, the builder gets that maximum, and one coin is not offered', async () => {
    const v = view(SOL_QUOTE, LOW);
    const { api, panel, type, review, box } = await openAdd(v, { api: fakeLpApi({ prepareLpDeposit: notSent() }), readers: withFee });
    const card = screen.getByTestId('lp-pool');
    expect(within(card).queryByRole('button', { name: 'Add with one coin' })).toBeNull();
    expect(card).toHaveTextContent('Add with one coin is not offered for a token with a transfer fee: add both sides.');
    await within(panel).findByRole('button', { name: 'Max SOL' });
    type('SOL to add', '1');
    const fees = poolFeesOf(v.quoteIsToken0, FIVE);
    const want = planDeposit(v.snapshot, { quoteIsToken0: v.quoteIsToken0, driving: 'quote', maxIn: 10n ** 9n, bps: 100n, availableQuote: null, availableToken: null, fees });
    const blind = planDeposit(v.snapshot, { quoteIsToken0: v.quoteIsToken0, driving: 'quote', maxIn: 10n ** 9n, bps: 100n, availableQuote: null, availableToken: null });
    if (isPlanProblem(want) || isPlanProblem(blind)) throw new Error('no plan');
    const tok = (pl: typeof want) => (v.quoteIsToken0 ? { cost: pl.cost1, max: pl.max1, fee: pl.fee1 } : { cost: pl.cost0, max: pl.max0, fee: pl.fee0 });
    expect(tok(want).fee).toBeGreaterThan(0n);
    expect(box(`${feeToken.kind === 'read' && feeToken.symbol ? feeToken.symbol : 'Tokens'} to add`).value).toBe(baseUnitsToInput(tok(want).cost, 6));
    expect(within(panel).getByTestId('lp-add-preview')).toHaveTextContent(/The token’s own transfer fee.*\(5%\), kept by the token for its fee collector; the pool gets the rest/);
    await act(async () => {
      fireEvent.click(review());
    });
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
    const args = vi.mocked(api.prepareLpDeposit).mock.calls[0]![3];
    expect(args.shownOtherMax).toBe(tok(want).max);
    // The fee-free maximum would be below what the program takes: the builder would refuse it as "moved".
    expect(tok(blind).max).toBeLessThan(tok(want).max);
  }, 20_000);

  it('Remove: what comes back is the payout less 5%, the minimum is set on that, and the preview says what the token keeps', async () => {
    const v = view(SOL_QUOTE, LOW);
    const { panel, row } = await openRemove(v, { api: fakeLpApi({ prepareLpWithdraw: notSent() }), readers: withFee });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    // Half of a quarter of 10 SOL and 1,000 tokens: 1.25 SOL and 125 tokens, of which the token keeps 6.25.
    expect(row('You get about')).toHaveTextContent('1.25 SOL and 118.75 tokens');
    expect(row('You get at least')).toHaveTextContent(/and 117\.5625 tokens/);
    expect(row('The token’s own transfer fee')).toHaveTextContent('about 6.25 tokens more (5%), kept by the token for its fee collector; the amounts above are after it');
  }, 20_000);
});

// What these forms say you need, or lose to the token's own fee, is rounded up at the fourth
// decimal shown. "You put in about" is cut: an exact "At most" sits beside it, and rounded up the
// estimate could read above that bound. In a pool of 3,000,000 shares a share's worth runs past
// the fourth decimal on both sides, where up and cut differ.
describe('a SOL pool’s forms: what you need and the token’s cut round up, "You put in about" is cut', () => {
  const ODD = 3_000_000n;
  const feeToken = realToken(LOW, { transferFee: true });
  const FIVE: TransferFee = { epoch: 0n, maximumFee: (1n << 64n) - 1n, basisPoints: 500 };
  const withFee = { safety: vi.fn(async () => new Map([[LOW.toBase58(), feeToken]])) };
  /** `raw` at `decimals`, rounded up at four decimals, trailing zeros dropped: the forms' figure. */
  const up4 = (raw: bigint, decimals: number) => {
    const units = (raw + 10n ** BigInt(decimals - 4) - 1n) / 10n ** BigInt(decimals - 4);
    const frac = (units % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
    return `${(units / 10_000n).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
  };
  /** The same figure cut at four decimals: an estimate's. */
  const cut4 = (raw: bigint, decimals: number) => {
    const units = raw / 10n ** BigInt(decimals - 4);
    const frac = (units % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
    return `${(units / 10_000n).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
  };
  /** Each side of a 1 SOL deposit as the Add form plans it (1% tolerance), in base units. */
  const oneSol = (v: PoolView, fee: TransferFee | null = null) => {
    const p = planDeposit(v.snapshot, { quoteIsToken0: v.quoteIsToken0, driving: 'quote', maxIn: 10n ** 9n, bps: 100n, availableQuote: null, availableToken: null, fees: poolFeesOf(v.quoteIsToken0, fee) });
    if (isPlanProblem(p)) throw new Error('no plan');
    return v.quoteIsToken0 ? { sol: p.cost0, tok: p.cost1, fee: p.fee1 } : { sol: p.cost1, tok: p.cost0, fee: p.fee0 };
  };

  it('Add: "You put in about" and the line read out are cut on both sides', async () => {
    const v = view(SOL_QUOTE, LOW, { lpSupply: ODD });
    const { panel, type, row } = await openAdd(v);
    await within(panel).findByRole('button', { name: 'Max SOL' });
    type('SOL to add', '1');
    const c = oneSol(v);
    expect(c.sol % 100_000n).not.toBe(0n);
    expect(c.tok % 100n).not.toBe(0n);
    const both = `${cut4(c.sol, 9)} SOL and ${cut4(c.tok, 6)} tokens`;
    expect(row('You put in about')?.textContent).toBe(both);
    await waitFor(() => expect(statusLine(panel, 'You would add')).toContain(`You would add about ${both} and get `), { timeout: 4_000 });
  }, 20_000);

  // 0.7 tokens into 10 SOL and 1,000 tokens at 1%: "At most" is 0.0069993 SOL, the bound the
  // transaction carries. Rounded up at four decimals, the estimate beside it would read 0.007 SOL.
  it('Add 0.7 tokens to 10 SOL and 1,000 tokens: "You put in about" is never above "At most", on the form or the review', async () => {
    const v = view(SOL_QUOTE, LOW);
    const { panel, type, row } = await openAdd(v);
    await within(panel).findByRole('button', { name: 'Max SOL' });
    type('CORN to add', '0.7');
    /** "X SOL and Y tokens" as base units, SOL first. */
    const sides = (text: string | null | undefined): [bigint, bigint] => {
      const m = /([\d.]+) SOL and ([\d.]+) (?:tokens|CORN)/.exec(text ?? '');
      if (!m) throw new Error(`no amounts in "${text}"`);
      return [parseDecimalToBaseUnits(m[1]!, 9)!, parseDecimalToBaseUnits(m[2]!, 6)!];
    };
    expect(row('At most')).toHaveTextContent('0.0069993 SOL and 0.7 CORN');
    const [aboutSol, aboutTok] = sides(row('You put in about')?.textContent);
    const [mostSol, mostTok] = sides(row('At most')?.textContent);
    expect(aboutSol).toBeLessThanOrEqual(mostSol);
    expect(aboutTok).toBeLessThanOrEqual(mostTok);
    // The review of the same plan: its two rows stand the same way.
    const p = planDeposit(v.snapshot, { quoteIsToken0: v.quoteIsToken0, driving: 'token', maxIn: 700_000n, bps: 100n, availableQuote: null, availableToken: null, fees: poolFeesOf(v.quoteIsToken0, null) });
    if (isPlanProblem(p)) throw new Error('no plan');
    const [cost, max] = v.quoteIsToken0 ? [{ quote: p.cost0, token: p.cost1 }, { quote: p.max0, token: p.max1 }] : [{ quote: p.cost1, token: p.cost0 }, { quote: p.max1, token: p.max0 }];
    expect(max.quote).toBe(6_999_300n);
    const shown = render(<SummaryRows summary={lpDepositSummary(key(), LOW, { quoteIsToken0: v.quoteIsToken0, quoted: cost, max })} decimals={6} display={(s) => s} />);
    const reviewRow = (label: string) => within(shown.container).getByText(label).nextElementSibling?.textContent;
    const [reviewAboutSol, reviewAboutTok] = sides(reviewRow('You put in about'));
    const [reviewMostSol, reviewMostTok] = sides(reviewRow('At most'));
    expect(reviewAboutSol).toBeLessThanOrEqual(reviewMostSol);
    expect(reviewAboutTok).toBeLessThanOrEqual(reviewMostTok);
  }, 20_000);

  it('Add, more tokens than the wallet holds: what it needs up to is rounded up', async () => {
    const v = view(SOL_QUOTE, LOW, { lpSupply: ODD });
    const few = walletOf(SOL_QUOTE, { token: { address: TOKEN_ACCOUNT, amount: 10n * UNIT } });
    const { panel, type } = await openAdd(v, { readers: { wallet: vi.fn(async () => few) } });
    await within(panel).findByRole('button', { name: 'Max SOL' });
    type('SOL to add', '1');
    const { tok } = oneSol(v);
    expect(tok % 100n).not.toBe(0n);
    await waitFor(() => expect(panel).toHaveTextContent(`This needs up to ${up4(tok, 6)} tokens and your wallet has 10 tokens.`), { timeout: 4_000 });
  }, 20_000);

  it('Add, a token that keeps 5% of each transfer: its cut of what you put in is rounded up', async () => {
    const v = view(SOL_QUOTE, LOW, { lpSupply: ODD });
    const { panel, type, row } = await openAdd(v, { readers: withFee });
    await within(panel).findByRole('button', { name: 'Max SOL' });
    type('SOL to add', '1');
    const { fee } = oneSol(v, FIVE);
    expect(fee % 100n).not.toBe(0n);
    expect(row('The token’s own transfer fee')).toHaveTextContent(`about ${up4(fee, 6)} tokens of those (5%), kept by the token for its fee collector`);
  }, 20_000);

  it('Remove, the same token: its cut of what the pool pays out is rounded up', async () => {
    const v = view(SOL_QUOTE, LOW, { lpSupply: ODD });
    const p = position(v, { lpAmount: 750_003n });
    const { panel, row } = await openRemove(v, { position: p, readers: withFee });
    fireEvent.click(within(panel).getByRole('button', { name: '50%' }));
    const w = planWithdraw(v.snapshot, { held: p.lpAmount, pctBps: 5_000n, bps: 100n, fees: poolFeesOf(v.quoteIsToken0, FIVE) });
    if (isPlanProblem(w)) throw new Error('no plan');
    const fee = v.quoteIsToken0 ? w.fee1 : w.fee0;
    expect(fee % 100n).not.toBe(0n);
    expect(row('The token’s own transfer fee')).toHaveTextContent(`about ${up4(fee, 6)} tokens more (5%), kept by the token for its fee collector`);
  }, 20_000);
});
