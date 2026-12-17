// The "Open a pool" panel (SPEC_S2_CREATE K4, 4.3): two boxes, the empty one following at the
// market price until it is typed in, Match the market price, the live opening price against
// Jupiter's, the problems line, Max from one wallet read, the disclosures, the review, its held
// last press and what a confirmed opening leaves behind. The write layer is a fake; nothing touches a chain.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RISK_SHORT } from './LpDisclosures';
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { LpInner } from './SolanaLpSection';
import type { LpReaders } from './readers';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { SOL_QUOTE } from '../../../lib/solana/lp/quotes';
import { FORECAST_WORDS } from '../../../lib/solana/lp/format';
import { isCreatedPool, type PoolSearchRead, type PoolView } from '../../../lib/solana/lp/poolFinder';
import { decodeAmmConfig, decodePoolState } from '../../../lib/solana/cpswap/program';
import type { WalletFacts } from '../../../lib/solana/lp/walletFacts';
import { buildPool, key } from '../../../lib/solana/lp/testkit.fixture';
import { LP_PENDING_SCOPE, readPendingTrades } from '../curve/pendingTrade';
import { prepared } from '../curve/fakeWriteApi.fixture';
import type { LpWriteApi, Prepared, SubmitDeps, TxOutcome } from '../curve/ports';
import { TIER1_ADDRESS, fakeLpApi, lpCreateSummary, LP_PROGRAM, readyFacts, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { recordedTier } from '../../../lib/solana/cpswap/mainnetVenueReplay.fixture';
// The review's own loss sentence: the form says the same words before Review.
import { LP_COPY } from '../../../lib/launcher/solana/write/liquidity';
import { holdPress, tapPress } from '../../../test/holdPress';
import { expectTold, figure } from '../../../test/tell';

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
const SIG = '6'.repeat(88);
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

/** A passing pool on another tier (so Add is offered on it, and an opening is still offered). */
function view(): PoolView {
  const s = 10n * 10n ** 9n;
  const t = 1_000n * 10n ** 6n;
  const b = buildPool({ plain: true, mint: MINT, configIndex: 1, quoteReserve: s, tokenReserve: t, openTime: 1n });
  const pool = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
  const config = { ...decodeAmmConfig(b.config.toBase58(), b.accounts[b.config.toBase58()]!.data)!, index: 0 };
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

function search(views: PoolView[]): PoolSearchRead {
  const standard = key().toBase58();
  return {
    kind: 'ok',
    search: {
      mint: M,
      known: { launchPool: key().toBase58(), standard: [{ index: 1, config: TIER1_ADDRESS.toBase58(), address: standard, quote: SOL_QUOTE.mint }] },
      index: { kind: 'ok', pools: views.map((v) => v.address), truncated: false },
      pools: views.map((v) => ({ kind: 'pool' as const, view: v })),
      otherPairs: 0,
      launchTierPools: [],
      knownState: { [standard]: 'absent' },
      chainNow: 1_000n,
    },
  };
}

const facts = (over: Partial<Extract<WalletFacts, { kind: 'ok' }>> = {}): WalletFacts => ({
  kind: 'ok',
  lamports: 5n * 10n ** 9n,
  token: { address: key().toBase58(), amount: 500n * 10n ** 6n },
  wsol: { exists: false, amount: 0n },
  coin: null,
  lpAccountExists: false,
  rents: { walletFloor: 890_880n, tokenAccount165: 2_039_280n, neverRefunded: 40_000_000n, nameRecord: 13_733_800n },
  ...over,
});

function readers(o: Partial<LpReaders> = {}): LpReaders {
  return {
    programId: LP_PROGRAM,
    safety: vi.fn(async () => new Map([[M, okToken]])),
    findPools: vi.fn(async () => search([])),
    // 1 token = 0.01 SOL.
    outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 0.01, source: 'Jupiter' as const })),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => facts()),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
    ...o,
  };
}

function mount(r: LpReaders, o: { api?: Partial<LpWriteApi>; path?: string } = {}) {
  const api = fakeLpApi({ readCreateFacts: vi.fn(async () => readyFacts()), ...o.api });
  render(
    <MemoryRouter initialEntries={[o.path ?? `/pools?mint=${M}`]}>
      <LpInner readers={r} writes={{ mode: 'on', load: vi.fn(async () => api), gateRpc: unusedGateRpc }} />
    </MemoryRouter>,
  );
  return { api };
}

async function openPanel() {
  const card = await screen.findByTestId('lp-create');
  const button = await within(card).findByRole('button', { name: 'Open a pool' });
  fireEvent.click(button);
  const panel = await screen.findByTestId('lp-create-panel');
  return { card, button, panel };
}

const sol = (p: HTMLElement) => within(p).getByLabelText('SOL to put in');
// The token's box is named by its own ticker, as the pool screens name it.
const tokens = (p: HTMLElement) => within(p).getByLabelText('CORN to put in');
const signButton = (p: HTMLElement) => within(p).getByTestId('tx-sign-hold');
const reviewButton = (p: HTMLElement) => within(p).getByRole('button', { name: 'Review: open the pool' });
const matchButton = (p: HTMLElement) => within(p).getByTestId('lp-create-match');

beforeEach(() => {
  sessionStorage.clear();
  wallet.publicKey = OWNER;
  wallet.signTransaction = async (t) => t;
});

describe('the panel', () => {
  it('opens in place: focus on its heading, back to the opener on Close; the disclosures are always there', async () => {
    mount(readers());
    const { button, panel } = await openPanel();
    expect(within(panel).getByRole('heading', { name: 'Open a pool for this token' })).toHaveFocus();
    expect(panel).toHaveAccessibleName('Open a pool for this token');
    const before = within(panel).getByTestId('lp-before-you-open');
    expect(before).toHaveTextContent(/Our pool program is Raydium's, with its admin keys changed, one added instruction that names pool share tokens, one added check that keeps the launch fee tier for launches, added fee limits, an added swap guard and a fee exemption for a fee tier's keeper\. While the vault has the guard switched on, a pool takes a swap only when a wallet sends it directly, and refuses one that another program makes\./);
    expect(before).toHaveTextContent(/It can also switch off deposits or swaps on this pool, or change the public fee tier's fee to open a pool; every action it takes has the same wait\./);
    expect(before).toHaveTextContent("Jupiter does not send trades to our pools. This site's own swap sends a trade to your pool only when your pool pays the trader at least as much as Jupiter does.");
    expect(before).not.toHaveTextContent(/not built yet/);
    // A pool opened here charges no creator fee, so the keeper's line names the trade fee alone.
    expect(before).toHaveTextContent("A fee tier's named keeper, the venue's own price robot, pays no trade fee on its own swaps, so those swaps earn liquidity providers nothing. Everyone else pays as before. The robot's wallet:9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz");
    expect(before).toHaveTextContent('Any other trade has to come from someone using our pool program directly.');
    expect(before).not.toHaveTextContent(/\bbots?\b|arbitrage|mostly/i);
    expect(before).toHaveTextContent(/Expect little or nothing in fees at first\./);
    expect(before).toHaveTextContent("Opening costs 0.15 SOL, paid to the team's vault, and about 0.04 SOL in account deposits that never come back, plus 0.0137338 SOL for the pool share's name record (Metaplex's fee and the record's deposit).");
    // Shares are said in 9 decimals everywhere on this page: never "100 pool shares".
    expect(before).toHaveTextContent('0.0000001 pool shares (100 of the smallest unit) stay locked in the pool forever');
    expect(before).toHaveTextContent("Anyone can open other pools for this token, at any price. Yours will not be 'the' pool.");
    expect(panel).not.toHaveTextContent(FORECAST_WORDS);
    expect(within(panel).getByText('Pool address').nextElementSibling).toHaveTextContent('the standard address for fee tier 1');
    expect(within(panel).getByText('Fee tier').nextElementSibling).toHaveTextContent('Tier 1: traders pay 1% a trade; LPs keep 0.840% of each trade, the venue 0.160%');
    // Two whole phrases, so a phone breaks the row between them, never before "trade" (FeeTierValue.test.tsx).
    const phrases = [...within(panel).getByText('Fee tier').nextElementSibling!.querySelectorAll(':scope > span.inline-block')].map((s) => s.textContent);
    expect(phrases).toEqual(['Tier 1: traders pay 1% a trade;', 'LPs keep 0.840% of each trade, the venue 0.160%']);
    // The wallet is read with the opening's own deposits.
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('lp-create-panel')).toBeNull());
    expect(button).toHaveFocus();
  });

  it('reads the wallet with the opening deposits', async () => {
    const r = readers();
    mount(r);
    await openPanel();
    await waitFor(() => expect(r.wallet).toHaveBeenCalledWith(OWNER, M, TOKEN_PROGRAM, null, { opening: true }));
  });

  it('the empty box follows at the market price; once typed in, neither box moves the other; Match keeps the last-typed box', async () => {
    const r = readers();
    const prepareLpCreate = vi.fn(async (): Promise<Prepared> => ({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'x' } }));
    mount(r, { api: { prepareLpCreate } });
    const { panel } = await openPanel();
    expect(matchButton(panel)).toBeDisabled();
    expect(within(panel).getByTestId('lp-create-price')).toHaveAttribute('data-price', 'empty');
    expect(reviewButton(panel)).toBeDisabled();
    fireEvent.change(sol(panel), { target: { value: '1' } });
    // Filled at the market price, and filled again as the amount goes on being typed.
    expect(tokens(panel)).toHaveValue('100');
    fireEvent.change(sol(panel), { target: { value: '1.5' } });
    expect(tokens(panel)).toHaveValue('150');
    // Typed in, it is the opener's own: the other box moves it no more.
    fireEvent.change(tokens(panel), { target: { value: '200' } });
    expect(sol(panel)).toHaveValue('1.5');
    fireEvent.change(sol(panel), { target: { value: '1' } });
    expect(tokens(panel)).toHaveValue('200');
    fireEvent.click(matchButton(panel));
    expect(sol(panel)).toHaveValue('1');
    expect(tokens(panel)).toHaveValue('100');
    const price = within(panel).getByTestId('lp-create-price');
    expect(price).toHaveAttribute('data-price', 'agrees');
    expect(price).toHaveTextContent('Your opening price: 1 token = 0.01 SOL. Market: 0.01 SOL. Yours is 0.0% above the market. Close enough to the market.');
    // In view with every drop-down closed: the price set, the market's, what opening costs, the share, and who earns what.
    expect(within(price).getByText('1 CORN = 0.01 SOL')).toBeVisible();
    expect(within(price).getByText('Market: 0.01 SOL')).toBeVisible();
    await waitFor(() => expect(figure(panel, 'To open')).toBe('~0.2058 SOL'));
    expect(figure(panel, 'LPs earn')).toBe('0.84% of a trade');
    expect(figure(panel, 'Venue keeps')).toBe('0.16% of a trade');
    expect(figure(panel, 'Your share')).toBe('100.00%');
    // isqrt(1e9 × 1e8) = 316,227,766; the program keeps 100.
    expect(within(panel).getByText('You get').nextElementSibling).toHaveTextContent('0.316227666 pool shares');
    expect(within(panel).getByText('Locked in the pool forever').nextElementSibling).toHaveTextContent('0.0000001 pool shares (100 of the smallest unit), worth about');
    expect(within(panel).getByText('In all, from your wallet').nextElementSibling).toHaveTextContent('about 1.2058 SOL and 100 tokens, plus the network fee');
    // Typing in the box Match filled makes it the opener's own again, and moves nothing else.
    fireEvent.change(tokens(panel), { target: { value: '101' } });
    expect(sol(panel)).toHaveValue('1');
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    expect(reviewButton(panel)).toBeEnabled();
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    expect(prepareLpCreate).toHaveBeenCalledWith(
      conn.connection,
      expect.objectContaining({ kind: 'open' }),
      r,
      {
        owner: OWNER,
        txVersion: 'legacy',
        tokenMint: MINT,
        // The form types in SOL: the pairing coin it names is SOL's wrapped mint.
        quoteMint: new PublicKey(SOL_QUOTE.mint),
        quote: 1_000_000_000n,
        token: 100_000_000n,
        shown: { terms: { createPoolFee: 150_000_000n, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n, fundFeeRate: 0n, creatorFeeRate: 0n }, standard: 'empty' },
      },
    );
    expect(await within(panel).findByTestId('tx-outcome')).toHaveAttribute('data-status', 'not-sent');
  });

  it('Match keeps the token box when it was typed last', async () => {
    mount(readers());
    const { panel } = await openPanel();
    fireEvent.change(sol(panel), { target: { value: '3' } });
    fireEvent.change(tokens(panel), { target: { value: '50' } });
    expect(sol(panel)).toHaveValue('3');
    fireEvent.click(matchButton(panel));
    expect(tokens(panel)).toHaveValue('50');
    expect(sol(panel)).toHaveValue('0.5');
  });

  // Owner ruling 2026-10-04: a price off the market is the opener's choice. It used to
  // switch Review off. It is a warning above Review now, with the gap and what it is
  // estimated to cost at the typed amounts, and Match is the way to avoid it.
  it('a price far from the market: a warning with the gap and the estimated loss, Review ON; Match avoids it', async () => {
    const r = readers();
    const prepareLpCreate = vi.fn(async (): Promise<Prepared> => ({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'x' } }));
    mount(r, { api: { prepareLpCreate } });
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    expect(within(panel).queryByTestId('lp-create-warnings')).toBeNull();
    fireEvent.change(sol(panel), { target: { value: '1.5' } });
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    const price = within(panel).getByTestId('lp-create-price');
    expect(price).toHaveAttribute('data-price', 'disagrees');
    expect(price).toHaveTextContent('Your opening price: 1 token = 0.015 SOL. Market: 0.01 SOL. Yours is 50.0% above the market.');
    // Review is ON for this price now, so the line must never call it close enough.
    expect(price).not.toHaveTextContent('Close enough');
    const warnings = within(panel).getByTestId('lp-create-warnings');
    // Both are said in a few words with their drop-downs closed, the loss as its number.
    expectTold(warnings, 'Opening 50.0% above market', 'Your opening price is 50.0% above the market price (Jupiter). The first trades would move it to the market price, at your cost.');
    // (√1.5 − √(100 × 0.01))² SOL, rounded up to the lamport: the review's own sentence.
    const loss = LP_COPY.priceGapLoss('0.050510258 SOL', 'the market price');
    expect(loss).toBe('At these amounts, a move back to the market price would take up to about 0.050510258 SOL of what you put in. That is an estimate.');
    expectTold(warnings, 'That could cost you up to about 0.0506 SOL', loss);
    // The old rule is gone from the form.
    expect(panel).not.toHaveTextContent(/must start within|within 3%/);
    // A warning is not a problem: the problems line is empty, and Review is on.
    expect(within(panel).getByRole('alert')).toBeEmptyDOMElement();
    expect(reviewButton(panel)).toBeEnabled();
    expect(within(panel).queryByTestId('lp-review-why')).toBeNull();
    // Under the amount boxes (a phone keeps them on its first screen) and above Review.
    expect(tokens(panel).compareDocumentPosition(warnings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(warnings.compareDocumentPosition(reviewButton(panel)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The way out stands beside the price: Match keeps the token box (typed last), and the warning goes.
    const match = within(panel).getByRole('button', { name: 'Match the market price' });
    expect(match).toBeVisible();
    fireEvent.click(match);
    expect(tokens(panel)).toHaveValue('100');
    expect(sol(panel)).toHaveValue('1');
    expect(within(panel).getByTestId('lp-create-price')).toHaveAttribute('data-price', 'agrees');
    expect(within(panel).queryByTestId('lp-create-warnings')).toBeNull();
    expect(reviewButton(panel)).toBeEnabled();
    // Off the market again, and reviewed as it is: the builder is handed the typed amounts.
    fireEvent.change(sol(panel), { target: { value: '1.5' } });
    expect(within(panel).getByTestId('lp-create-warnings')).toHaveTextContent('50.0% above the market price');
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    expect(prepareLpCreate).toHaveBeenCalledTimes(1);
    expect((prepareLpCreate.mock.calls[0] as unknown[])[3]).toMatchObject({ quote: 1_500_000_000n, token: 100_000_000n });
    // A whole flow (type, match, type again, review): past the default 5 s on a loaded machine.
  }, 20_000);

  it('below the market the warning says below, and the loss is still what the gap costs', async () => {
    mount(readers());
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '0.5' } });
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    const warnings = within(panel).getByTestId('lp-create-warnings');
    expectTold(warnings, 'Opening 50.0% below market', 'Your opening price is 50.0% below the market price (Jupiter).');
    // (√0.5 − √1)² SOL = 0.085786438 SOL, rounded up.
    expectTold(warnings, 'That could cost you up to about 0.0858 SOL', 'would take up to about 0.085786438 SOL of what you put in');
    expect(reviewButton(panel)).toBeEnabled();
  });

  // A loss that cannot be worked out is said as that. It is never shown as 0.
  it('a loss that could not be worked out says so, and never reads as 0', async () => {
    // A market price too large to multiply: the estimate has no answer.
    mount(readers({ outsidePrice: vi.fn(async () => ({ kind: 'ok' as const, solPerToken: 1e300, source: 'Jupiter' as const })) }));
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.change(tokens(panel), { target: { value: '1000000000' } });
    expect(within(panel).getByTestId('lp-create-price')).toHaveAttribute('data-price', 'disagrees');
    const warnings = within(panel).getByTestId('lp-create-warnings');
    expectTold(warnings, 'What that could cost you was not worked out', LP_COPY.priceGapLoss(null, 'the market price'));
    expect(warnings).toHaveTextContent('What a move back to the market price would cost you at these amounts could not be worked out.');
    expect(warnings).not.toHaveTextContent(/up to about|\b0 SOL/);
  });

  it('what a screen reader hears once typing settles says the price is off the market', async () => {
    mount(readers());
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '1.5' } });
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    const status = panel.querySelector('p.sr-only[role="status"]');
    await waitFor(() => expect(status).toHaveTextContent(/^You would open the pool at 1 token = 0\.015 SOL and get \d\.\d+ pool shares\. That price is 50\.0% above the market price: the warning above Review says what that may cost\.$/));
    // At the market it says the price and the shares, as it always did.
    fireEvent.change(sol(panel), { target: { value: '1' } });
    await waitFor(() => expect(status).toHaveTextContent(/^You would open the pool at 1 token = 0\.01 SOL and get 0\.316227666 pool shares\.$/));
    // Two settled lines, half a second each.
  }, 20_000);

  // Jupiter ANSWERED that the token has no market. The card offers the opening, and the
  // form says there is no market price, that the opener sets the first price, and has no
  // Match button: there is nothing to match.
  describe('a token with no market price', () => {
    const NO_ROUTE = { kind: 'no-route' as const, detail: 'Jupiter has no route for this token' };

    it('the form says so, draws no Match button, warns above Review, and Review is ON', async () => {
      const r = readers({ outsidePrice: vi.fn(async () => NO_ROUTE) });
      const prepareLpCreate = vi.fn(async (): Promise<Prepared> => ({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'x' } }));
      mount(r, { api: { prepareLpCreate } });
      const { panel } = await openPanel();
      await within(panel).findByRole('button', { name: 'Max SOL' });
      expect(within(panel).getByTestId('lp-create-market')).toHaveTextContent(
        /^Market price \(Jupiter, read \d\d:\d\d:\d\d\): there is none for this token\. You are setting this pool’s first price yourself\.$/,
      );
      expect(within(panel).getByTestId('lp-create-market')).not.toHaveTextContent('could not be read');
      // In view, beside the price: who sets it.
      expect(within(panel).getByText('No market price: you set the first price')).toBeVisible();
      expect(within(panel).queryByTestId('lp-create-match')).toBeNull();
      expect(within(panel).queryByRole('button', { name: 'Match the market price' })).toBeNull();
      expect(within(panel).queryByRole('button', { name: 'Use the most both balances allow' })).toBeNull();
      // Reading again stays: a later read may find a market.
      expect(within(panel).getByRole('button', { name: 'Read the market price again' })).toBeInTheDocument();
      fireEvent.change(sol(panel), { target: { value: '1' } });
      // Nothing to fill the other box at: it stays empty.
      expect(tokens(panel)).toHaveValue('');
      fireEvent.change(tokens(panel), { target: { value: '100' } });
      const price = within(panel).getByTestId('lp-create-price');
      expect(price).toHaveAttribute('data-price', 'no-market');
      expect(price).toHaveTextContent('Your opening price: 1 token = 0.01 SOL. There is no market price to compare it with.');
      const warnings = within(panel).getByTestId('lp-create-warnings');
      expectTold(
        warnings,
        'No market price to check against',
        'Jupiter has no market price for this token, so there is nothing to compare your opening price with. You are setting the price yourself: if it is off, the first trades take the difference out of what you put in.',
      );
      // Nothing is compared, so no loss is worked out and none is claimed.
      expect(warnings).not.toHaveTextContent(/a move back to the market price/);
      expect(warnings.compareDocumentPosition(reviewButton(panel)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(panel).getByRole('alert')).toBeEmptyDOMElement();
      expect(reviewButton(panel)).toBeEnabled();
      await waitFor(() =>
        expect(panel.querySelector('p.sr-only[role="status"]')).toHaveTextContent(
          'You would open the pool at 1 token = 0.01 SOL and get 0.316227666 pool shares. There is no market price to compare it with: you are setting the price yourself.',
        ),
      );
      await act(async () => {
        fireEvent.click(reviewButton(panel));
      });
      expect((prepareLpCreate.mock.calls[0] as unknown[])[3]).toMatchObject({ quoteMint: new PublicKey(SOL_QUOTE.mint), quote: 1_000_000_000n, token: 100_000_000n });
    }, 20_000);

    // Unread is never "no market price". A panel that was open when Jupiter stopped
    // answering keeps Review off, and does not say there is no market.
    it('…but a price that could not be READ still switches Review off, and is not said as "none"', async () => {
      const r = readers();
      mount(r);
      const { card, panel } = await openPanel();
      await within(panel).findByRole('button', { name: 'Max SOL' });
      fireEvent.change(sol(panel), { target: { value: '1' } });
      fireEvent.change(tokens(panel), { target: { value: '100' } });
      expect(reviewButton(panel)).toBeEnabled();
      (r.outsidePrice as ReturnType<typeof vi.fn>).mockResolvedValue({ kind: 'unread' as const, detail: 'Jupiter did not give a price (HTTP 502)' });
      fireEvent.click(within(panel).getByRole('button', { name: 'Read the market price again' }));
      await waitFor(() => expect(card).toHaveAttribute('data-create', 'price-unread'));
      expect(reviewButton(panel)).toBeDisabled();
      expect(within(panel).getByTestId('lp-create-market')).toHaveTextContent('Market price (Jupiter): could not be read (Jupiter did not give a price (HTTP 502)).');
      const price = within(panel).getByTestId('lp-create-price');
      expect(price).toHaveAttribute('data-price', 'unread');
      expect(price).toHaveTextContent('Your opening price: 1 token = 0.01 SOL. It is not checked: the market price has not been read.');
      expect(price).not.toHaveTextContent('There is no market price');
      expect(within(price).getByText('Market price not read')).toBeVisible();
      expect(price).not.toHaveTextContent(/No market price/);
      // Not read is never a warning either.
      expect(within(panel).queryByTestId('lp-create-warnings')).toBeNull();
    }, 20_000);
  });

  it('too small, and a locked part above 0.1%: said, and Review off', async () => {
    mount(readers());
    const { panel } = await openPanel();
    // 100 lamports and 10 token units, at the market: isqrt(1,000) = 31, at or below 100.
    fireEvent.change(sol(panel), { target: { value: '0.0000001' } });
    fireEvent.change(tokens(panel), { target: { value: '0.00001' } });
    // The locked part is said in 9 decimals, as everywhere on this page (B review person-2).
    await waitFor(() =>
      expectTold(
        within(panel).getByRole('alert'),
        'Too small to open',
        'Too small: the pool program keeps 0.0000001 pool shares (100 of the smallest unit) in every new pool forever, and this opening would not cover them. Put in more of either side.',
      ),
    );
    expect(reviewButton(panel)).toBeDisabled();
    // 10,000 lamports and 1,000 units: isqrt(1e7) = 3,162, so the locked 100 are 3.16%.
    fireEvent.change(sol(panel), { target: { value: '0.00001' } });
    fireEvent.change(tokens(panel), { target: { value: '0.001' } });
    await waitFor(() =>
      expectTold(
        within(panel).getByRole('alert'),
        'Too small: 3.16% of it would be locked forever',
        'the 0.0000001 pool shares (100 of the smallest unit) the pool program keeps forever would be 3.16% of this pool.',
      ),
    );
    expect(panel).not.toHaveTextContent(/(^|[^.\d])100 pool shares/);
    expect(reviewButton(panel)).toBeDisabled();
  });

  it('Max SOL is what the wallet can put in after the fee to open, every deposit and two signatures', async () => {
    mount(readers());
    const { panel } = await openPanel();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Max SOL' }));
    // 5 SOL − (10,000 + 1,000,000) − 2,039,280 (share account) − (150,000,000 + 40,000,000) − 13,733,800 (name record) − max(2,039,280, 890,880).
    expect(sol(panel)).toHaveValue('4.79117764');
    // The same figure, cut down to glance at, stands under the box, and what it leaves out is beside it: what opening costs.
    expect(within(panel).getByText('Up to 4.7911 SOL')).toBeVisible();
    expect(figure(panel, 'To open')).toBe('~0.2058 SOL');
  });

  it('SOL above that: the rent-band line and Use that much', async () => {
    mount(readers());
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '4.9' } });
    fireEvent.click(matchButton(panel));
    await waitFor(() => expect(within(panel).getByRole('alert')).not.toBeEmptyDOMElement());
    expectTold(
      within(panel).getByRole('alert'),
      'The most you can put in is 4.79117764 SOL',
      "That would leave your wallet with too little SOL to pay the fee to open, the account deposits and the share's name record, and stay open on the network. The most you can put in from this wallet is 4.79117764 SOL.",
    );
    expect(reviewButton(panel)).toBeDisabled();
    fireEvent.click(within(panel).getByRole('button', { name: 'Use 4.79117764 SOL' }));
    expect(sol(panel)).toHaveValue('4.79117764');
  });

  // Phone walk of the build, 2026-10-03: Max on both sides, then the two offered fixes
  // undid each other for ever. The token side was left driving, so Match put the SOL back.
  it('after Use that much, Match the market price keeps the SOL and moves the tokens: the two fixes do not undo each other', async () => {
    mount(readers());
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    // The token side is typed last, so it drives: Match works the SOL out from it.
    fireEvent.change(tokens(panel), { target: { value: '490' } });
    fireEvent.click(matchButton(panel));
    expect(sol(panel)).toHaveValue('4.9');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Use 4.79117764 SOL' }));
    expect(sol(panel)).toHaveValue('4.79117764');
    fireEvent.click(matchButton(panel));
    expect(sol(panel)).toHaveValue('4.79117764');
    expect(tokens(panel)).toHaveValue('479.117764');
  });

  it('more tokens than the wallet holds: says so, and the most both balances allow fits', async () => {
    mount(readers({ wallet: vi.fn(async () => facts({ token: { address: key().toBase58(), amount: 10n * 10n ** 6n } })) }));
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.click(matchButton(panel));
    await waitFor(() => expectTold(within(panel).getByRole('alert'), 'You have 10 tokens', 'You have 10 tokens; this needs 100 tokens.'));
    expect(reviewButton(panel)).toBeDisabled();
    fireEvent.click(within(within(panel).getByRole('alert').parentElement!).getByRole('button', { name: 'Use the most both balances allow' }));
    expect(sol(panel)).toHaveValue('0.1');
    expect(tokens(panel)).toHaveValue('10');
    expect(reviewButton(panel)).toBeEnabled();
  }, 20_000);

  it('more tokens than the wallet holds, past the fourth decimal: what it needs is rounded up, what it has is cut', async () => {
    // 500.00009 held reads 500 cut; 600.00001 needed reads 600.0001 rounded up, never 600.
    mount(readers({ wallet: vi.fn(async () => facts({ token: { address: key().toBase58(), amount: 500_000_090n } })) }));
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.change(tokens(panel), { target: { value: '600.00001' } });
    await waitFor(() => expectTold(within(panel).getByRole('alert'), 'You have 500 tokens', /^You have 500 tokens; this needs 600\.0001 tokens\.$/));
    expect(reviewButton(panel)).toBeDisabled();
  }, 20_000);

  it('"Account deposits": what the pool’s accounts keep for good is rounded up, the share account’s deposit is exact', async () => {
    // 0.040012345 SOL reads 0.0401 rounded up; cut it would read 0.04.
    const rents = { walletFloor: 890_880n, tokenAccount165: 2_039_280n, neverRefunded: 40_012_345n, nameRecord: 13_733_800n };
    mount(readers({ wallet: vi.fn(async () => facts({ rents })) }));
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    expect(within(panel).getByText('Account deposits').nextElementSibling).toHaveTextContent(
      /^about 0\.0401 SOL, never returned, plus 0\.00203928 SOL back if you close your share account$/,
    );
  });

  // Owner, 2026-10-03: "i still am not able to create lp on solana". The form was open
  // on a wallet holding 0.006 SOL and none of the token, and all it did was grey out
  // Review: the reason was two small hints under the boxes. A wallet that cannot open
  // any pool is now told so before it types anything.
  describe('a wallet that cannot open any pool is told so up front', () => {
    // What opening takes before any SOL goes in: (10,000 + 1,000,000) for two signatures
    // and the reserve, 2,039,280 for the share account, 150,000,000 + 40,000,000 for the
    // fee and the deposits, and max(2,039,280, 890,880) kept in the wallet.
    const NEEDS = 208_822_360n;

    it('too little SOL and none of the token: says how much opening needs, what the wallet has, and that it holds none', async () => {
      mount(readers({ wallet: vi.fn(async () => facts({ lamports: 5_960_758n, token: null })) }));
      const { panel } = await openPanel();
      const cannot = await within(panel).findByTestId('lp-create-cannot');
      // In view before anything is typed: what it is short of, and how far short the SOL is.
      expectTold(cannot, 'Not enough SOL, and no token', 'This wallet cannot open a pool yet.');
      expect(figure(panel, 'To open')).toBe('~0.2058 SOL · you have 0.0059');
      // Rounded UP at four decimals: 0.20882236 reads 0.2089, never 0.2088 (less than it is).
      expect(cannot).toHaveTextContent('needs about 0.2089 SOL');
      expect(cannot).toHaveTextContent('this wallet has 0.005960758 SOL');
      expect(cannot).toHaveTextContent('holds none of this token');
      expect(reviewButton(panel)).toBeDisabled();
      // The greyed Review says why, right beside it.
      expect(within(panel).getByTestId('lp-review-why')).toHaveTextContent('This wallet is short: see above.');
      expect(within(panel).getByTestId('lp-review-why')).toBeVisible();
      // And what to do about it, with the way there (it used to stop at the numbers).
      expect(cannot).toHaveTextContent('Send SOL to this wallet first.');
      expect(within(cannot).getByRole('link', { name: 'this site’s Solana swap' })).toHaveAttribute('href', `/solana?out=${M}`);
      // Right under the boxes it is short for, above the price and the numbers: never two screens below them.
      expect(tokens(panel).compareDocumentPosition(cannot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cannot.compareDocumentPosition(within(panel).getByTestId('lp-create-price')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // And the box itself has the way to the coin.
      expect(within(panel).getByRole('link', { name: 'Get CORN' })).toHaveAttribute('href', `/solana?out=${M}`);
    });

    it('too little SOL only: no word about the token', async () => {
      mount(readers({ wallet: vi.fn(async () => facts({ lamports: NEEDS })) }));
      const { panel } = await openPanel();
      const cannot = await within(panel).findByTestId('lp-create-cannot');
      expectTold(cannot, 'Not enough SOL for fees', 'This wallet cannot open a pool yet.');
      expect(cannot).not.toHaveTextContent('none of this token');
      // It holds the token: the next step is SOL, and the swap is not offered for a token it has.
      expect(cannot).toHaveTextContent('Send SOL to this wallet, then come back to this tab.');
      expect(within(cannot).queryByRole('link')).toBeNull();
    });

    it('none of the token only: says a pool needs both, and nothing about SOL being short', async () => {
      mount(readers({ wallet: vi.fn(async () => facts({ token: null })) }));
      const { panel } = await openPanel();
      const cannot = await within(panel).findByTestId('lp-create-cannot');
      expectTold(cannot, 'Holds none of this token', 'This wallet holds none of this token');
      expect(cannot).toHaveTextContent('needs both SOL and the token');
      expect(cannot).not.toHaveTextContent('needs about');
      // It has the SOL: it is not told to send any.
      expect(cannot).not.toHaveTextContent('Send SOL');
      expect(cannot).toHaveTextContent('Try this site’s Solana swap for the token (it opens on this token, by its address), then come back to this tab.');
      expect(within(cannot).getByRole('link', { name: 'this site’s Solana swap' })).toHaveAttribute('href', `/solana?out=${M}`);
    });

    it('one lamport above what opening needs, with the token: nothing is said', async () => {
      mount(readers({ wallet: vi.fn(async () => facts({ lamports: NEEDS + 1n })) }));
      const { panel } = await openPanel();
      await within(panel).findByRole('button', { name: 'Max SOL' });
      expect(within(panel).queryByTestId('lp-create-cannot')).toBeNull();
      expect(within(panel).getByTestId('lp-review-why')).toHaveTextContent('Type both amounts to review.');
    });

    it('an unread wallet is never told it cannot: nothing is claimed from a read that failed', async () => {
      mount(readers({ wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'HTTP 502' })) }));
      const { panel } = await openPanel();
      await waitFor(() => expect(within(panel).getAllByText('Balance not read (HTTP 502)')).toHaveLength(2));
      expect(within(panel).queryByTestId('lp-create-cannot')).toBeNull();
    });
  });

  it('an unread wallet offers no Max and is never 0', async () => {
    mount(readers({ wallet: vi.fn(async () => ({ kind: 'unread' as const, detail: 'HTTP 502' })) }));
    const { panel } = await openPanel();
    await waitFor(() => expect(within(panel).getAllByText('Balance not read (HTTP 502)')).toHaveLength(2));
    // What opening costs is not shown as 0 either: the fee that was read, and more.
    expect(figure(panel, 'To open')).toBe('0.15+ SOL');
    expect(within(panel).queryByRole('button', { name: 'Max SOL' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Max tokens' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Use the most both balances allow' })).toBeNull();
  });

  // Whole-change review 2026-10-04 (unread-2). An open form stays open when the token is
  // read again and that read fails. The form then does not know the token's program or its
  // decimals. It used to fall back to the classic program and to 0 decimals, and showed the
  // result as an answer: a wallet holding 500 of a Token-2022 token was told it "holds none
  // of this token" and pointed at the swap, and for a classic token "You have 500,000,000
  // tokens" (raw units). A value that could not be read is never shown as 0.
  describe('the token cannot be read on a re-read: the form claims nothing about the wallet’s holding of it', () => {
    const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
    const token2022: TokenSafety = { ...okToken, facts: { ...okToken.facts!, program: 'token-2022' } } as TokenSafety;
    const unread: TokenSafety = { kind: 'unread', mint: M, detail: 'HTTP 429' };
    /** The real wallet read's shape: the token account is found only under the program asked for. */
    const walletUnder = (program: string) => vi.fn(async (_o: unknown, _m: unknown, asked: string) => facts(asked === program ? {} : { token: null }));

    it.each([
      ['a Token-2022 token', token2022, TOKEN_2022],
      ['a classic token', okToken, TOKEN_PROGRAM],
    ])('%s the wallet holds 500 of: no "holds none", no "0 tokens", no raw units, no swap link; it says the token was not read, and Review stays off', async (_n, token, program) => {
      const safety = vi.fn(async () => new Map([[M, token]]));
      const r = readers({ safety, wallet: walletUnder(program) as LpReaders['wallet'] });
      mount(r);
      const { card, panel } = await openPanel();
      await waitFor(() => expect(within(panel).getByText('You have 500')).toBeVisible());
      expect(within(panel).queryByTestId('lp-create-cannot')).toBeNull();

      safety.mockResolvedValue(new Map([[M, unread]]));
      fireEvent.click(within(panel).getByRole('button', { name: 'Read the market price again' }));
      await waitFor(() => expect(card).toHaveAttribute('data-create', 'token-unread'));
      // The wallet is asked again under whatever program the form now assumes: wait for that answer.
      await waitFor(() => expect(within(panel).getByText('Balance not read')).toBeVisible());
      expect(panel).not.toHaveTextContent('holds none of this token');
      expect(panel).not.toHaveTextContent('500,000,000');
      // No count of any kind: not 0, not 500, not raw units.
      expect(panel).not.toHaveTextContent(/You have [\d,.]+/);
      expect(within(panel).queryByTestId('lp-create-cannot')).toBeNull();
      expect(within(panel).queryByTestId('lp-funding-next')).toBeNull();
      expect(within(panel).queryByRole('link', { name: 'this site’s Solana swap' })).toBeNull();
      expect(within(panel).queryByRole('button', { name: 'Max tokens' })).toBeNull();
      // Review is off, and the form says why in the card's words, not "this wallet is short".
      expect(reviewButton(panel)).toBeDisabled();
      expectTold(panel, 'Opening is off right now', 'Opening a pool is off right now (the card above says why), so Review is off here.');
      expect(panel).not.toHaveTextContent('This wallet is short');
      // What was read is still said: the SOL that can go in.
      expect(within(panel).getByText('Up to 4.7911 SOL')).toBeVisible();

      // The next good read brings the balance back.
      safety.mockResolvedValue(new Map([[M, token]]));
      fireEvent.click(within(panel).getByRole('button', { name: 'Read the market price again' }));
      await waitFor(() => expect(card).toHaveAttribute('data-create', 'offer'));
      await waitFor(() => expect(within(panel).getByText('You have 500')).toBeVisible());
    }, 20_000);
  });

  // B review person-4: the problems line's numbers change with every digit; a screen
  // reader hears it once typing settles, not on each keystroke.
  it('the problems line is read out once typing settles, not on every digit', async () => {
    mount(readers());
    const { panel } = await openPanel();
    await within(panel).findByRole('button', { name: 'Max SOL' });
    const alert = within(panel).getByRole('alert');
    // The wallet holds 500 tokens.
    fireEvent.change(sol(panel), { target: { value: '6' } });
    fireEvent.change(tokens(panel), { target: { value: '600' } });
    // Not yet: the person is still typing.
    expect(alert).toBeEmptyDOMElement();
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.change(tokens(panel), { target: { value: '601' } });
    expect(alert).toBeEmptyDOMElement();
    await waitFor(() => expectTold(alert, 'You have 500 tokens', /^You have 500 tokens; this needs 601 tokens\.$/));
    expect(reviewButton(panel)).toBeDisabled();
    // A fixed problem goes at once.
    fireEvent.change(tokens(panel), { target: { value: '100' } });
    expect(alert).toBeEmptyDOMElement();
    expect(reviewButton(panel)).toBeEnabled();
  }, 20_000);

  // B review person-3: the market price's Read again says it is reading, and what it found.
  it("the market price's Read again says it is reading, then that the answer is the same", async () => {
    const r = readers();
    mount(r);
    const { panel } = await openPanel();
    const market = within(panel).getByTestId('lp-create-market-again');
    let release!: () => void;
    (r.outsidePrice as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((res) => (release = () => res({ kind: 'ok' as const, solPerToken: 0.01, source: 'Jupiter' as const }))),
    );
    fireEvent.click(within(market).getByRole('button', { name: 'Read the market price again' }));
    await waitFor(() => expect(within(market).getByRole('status')).toHaveTextContent('Reading the market price again…'));
    expect(within(market).getByRole('button', { name: 'Read the market price again' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => release());
    await waitFor(() => expect(within(market).getByRole('status')).toHaveTextContent('Read again just now: the same answer.'));
  });

  it('the market price row says when Jupiter was read', async () => {
    mount(readers());
    const { panel } = await openPanel();
    expect(within(panel).getByTestId('lp-create-market')).toHaveTextContent(/^Market price \(Jupiter, read \d\d:\d\d:\d\d\): 1 token = 0\.01 SOL\./);
  });
});

describe('the URL selects a token and nothing else', () => {
  it('/pools?mint=X&create=1&sol=5&tokens=9&price=1: no panel open; once opened, both boxes empty', async () => {
    mount(readers(), { path: `/pools?mint=${M}&create=1&sol=5&tokens=9&price=1` });
    const card = await screen.findByTestId('lp-create');
    await within(card).findByRole('button', { name: 'Open a pool' });
    expect(screen.queryByTestId('lp-create-panel')).toBeNull();
    const { panel } = await openPanel();
    expect(sol(panel)).toHaveValue('');
    expect(tokens(panel)).toHaveValue('');
    expect(reviewButton(panel)).toBeDisabled();
  });
});

describe('one panel at a time', () => {
  it('a busy opening switches off Add on every pool, with the line', async () => {
    let release!: () => void;
    const prepareLpCreate = vi.fn(
      () =>
        new Promise<Prepared>((res) => {
          release = () => res({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'x' } });
        }),
    );
    mount(readers({ findPools: vi.fn(async () => search([view()])) }), { api: { prepareLpCreate } });
    const pool = await screen.findByTestId('lp-pool');
    const add = await within(pool).findByRole('button', { name: 'Add liquidity' });
    fireEvent.click(add);
    expect(await screen.findByTestId('lp-add-panel')).toBeInTheDocument();
    const { panel } = await openPanel();
    expect(screen.queryByTestId('lp-add-panel')).toBeNull();
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.click(matchButton(panel));
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    expect(within(pool).getByRole('button', { name: 'Add liquidity' })).toBeDisabled();
    expect(pool).toHaveTextContent('Finish or close the open liquidity panel first.');
    await act(async () => release());
    await waitFor(() => expect(within(pool).getByRole('button', { name: 'Add liquidity' })).toBeEnabled());
  });
});

// A pool this site opens goes through cp-swap's `initialize`, which switches the pool's
// creator fee off for good, so a trade on it costs the tier's trade fee and nothing more.
// The card, the panel and the review must all say that one figure, whatever creator rate
// the tier carries for the pools the launch program opens.
describe('what a trade on the new pool costs', () => {
  const tierRow = (panel: HTMLElement) => within(panel).getAllByText('Fee tier', { exact: true }).map((el) => el.nextElementSibling?.textContent);

  it('on tier 1 as mainnet holds it (recorded): 1% a trade, the same on the card, the panel and the review', async () => {
    const tier = { ...recordedTier(1), address: TIER1_ADDRESS.toBase58() };
    const summary = lpCreateSummary(key(), MINT, { config: tier });
    mount(readers(), { api: { readCreateFacts: vi.fn(async () => readyFacts(tier)), prepareLpCreate: vi.fn(async () => ({ ok: true as const, prepared: prepared(summary) })) } });
    const { card, panel } = await openPanel();
    expect(card).toHaveTextContent('You can open the first one on the public fee tier (read just now): 1% a trade.');
    expect(tierRow(panel)).toEqual(['Tier 1: traders pay 1% a trade; LPs keep 0.840% of each trade, the venue 0.160%']);
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.click(matchButton(panel));
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    await within(panel).findByRole('heading', { name: 'Review: open a pool' });
    expect(new Set(tierRow(panel))).toEqual(new Set(['Tier 1: traders pay 1% a trade; LPs keep 0.840% of each trade, the venue 0.160%']));
  }, 20_000);

  it('on a tier with a creator rate set, still the trade fee alone, and it says the new pool charges no creator fee', async () => {
    const tier = { ...recordedTier(1), address: TIER1_ADDRESS.toBase58(), creatorFeeRate: 500n };
    const summary = lpCreateSummary(key(), MINT, { config: tier });
    mount(readers(), { api: { readCreateFacts: vi.fn(async () => readyFacts(tier)), prepareLpCreate: vi.fn(async () => ({ ok: true as const, prepared: prepared(summary) })) } });
    const { card, panel } = await openPanel();
    expect(card).toHaveTextContent('You can open the first one on the public fee tier (read just now): 1% a trade (no creator fee).');
    expect(card).not.toHaveTextContent(/1\.05%/);
    expect(tierRow(panel)).toEqual(['Tier 1: traders pay 1% a trade (no creator fee); LPs keep 0.840% of each trade, the venue 0.160%']);
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.click(matchButton(panel));
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    await within(panel).findByRole('heading', { name: 'Review: open a pool' });
    expect(new Set(tierRow(panel))).toEqual(new Set(['Tier 1: traders pay 1% a trade (no creator fee); LPs keep 0.840% of each trade, the venue 0.160%']));
  });
});

describe('the review and a confirmed opening', () => {
  it('shows the opening review with its disclosure, and once confirmed the tab remembers the pool', async () => {
    const pool = key();
    const summary = lpCreateSummary(pool, MINT);
    const submitPrepared = vi.fn(async (_r: unknown, _s: unknown, _p: unknown, deps?: SubmitDeps): Promise<TxOutcome> => {
      deps?.onSent?.(SIG, 1234);
      return { status: 'confirmed', signature: SIG, slot: 7 };
    });
    const r = readers();
    mount(r, { api: { prepareLpCreate: vi.fn(async () => ({ ok: true as const, prepared: prepared(summary) })), submitPrepared } });
    const { panel } = await openPanel();
    fireEvent.change(sol(panel), { target: { value: '1' } });
    fireEvent.click(matchButton(panel));
    await act(async () => {
      fireEvent.click(reviewButton(panel));
    });
    expect(await within(panel).findByRole('heading', { name: 'Review: open a pool' })).toBeInTheDocument();
    const disclosure = within(panel).getByTestId('lp-review-disclosure');
    expect(disclosure).toHaveAttribute('data-kind', 'create');
    expect(disclosure).toHaveTextContent(/Our changes to Raydium's program have no outside audit\./);
    expect(disclosure).toHaveTextContent(/It can also switch off deposits or swaps on this pool, or change the public fee tier's fee to open a pool; every action it takes has the same wait\./);
    expect(disclosure).toHaveTextContent("Jupiter does not send trades to our pools. This site's own swap sends a trade to a pool only when that pool pays the trader at least as much as Jupiter does.");
    // The two risk notices stand once, above the rows (island, answer eighteen).
    expect(within(panel).getAllByText(/Our changes to Raydium's program have no outside audit\./)).toHaveLength(1);
    expect(within(panel).getAllByText(/It can also switch off deposits or swaps on this pool, or change the public fee tier's fee to open a pool; every action it takes has the same wait\./)).toHaveLength(1);
    expect(within(panel).getAllByText(RISK_SHORT)).toHaveLength(1);
    expect(isCreatedPool(pool.toBase58())).toBe(false);
    // The last press is held, never tapped (THE HOLD): a tap opens no wallet, and says so.
    expect(within(panel).queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    expect(signButton(panel)).toHaveTextContent('Hold to open the pool');
    await tapPress(signButton(panel));
    expect(submitPrepared).not.toHaveBeenCalled();
    expect(within(panel).getByTestId('tx-sign-hold-hint')).toHaveTextContent('Nothing was sent.');
    await holdPress(signButton(panel));
    expect(submitPrepared).toHaveBeenCalledTimes(1);
    expect(await within(panel).findByTestId('tx-outcome')).toHaveAttribute('data-status', 'confirmed');
    expect(panel).toHaveTextContent(`Your pool is open at ${pool.toBase58()}. Swaps can start one second after it landed.`);
    expect(isCreatedPool(pool.toBase58())).toBe(true);
    // The note written when it was sent is cleared by the answer.
    expect(readPendingTrades(LP_PENDING_SCOPE)).toEqual([]);

    // A re-read now lists the new pool: the card says "you opened one", and the panel
    // with its outcome stays on screen.
    const outcome = within(panel).getByTestId('tx-outcome');
    const created = view();
    const listed: PoolView = { ...created, address: pool.toBase58() };
    (r.findPools as ReturnType<typeof vi.fn>).mockResolvedValue(search([listed]));
    fireEvent.click(within(screen.getByTestId('lp-finder')).getByRole('button', { name: 'Read again' }));
    await waitFor(() => expect(screen.getByTestId('lp-create')).toHaveAttribute('data-advice', 'opened-here'));
    expect(screen.getByTestId('lp-create')).toHaveAttribute('data-create', 'offer');
    expect(screen.getByTestId('lp-create-panel')).toBe(panel);
    expect(outcome.isConnected).toBe(true);
    expect(within(screen.getByTestId('lp-pool')).getByTestId('lp-opened-here')).toBeInTheDocument();
  }, 20_000);

  // The opening review is two screens on a phone and outlives its blockhash. Preparing an
  // opening only reads the chain, so Sign prepares it again (useTxFlow). The block height
  // here says the first one's window is nearly over (the fixture's ends at 1234).
  describe('a review too old to sign when it is held to send', () => {
    const rpc = conn.connection as { getBlockHeight?: () => Promise<number> };
    beforeEach(() => {
      rpc.getBlockHeight = async () => 1234 - 5;
    });
    afterEach(() => {
      delete rpc.getBlockHeight;
    });
    const toReview = async (prepareLpCreate: () => Promise<Prepared>, submitPrepared: () => Promise<TxOutcome>) => {
      mount(readers(), { api: { prepareLpCreate, submitPrepared } });
      const { panel } = await openPanel();
      fireEvent.change(sol(panel), { target: { value: '1' } });
      fireEvent.click(matchButton(panel));
      await act(async () => {
        fireEvent.click(reviewButton(panel));
      });
      await holdPress(await within(panel).findByTestId('tx-sign-hold'));
      return panel;
    };

    it('the same opening is prepared again and the wallet gets the fresh transaction', async () => {
      const summary = lpCreateSummary(key(), MINT);
      const fresh = prepared(summary, { lastValidBlockHeight: 5_000 });
      const prepareLpCreate = vi.fn<() => Promise<Prepared>>().mockResolvedValueOnce({ ok: true, prepared: prepared(summary) }).mockResolvedValueOnce({ ok: true, prepared: fresh });
      const submitPrepared = vi.fn(async (): Promise<TxOutcome> => ({ status: 'confirmed', signature: SIG, slot: 7 }));
      const panel = await toReview(prepareLpCreate, submitPrepared);
      expect(await within(panel).findByTestId('tx-outcome')).toHaveAttribute('data-status', 'confirmed');
      expect(prepareLpCreate).toHaveBeenCalledTimes(2);
      expect(submitPrepared.mock.calls.map((c: unknown[]) => c[2])).toEqual([fresh]);
    });

    // A one-off pool address is a fresh key each time it is prepared, and the market
    // price is read again: neither is signed until the person has seen it.
    it('an opening that reads differently is shown, with the lines that changed, and is not signed', async () => {
      const first = key();
      const second = key();
      const market = (reference: number) => ({ state: 'agrees' as const, pool: 0.01, reference, against: 'outside' as const, diff: 0.01 / reference - 1 });
      const fresh = prepared(lpCreateSummary(second, MINT, { origin: 'other', price: market(0.0102) }), { lastValidBlockHeight: 5_000 });
      const prepareLpCreate = vi
        .fn<() => Promise<Prepared>>()
        .mockResolvedValueOnce({ ok: true, prepared: prepared(lpCreateSummary(first, MINT, { origin: 'other', price: market(0.01) })) })
        .mockResolvedValueOnce({ ok: true, prepared: fresh });
      const submitPrepared = vi.fn(async (): Promise<TxOutcome> => ({ status: 'confirmed', signature: SIG, slot: 7 }));
      const panel = await toReview(prepareLpCreate, submitPrepared);
      const changed = await within(panel).findByTestId('tx-review-changed');
      expect(submitPrepared).not.toHaveBeenCalled();
      expect(changed).toHaveTextContent('3 lines read differently now:');
      expect(changed).toHaveTextContent(`Pool: ${second.toBase58()}`);
      expect(changed).toHaveTextContent('Opening price: 1 token = 0.01 SOL, 2.0% below the market');
      expect(changed).toHaveTextContent('Market price: 0.0102 SOL (Jupiter, read just now)');
      expect(changed).toHaveTextContent(`In place of:Pool: ${first.toBase58()}`);
      expect(changed).not.toHaveTextContent('You put in');
      expect(changed).toHaveFocus();
      // One more held press signs the opening that is on screen now.
      await holdPress(signButton(panel));
      expect(await within(panel).findByTestId('tx-outcome')).toHaveAttribute('data-status', 'confirmed');
      expect(submitPrepared.mock.calls.map((c: unknown[]) => c[2])).toEqual([fresh]);
      expect(prepareLpCreate).toHaveBeenCalledTimes(2);
    });
  }, 20_000);
});
