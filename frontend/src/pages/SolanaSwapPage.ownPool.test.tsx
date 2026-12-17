import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import type { ReactNode } from 'react';
import { NoRouteError, getUsdPrices, type JupiterQuote } from '../lib/jupiter';
import type { PreparedTx, SubmitDeps, VenueSwapArgs } from '../components/solana/curve/ports';
import { SOL_QUOTE } from '../lib/solana/lp/quotes';

/**
 * THE ROUTE, EXECUTED, IN ONE PRESS. When our pool pays at least as much as Jupiter, Buy
 * hands a swap in OUR pool to the wallet and Jupiter's transaction is never built; one
 * raw unit short and the trade is Jupiter's; the route is held again on fresh quotes at
 * the click, both ways. A swap that needs a second look still stops on its review, and
 * an ending with nothing to read returns to the form by itself.
 */

const USER = new PublicKey('5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BAYLA_MINT = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PROGRAM = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
const LAUNCH = '64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2';
/** The venue's BAYLA and SOL pool, fee tier 1. */
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const TIER1 = 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy';
const SIG = '5'.repeat(88);
// A real serialized v0 transaction (payer USER, one instruction): the page only deserializes it.
const JUPITER_TX =
  'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQABAkjAG1BZAFRV2dywxrzs3LT7Wy6rwamoK1c5K6qkDwTmBHnVW/IxwG7udMVuzmgVB/2xst6j9I5RArHNola8E48AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEBAAEBAA==';

function jupiterQuote(outAmount: string): JupiterQuote {
  return {
    inputMint: SOL_MINT, outputMint: BAYLA_MINT, inAmount: '100000000', outAmount, otherAmountThreshold: outAmount,
    swapMode: 'ExactIn', slippageBps: 50, priceImpactPct: '0', routePlan: [], platformFee: null,
  };
}

const TIER1_CONFIG = {
  address: TIER1, index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n, fundFeeRate: 0n,
  createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: 'Own1', fundOwner: 'Own2',
};
const ownQuote = (out: bigint) => ({
  poolAddress: POOL, outAmount: out, reserveIn: 24_000_000_000n, reserveOut: 5_000_000_000_000n, priceImpact: 0.004, creatorFeeOnInput: true,
  result: { outputAmount: out, tradeFee: 1_000_000n, protocolFee: 160_000n, fundFee: 0n, creatorFee: 0n, newInputVaultAmount: 0n, newOutputVaultAmount: 0n },
});
const ownCandidate = (out: bigint) => ({
  venue: 'own-pool', outAmount: out, label: 'venue pool', poolAddress: POOL, priceImpact: 0.004,
  view: { address: POOL, config: TIER1_CONFIG, snapshot: { pool: { enableCreatorFee: false } }, quote: SOL_QUOTE }, quote: ownQuote(out),
});
// Two real serialized v0 transactions that differ in one data byte: Jupiter's fee build
// and its no-fee rebuild (see SolanaSwapPage.feeRetry.test.tsx).
const TX_HEAD =
  'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQABAkjAG1BZAFRV2dywxrzs3LT7Wy6rwamoK1c5K6qkDwTmBHnVW/IxwG7udMVuzmgVB/2xst6j9I5RArHNola8E48AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEBAAE';
const TX_FEE = `${TX_HEAD}BAA==`;
const TX_NO_FEE = `${TX_HEAD}CAA==`;

/** The prepared swap the (fake) builder hands back: enough for the real review to render every row. */
function preparedSwap(a: VenueSwapArgs, out: bigint): PreparedTx {
  return {
    kind: 'venue-swap',
    payer: a.owner,
    wire: { version: 'legacy', tx: {} } as PreparedTx['wire'],
    extraSigners: [],
    blockhash: 'EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N',
    lastValidBlockHeight: 1_000,
    sizeBytes: 600,
    simulation: { unitsConsumed: 60_000, logs: [] },
    fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: true, newAccountRentLamports: 2_074_080n },
    steps: [],
    simulated: { signerLamportsDelta: -102_074_080n, tokenDeltas: [{ mint: a.outputMint, account: USER, delta: out, role: 'token', decimals: 6 }] },
    summary: {
      kind: 'venue-swap', pool: a.pool, origin: 'standard', config: TIER1_CONFIG, tokenMint: a.outputMint, tokenDecimals: 6, coin: SOL_QUOTE,
      paysCoin: true, amountIn: a.amountIn, minimumAmountOut: (out * 9_950n) / 10_000n, quoted: ownQuote(out), aggregator: a.aggregator,
      unwrapsWsol: true, wsolHeldBefore: 0n, notices: [],
    },
    check: {} as PreparedTx['check'],
  };
}

const h = vi.hoisted(() => ({
  getQuote: vi.fn(),
  buildSwapTransaction: vi.fn(),
  simulateSwap: vi.fn(),
  sendTransaction: vi.fn(),
  signTransaction: vi.fn(),
  getSignatureStatuses: vi.fn(),
  readVenuePools: vi.fn(),
  quoteVenuePools: vi.fn(),
  readSwapGate: vi.fn(),
  prepareVenueSwap: vi.fn(),
  submitPrepared: vi.fn(),
  searchTokens: vi.fn(),
  resolveMint: vi.fn(),
  getShield: vi.fn(),
  readVenue: vi.fn(),
  recheckOutcome: vi.fn(),
  /** The receipt reader's read of a signature (lib/solana/receiptRead.ts readTx). */
  getTransaction: vi.fn(),
  loadFails: { value: false },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  /** What our pool pays for the trade on screen; a test moves it to move the pool. */
  ownOut: { value: 0n as bigint | null },
  /** Whether a Jupiter swap of this pair carries the site fee, and whether own-pool swaps are switched on. */
  carriesFee: { value: false },
  on: { value: true },
  loads: { value: 0 },
  /** Base units of the token the wallet pays with, when it is not SOL; null = it holds none. */
  tokenHeld: { value: null as string | null },
  /** What the price service answers, and the chain's block height (a review goes stale past it). */
  prices: { value: {} as Record<string, number> },
  height: { value: 10 },
  /** The 24h average read; unset, it answers "could not be read". */
  pairAverage: vi.fn(),
}));

// The constant-product pools' route only: range pools in the route are SolanaSwapPage.rangePool.test.tsx's.
vi.mock('../lib/solana/clmm/programId', async (orig) => ({ ...(await orig<typeof import('../lib/solana/clmm/programId')>()), rangePoolsVisible: () => false }));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('../lib/solana/swap/pairAverage', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/swap/pairAverage')>()),
  fetchPairAverage: async (...args: unknown[]) => (await h.pairAverage(...args)) ?? { kind: 'unread' },
}));
vi.mock('../lib/analytics', () => ({ trackPageView: vi.fn() }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: vi.fn() }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/ClockLine', () => ({ ClockLine: () => null }));
vi.mock('../components/swap/ChainSwitch', () => ({ ChainSwitch: () => null }));
vi.mock('../components/solana/PairChart', () => ({ PairChart: () => null }));
vi.mock('../components/solana/TokenDetail', () => ({ TokenDetail: () => null }));
vi.mock('../components/solana/SolanaConnectButton', () => ({ SolanaConnectButton: () => null }));
vi.mock('../components/solana/SolanaProviders', () => ({ SolanaProviders: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../lib/solanaTokenList', async (orig) => ({
  ...(await orig<typeof import('../lib/solanaTokenList')>()),
  fetchTrending: vi.fn(async () => []),
  searchTokens: (...a: unknown[]) => h.searchTokens(...a),
  resolveMint: (...a: unknown[]) => h.resolveMint(...a),
}));
vi.mock('../lib/jupiter', async (orig) => ({
  ...(await orig<typeof import('../lib/jupiter')>()),
  getQuote: h.getQuote,
  buildSwapTransaction: h.buildSwapTransaction,
  simulateSwap: h.simulateSwap,
  swapCarriesPlatformFee: () => h.carriesFee.value,
  getUsdPrices: vi.fn(async () => h.prices.value),
  getShield: (...a: unknown[]) => h.getShield(...a),
}));
vi.mock('../lib/launcher/solana/curve/rpc', () => ({ browserCurveRpc: () => ({}), browserRpc: () => async () => null }));
// The venue is live, and it has one pool for the pair. `readVenue` is what the fixed
// page reads; the other two are the pre-fix route line's (see the header).
vi.mock('../lib/solana/cpswap/read', () => ({
  readVenue: (...a: unknown[]) => h.readVenue(...a),
  readPoolForPair: async () => ({ kind: 'ok', value: { pool: { address: POOL } } }),
  quoteOwnPool: () => (h.ownOut.value === null ? null : { outAmount: h.ownOut.value, poolAddress: POOL, priceImpact: 0.004 }),
}));
vi.mock('../lib/solana/cpswap/program', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/cpswap/program')>()),
  deriveAmmConfig: () => ({ toBase58: () => TIER1 }),
}));
vi.mock('../lib/solana/swap/venuePools', () => ({
  readVenuePools: (...a: unknown[]) => h.readVenuePools(...a),
  quoteVenuePools: (...a: unknown[]) => h.quoteVenuePools(...a),
  rememberingFetch: () => fetch,
}));
vi.mock('../lib/solana/swap/ownPoolSwapFlag', () => ({ ownPoolSwapsOn: () => h.on.value }));
vi.mock('../components/swap/venueSwapApi', () => ({
  loadVenueSwapApi: async () => (h.loads.value++, h.loadFails.value ? Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/venueSwap.js')) : {
    swapWriteConfig: () => ({ programId: new PublicKey(LAUNCH), cpSwapProgram: new PublicKey(PROGRAM), cluster: 'mainnet' }),
    readSwapGate: (...a: unknown[]) => h.readSwapGate(...a),
    prepareVenueSwap: (...a: unknown[]) => h.prepareVenueSwap(...a),
    submitPrepared: (...a: unknown[]) => h.submitPrepared(...a),
    recheckOutcome: (...a: unknown[]) => h.recheckOutcome(...a),
    explorerTxUrl: (sig: string) => `https://solscan.io/tx/${sig}`,
    meta: { displaySafe: (s: string) => s },
  }),
}));
// One stable wallet and connection: the page's effects key on their identity.
const connection = {
  getBalance: async () => 5_000_000_000,
  getParsedTokenAccountsByOwner: async () => ({ value: h.tokenHeld.value === null ? [] : [{ account: { data: { parsed: { info: { tokenAmount: { amount: h.tokenHeld.value } } } } } }] }),
  getSignatureStatuses: (sigs: string[]) => h.getSignatureStatuses(sigs) as Promise<unknown>,
  getBlockHeight: async () => h.height.value,
  getTransaction: (...a: unknown[]) => h.getTransaction(...a) as Promise<unknown>,
};
const wallet = { publicKey: USER, sendTransaction: h.sendTransaction, signTransaction: h.signTransaction, connecting: false, wallet: null };
/** The connected wallet, for a test to switch or disconnect; put back after each test. */
const live = wallet as unknown as { publicKey: PublicKey | null };
const OTHER_WALLET = new PublicKey(new Uint8Array(32).fill(9));
vi.mock('@solana/wallet-adapter-react', () => ({
  useConnection: () => ({ connection }),
  useWallet: () => wallet,
}));

// Since 2026-11-15 a wallet that can sign alone only signs Jupiter's swap and the page sends
// it (lib/solana/swap/walletSwapSend.ts). web3 cannot serialize a transaction under jsdom, so
// here Jupiter's swap goes through the wallet's own send, as before: what these tests pin is
// WHEN the wallet is asked and what holds it, the same on either path. The page's send of
// signed bytes is pinned in SolanaSwapPage.signThenSend.test.tsx and walletSwapSend.test.ts.
vi.mock('../lib/solana/swap/walletSwapSend', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/solana/swap/walletSwapSend')>();
  const viaWallet: typeof real.sendWalletSwap = (d, tx, a) => real.sendWalletSwap({ ...d, sign: undefined }, tx, a);
  return { ...real, sendWalletSwap: viaWallet };
});
// Since 2026-11-17 the very bytes handed to the wallet are test-run, and its SOL read, before
// it is asked (Phantom, ticket #467471: lib/solana/walletWrite.ts testBeforeWallet). That run
// serializes Jupiter's transaction, which web3 cannot do under jsdom either, so here it stands
// in as a run that passes with SOL to spare. It is pinned for real under node in
// lib/solana/swap/walletSwapSend.test.ts and lib/solana/walletWrite.test.ts.
vi.mock('../lib/solana/walletWrite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/solana/walletWrite')>()),
  testBeforeWallet: async () => ({ ok: true, before: 5_000_000_000n, fee: 5_000n, run: { ok: true, err: null, logs: [] } }),
}));

import SolanaSwapPage, { SolanaSwapInner } from './SolanaSwapPage';
import { getActivity } from '../lib/solanaActivity';
import { OWN_ROUTE_COPY } from '../lib/solana/swap/ownPoolRoute';
import { NOT_TEST_RUN_COPY, REFUSED_COPY } from '../lib/solana/swap/jupiterFeeRetry';
import { readPendingTrades, savePendingTrade, swapPendingScope } from '../components/solana/curve/pendingTrade';
import { CHECK_KEEPS_FAILING, DECLINED_IN_WALLET, HELD_NOT_SENT, HOLD_DISMISS_MEANS, OWN_POOL_REVIEW_OFFER } from '../lib/solana/swap/walletCopy';
import { clearReceipt, closeReceipt, lastReceipt, useReceipt } from '../lib/receipt';
import { NOTE_RECHECK_MS } from '../components/swap/useVenueSwap';
/** Where the connected wallet's notes of sent swaps live (every tab of the site reads them). */
const MY_NOTES = swapPendingScope(USER.toBase58());

// The first test here pays for the page's first render (see SolanaSwapPage.feeRetry.test.tsx).
// In a whole run on a busy machine the page took over 3 s to offer Buy: every wait is
// bounded for that, and none of them is what a test asserts.
vi.setConfig({ testTimeout: 90_000 });
configure({ asyncUtilTimeout: 20_000 });

const OPEN_GATE = { kind: 'open', cfg: { programId: new PublicKey(LAUNCH), cpSwapProgram: new PublicKey(PROGRAM), cluster: 'mainnet' } };
/** A swap's transaction as the receipt reader reads it: landed, nothing in it to count. */
const LANDED_TX = {
  slot: 7,
  meta: { err: null, fee: 5_000, logMessages: [], preBalances: [5_000_000_000], postBalances: [4_899_995_000], preTokenBalances: [], postTokenBalances: [] },
  transaction: { message: { staticAccountKeys: [USER] } },
};
/** Whether the receipt card is open, for a test to read. */
function ReceiptOpen() {
  return <span data-testid="receipt-open">{String(useReceipt().open)}</span>;
}

beforeEach(() => {
  clearReceipt();
  h.getTransaction.mockImplementation(async () => LANDED_TX);
  window.history.replaceState(null, '', `/solana?out=${BAYLA_MINT}`);
  localStorage.clear();
  sessionStorage.clear();
  h.ownOut.value = 1_010_000n;
  h.carriesFee.value = false;
  h.on.value = true;
  h.loads.value = 0;
  h.tokenHeld.value = null;
  h.loadFails.value = false;
  h.prices.value = {};
  h.height.value = 10;
  h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'unknown', signature, message: 'not asked' }));
  h.readVenue.mockImplementation(async () => ({ kind: 'live', programId: PROGRAM, config: TIER1_CONFIG }));
  h.getQuote.mockImplementation(async () => jupiterQuote('1000000'));
  h.buildSwapTransaction.mockImplementation(async () => JUPITER_TX);
  h.simulateSwap.mockResolvedValue({ ok: true, reason: null, jupiterIncorrectTokenProgram: false });
  h.sendTransaction.mockImplementation(async () => SIG);
  h.getSignatureStatuses.mockImplementation(async () => ({ value: [{ err: null, confirmationStatus: 'confirmed' }] }));
  h.readVenuePools.mockImplementation(async () => ({ kind: 'ok' }));
  h.quoteVenuePools.mockImplementation(() => (h.ownOut.value === null ? { state: 'error', candidates: [] } : { state: 'quoted', candidates: [ownCandidate(h.ownOut.value)] }));
  h.readSwapGate.mockImplementation(async () => OPEN_GATE);
  h.searchTokens.mockImplementation(async () => []);
  h.resolveMint.mockImplementation(async () => null);
  h.getShield.mockImplementation(async () => ({}));
  h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => ({ ok: true, prepared: preparedSwap(a, h.ownOut.value ?? 0n) }));
  h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
    deps?.onSent?.(SIG, p.lastValidBlockHeight);
    return { status: 'confirmed', signature: SIG, slot: 7 };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  live.publicKey = USER;
});
/** The page as `readyToBuy` last rendered it, for a test that renders it again (a wallet that changed). */
let page: ReturnType<typeof render>;
const again = () => page.rerender(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);

/**
 * Type 0.1 SOL for BAYLA and return the Buy button. No tick-box stands in the way: both
 * are the venue's own coins. Buy is live on Jupiter's quote first and goes off once more
 * while the swap code for our pool and its gate load, so this waits for the pools to have
 * been read and, when one quotes, for the gate to have answered. `poolsAnswer: false`
 * is for a test whose pool read never comes back.
 */
async function readyToBuy(o: { poolsAnswer?: boolean } = {}) {
  page = render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '0.1' } });
  const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
  if (o.poolsAnswer !== false) {
    await waitFor(() => expect(h.quoteVenuePools).toHaveBeenCalled());
    if (h.on.value && h.ownOut.value !== null) await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
  }
  await waitFor(() => expect(buy).toBeEnabled());
  expect(screen.queryByRole('checkbox')).toBeNull();
  return buy;
}
const receive = () => document.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent ?? null;
/** The line under the quote that says where the trade goes, found by its label (the quote details have a "Route" row too). */
/** The route line, whole: a folded reason (Tell) by the words in its drop-down, whose few words are then in view. */
const routeLine = () => {
  const box = screen.queryByTestId('solana-route-line');
  const full = box?.querySelector('.tell-full');
  if (!box || !full) return box?.textContent ?? '';
  // Not `toBeVisible`: the page's fade-in never runs here. SolanaRouteLine.test.tsx holds the few words to being in view.
  expect(box.querySelector('summary .tell-short')?.textContent, 'the few words over a folded reason').toBeTruthy();
  return `Route${full.textContent}`;
};
const amountBox = () => screen.getByLabelText('Amount of SOL to pay') as HTMLInputElement;
/** The form is on screen again, and no card or review stands in its place. */
const backOnTheForm = () => {
  expect(screen.queryByTestId('tx-outcome')).toBeNull();
  expect(screen.queryByText('Review your swap')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  expect(amountBox()).toBeInTheDocument();
};
/** Every swap in our pool stops on its review (owner, 2026-10-13): its "Sign in wallet" is the press that asks the wallet. */
const signOnReview = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in wallet' }, { timeout: 20_000 }));
};
/**
 * The quote on screen is a minute old when Buy is pressed, so the press asks Jupiter
 * again (a seconds-old one is built as shown): for a test about what happens while it does.
 */
function shownQuoteIsOld() {
  const realNow = Date.now.bind(Date);
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);
  onTestFinished(() => spy.mockRestore());
}

describe('our own pool pays more: the trade goes there', () => {
  it('Buy ALWAYS stops on the review (owner, 2026-10-13): the wallet is asked only from "Sign in wallet"', async () => {
    const buy = await readyToBuy();
    // The page already shows the route and its figure: our pool's 1.01, not Jupiter's 1.
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    expect(receive()).toBe('1.01');
    expect(screen.getByTestId('own-pool-fee').textContent).toMatch(/1% a trade/);

    // A swap with nothing unusual about it, a fresh quote at the figure the form showed: still the review.
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.submitPrepared).not.toHaveBeenCalled();
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    // The review names the one cost the form does not show: this buy opens a token account.
    expect(screen.getByText('One-time deposit for your new token account (it stays in that account)')).toBeInTheDocument();
    expect(h.toast.info).not.toHaveBeenCalled();

    // Built against that pool, for the pair and amount on screen, and held to Jupiter's FRESH quote.
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    const args = h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs;
    expect(args.pool.toBase58()).toBe(POOL);
    expect([args.inputMint.toBase58(), args.outputMint.toBase58()]).toEqual([SOL_MINT, BAYLA_MINT]);
    expect(args).toMatchObject({ amountIn: 100_000_000n, slippageBps: 50n, aggregator: { kind: 'quoted', out: 1_000_000n, when: 'now' } });
    expect(args.owner.equals(USER)).toBe(true);
    // A listed coin is looked up by the builder itself: no coin is handed over.
    expect(args).not.toHaveProperty('shownCoin');

    // The press on the review is the one that asks the wallet, once.
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect((h.submitPrepared.mock.calls[0]![2] as PreparedTx).kind).toBe('venue-swap');

    // When it lands: the receipt card rises (island answer twenty-five), and the form is ready again under it.
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought', coin: { symbol: 'BAYLA' } }));
    expect(h.toast.success).not.toHaveBeenCalled();
    await waitFor(backOnTheForm);
    expect(amountBox().value).toBe('');
    // And it is kept where a Jupiter swap is kept.
    expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG, kind: 'swap', summary: 'Bought ≈1.01 BAYLA with 0.1 SOL, in our own pool' });
  });

  it('a pool priced in a coin off the list is built for that coin as the page read it (write/venueSwap.ts refuses it otherwise)', async () => {
    // Owner, 2026-12-15: any token with any token. The coin is read off the pool's own view.
    const off = { mint: new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 7 : 0))).toBase58(), symbol: 'OFF', decimals: 6, native: false, program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', risk: null, outside: true };
    h.quoteVenuePools.mockImplementation(() => {
      const c = ownCandidate(h.ownOut.value ?? 0n);
      return { state: 'quoted', candidates: [{ ...c, view: { ...c.view, quote: off } }] };
    });
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs & { shownCoin?: unknown }).shownCoin).toEqual(off);
  });

  it('while the wallet has it, the form stays and the button says whose turn it is', async () => {
    let land: (o: unknown) => void = () => {};
    h.submitPrepared.mockImplementation(() => new Promise((r) => { land = r; }));
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    expect(await screen.findByRole('button', { name: 'Confirm in your wallet…' })).toBeDisabled();
    expect(amountBox()).toBeInTheDocument();
    expect(screen.queryByText('Review your swap')).toBeNull();
    // One line says what the wallet is being asked, from the transaction itself, in place of the route line.
    expect(screen.getByTestId('own-swap-status').textContent).toBe('At your wallet: 0.1 SOL for 1.01 BAYLA, at least 1.00495.');
    expect(screen.queryByText(/Our pool pays|Jupiter pays/)).toBeNull();
    // And the trade cannot be changed under it: the wallet is asked for what was pressed.
    expect(amountBox()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Flip pay and receive tokens' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Limit order' })).toBeDisabled();
    land({ status: 'confirmed', signature: SIG, slot: 7 });
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG }));
  });

  it('a recheck of its note that hears "landed" before the page does leaves the receipt to the page: one receipt, not two', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    let land: (o: unknown) => void = () => {};
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return new Promise((r) => { land = r; });
    });
    h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 7 }));
    fireEvent.click(await readyToBuy());
    await signOnReview();
    await screen.findByRole('button', { name: 'Confirming…' });
    // The note's own recheck runs, and the chain says it landed.
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTE_RECHECK_MS + 1_000); });
    await waitFor(() => expect(h.recheckOutcome).toHaveBeenCalledWith(expect.anything(), SIG, expect.anything()));
    expect(lastReceipt()).toBeNull();
    // The page's own wait ends: its receipt, the one.
    land({ status: 'confirmed', signature: SIG, slot: 7 });
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought' }));
    // And what it was read by is not left behind.
    expect(sessionStorage.getItem('swap:receipt-asks')).toBeNull();
  });

  it('a recheck that hears "landed" first, then a reload before the page heard it: the receipt still comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return new Promise(() => {});
    });
    h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 7 }));
    fireEvent.click(await readyToBuy());
    await signOnReview();
    await screen.findByRole('button', { name: 'Confirming…' });
    // The note's recheck hears it landed and clears the note; the page's own wait has not ended.
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTE_RECHECK_MS + 1_000); });
    await waitFor(() => expect(readPendingTrades(swapPendingScope(USER.toBase58()))).toEqual([]));
    expect(lastReceipt()).toBeNull();
    // A reload: no note is left to find, and the receipt still comes, once.
    cleanup();
    h.recheckOutcome.mockClear();
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought', coin: { symbol: 'BAYLA' } }));
    expect(sessionStorage.getItem('swap:receipt-asks')).toBeNull();
    // Asked by its own signature, with the height past which it could no longer land.
    expect(h.recheckOutcome).toHaveBeenCalledWith(expect.anything(), SIG, { lastValidBlockHeight: expect.any(Number) });
  });

  it('two swap forms in one tab (the page, and the quick card over it): the one waiting on the swap raises its receipt, once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    let land: (o: unknown) => void = () => {};
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return new Promise((r) => { land = r; });
    });
    h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 7 }));
    // Its transaction cannot be read at first: what the receipt is read by stays, and is read again.
    h.getTransaction.mockImplementation(async () => null);
    fireEvent.click(await readyToBuy());
    await signOnReview();
    await screen.findByRole('button', { name: 'Confirming…' });
    // The quick card's form mounts beside it, and checks the receipts this tab kept, at once and again.
    render(<MemoryRouter><SolanaSwapInner sheet /></MemoryRouter>);
    render(<ReceiptOpen />);
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTE_RECHECK_MS + 1_000); });
    // The swap is the waiting form's to end: no receipt from the other.
    expect(lastReceipt()).toBeNull();
    land({ status: 'confirmed', signature: SIG, slot: 7 });
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought' }));
    expect(screen.getByTestId('receipt-open').textContent).toBe('true');
    // Closed by the visitor, it stays closed while both forms read it again: never raised twice.
    act(() => closeReceipt());
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000 + NOTE_RECHECK_MS + 1_000); });
    expect(screen.getByTestId('receipt-open').textContent).toBe('false');
    expect(sessionStorage.getItem('swap:receipt-asks')).toContain(SIG);
    // Read at last: into the same card, and what it was read by goes.
    h.getTransaction.mockImplementation(async () => LANDED_TX);
    await act(async () => { await vi.advanceTimersByTimeAsync(NOTE_RECHECK_MS + 1_000); });
    await waitFor(() => expect(sessionStorage.getItem('swap:receipt-asks')).toBeNull());
    expect(lastReceipt()?.under).not.toBeNull();
    expect(screen.getByTestId('receipt-open').textContent).toBe('false');
  });

  it("the page's own wait runs out after the chain said landed: the receipt comes at once, not on the next recheck", async () => {
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return { status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' };
    });
    h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 7 }));
    fireEvent.click(await readyToBuy());
    await signOnReview();
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought' }), { timeout: 5_000 });
  });

  it('a reload after the wallet signed and before the chain answered still ends on the receipt', async () => {
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return new Promise(() => {});
    });
    fireEvent.click(await readyToBuy());
    await signOnReview();
    await screen.findByRole('button', { name: 'Confirming…' });
    expect(readPendingTrades(swapPendingScope(USER.toBase58()))).toHaveLength(1);
    // The page goes away mid-wait, and comes back; the chain has since said it landed.
    cleanup();
    h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 7 }));
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought', coin: { symbol: 'BAYLA', mint: BAYLA_MINT }, wallet: USER.toBase58() }));
    expect(readPendingTrades(swapPendingScope(USER.toBase58()))).toEqual([]);
  });

  it('a wallet that already has the account is told of no deposit', async () => {
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      const p = preparedSwap(a, 1_010_000n);
      return { ok: true, prepared: { ...p, fees: { ...p.fees, newAccountRentLamports: 0n } } };
    });
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.queryByText(/One-time deposit/)).toBeNull();
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect(h.toast.info).not.toHaveBeenCalled();
  });

  it('a tie stays in our pool', async () => {
    h.ownOut.value = 1_000_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool matches Jupiter, so the trade stays here/));
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'quoted', out: 1_000_000n, when: 'now' });
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
  });

  it('a pool that is the only venue to quote fills the trade Jupiter has no route for', async () => {
    const { NoRouteError } = await import('../lib/jupiter');
    h.getQuote.mockImplementation(async () => { throw new NoRouteError(); });
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Only our pool quoted this pair\./));
    expect(screen.queryByText(/No route for this pair/)).toBeNull();
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'no-route' });
  });
});

describe('the form is held while a swap is being prepared', () => {
  it('nothing on it can be changed between the press and the wallet', async () => {
    h.prepareVenueSwap.mockImplementation(() => new Promise(() => {}));
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByRole('button', { name: 'Preparing…' })).toBeDisabled();
    expect(screen.getByTestId('own-swap-status').textContent).toBe('Checking both prices once more…');
    expect(amountBox()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Flip pay and receive tokens' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'DCA' })).toBeDisabled();
  });
});

describe('a swap with something to read stops on the review, as every swap in our pool does', () => {
  const stopsOnReview = async () => {
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    // Nothing reached the wallet: that takes the press on the review.
    await new Promise((r) => setTimeout(r, 300));
    expect(h.submitPrepared).not.toHaveBeenCalled();
  };

  it('when Jupiter could not be asked at all: the page and the review say it was not compared', async () => {
    h.getQuote.mockImplementation(async () => { throw new Error('Quote failed (502)'); });
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(buy).toBeEnabled());
    // The line says what happened, not more: only our pool QUOTED. It does not say no other route exists.
    expect(routeLine()).toMatch(/Only our pool quoted this pair\./);
    expect(routeLine()).not.toMatch(/only route/);
    // The notice stays: what is missing is the comparison, and Try again asks for it.
    expect(screen.getByTestId('solana-quote-unavailable').textContent).toMatch(/Jupiter could not be asked for a quote just now, so our pool was not compared with it\./);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'unreachable' });
    expect(screen.getByText('Jupiter could not be asked just now, so this trade was not compared with it')).toBeInTheDocument();
    expect(screen.queryByText(/no route|only route/)).toBeNull();
    expect(h.submitPrepared).not.toHaveBeenCalled();
    // The press on the review sends it, and a landed swap returns to the form like any other.
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    await waitFor(backOnTheForm);
  });

  it('when the price moved under what the form showed: the new figures are read before anything is signed', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.01'));
    // Both venues fall between the quote on screen and the press. Our pool still wins, at 0.909.
    h.ownOut.value = 909_000n;
    h.getQuote.mockImplementation(async () => jupiterQuote('900000'));
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('a price that stayed inside the slippage still stops on the review: its own minimum is one slippage step lower', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.01'));
    // 1.005: under the 1.01 shown, and above the 1.00495 minimum the form showed.
    h.ownOut.value = 1_005_000n;
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('when a sale for SOL would be paid as wrapped SOL into an account the wallet already had', async () => {
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      const p = preparedSwap(a, 1_010_000n);
      const s = p.summary as Extract<PreparedTx['summary'], { kind: 'venue-swap' }>;
      return { ok: true, prepared: { ...p, summary: { ...s, paysCoin: false, unwrapsWsol: false, wsolHeldBefore: 200_000_000n } } };
    });
    await stopsOnReview();
  });

  it('when the builder left a notice for the trader', async () => {
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      const p = preparedSwap(a, 1_010_000n);
      return { ok: true, prepared: { ...p, summary: { ...p.summary, notices: ['Someone else can close your token account once it is empty.'] } } };
    });
    await stopsOnReview();
    expect(screen.getByText('Someone else can close your token account once it is empty.')).toBeInTheDocument();
  });

  it('when the trade moves the price by 5% or more', async () => {
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      const p = preparedSwap(a, 1_010_000n);
      const s = p.summary as Extract<PreparedTx['summary'], { kind: 'venue-swap' }>;
      return { ok: true, prepared: { ...p, summary: { ...s, quoted: { ...s.quoted, priceImpact: 0.06 } } } };
    });
    await stopsOnReview();
  });

  it('when the priority fee could not be read', async () => {
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      const p = preparedSwap(a, 1_010_000n);
      return { ok: true, prepared: { ...p, fees: { ...p.fees, priorityFeeRead: false } } };
    });
    await stopsOnReview();
  });
});

describe('endings that need nothing read return to the form by themselves', () => {
  it('a decline in the wallet: one line, the amount still typed, Buy live again', async () => {
    h.submitPrepared.mockImplementation(async () => ({ status: 'not-sent', stage: 'sign', message: 'You cancelled in your wallet. Nothing was sent.' }));
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: 'You cancelled in your wallet. Nothing was sent.' }));
    await waitFor(backOnTheForm);
    expect(amountBox().value).toBe('0.1');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Buy BAYLA' })).toBeEnabled());
    expect(getActivity(USER.toBase58())).toEqual([]);
  });

  it('a wallet that changed the transaction is NOT a decline: its card stays, with the reason', async () => {
    const reason = 'Blocked after your wallet changed it: an instruction was added. Nothing was sent.';
    h.submitPrepared.mockImplementation(async () => ({ status: 'not-sent', stage: 'sign', message: reason }));
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    const card = await screen.findByTestId('tx-outcome', {}, { timeout: 20_000 });
    expect(card.getAttribute('data-status')).toBe('not-sent');
    expect(card.textContent).toContain(reason);
    expect(h.toast.info).not.toHaveBeenCalledWith('Not sent', expect.anything());
  });

  it('a swap the network refused keeps its card: that one has a reason to read', async () => {
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return { status: 'reverted', signature: SIG, reason: 'The price moved past your limit.' };
    });
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    const card = await screen.findByTestId('tx-outcome', {}, { timeout: 20_000 });
    expect(card.getAttribute('data-status')).toBe('reverted');
    expect(h.toast.success).not.toHaveBeenCalled();
  });
});

describe('what Jupiter would PAY, not only what it quotes: the site fee it cannot take on some routes', () => {
  // On BAYLA's Jupiter route the site fee cannot be taken (Jupiter's own 6014), so the
  // site sends Jupiter's no-fee transaction, which pays about 0.5% more than the
  // fee-bearing quote on screen. Our pool is held to THAT figure.
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  const feeQuote = () => ({ ...jupiterQuote('1005000'), platformFee: { amount: '5000', feeBps: 50 } });
  const noFeeQuote = () => jupiterQuote('1012000');
  beforeEach(() => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? noFeeQuote() : feeQuote()));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
  });

  it('our pool beats the fee-bearing quote but not the no-fee route Jupiter would really send: nothing is built, and the next Buy sends Jupiter’s', async () => {
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    const buy = await readyToBuy();
    // On screen our pool (1.01) is ahead of the quote that carries the fee (1.005).
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    // One line says the route changed, and the form is back with the new route on it: no card to dismiss.
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(backOnTheForm);

    // The no-fee quote is on screen now, the line names Jupiter, and it stays so.
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    expect(receive()).toBe('1.012');
    expect(screen.getByTestId('site-fee-value').textContent).toBe('None on this route');
    await new Promise((r) => setTimeout(r, 700));
    expect(routeLine()).toMatch(/Jupiter pays/);

    // Buy again: Jupiter's no-fee transaction is the one the wallet is asked for.
    h.toast.error.mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }));
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    const signed = h.sendTransaction.mock.calls[0]![0] as { message: { compiledInstructions: { data: Uint8Array }[] } };
    expect(signed.message.compiledInstructions[0]!.data[0]).toBe(2);
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
  });

  it('where Jupiter’s fee-bearing transaction would run, our pool is held to that quote, and Jupiter’s is never sent', async () => {
    h.simulateSwap.mockResolvedValue(OK);
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'quoted', out: 1_005_000n, when: 'now' });
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('Jupiter was shown: our pool is compared with the transaction about to be signed, the no-fee one included', async () => {
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    // 1.008: above the fee-bearing quote now on screen? No: the page shows 1.005 and our pool 1.004.
    h.ownOut.value = 1_004_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    // By the click our pool pays 1.008: more than the fee-bearing quote, less than the no-fee route (1.012).
    h.ownOut.value = 1_008_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
  });
  it('where Jupiter’s fee-bearing transaction fails its test run (not 6014) under our pool’s figure, our pool is still held to Jupiter’s quote: never to "no route", never to nothing', async () => {
    h.simulateSwap.mockResolvedValue({ ok: false, reason: 'custom program error: 0x1771', jupiterIncorrectTokenProgram: false });
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    await waitFor(() => expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    // The fee-bearing build was test-run once and refused: that is the branch held here.
    expect(h.simulateSwap).toHaveBeenCalledTimes(1);
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'quoted', out: 1_005_000n, when: 'now' });
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('Jupiter could not be asked at the press, and our pool fell under its last quote', () => {
  it('one line says so, never "Jupiter now pays more", and the form is back with nothing sent', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    h.getQuote.mockImplementation(async () => { throw new Error('Quote unavailable (502)'); });
    h.ownOut.value = 990_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.underLastQuote }), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(backOnTheForm);
    expect(amountBox().value).toBe('0.1');
  });
});

describe('swaps in our own pools switched off', () => {
  it('the line says our pool quoted more and that the swap goes through Jupiter; the swap code is never fetched', async () => {
    h.on.value = false;
    const buy = await readyToBuy();
    await waitFor(() =>
      expect(routeLine()).toMatch(/Our own pool quotes 1% more output than Jupiter, but a swap in it cannot be prepared here right now \(swaps in our own pools are switched off for now\), so this swap executes via Jupiter\./),
    );
    expect(receive()).toBe('1');
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.loads.value).toBe(0);
  });
});

describe('our own pool pays one raw unit less: the trade is Jupiter’s', () => {
  it('Buy sends Jupiter’s transaction, and no swap in our pool is prepared', async () => {
    h.ownOut.value = 999_999n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays under 0\.001% more than our pool\./));
    expect(receive()).toBe('1');
    expect(screen.queryByTestId('own-pool-fee')).toBeNull();
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(h.buildSwapTransaction).toHaveBeenCalledTimes(1);
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(screen.queryByText('Review your swap')).toBeNull();
  });
});

// Jupiter's test run runs through our own RPC: when it cannot run press after press, the
// fault is likely ours, and one of our pools that quotes the trade is offered (D2).
describe('Jupiter’s test run cannot run twice in a row, and our pool quotes the trade', () => {
  it('the second press offers our pool’s review; the review says why, and only "Sign in wallet" asks the wallet', async () => {
    h.ownOut.value = 990_000n;
    h.simulateSwap.mockRejectedValue(new Error('simulateTransaction: HTTP 429'));
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('Swap not checked', { description: NOT_TEST_RUN_COPY }));
    expect(screen.queryByTestId('solana-own-offer')).toBeNull();
    await waitFor(() => expect(buy).toBeEnabled());
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenLastCalledWith('Swap not checked', { description: CHECK_KEEPS_FAILING }));
    const offer = await screen.findByTestId('solana-own-offer');
    expect(offer.textContent).toBe(OWN_POOL_REVIEW_OFFER);
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    fireEvent.click(offer);
    expect(await screen.findByText('Review your swap')).toBeInTheDocument();
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'unchecked', out: 1_000_000n });
    expect(await screen.findByText(/Jupiter quoted 1\.01% more, but its transaction for this trade could not be test-run on our side, so it was not sent/)).toBeInTheDocument();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });
});

describe('the route is held again when Buy is pressed', () => {
  it('our pool was shown, and Jupiter now pays more: nothing is built, one line says why, and the form shows the new route', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    // Jupiter's price moves past our pool's between the quote on screen and the click.
    h.getQuote.mockImplementation(async () => jupiterQuote('1010001'));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    // Jupiter's transaction was built and test-run before it was called the better route, and never sent.
    expect(h.buildSwapTransaction).toHaveBeenCalledTimes(1);
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(backOnTheForm);
    expect(amountBox().value).toBe('0.1');
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    // The words tell the trader what to do on the form they are now looking at.
    expect(OWN_ROUTE_COPY.routeMoved).not.toMatch(/Start over/);
    expect(OWN_ROUTE_COPY.poolGone).not.toMatch(/Start over/);
    // The button may read Sell: no sentence here names it Buy.
    for (const line of Object.values(OWN_ROUTE_COPY)) expect(line).not.toMatch(/\bBuy\b/);
  });

  it('Jupiter was shown, and our pool now pays at least as much: nothing is sent, and the page shows the new route', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    // The pool is read again at the click, and it has moved to a tie.
    h.ownOut.value = 1_000_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }));
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool matches Jupiter, so the trade stays here/));
  });

  it('Buy pressed while our pool was still being read: it is read before anything is sent, and takes the trade it wins', async () => {
    // The first read of our pools never answers; Jupiter's quote lands and Buy is live.
    h.readVenuePools.mockImplementationOnce(() => new Promise(() => {}));
    const buy = await readyToBuy({ poolsAnswer: false });
    expect(routeLine()).toMatch(/Checking our pools/);
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }));
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
  });

  it('a read of our pool that hangs at the click does not hold the trade: Jupiter’s goes ahead as shown', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    h.readVenuePools.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 30_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });

  it('Jupiter was shown and still pays more at the click: its transaction is sent', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    const reads = h.readVenuePools.mock.calls.length;
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    // Our pool WAS read again before that: the route was checked, not assumed.
    expect(h.readVenuePools.mock.calls.length).toBe(reads + 1);
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });
});

describe('when a swap in our pool cannot be prepared here', () => {
  it('the trade goes through Jupiter, and the line says the pool quoted more', async () => {
    h.readSwapGate.mockImplementation(async () => ({ kind: 'blocked', reason: 'unreadable', detail: 'Could not read the pool program: HTTP 502' }));
    const buy = await readyToBuy();
    await waitFor(() =>
      expect(routeLine()).toMatch(
        /Our own pool quotes 1% more output than Jupiter, but a swap in it cannot be prepared here right now \(the pool program could not be checked\), so this swap executes via Jupiter\./,
      ),
    );
    // The figure on the page is the one the trader will get: Jupiter's.
    expect(receive()).toBe('1');
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });
});

describe('a swap in our pool that was sent and not confirmed', () => {
  it('holds the screen with its card, is kept in the activity list, clears the form, and holds the next buy after a reload', async () => {
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return { status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' };
    });
    const buy = await readyToBuy();
    fireEvent.click(buy);
    await signOnReview();
    // This ending is never passed over: the swap may still land, so the card stays until it is read.
    expect(await screen.findByText('Sent, not confirmed yet. Do not retry until you check.', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG, summary: 'Sent, not confirmed: ≈1.01 BAYLA with 0.1 SOL, in our own pool' });
    // The note is the signing wallet's, where every tab of the site reads it.
    expect(readPendingTrades(MY_NOTES)).toEqual([expect.objectContaining({ kind: 'venue-swap', signature: SIG })]);
    expect(localStorage.getItem(MY_NOTES)).not.toBeNull();

    // A reload: the note is found, said, and Buy is held until it is checked.
    cleanup();
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    expect(await screen.findByTestId('venue-swap-pending')).toBeInTheDocument();
    expect(screen.getByText(SIG)).toBeInTheDocument();
    expect(amountBox().value).toBe('');
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const again = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(receive()).toBe('1.01'));
    expect(again).toBeDisabled();
  });

  it('"I checked my wallet: start over" also turns Buy back on, in one press, and says it does not cancel the swap', async () => {
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return { status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' };
    });
    fireEvent.click(await readyToBuy());
    await signOnReview();
    const startOver = await screen.findByRole('button', { name: 'I checked my wallet: start over' }, { timeout: 20_000 });
    expect(screen.getByText(HOLD_DISMISS_MEANS)).toBeInTheDocument();
    fireEvent.click(startOver);
    await waitFor(() => expect(screen.queryByTestId('tx-outcome')).toBeNull());
    // No hold card in its place: that would be a second press.
    expect(screen.queryByTestId('venue-swap-pending')).toBeNull();
    expect(readPendingTrades(MY_NOTES)).toEqual([]);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(buy).toBeEnabled());
  });
});

describe('a swap this wallet sends in another tab while a press here is under way', () => {
  const OTHER_TAB_SIG = '4'.repeat(88);
  /** Another tab sends from the same wallet: its note, and the event that tells this tab (unless it has not arrived yet). */
  const otherTabSends = (o: { heard?: boolean } = {}) => {
    savePendingTrade(MY_NOTES, { kind: 'jupiter-swap', signature: OTHER_TAB_SIG, lastValidBlockHeight: 99 });
    if (o.heard !== false) act(() => { window.dispatchEvent(new StorageEvent('storage', { key: MY_NOTES })); });
  };

  it('a review of a swap in our pool, open here, closes: the hold card shows, and its Sign is gone', async () => {
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    otherTabSends();
    expect(await screen.findByTestId('venue-swap-pending')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: HELD_NOT_SENT });
    expect(screen.getByRole('button', { name: 'Buy BAYLA' })).toBeDisabled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('a Sign pressed before this tab has heard of the other swap stops before the wallet', async () => {
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    otherTabSends({ heard: false });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: HELD_NOT_SENT }));
    expect(h.submitPrepared).not.toHaveBeenCalled();
    // Back on the form as typed, held by the other swap's card.
    await waitFor(backOnTheForm);
    expect(await screen.findByTestId('venue-swap-pending')).toBeInTheDocument();
    expect(amountBox().value).toBe('0.1');
  });

  it('a press through Jupiter, between Buy and the wallet when the other swap is sent, never reaches the wallet', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    let release: (v: string) => void = () => {};
    h.buildSwapTransaction.mockImplementation(() => new Promise<string>((res) => { release = res; }));
    fireEvent.click(buy);
    await waitFor(() => expect(h.buildSwapTransaction).toHaveBeenCalledTimes(1));
    otherTabSends();
    expect(await screen.findByTestId('venue-swap-pending')).toBeInTheDocument();
    await act(async () => { release(JUPITER_TX); });
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: HELD_NOT_SENT }));
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(amountBox().value).toBe('0.1');
  });
});

describe('a swap in our pool that the chain answers after the wallet changed', () => {
  const OTHER = OTHER_WALLET;

  /** Press Buy, let the swap be sent, and hold the chain's answer until `finish`. */
  async function sentAndHeld() {
    let finish: (o: { status: 'confirmed'; signature: string; slot: number }) => void = () => {};
    h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
      deps?.onSent?.(SIG, p.lastValidBlockHeight);
      return new Promise((res) => { finish = res; });
    });
    const r = render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' });
    await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
    await waitFor(() => expect(buy).toBeEnabled());
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    return { r, finish: () => finish({ status: 'confirmed', signature: SIG, slot: 7 }) };
  }

  it('is recorded for the wallet that signed it, not the one connected when it lands', async () => {
    const { r, finish } = await sentAndHeld();
    live.publicKey = OTHER;
    r.rerender(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    finish();
    await waitFor(() => expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG, summary: 'Bought ≈1.01 BAYLA with 0.1 SOL, in our own pool' }));
    expect(getActivity(OTHER.toBase58())).toEqual([]);
  });

  it('a wallet that connects after the page first drew: its swap is recorded for it, not for the wallet the page first saw', async () => {
    // The page draws for one wallet, and the signer connects afterwards. A record read from
    // the wallet of the first draw (a callback that never follows the wallet) lands on the wrong one.
    live.publicKey = OTHER;
    const r = render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await screen.findByLabelText('Amount of SOL to pay');
    live.publicKey = USER;
    r.rerender(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' });
    await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
    await waitFor(() => expect(buy).toBeEnabled());
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG, summary: 'Bought ≈1.01 BAYLA with 0.1 SOL, in our own pool' }));
    expect(getActivity(OTHER.toBase58())).toEqual([]);
  });

  it('with the wallet gone, it is still recorded and the form is still cleared', async () => {
    const { r, finish } = await sentAndHeld();
    live.publicKey = null;
    r.rerender(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    finish();
    await waitFor(() => expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG }));
    await waitFor(() => expect(amountBox().value).toBe(''));
  });

  it('the balance it was paid from is read again once it lands', async () => {
    const reads = vi.spyOn(connection, 'getBalance');
    const { finish } = await sentAndHeld();
    const before = reads.mock.calls.length;
    finish();
    await waitFor(() => expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG }));
    await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
    reads.mockRestore();
  });
});

describe('a venue read that failed, or has not answered yet, is not the page’s answer', () => {
  // The venue read is cached in module scope (useSolanaRoute.ts): an earlier test's live
  // answer would stand in for this visit's. Each case loads the page as a new visit does.
  async function freshPageWithAmount() {
    vi.resetModules();
    const { default: Page } = await import('./SolanaSwapPage');
    render(<MemoryRouter><Page /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(buy).toBeEnabled());
    return buy;
  }
  const LIVE = { kind: 'live', programId: PROGRAM, config: TIER1_CONFIG };
  /** Settled once the press has done its one thing: changed the route, or sent Jupiter's transaction. */
  const pressAnswered = () => expect(h.toast.error.mock.calls.length + h.sendTransaction.mock.calls.length).toBeGreaterThan(0);

  it('one failed read at load: Buy reads the venue again, our pool takes the trade it wins, and Jupiter’s is never sent', async () => {
    const down = { value: true };
    h.readVenue.mockImplementation(async () => (down.value ? { kind: 'unreadable', detail: 'getAccountInfo: HTTP 429' } : LIVE));
    const buy = await freshPageWithAmount();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool could not be quoted/));
    expect(receive()).toBe('1');
    // The proxy answers again; the trader presses Buy on the page as it stands.
    down.value = false;
    fireEvent.click(buy);
    await waitFor(pressAnswered);
    expect(h.sendTransaction.mock.calls.length, 'Jupiter transactions sent').toBe(0);
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins });
    // The venue found live at the press is the page's venue from then on: the line, the
    // figure and the next press are our pool's, not one more round of "Route changed".
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter/));
    expect(receive()).toBe('1.01');
    await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
    const again = screen.getByRole('button', { name: 'Buy BAYLA' });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await signOnReview();
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect(h.sendTransaction.mock.calls.length, 'Jupiter transactions sent').toBe(0);
  });

  it('one failed read at load: the next amount asks the venue again, and the line and the figure are our pool’s', async () => {
    const down = { value: true };
    h.readVenue.mockImplementation(async () => (down.value ? { kind: 'unreadable', detail: 'getAccountInfo: HTTP 502' } : LIVE));
    await freshPageWithAmount();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool could not be quoted/));
    down.value = false;
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter/));
    expect(receive()).toBe('1.01');
  });

  it('Buy pressed before the venue has answered: the venue and our pools are read before anything is sent', async () => {
    let answer: (v: unknown) => void = () => {};
    h.readVenue.mockImplementation(() => new Promise((r) => { answer = r; }));
    const buy = await freshPageWithAmount();
    // The page says "whichever pays more" meanwhile: the line under the quote does not go blank.
    expect.soft(screen.queryByTestId('solana-route-line'), 'route line while the venue is being read').not.toBeNull();
    fireEvent.click(buy);
    // The venue answers while the press is held, well inside its 4 s bound.
    await new Promise((r) => setTimeout(r, 300));
    answer(LIVE);
    await waitFor(pressAnswered);
    expect(h.sendTransaction.mock.calls.length, 'Jupiter transactions sent').toBe(0);
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter/));
  });
});

describe('a note found on arrival, with the swap code not loaded', () => {
  it('“Check again” answers: the status line says what became of the check, and the note stays', async () => {
    savePendingTrade(MY_NOTES, { kind: 'venue-swap', signature: SIG, lastValidBlockHeight: 1_000 }, Date.now() - 5_000);
    h.loadFails.value = true;
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    const card = await screen.findByTestId('venue-swap-pending');
    // The check on arrival answers first: the swap code did not load.
    await waitFor(() => expect(within(card).getByRole('status').textContent).toMatch(/^Could not check just now/));
    const before = h.loads.value;
    fireEvent.click(within(card).getByRole('button', { name: 'Check again' }));
    // Well before the 15 s retry of the load: the press itself asks again, and answers.
    await waitFor(() => expect(h.loads.value).toBeGreaterThan(before), { timeout: 3_000 });
    await waitFor(() => expect(within(card).getByRole('status').textContent).toMatch(/^Could not check just now/), { timeout: 3_000 });
    expect(screen.getByTestId('venue-swap-pending')).toBeInTheDocument();
    expect(screen.getByText(SIG)).toBeInTheDocument();
  });
});

describe('while Jupiter’s transaction is at the wallet, the page describes Jupiter’s trade', () => {
  /** What the page says while the wallet holds a transaction: the figure, the fee row, the footer, any word of our pool. */
  const atWallet = () => ({
    receive: receive(),
    ownFeeRow: screen.queryByTestId('own-pool-fee') !== null,
    footer: screen.getByTestId('swap-footer').textContent,
    saysOurPool: screen.queryAllByText(/Our pool pays|Our pool matches|via our pool/).length > 0,
  });
  const jupiters = (s: ReturnType<typeof atWallet>, figure: string) => {
    expect(s).toMatchObject({ receive: figure, ownFeeRow: false, saysOurPool: false });
    expect(s.footer).not.toBe('No platform fee on a swap in our own pool.');
  };

  it.each([
    ['a pair that carries the site fee', true],
    ['a pair with no site fee', false],
  ])('%s: Jupiter’s re-quote at the press is not set against an older read of our pool', async (_name, fee) => {
    h.carriesFee.value = fee;
    h.ownOut.value = 997_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    expect(receive()).toBe('1');
    // At the press Jupiter re-quotes 0.996 (inside the 0.5% slippage), and our pool's read hangs.
    h.getQuote.mockImplementation(async () => jupiterQuote('996000'));
    h.readVenuePools.mockImplementation(() => new Promise(() => {}));
    h.buildSwapTransaction.mockImplementation(() => new Promise((r) => setTimeout(() => r(JUPITER_TX), 150)));
    const seen: ReturnType<typeof atWallet>[] = [];
    h.sendTransaction.mockImplementation(() => { seen.push(atWallet()); return new Promise(() => {}); });
    shownQuoteIsOld();
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 30_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 300));
    seen.push(atWallet());
    for (const s of seen) jupiters(s, '0.996');
  });

  it('a read of our pool that lands after the press went ahead does not change what the page says', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    let land!: (v: unknown) => void;
    h.readVenuePools.mockImplementation(() => new Promise((r) => { land = r; }));
    h.sendTransaction.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 30_000 });
    // The read the press gave up on lands now, with our pool ahead, while the wallet holds Jupiter's transaction.
    const quotes = h.quoteVenuePools.mock.calls.length;
    h.ownOut.value = 1_010_000n;
    land({ kind: 'ok' });
    await waitFor(() => expect(h.quoteVenuePools.mock.calls.length).toBeGreaterThan(quotes));
    await new Promise((r) => setTimeout(r, 300));
    jupiters(atWallet(), '1');
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });
});

describe('a press asks Jupiter only what it must: the site’s key is one request a second for every visitor', () => {
  const defer = <T,>() => { let release: (v: T) => void = () => {}; const p = new Promise<T>((r) => { release = r; }); return { p, release }; };
  /** Jupiter on screen, and the quote the form shows: the last one Jupiter answered. */
  async function jupiterOnScreen() {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    const shown = (await h.getQuote.mock.results.at(-1)!.value) as JupiterQuote;
    return { buy, shown, asked: h.getQuote.mock.calls.length };
  }
  /** How many quotes Jupiter had been asked for each time the wallet was asked to sign. */
  function quotesAtWallet(...answers: Array<() => Promise<string>>) {
    const at: number[] = [];
    for (const answer of answers) h.sendTransaction.mockImplementationOnce(() => { at.push(h.getQuote.mock.calls.length); return answer(); });
    return at;
  }
  const builtFrom = (i: number) => (h.buildSwapTransaction.mock.calls[i]![0] as { quote: JupiterQuote }).quote;

  it('a quote seconds old is built as shown: Jupiter is not asked for another', async () => {
    const { buy, shown, asked } = await jupiterOnScreen();
    const at = quotesAtWallet(async () => SIG);
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(at).toEqual([asked]);
    expect(builtFrom(0)).toBe(shown);
  });

  it('a quote a minute old is asked for again before it is built', async () => {
    const { buy, shown, asked } = await jupiterOnScreen();
    const at = quotesAtWallet(async () => SIG);
    shownQuoteIsOld();
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(at).toEqual([asked + 1]);
    expect(builtFrom(0)).not.toBe(shown);
  });

  it('one press per quote: after a decline in the wallet, the next press asks Jupiter again', async () => {
    const { buy, shown, asked } = await jupiterOnScreen();
    const at = quotesAtWallet(async () => { throw new Error('User rejected the request.'); }, async () => SIG);
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: DECLINED_IN_WALLET }));
    const again = screen.getByRole('button', { name: 'Buy BAYLA' });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(2));
    expect(at).toEqual([asked, asked + 1]);
    expect(builtFrom(0)).toBe(shown);
    expect(builtFrom(1)).not.toBe(shown);
  });

  it.each([
    ['a pair with no site fee', false],
    ['a pair that carries the site fee', true],
  ])('%s: our pools are read again at the click, while Jupiter is still being asked', async (_name, fee) => {
    h.carriesFee.value = fee;
    const { buy, asked } = await jupiterOnScreen();
    shownQuoteIsOld();
    const fresh = defer<JupiterQuote>();
    h.getQuote.mockImplementationOnce(() => fresh.p);
    const reads = h.readVenuePools.mock.calls.length;
    const readsAtWallet: number[] = [];
    h.sendTransaction.mockImplementationOnce(async () => { readsAtWallet.push(h.readVenuePools.mock.calls.length); return SIG; });
    fireEvent.click(buy);
    await waitFor(() => expect(h.getQuote).toHaveBeenCalledTimes(asked + 1));
    // Jupiter has not answered the press, and our pools are being read already.
    await waitFor(() => expect(h.readVenuePools).toHaveBeenCalledTimes(reads + 1));
    fresh.release(jupiterQuote('1000000'));
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    // That one read is the one the route was held on: none more before the wallet.
    expect(readsAtWallet).toEqual([reads + 1]);
  });

  it('the pair’s USD prices are the read every visitor shares, except in USD mode, where they size the trade', async () => {
    const pairReads = () => vi.mocked(getUsdPrices).mock.calls.filter(([ids]) => ids.join() === `${SOL_MINT},${BAYLA_MINT}`);
    // USD mode is offered once SOL's price is in hand.
    h.prices.value = { [SOL_MINT]: 150 };
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(pairReads().length).toBeGreaterThan(0));
    expect(pairReads().map((c) => c[2])).toEqual(pairReads().map(() => ({ shared: true })));
    const usd = await screen.findByRole('button', { name: '$ USD' });
    await waitFor(() => expect(usd).toBeEnabled());
    const before = pairReads().length;
    fireEvent.click(usd);
    await waitFor(() => expect(pairReads().length).toBeGreaterThan(before));
    expect(pairReads().at(-1)![2]).toEqual({ shared: false });
  });
});

describe('Buy pressed while our pools are still being read, on a slow network', () => {
  it('a read that has not answered is not a comparison our pool lost: Jupiter’s transaction is not sent', async () => {
    // Every read of our pools takes 5 s; our pool pays 1.01 against Jupiter's 1. The wallet does not answer.
    h.readVenuePools.mockImplementation(() => new Promise((r) => setTimeout(() => r({ kind: 'ok' }), 5_000)));
    h.sendTransaction.mockImplementation(() => new Promise(() => {}));
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '0.1' } });
    await waitFor(() => expect(routeLine()).toMatch(/Checking our pools/), { timeout: 20_000 });
    // The swap's action button, whatever it says and whether or not it is held.
    fireEvent.click(document.querySelector('button.btn-primary') as HTMLButtonElement);
    // The first read lands with our pool ahead; then the press's own read has had its 5 s.
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/), { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
  });
});

describe('a press reads the pool it shows straight from the chain', () => {
  it('the press’s read of our pools names the pool on screen, so a pool index that does not answer cannot hide it', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    const before = h.readVenuePools.mock.calls.length;
    fireEvent.click(buy);
    await waitFor(() => expect(h.readVenuePools.mock.calls.length).toBeGreaterThan(before));
    const opts = h.readVenuePools.mock.calls.at(-1)![3] as { also?: readonly string[] };
    expect(opts.also).toContain(POOL);
  });
});

describe('a read of our pools at the press that did not finish is never "Jupiter pays more"', () => {
  // Our pool A sits at its own address, which only the pool index names; B is at the
  // standard address and is read whatever the index says. Modelled as findPools reads:
  // A is read when the index names it, or when the caller hands it in (`also`).
  const A = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
  const B = POOL;
  const index = { up: true };
  function poolsAt(outBy: Map<string, bigint>) {
    h.readVenuePools.mockImplementation(async (_rpc: unknown, _in: string, _out: string, opts?: { also?: readonly string[] }) => {
      const read = [B, ...(index.up || opts?.also?.includes(A) ? [A] : [])];
      return { kind: 'ok', tokenMint: BAYLA_MINT, quote: SOL_QUOTE, pools: read.map((address) => ({ address })), complete: index.up, tokenProblem: null, chainNow: null };
    });
    h.quoteVenuePools.mockImplementation((r: { pools?: { address: string }[]; complete?: boolean }) => {
      const candidates = (r.pools ?? []).flatMap((v) => {
        const out = outBy.get(v.address);
        if (out === undefined) return [];
        const c = ownCandidate(out);
        return [{ ...c, poolAddress: v.address, view: { ...c.view, address: v.address } }];
      });
      return candidates.length ? { state: 'quoted', candidates } : { state: r.complete ? 'absent' : 'error', candidates: [] };
    });
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => ({ ok: true, prepared: preparedSwap(a, outBy.get(a.pool.toBase58()) ?? 0n) }));
  }
  const builtIn = () => h.prepareVenueSwap.mock.calls.map((c) => (c[2] as VenueSwapArgs).pool.toBase58());
  beforeEach(() => {
    index.up = true;
  });

  it('the pool on screen went unread at the press: the trader is not told Jupiter pays more, and nothing is sent through Jupiter', async () => {
    poolsAt(new Map([[A, 1_010_000n], [B, 990_000n]]));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    // From here the pool index answers 429 or 502.
    index.up = false;
    fireEvent.click(buy);
    // Either the press ends on a line, or the swap is built and stops on its review, where Sign sends it.
    const signNow = () => screen.queryAllByRole('button', { name: 'Sign in wallet' });
    await waitFor(() => expect(h.toast.error.mock.calls.length + signNow().length).toBeGreaterThan(0), { timeout: 20_000 });
    if (signNow().length) fireEvent.click(signNow()[0]!);
    expect(h.toast.error.mock.calls.map((c) => (c[1] as { description?: string } | undefined)?.description)).not.toContain(OWN_ROUTE_COPY.routeMoved);
    expect(builtIn().every((p) => p === A)).toBe(true);
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(backOnTheForm);
    // A swap that went through clears the form, and the line with it.
    const lineNow = () => (screen.queryAllByText('Route').length ? routeLine() : '');
    await waitFor(() => expect(lineNow()).not.toMatch(/Comparing our pools/));
    // Nor does the line say our pool lost when the pool that won was not read.
    expect(lineNow()).not.toMatch(/Jupiter pays .* more than our pool/);
  });

  it('a pool that pays less than the one on screen is never taken because the one on screen went unread', async () => {
    // B beats Jupiter, A beats B: A is the route on screen.
    poolsAt(new Map([[A, 1_010_000n], [B, 1_005_000n]]));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    index.up = false;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error.mock.calls.length + h.prepareVenueSwap.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(builtIn()).not.toContain(B);
  });

  it('after an ending (a wallet that says no), with the index down, the pool on screen is still read by its address', async () => {
    poolsAt(new Map([[A, 1_010_000n], [B, 990_000n]]));
    h.submitPrepared.mockImplementationOnce(async () => ({ status: 'not-sent', stage: 'sign', message: DECLINED_IN_WALLET }));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    index.up = false;
    const beforePress = h.readVenuePools.mock.calls.length;
    fireEvent.click(buy);
    await signOnReview();
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('Not sent', { description: DECLINED_IN_WALLET }));
    await waitFor(backOnTheForm);
    // The press reads our pools, and the ending drops the held read and reads them again, the
    // index still down: that read names the pool on screen by its address.
    await waitFor(() => expect(h.readVenuePools.mock.calls.length).toBeGreaterThanOrEqual(beforePress + 2));
    expect((h.readVenuePools.mock.calls.at(-1)![3] as { also?: readonly string[] }).also).toContain(A);
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }));
    await waitFor(() => expect(h.prepareVenueSwap).toHaveBeenCalledTimes(2), { timeout: 20_000 });
    expect(builtIn()).toEqual([A, A]);
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('a read that could not read our pools forgets none of the pools on screen', async () => {
    poolsAt(new Map([[A, 1_010_000n], [B, 990_000n]]));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
    // The press's read and the re-read after it cannot read our pools at all; then the index goes down.
    const ok = h.readVenuePools.getMockImplementation()!;
    const quoteOk = h.quoteVenuePools.getMockImplementation()!;
    h.readVenuePools.mockImplementation(async () => ({ kind: 'unread', detail: 'HTTP 502' }));
    h.quoteVenuePools.mockImplementation(() => ({ state: 'error', candidates: [] }));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.poolGone }), { timeout: 20_000 });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool could not be quoted this time/), { timeout: 20_000 });
    h.readVenuePools.mockImplementation(ok);
    h.quoteVenuePools.mockImplementation(quoteOk);
    h.toast.error.mockClear();
    index.up = false;
    // Jupiter is on screen now; the press reads our pools again, and names the one that quoted.
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }));
    await waitFor(() => expect(h.toast.error.mock.calls.length + h.sendTransaction.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins });
  });
});

describe('a search of our pools that did not finish is never "cannot be traded", and Buy checks again', () => {
  // A pool that can never trade holds the standard address (the trap in lp/poolFinder.ts),
  // so ours sits at its own address, which only the pool index names. The real
  // quoteVenuePools judges what was read.
  const A = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
  const index = { up: false };
  const view = (address: string, vaultsFrozen: boolean) => ({
    address, origin: address === POOL ? 'standard' : 'other', config: TIER1_CONFIG, snapshot: { pool: { enableCreatorFee: false } }, vaultsFrozen, quote: SOL_QUOTE, tokenMint: BAYLA_MINT,
  });
  beforeEach(async () => {
    index.up = false;
    const real = await vi.importActual<typeof import('../lib/solana/swap/venuePools')>('../lib/solana/swap/venuePools');
    h.quoteVenuePools.mockImplementation(real.quoteVenuePools);
    h.readVenuePools.mockImplementation(async () => ({
      kind: 'ok', tokenMint: BAYLA_MINT, quote: SOL_QUOTE, tokenProblem: null, chainNow: null,
      pools: [view(POOL, true), ...(index.up ? [view(A, false)] : [])],
      complete: index.up,
    }));
  });
  const settled = () => waitFor(() => {
    expect(routeLine()).toMatch(/^RouteJupiter\./);
    expect(routeLine()).not.toMatch(/Checking our pools/);
  });

  it('the index did not answer and the only pool read is frozen: the line says ours could not be quoted, not that it cannot be traded', async () => {
    await readyToBuy({ poolsAnswer: false });
    await settled();
    expect(routeLine()).toMatch(/Our pool could not be quoted this time\./);
    expect(routeLine()).not.toMatch(/cannot be traded/);
  });

  it('Buy reads our pools again, and moves the trade to the pool the index names once it answers', async () => {
    const buy = await readyToBuy({ poolsAnswer: false });
    await settled();
    index.up = true;
    const reads = h.readVenuePools.mock.calls.length;
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.readVenuePools.mock.calls.length).toBeGreaterThan(reads);
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./));
  });
});

describe('"No route" only after our pools were found to have nothing', () => {
  async function typed() {
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    await waitFor(() => expect(h.getQuote).toHaveBeenCalled());
    await waitFor(() => expect(h.quoteVenuePools).toHaveBeenCalled());
  }
  const cta = () => (document.querySelector('button.btn-primary') as HTMLButtonElement).textContent;

  it('Jupiter has no route and our pools could not be read: not "No route", the line says which, and Try again reads our pools again', async () => {
    h.getQuote.mockImplementation(async () => { throw new NoRouteError(); });
    h.ownOut.value = null;
    await typed();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool could not be quoted this time, and Jupiter has no route for this pair and amount\./));
    expect(screen.queryByText('No route for this pair / amount.')).toBeNull();
    // A quote that could not be had, never a verdict that it is not available here.
    expect(cta()).toBe('Quote unavailable');
    const reads = h.readVenuePools.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(h.readVenuePools.mock.calls.length).toBeGreaterThan(reads));
  });

  it('Jupiter has no route and our pool quoted but cannot be sent here: not "No route"', async () => {
    h.getQuote.mockImplementation(async () => { throw new NoRouteError(); });
    h.readSwapGate.mockImplementation(async () => ({ kind: 'blocked', reason: 'unreadable', detail: 'HTTP 502' }));
    await typed();
    await waitFor(() => expect(routeLine()).toMatch(/cannot be prepared here right now/));
    expect(screen.queryByText('No route for this pair / amount.')).toBeNull();
    expect(cta()).toBe('Not available here right now');
  });

  it('Jupiter has no route and we have no pool for the pair: "No route" is the finding', async () => {
    h.getQuote.mockImplementation(async () => { throw new NoRouteError(); });
    h.quoteVenuePools.mockImplementation(() => ({ state: 'absent', candidates: [] }));
    await typed();
    await waitFor(() => expect(screen.getByText('No route for this pair / amount.')).toBeInTheDocument());
    expect(cta()).toBe('No route');
    expect(routeLine()).toMatch(/We have no pool for this pair, and Jupiter has no route for this pair and amount\./);
  });

  it('Jupiter could not be asked and our pool quoted but cannot be sent here: not "it cannot fill"', async () => {
    h.getQuote.mockImplementation(async () => { throw new Error('Quote unavailable (502)'); });
    h.readSwapGate.mockImplementation(async () => ({ kind: 'blocked', reason: 'unreadable', detail: 'HTTP 502' }));
    await typed();
    // Only what would let a trade go: a blocked swap in our pool may not clear by itself.
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter could not be asked for a quote just now, so nothing can be sent until Jupiter answers or a swap in our pool can be prepared here\./));
    expect(routeLine()).not.toMatch(/cannot fill/);
  });
});

describe('a Jupiter transaction refused by its own test run pays nothing: our pool is not turned away for it', () => {
  // Jupiter quotes more than our pool at the press, but the transaction this site would
  // send for that quote fails its test run, so the site would never send it (handleSwap:
  // "Swap would fail"). It is no better route: the trade stays in our pool.
  const REFUSED = { ok: false, reason: 'custom program error: 0x1771', jupiterIncorrectTokenProgram: false };
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const withFee = (out: string) => ({ ...jupiterQuote(out), platformFee: { amount: '5000', feeBps: 50 } });
  const staysInOurPool = async () => {
    await waitFor(() => expect(h.prepareVenueSwap.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    // Never "Jupiter now pays more ... take the better route": that route is refused.
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    const a = h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs;
    expect(a.pool.toBase58()).toBe(POOL);
    // Jupiter did answer: what failed was its transaction, never "no route". Its quote
    // (1.02 here, each time) is carried, so the review can say how much more it was.
    expect(a.aggregator).toEqual({ kind: 'refused', out: 1_020_000n });
    expect(h.sendTransaction).not.toHaveBeenCalled();
    // The review says so before anything is signed: 1.02 against our pool's 1.01.
    expect(await screen.findByText('Jupiter quoted 0.99% more, but its transaction for this trade failed its test run, so it could not be sent')).toBeInTheDocument();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  };

  it('no site fee on the pair: Jupiter quotes more at the press, and its transaction fails its test run', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    h.getQuote.mockImplementation(async () => jupiterQuote('1020000'));
    h.simulateSwap.mockResolvedValue(REFUSED);
    fireEvent.click(buy);
    await staysInOurPool();
  });

  it('the site fee on the pair: Jupiter’s fee-bearing transaction fails its test run with an error that is not 6014', async () => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async () => withFee('1005000'));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    h.getQuote.mockImplementation(async () => withFee('1020000'));
    h.simulateSwap.mockResolvedValue(REFUSED);
    fireEvent.click(buy);
    await staysInOurPool();
  });

  it('the site fee on the pair: 6014, and the no-fee rebuild fails its test run too', async () => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async () => withFee('1005000'));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? jupiterQuote('1025000') : withFee('1020000')));
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : REFUSED));
    fireEvent.click(buy);
    await staysInOurPool();
    expect(h.simulateSwap).toHaveBeenCalledTimes(2);
  });

  it('a test run that could not run is no refusal: Jupiter’s higher quote still takes the trade', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    h.getQuote.mockImplementation(async () => jupiterQuote('1020000'));
    h.simulateSwap.mockRejectedValue(new Error('simulateTransaction: HTTP 429'));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });
});

describe('Jupiter was shown, and the transaction for its quote fails its test run: the trade is offered in our pool', () => {
  // The mirror of the block above. Jupiter quotes more, so the route on screen is Jupiter's,
  // and the transaction this site would send for it is refused by its test run. Our pool
  // quotes the trade and its swap would run, so the press does not end on "Swap would fail".
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  const REFUSED = { ok: false, reason: 'custom program error: 0x1771', jupiterIncorrectTokenProgram: false };
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const WOULD_FAIL = 'Swap would fail';
  // Jupiter quotes 1 and our pool 0.99: 1.01% more, as a share of what our pool pays.
  const TO_OUR_POOL = /Jupiter quoted 1\.01% more, but its transaction for this trade failed its test run, so the trade goes to our pool\.$/;
  const jupiterShown = async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    return buy;
  };
  /** Buy, live again once a press has ended. */
  const buyAgain = async () => {
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(buy).toBeEnabled());
    return buy;
  };
  const refusedAtThePress = async () => {
    const buy = await jupiterShown();
    h.simulateSwap.mockResolvedValue(REFUSED);
    fireEvent.click(buy);
    await waitFor(() => expect(routeLine()).toMatch(TO_OUR_POOL), { timeout: 20_000 });
    return buyAgain();
  };

  it('the line names our pool and says why, and the next press builds the swap in our pool', async () => {
    const buy = await refusedAtThePress();
    expect(routeLine()).not.toMatch(/Only our pool quoted/);
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.jupiterRefused });
    expect(h.toast.error).not.toHaveBeenCalledWith(WOULD_FAIL, expect.anything());
    // The figure is our pool's, not the quote of a transaction that cannot be sent.
    expect(receive()).toBe('0.99');
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    fireEvent.click(buy);
    await waitFor(() => expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    const a = h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs;
    expect(a.pool.toBase58()).toBe(POOL);
    expect(a.aggregator).toEqual({ kind: 'refused', out: 1_000_000n });
    // Its review says the same, with the same figure, before anything is signed.
    expect(await screen.findByText('Jupiter quoted 1.01% more, but its transaction for this trade failed its test run, so it could not be sent')).toBeInTheDocument();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it.each([
    ['our pool cannot be quoted at that press', () => {}, () => { h.ownOut.value = null; }, /Jupiter\. Our pool could not be quoted this time\./],
    ['swaps in our own pools are switched off', () => { h.on.value = false; }, () => {}, /Jupiter pays 1\.01% more than our pool\./],
  ] as const)('%s: the press ends on "Swap would fail", and the line does not send the trade to our pool', async (_name, before, atThePress, line) => {
    before();
    const buy = await jupiterShown();
    h.simulateSwap.mockResolvedValue(REFUSED);
    atThePress();
    fireEvent.click(buy);
    // REFUSED names no cause the network wrote, so the fixed sentence is all that is said.
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(WOULD_FAIL, { description: REFUSED_COPY }), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    await buyAgain();
    expect(routeLine()).toMatch(line);
  });

  it('a test run that could not run is no refusal (law 8): the route stays Jupiter’s', async () => {
    // The site fee on the pair: the fee build gets Jupiter's 6014, and the test run of the
    // no-fee rebuild cannot run. Nothing is sent, and nothing was found about the transaction.
    const withFee = (out: string) => ({ ...jupiterQuote(out), platformFee: { amount: '5000', feeBps: 50 } });
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? jupiterQuote('1005000') : withFee('1000000')));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    const buy = await jupiterShown();
    h.simulateSwap.mockImplementation(async (b64: string) => {
      if (b64 === TX_FEE) return JUP_6014;
      throw new Error('simulateTransaction: HTTP 429');
    });
    fireEvent.click(buy);
    // Said as a check that could not run, with what to do: never as "Swap would fail".
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Swap not checked', { description: NOT_TEST_RUN_COPY }), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalledWith(WOULD_FAIL, expect.anything());
    expect(NOT_TEST_RUN_COPY).toMatch(/could not run just now, so nothing was sent\. Press again\.$/);
    expect(NOT_TEST_RUN_COPY).not.toMatch(/fail|—/);
    expect(h.simulateSwap).toHaveBeenCalledTimes(2);
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    await buyAgain();
    expect(routeLine()).toMatch(/Jupiter pays/);
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('the refusal is of that pair and amount: another amount is Jupiter’s again', async () => {
    await refusedAtThePress();
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    expect(receive()).toBe('1');
  });

  it('the refusal is of that slippage too: at another slippage it is another transaction, and the route is Jupiter’s again', async () => {
    // A test run most often refuses a swap for its price limit. Nothing was found about
    // the same trade with a wider one, so its quote is not turned away for it.
    await refusedAtThePress();
    fireEvent.click(screen.getByRole('button', { name: '1%' }));
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays 1\.01% more than our pool\./), { timeout: 20_000 });
    expect(routeLine()).not.toMatch(/failed its test run/);
    expect(receive()).toBe('1');
    // Back at the slippage it was refused at, the refusal still stands.
    fireEvent.click(screen.getByRole('button', { name: '0.5%' }));
    await waitFor(() => expect(routeLine()).toMatch(TO_OUR_POOL), { timeout: 20_000 });
  });

  it('a later press through Jupiter finds its transaction would run: the refusal is over, and is not said of the same trade again', async () => {
    await refusedAtThePress();
    // Our pool cannot be read at the next press: nothing is sent, and the route is Jupiter's.
    h.ownOut.value = null;
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.poolGone }), { timeout: 20_000 });
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter\. Our pool could not be quoted this time\./), { timeout: 20_000 });
    // This time Jupiter's transaction passes its test run, and it is sent.
    h.simulateSwap.mockResolvedValue(OK);
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    await waitFor(() => expect(amountBox().value).toBe(''), { timeout: 20_000 });
    // The same trade typed again, with our pool readable again: the plain comparison.
    h.ownOut.value = 990_000n;
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays 1\.01% more than our pool\./), { timeout: 20_000 });
    expect(routeLine()).not.toMatch(/failed its test run/);
  });

  it('the next press finds Jupiter’s transaction would run after all: the route is Jupiter’s again, and the press after sends it', async () => {
    const buy = await refusedAtThePress();
    h.simulateSwap.mockResolvedValue(OK);
    h.toast.error.mockClear();
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });

  /** The review of a refusal this press could not check again: the last press's finding, with its figure. */
  const FROM_LAST_PRESS = 'Jupiter quoted 1.01% more, but its transaction for this trade failed its test run at your last press, so it could not be sent. It could not be checked again just now';

  it('Jupiter cannot be asked at the next press: the quote of its refused transaction does not hold our pool back, and the review still says the refusal and the gap', async () => {
    const buy = await refusedAtThePress();
    h.getQuote.mockImplementation(async () => { throw new Error('Quote unavailable (429)'); });
    h.toast.error.mockClear();
    fireEvent.click(buy);
    await waitFor(() => expect(h.prepareVenueSwap.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalled();
    // The quote the line named is carried, as a refusal from earlier: never "could not be asked, so not compared".
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_000_000n, earlier: true });
    expect(await screen.findByText(FROM_LAST_PRESS)).toBeInTheDocument();
    expect(screen.queryByText(/was not compared with it/)).toBeNull();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it.each([
    ['no site fee on the pair', false],
    ['the site fee on the pair', true],
  ])('%s: the next press cannot test Jupiter’s transaction again (law 8): the refusal is not lifted, and nothing says "Jupiter now pays more"', async (_name, fee) => {
    h.carriesFee.value = fee;
    const buy = await refusedAtThePress();
    h.simulateSwap.mockRejectedValue(new Error('simulateTransaction: HTTP 429'));
    h.toast.error.mockClear();
    fireEvent.click(buy);
    await waitFor(() => expect(h.prepareVenueSwap.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    // Nothing was found about the transaction this time: its last real test run still refused it.
    expect(h.toast.error).not.toHaveBeenCalled();
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_000_000n, earlier: true });
    expect(await screen.findByText(FROM_LAST_PRESS)).toBeInTheDocument();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
    // Back on the form the refusal still stands: Jupiter's untested transaction is not one press away.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(routeLine()).toMatch(TO_OUR_POOL), { timeout: 20_000 });
  });

  it('a kept refusal the line is not saying (our pool caught up on screen) is still not lifted by a test run that could not run', async () => {
    await refusedAtThePress();
    // Our pool now quotes 1.01 against the 1 on screen, so the line is the plain comparison.
    h.ownOut.value = 1_010_000n;
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays 1% more than Jupiter\./), { timeout: 20_000 });
    // At the press Jupiter quotes 1.03, above our pool, and its test run cannot run.
    h.getQuote.mockImplementation(async () => jupiterQuote('1030000'));
    h.simulateSwap.mockRejectedValue(new Error('simulateTransaction: HTTP 429'));
    h.toast.error.mockClear();
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.prepareVenueSwap.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalled();
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_030_000n, earlier: true });
    expect(await screen.findByText('Jupiter quoted 1.98% more, but its transaction for this trade failed its test run at your last press, so it could not be sent. It could not be checked again just now')).toBeInTheDocument();
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('the refusal is of that wallet too: nothing was tested for another wallet, so its route is Jupiter’s again', async () => {
    await refusedAtThePress();
    live.publicKey = OTHER_WALLET;
    again();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays 1\.01% more than our pool\./), { timeout: 20_000 });
    expect(routeLine()).not.toMatch(/failed its test run/);
    await waitFor(() => expect(receive()).toBe('1'));
    // Back on the wallet it was found for, the refusal still stands.
    live.publicKey = USER;
    again();
    await waitFor(() => expect(routeLine()).toMatch(TO_OUR_POOL), { timeout: 20_000 });
  });

  it.each([
    ['its price limit', { kind: 'price-limit' }, "The test run paid less than your 0.5% slippage allows. A wider slippage may let Jupiter's transaction run"],
    ['a transfer short of SOL', { kind: 'low-sol', had: 1_200_000n, needed: 2_039_280n }, "The test run was short of SOL: one transfer in it needed 0.00203928 SOL and had 0.0012"],
  ] as const)('why the test run refused (%s) is said in the notice, on the line and on the review, so the trader can act on it', async (_name, cause, why) => {
    const buy = await jupiterShown();
    h.simulateSwap.mockResolvedValue({ ...REFUSED, cause });
    fireEvent.click(buy);
    await waitFor(() => expect(routeLine()).toBe(`RouteJupiter quoted 1.01% more, but its transaction for this trade failed its test run, so the trade goes to our pool. ${why}.`), { timeout: 20_000 });
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: `${OWN_ROUTE_COPY.jupiterRefused} ${why}.` });
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_000_000n, why });
    expect(await screen.findByText(`Jupiter quoted 1.01% more, but its transaction for this trade failed its test run, so it could not be sent. ${why}`)).toBeInTheDocument();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('the cause is kept with the refusal: a press that cannot test again still says it on the review', async () => {
    const why = "The test run paid less than your 0.5% slippage allows. A wider slippage may let Jupiter's transaction run";
    const buy = await jupiterShown();
    h.simulateSwap.mockResolvedValue({ ...REFUSED, cause: { kind: 'price-limit' } });
    fireEvent.click(buy);
    await waitFor(() => expect(routeLine()).toMatch(/so the trade goes to our pool\. The test run paid less/), { timeout: 20_000 });
    h.getQuote.mockImplementation(async () => { throw new Error('Quote unavailable (429)'); });
    fireEvent.click(await buyAgain());
    await waitFor(() => expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect((h.prepareVenueSwap.mock.calls[0]![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_000_000n, earlier: true, why });
    expect(await screen.findByText(`${FROM_LAST_PRESS}. ${why}`)).toBeInTheDocument();
  });
});

describe('a refusal at the builder because our pool moved: the pool is read again before the route is said', () => {
  // Each read of our pools is the pool as it was when it was read. The builder reads the
  // pool once more, and by then another trade has moved it under what Jupiter pays.
  // (The builder's words for that are OWN_ROUTE_COPY.routeMoved: venueSwap.ts.)
  const poolMovesAtTheBuilder = (to: bigint) => {
    h.readVenuePools.mockImplementation(async () => ({ kind: 'ok', out: h.ownOut.value }));
    h.quoteVenuePools.mockImplementation((read: { out: bigint | null }) =>
      read.out === null ? { state: 'error', candidates: [] } : { state: 'quoted', candidates: [ownCandidate(read.out)] },
    );
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
      h.ownOut.value = to;
      return a.aggregator.kind === 'quoted' && to < a.aggregator.out
        ? { ok: false, outcome: { status: 'not-sent', stage: 'build', message: OWN_ROUTE_COPY.routeMoved } }
        : { ok: true, prepared: preparedSwap(a, to) };
    });
  };
  const refusedThenJupiter = async (jupiterOut: string) => {
    h.ownOut.value = 1_013_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    await waitFor(backOnTheForm);
    // The pool that refused is read again: the line and the figure say what the refusal said.
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    expect(receive()).toBe(jupiterOut);
    // And the press the refusal asked for takes Jupiter's route, with no second refusal.
    h.toast.error.mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }));
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
  };

  it('no site fee on the pair: after "Jupiter now pays more", the line names Jupiter and the next press sends its transaction', async () => {
    poolMovesAtTheBuilder(999_000n);
    await refusedThenJupiter('1');
  });

  it('the site fee on the pair: Jupiter’s no-fee route goes on screen, and our pool is read again beside it', async () => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) =>
      p.noPlatformFee ? jupiterQuote('1012000') : { ...jupiterQuote('1005000'), platformFee: { amount: '5000', feeBps: 50 } },
    );
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    h.simulateSwap.mockImplementation(async (b64: string) =>
      b64 === TX_FEE ? { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true } : { ok: true, reason: null, jupiterIncorrectTokenProgram: false },
    );
    poolMovesAtTheBuilder(1_011_000n);
    await refusedThenJupiter('1.012');
  });
});

describe('a pair whose fee-bearing Jupiter transaction fails (6014): what the press learned outlives the quote it learned it on', () => {
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  /** Per 0.1 SOL: Jupiter's fee-bearing quote 1.005, its no-fee route 1.012, our pool 1.010. */
  const per = (amount: string | bigint, perTenth: bigint) => (BigInt(amount) * perTenth) / 100_000_000n;
  beforeEach(() => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { amount: string; noPlatformFee?: boolean }) => ({
      ...jupiterQuote(per(p.amount, p.noPlatformFee ? 1_012_000n : 1_005_000n).toString()),
      inAmount: p.amount,
      ...(p.noPlatformFee ? {} : { platformFee: { amount: '5000', feeBps: 50 } }),
    }));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.quoteVenuePools.mockImplementation((_read: unknown, _mint: string, amount: bigint) => ({ state: 'quoted', candidates: [ownCandidate(per(amount, 1_010_000n))] }));
  });

  it('a new amount on the same pair is held to the no-fee route: the line says Jupiter, and the first Buy sends Jupiter’s no-fee transaction', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    await waitFor(backOnTheForm);
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });

    // The trader asks for another amount of the same pair.
    h.toast.error.mockClear();
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(h.getQuote.mock.calls.some(([p]) => (p as { amount: string }).amount === '200000000')).toBe(true));
    const again = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(again).toBeEnabled());
    await new Promise((r) => setTimeout(r, 300));
    // Jupiter's transaction on this pair is the no-fee one (2.024), and it beats our pool (2.02).
    expect(routeLine()).toMatch(/Jupiter pays/);
    expect(receive()).toBe('2.024');
    expect(screen.getByTestId('swap-footer').textContent).not.toBe('No platform fee on a swap in our own pool.');

    fireEvent.click(again);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
  });
});

describe('a pair whose fee-bearing Jupiter transaction fails (6014), priced in dollars', () => {
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  /** Per 0.1 SOL: Jupiter's fee-bearing quote 1.005, its no-fee route 1.012, our pool 1.010. */
  const per = (amount: string | bigint, perTenth: bigint) => (BigInt(amount) * perTenth) / 100_000_000n;
  beforeEach(() => {
    h.carriesFee.value = true;
    h.prices.value = { [SOL_MINT]: 150 };
    h.getQuote.mockImplementation(async (p: { amount: string; noPlatformFee?: boolean }) => ({
      ...jupiterQuote(per(p.amount, p.noPlatformFee ? 1_012_000n : 1_005_000n).toString()),
      inAmount: p.amount,
      ...(p.noPlatformFee ? {} : { platformFee: { amount: '5000', feeBps: 50 } }),
    }));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.quoteVenuePools.mockImplementation((_read: unknown, _mint: string, amount: bigint) => ({ state: 'quoted', candidates: [ownCandidate(per(amount, 1_010_000n))] }));
  });

  it('the 30 s price refresh after "Press again to take the better route" leaves the route Jupiter’s, and the next Buy sends it', async () => {
    // The page's 30 s price refresh, run by hand.
    const ticks: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 30_000) ticks.push(fn);
      return realSetInterval(fn, ms);
    }) as typeof setInterval);
    try {
      render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
      const usd = await screen.findByRole('button', { name: '$ USD' });
      await waitFor(() => expect(usd).toBeEnabled());
      fireEvent.click(usd);
      fireEvent.change(screen.getByLabelText('US dollars of SOL to pay'), { target: { value: '15' } });
      const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
      await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
      await waitFor(() => expect(buy).toBeEnabled());
      await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
      fireEvent.click(buy);
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
      await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });

      // The price refresh lands before the trader presses again, and moves the SOL amount.
      h.toast.error.mockClear();
      h.prices.value = { [SOL_MINT]: 150.37 };
      const quotesBefore = h.getQuote.mock.calls.length;
      expect(ticks.length).toBeGreaterThan(0);
      ticks[ticks.length - 1]!();
      await waitFor(() => expect(h.getQuote.mock.calls.length).toBeGreaterThan(quotesBefore));
      const again = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
      await waitFor(() => expect(again).toBeEnabled());
      await new Promise((r) => setTimeout(r, 300));
      expect(routeLine()).toMatch(/Jupiter pays/);

      fireEvent.click(again);
      await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1), { timeout: 20_000 });
      expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
      expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('what a press writes lands only on the trade it was pressed for', () => {
  const JITO = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  /** Per 0.1 SOL. BAYLA: Jupiter's fee-bearing quote 1.005, its no-fee route 1.012. JitoSOL (9 decimals): 0.095, and no pool of ours. */
  const per = (amount: string | bigint, perTenth: bigint) => (BigInt(amount) * perTenth) / 100_000_000n;
  const defer = <T,>() => { let release: (v: T) => void = () => {}; const p = new Promise<T>((r) => { release = r; }); return { p, release }; };
  const withNotice = (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => {
    // A swap that stops on its review: a notice the trader has to read.
    const p = preparedSwap(a, per(a.amountIn, h.ownOut.value ?? 0n));
    return { ok: true, prepared: { ...p, summary: { ...p.summary, notices: ['Someone else can close your token account once it is empty.'] } } };
  };
  const jitoQuoted = () => h.getQuote.mock.calls.some(([p]) => (p as { outputMint: string }).outputMint === JITO);
  /** Pick JitoSOL on the Earn rail. True when the page took the pick (a page that holds the rails mid-press does not). */
  const pickJito = async () => {
    fireEvent.click(screen.getByText('JitoSOL', { selector: 'div' }).closest('button')!);
    await new Promise((r) => setTimeout(r, 900));
    return jitoQuoted();
  };
  /** Whichever pair is on the form, the figures under it are that pair's. */
  const figuresMatchTheForm = () => {
    const label = screen.getByRole('button', { name: /^(Buy|Sell) / }).textContent;
    if (label === 'Buy JitoSOL') {
      expect(receive()).toBe('0.095');
      expect(screen.queryByText('None on this route')).toBeNull();
    } else {
      expect(label).toBe('Buy BAYLA');
    }
  };
  const buyPick = () => screen.getByTestId('solana-receive').parentElement!.querySelector('button')!.textContent;
  /**
   * A link's token still being looked up: $BAYLA stands on the form meanwhile, the page's
   * opening coin (SolanaSwapPage.openingPair.test.tsx owns that rule). Said at once, so a
   * moved opening coin fails here by name, not as a Buy button that never shows (#791
   * met #790's move from USDC that way, and it read as a slow machine).
   */
  const baylaStands = () => expect(buyPick(), 'the coin on the form while the link’s token is looked up').toBe('BAYLA▾');
  beforeEach(() => {
    h.getQuote.mockImplementation(async (p: { outputMint: string; amount: string; noPlatformFee?: boolean }) => {
      const out = p.outputMint === JITO ? per(p.amount, 95_000_000n) : per(p.amount, h.carriesFee.value ? (p.noPlatformFee ? 1_012_000n : 1_005_000n) : 1_000_000n);
      return { ...jupiterQuote(out.toString()), outputMint: p.outputMint, inAmount: p.amount };
    });
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    h.readVenuePools.mockImplementation(async (_rpc: unknown, a: string, b: string) => ({ kind: 'ok', pair: [a, b] }));
    h.quoteVenuePools.mockImplementation((read: { pair?: string[] }, _mint: string, amount: bigint) =>
      read.pair?.includes(JITO) ? { state: 'absent', candidates: [] } : { state: 'quoted', candidates: [ownCandidate(per(amount, h.ownOut.value ?? 0n))] },
    );
  });

  // A link's token still being looked up: $BAYLA stands on the form meanwhile (the page's opening coin,
  // SolanaSwapPage.openingPair.test.tsx owns that rule), and the form is HELD: no quote, no route, no
  // Buy, until the lookup lands. So no press can ever be for a pair the form will not keep, whatever our
  // pools hold, and a sized link (the Arbitrage card's Swap, ?amt=) is never quoted on the pair that stands.
  it('a token from the link still being looked up: the form is held, and the link’s pair is the first one quoted once it lands', async () => {
    const OTHER = 'Dog1111111111111111111111111111111111111111';
    const looked = defer<unknown>();
    h.resolveMint.mockImplementation((mint: string) => (mint === OTHER ? looked.p : Promise.resolve(null)));
    window.history.replaceState(null, '', `/solana?out=${OTHER}&amt=0.1`);
    h.ownOut.value = 990_000n;
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    baylaStands();
    expect(amountBox()).toHaveValue('0.1');
    expect(screen.getByTestId('solana-link-pending')).toHaveTextContent('Looking up the coin in this link…');
    const buy = await screen.findByRole('button', { name: 'Looking up the coin…' }, { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 900));
    expect(buy).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Buy BAYLA' })).toBeNull();
    expect(h.getQuote).not.toHaveBeenCalled();
    expect(h.readVenuePools).not.toHaveBeenCalled();
    expect(screen.queryByTestId('solana-route-line')).toBeNull();
    fireEvent.click(buy);
    await new Promise((r) => setTimeout(r, 300));
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    looked.release({ mint: OTHER, symbol: 'DOGGO', name: 'Doggo', decimals: 6, verified: false });
    await waitFor(() => expect(buyPick()).toBe('DOGGO▾'));
    expect(screen.queryByTestId('solana-link-pending')).toBeNull();
    // Now the quote and our pools are asked, for the link's pair and never for the one that stood meanwhile.
    await waitFor(() => expect(h.getQuote).toHaveBeenCalled(), { timeout: 20_000 });
    expect(h.getQuote.mock.calls.every(([p]) => (p as { outputMint: string }).outputMint === OTHER)).toBe(true);
    await waitFor(() => expect(h.readVenuePools).toHaveBeenCalled(), { timeout: 20_000 });
    expect(h.readVenuePools.mock.calls.every((c) => c[2] === OTHER)).toBe(true);
  });

  it('a rail pick under a review, then a rebuild that finds Jupiter’s no-fee route: the new pair keeps its own quote', async () => {
    h.carriesFee.value = true;
    h.prepareVenueSwap.mockImplementation(withNotice);
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();

    // The trader picks JitoSOL from the rail below the open review.
    await pickJito();
    // Then signs the review once it has gone stale: it is built again, and this time
    // Jupiter's fee-bearing transaction fails (6014), so its no-fee route wins.
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.height.value = 990;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    await waitFor(backOnTheForm);
    await new Promise((r) => setTimeout(r, 900));
    figuresMatchTheForm();
  });

  it('Start over during a rebuild, then a new amount: the abandoned rebuild writes nothing on the form', async () => {
    h.carriesFee.value = true;
    h.prepareVenueSwap.mockImplementation(withNotice);
    const buy = await readyToBuy();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();

    // The rebuild: Jupiter's fee build fails (6014) and its no-fee test run is held.
    const held = defer<typeof OK>();
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : held.p));
    h.height.value = 990;
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(h.simulateSwap.mock.calls.some(([b]) => b === TX_NO_FEE)).toBe(true), { timeout: 20_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(backOnTheForm);
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(routeLine()).toBe('RouteOur pool pays 0.498% more than Jupiter.'), { timeout: 20_000 });
    expect(receive()).toBe('2.02');

    // The abandoned rebuild ends now.
    held.release(OK);
    await new Promise((r) => setTimeout(r, 900));
    expect(routeLine()).toBe('RouteOur pool pays 0.498% more than Jupiter.');
    expect(screen.queryByText('None on this route')).toBeNull();
  });

  it('a rail pick while Jupiter’s press reads our pool again is not taken: the pressed pair stays, and its route is the one said', async () => {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    // The read our pool gets at the press is held.
    const held = defer<unknown>();
    h.readVenuePools.mockImplementationOnce(() => held.p);
    shownQuoteIsOld();
    fireEvent.click(buy);
    await waitFor(() => expect(h.getQuote.mock.calls.length).toBeGreaterThan(1));
    // The rails are held while the press is on its way (the form changing under a press
    // that resolves anyway is pinned by the link test above).
    expect(await pickJito()).toBe(false);

    // By the time the read answers, our pool pays more than Jupiter did for BAYLA.
    h.ownOut.value = 1_013_000n;
    held.release({ kind: 'ok', pair: [SOL_MINT, BAYLA_MINT] });
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }));
    figuresMatchTheForm();
    expect(screen.getByRole('button', { name: /^(Buy|Sell) / }).textContent).toBe('Buy BAYLA');
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('the form is held while Jupiter’s swap is on its way, as it is while ours is', () => {
  /** The pair on the receive side of the form, as its picker reads. */
  const buyPick = () => screen.getByTestId('solana-receive').parentElement!.querySelector('button')!.textContent;
  /**
   * Jupiter on screen, Buy pressed, and the press caught while it reads our pools again
   * (up to OWN_CHECK_MS): the window in which the trader can still reach the form.
   */
  async function pressCaughtOnItsWay() {
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    const reads = h.readVenuePools.mock.calls.length;
    let release: () => void = () => {};
    h.readVenuePools.mockImplementationOnce(() => new Promise((r) => { release = () => r({ kind: 'ok' }); }));
    fireEvent.click(buy);
    expect(await screen.findByRole('button', { name: 'Swapping…' })).toBeDisabled();
    await waitFor(() => expect(h.readVenuePools).toHaveBeenCalledTimes(reads + 1));
    return () => release();
  }

  it('nothing on it can be changed between the press and the wallet', async () => {
    const release = await pressCaughtOnItsWay();
    expect(amountBox()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Flip pay and receive tokens' })).toBeDisabled();
    expect(screen.getByTestId('solana-receive').parentElement!.querySelector('button')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Limit order' })).toBeDisabled();
    release();
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    // Once it is over the form is the trader's again.
    await waitFor(() => expect(amountBox()).toBeEnabled());
  });

  it('a pick from the rails under the form does not change the pair: the wallet is asked for the trade on screen', async () => {
    let onScreenAtWallet: string | null = null;
    h.sendTransaction.mockImplementation(async () => { onScreenAtWallet = buyPick(); return SIG; });
    const release = await pressCaughtOnItsWay();
    fireEvent.click(screen.getByText('JitoSOL').closest('button')!);
    release();
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(onScreenAtWallet).toBe('BAYLA▾');
    expect(buyPick()).toBe('BAYLA▾');
  });
});

describe('in dollars, the 30 s price tick waits while a trade is on its way', () => {
  it('a tick that lands while Buy checks the route does not re-size the pressed trade, and the line names the trade on screen', async () => {
    // Only the page's 30 s tick is caught, to be fired by hand; every other interval is real.
    const ticks = new Map<number, () => void>();
    let nextId = 1_000_000;
    const realSet = globalThis.setInterval;
    const realClear = globalThis.clearInterval;
    const setSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== 30_000) return realSet(fn, ms, ...rest);
      ticks.set(++nextId, fn);
      return nextId;
    }) as unknown as typeof setInterval);
    const clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(((id?: unknown) => {
      if (typeof id === 'number' && ticks.delete(id)) return;
      realClear(id as Parameters<typeof clearInterval>[0]);
    }) as unknown as typeof clearInterval);
    const tick = () => { for (const fn of [...ticks.values()]) fn(); };
    h.prices.value = { [SOL_MINT]: 100 };
    // Both venues as a function of the amount: Jupiter 1 BAYLA a 0.1 SOL, our pool `ppm` of that.
    let ppm = 990_000n;
    h.getQuote.mockImplementation(async (a: { amount: string }) => jupiterQuote(String(BigInt(a.amount) / 100n)));
    h.quoteVenuePools.mockImplementation((_read: unknown, _in: string, amountIn: bigint) => ({ state: 'quoted', candidates: [ownCandidate(((amountIn / 100n) * ppm) / 1_000_000n)] }));
    try {
      render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
      const usd = await screen.findByRole('button', { name: '$ USD' });
      await waitFor(() => expect(usd).toBeEnabled());
      fireEvent.click(usd);
      fireEvent.change(screen.getByLabelText('US dollars of SOL to pay'), { target: { value: '10' } });
      const buy = await screen.findByRole('button', { name: 'Buy BAYLA' });
      await waitFor(() => expect(buy).toBeEnabled());
      await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
      expect(screen.getByText(/^≈ 0\.10* SOL$/)).toBeInTheDocument();

      // The press reads our pools again and that read is held; by then our pool ties Jupiter at every amount.
      const reads = h.readVenuePools.mock.calls.length;
      let release: () => void = () => {};
      h.readVenuePools.mockImplementationOnce(() => new Promise((r) => { release = () => r({ kind: 'ok' }); }));
      ppm = 1_000_000n;
      fireEvent.click(buy);
      await waitFor(() => expect(h.readVenuePools).toHaveBeenCalledTimes(reads + 1));

      // SOL halves on the tick: $10 would be 0.2 SOL now. Not for the trade already pressed.
      h.prices.value = { [SOL_MINT]: 50 };
      tick();
      await new Promise((r) => setTimeout(r, 1_000)); // past the quote's 400 ms debounce
      expect(screen.getByText(/^≈ 0\.10* SOL$/)).toBeInTheDocument();
      expect(h.getQuote.mock.calls.some(([a]) => (a as { amount: string }).amount === '200000000')).toBe(false);

      release();
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }));
      // The line and the figure are the pressed trade's: a tie at 0.1 SOL, not an edge worked out on two amounts.
      await waitFor(() => expect(routeLine()).toMatch(/Our pool matches Jupiter/));
      expect(receive()).toBe('1');

      // The tick is held, not gone: once the press is over the next one re-sizes the form.
      tick();
      expect(await screen.findByText(/^≈ 0\.20* SOL$/)).toBeInTheDocument();
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});

describe('after a confirmed swap the pay balance is read again', () => {
  /** The SOL balance the RPC answers with; `held.lamports` moves when the trade lands. */
  async function balanceAfter(o: { ownOut: bigint; after: number; shown: string }) {
    h.ownOut.value = o.ownOut;
    const held = { lamports: 5_000_000_000 };
    const reads = vi.spyOn(connection, 'getBalance').mockImplementation(async () => held.lamports);
    try {
      const buy = await readyToBuy();
      const balance = () => screen.getByText(/^Balance:/).textContent?.replace('MAX', '');
      await waitFor(() => expect(balance()).toBe('Balance: 5'));
      held.lamports = o.after;
      clearReceipt();
      fireEvent.click(buy);
      // Our pool's swap stops on its review; Jupiter's goes to the wallet from the press.
      if (o.ownOut > 1_000_000n) await signOnReview();
      await waitFor(() => expect(lastReceipt()).toMatchObject({ action: 'bought', coin: { symbol: 'BAYLA' } }));
      // Balance, MAX and the insufficient guard stand on what the wallet holds now, not before the trade.
      await waitFor(() => expect(balance()).toBe(o.shown), { timeout: 3_000 });
    } finally {
      reads.mockRestore();
    }
  }

  it('in our own pool', () => balanceAfter({ ownOut: 1_010_000n, after: 4_897_925_920, shown: 'Balance: 4.897925' }));
  it('through Jupiter', () => balanceAfter({ ownOut: 999_999n, after: 4_899_995_000, shown: 'Balance: 4.899995' }));
});

describe('what Jupiter would PAY, held at the click with Jupiter on screen: a pair that carries the site fee', () => {
  // The same fee-pair setup as the describe block above it.
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  const feeQuote = () => ({ ...jupiterQuote('1005000'), platformFee: { amount: '5000', feeBps: 50 } });
  const noFeeQuote = () => jupiterQuote('1012000');
  beforeEach(() => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? noFeeQuote() : feeQuote()));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
  });
  afterEach(() => {
    Object.assign(wallet, { signTransaction: h.signTransaction });
  });

  it('Jupiter was shown, its fee-bearing transaction would run, and our pool now pays more: nothing is sent, and the page shows our pool', async () => {
    h.simulateSwap.mockResolvedValue(OK);
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    // By the click our pool pays 1.02, more than the 1.005 Jupiter's transaction would pay.
    h.ownOut.value = 1_020_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }), { timeout: 20_000 });
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
  });

  it('Jupiter was shown, only its no-fee transaction would run, and our pool now pays more than that: nothing is sent', async () => {
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.ownOut.value = 990_000n;
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    // 1.02 at the click: more than the no-fee 1.012 Jupiter's transaction would really pay.
    h.ownOut.value = 1_020_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }), { timeout: 20_000 });
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
  });

  it('the no-fee quote that went on screen at that click is marked as the no-fee one when Jupiter is shown with it again', async () => {
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.ownOut.value = 990_000n;
    // readyToBuy's steps, kept here for `rerender`.
    const { rerender } = render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
    await waitFor(() => expect(buy).toBeEnabled());
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/));
    h.ownOut.value = 1_020_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }), { timeout: 20_000 });
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    // The wallet becomes one that cannot sign for this page: the trade is Jupiter's again,
    // on the quote now on screen, which is the no-fee one.
    Object.assign(wallet, { signTransaction: undefined });
    rerender(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(routeLine()).toMatch(/this wallet cannot sign/));
    expect(receive()).toBe('1.012');
    expect(screen.getByTestId('site-fee-value').textContent).toBe('None on this route');
  });
});

describe('the route is held again when Buy is pressed, after a read of our pools that failed', () => {
  it('Jupiter was shown because our pool could not be quoted; at the click it reads fine and pays more: nothing is sent, and the page shows our pool', async () => {
    h.ownOut.value = null; // quoteVenuePools answers { state: 'error' }
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool could not be quoted this time/));
    expect(receive()).toBe('1');
    h.ownOut.value = 1_010_000n;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.ownNowWins }));
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
  });
});

describe('a wallet that cannot sign a transaction for this page', () => {
  afterEach(() => {
    Object.assign(wallet, { signTransaction: h.signTransaction });
  });

  it('our pool pays more, but the line says why the trade goes through Jupiter, and Buy sends Jupiter’s', async () => {
    Object.assign(wallet, { signTransaction: undefined });
    const buy = await readyToBuy();
    await waitFor(() =>
      expect(routeLine()).toMatch(
        /Our own pool quotes 1% more output than Jupiter, but a swap in it cannot be prepared here right now \(this wallet cannot sign a transaction for this page to send\), so this swap executes via Jupiter\./,
      ),
    );
    expect(receive()).toBe('1');
    fireEvent.click(buy);
    await waitFor(() => expect(h.sendTransaction).toHaveBeenCalledTimes(1));
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    expect(screen.queryByText('Review your swap')).toBeNull();
  });
});

describe('a note of a swap in our pool, sent and not confirmed, found on arrival', () => {
  const landed = async (_rpc: unknown, signature: string) => ({ status: 'confirmed', signature, slot: 9 });

  it('on a pair with no pool of ours, it is checked at once; when the chain says it landed the note goes and Buy is live', async () => {
    h.recheckOutcome.mockImplementation(landed);
    h.quoteVenuePools.mockImplementation(() => ({ state: 'absent', candidates: [] }));
    savePendingTrade(MY_NOTES, { kind: 'venue-swap', signature: SIG, lastValidBlockHeight: 1_000 });
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(h.recheckOutcome).toHaveBeenCalledWith(expect.anything(), SIG, { lastValidBlockHeight: 1_000 }));
    await waitFor(() => expect(screen.queryByTestId('venue-swap-pending')).toBeNull());
    expect(readPendingTrades(MY_NOTES)).toEqual([]);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
    await waitFor(() => expect(h.quoteVenuePools).toHaveBeenCalled());
    await waitFor(() => expect(buy).toBeEnabled());
  });

  it('with swaps in our pools switched off, the note is still checked on arrival', async () => {
    h.on.value = false;
    h.recheckOutcome.mockImplementation(landed);
    savePendingTrade(MY_NOTES, { kind: 'venue-swap', signature: SIG, lastValidBlockHeight: 1_000 });
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await waitFor(() => expect(h.recheckOutcome).toHaveBeenCalledWith(expect.anything(), SIG, { lastValidBlockHeight: 1_000 }));
    await waitFor(() => expect(screen.queryByTestId('venue-swap-pending')).toBeNull());
    expect(readPendingTrades(MY_NOTES)).toEqual([]);
  });
});

describe('a check that could not run at the press is no answer (law 8)', () => {
  const OK = { ok: true, reason: null, jupiterIncorrectTokenProgram: false };
  const JUP_6014 = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
  const REFUSED = { ok: false, reason: 'custom program error: 0x1771', jupiterIncorrectTokenProgram: false };
  const withFee = (out: string) => ({ ...jupiterQuote(out), platformFee: { amount: '5000', feeBps: 50 } });
  /** The review's line for a refused Jupiter transaction, whatever the gap it names. */
  const REFUSED_LINE = /its transaction for this trade failed its test run, so it could not be sent/;

  it('Buy pressed while our pools are still being read, and the press’s own read does not finish: nothing is sent', async () => {
    // The first read of our pools never answers; the press's read answers, but could not read them.
    h.readVenuePools.mockImplementationOnce(() => new Promise(() => {}));
    const buy = await readyToBuy({ poolsAnswer: false });
    expect(routeLine()).toMatch(/Checking our pools/);
    h.ownOut.value = null;
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route not checked', { description: OWN_ROUTE_COPY.notChecked }));
    expect(h.buildSwapTransaction).not.toHaveBeenCalled();
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['the no-fee quote could not be asked for', 'quote'],
    ['the no-fee transaction could not be built', 'build'],
    ['the no-fee transaction’s test run could not run', 'sim'],
  ] as const)('the site fee on the pair, Jupiter’s fee build gets its 6014, and %s: never "failed its test run"', async (_name, broken) => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async () => withFee('1005000'));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    // At the press Jupiter quotes 1.020 with the fee and 1.025 without it.
    h.getQuote.mockImplementation(async (p: { noPlatformFee?: boolean }) => {
      if (p.noPlatformFee && broken === 'quote') throw new Error('Quote unavailable (429)');
      return p.noPlatformFee ? jupiterQuote('1025000') : withFee('1020000');
    });
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => {
      if (p.noPlatformFee && broken === 'build') throw new Error('Could not build swap (500)');
      return p.noPlatformFee ? TX_NO_FEE : TX_FEE;
    });
    h.simulateSwap.mockImplementation(async (b64: string) => {
      if (b64 === TX_FEE) return JUP_6014;
      if (broken === 'sim') throw new Error('simulateTransaction: HTTP 429');
      return OK;
    });
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error.mock.calls.length + h.prepareVenueSwap.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(h.prepareVenueSwap.mock.calls.map((c) => (c[2] as VenueSwapArgs).aggregator.kind)).not.toContain('refused');
    expect(screen.queryByText(REFUSED_LINE)).toBeNull();
    expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved });
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });

  it('a pair found to need Jupiter’s no-fee route keeps it when a later test run could not run', async () => {
    const per = (amount: string | bigint, perTenth: bigint) => (BigInt(amount) * perTenth) / 100_000_000n;
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async (p: { amount: string; noPlatformFee?: boolean }) => ({
      ...jupiterQuote(per(p.amount, p.noPlatformFee ? 1_012_000n : 1_005_000n).toString()),
      inAmount: p.amount,
      ...(p.noPlatformFee ? {} : { platformFee: { amount: '5000', feeBps: 50 } }),
    }));
    h.buildSwapTransaction.mockImplementation(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? TX_NO_FEE : TX_FEE));
    h.simulateSwap.mockImplementation(async (b64: string) => (b64 === TX_FEE ? JUP_6014 : OK));
    h.quoteVenuePools.mockImplementation((_read: unknown, _mint: string, amount: bigint) => ({ state: 'quoted', candidates: [ownCandidate(per(amount, 1_010_000n))] }));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: OWN_ROUTE_COPY.routeMoved }), { timeout: 20_000 });
    await waitFor(() => expect(routeLine()).toMatch(/Jupiter pays/), { timeout: 20_000 });
    // The next press goes through Jupiter, and its first test run could not run.
    h.toast.error.mockClear();
    h.simulateSwap.mockImplementationOnce(async () => { throw new Error('simulateTransaction: HTTP 429'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }));
    await waitFor(() => expect(h.sendTransaction.mock.calls.length + h.toast.error.mock.calls.length).toBeGreaterThan(0), { timeout: 20_000 });
    // Nothing was found about the fee-bearing transaction, so it is said as that: not as
    // "the fee can be taken now", and our pool is not called the better route against a
    // quote (1.005) that is not what Jupiter's transaction from this site pays (1.012).
    expect(h.toast.error.mock.calls).toEqual([['Swap not checked', { description: NOT_TEST_RUN_COPY }]]);
    expect(h.sendTransaction).not.toHaveBeenCalled();
    expect(receive()).toBe('1.012');
    expect(routeLine()).toMatch(/Jupiter pays/);
    // A new amount of the same pair is still quoted as what Jupiter's transaction pays: no fee.
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(h.getQuote.mock.calls.some(([p]) => (p as { amount: string }).amount === '200000000')).toBe(true));
    await waitFor(() => expect(receive()).toBe('2.024'), { timeout: 20_000 });
    expect(routeLine()).toMatch(/Jupiter pays/);
  });

  it('the builder finds our pool moved under a Jupiter quote whose transaction was refused: built with the refusal said, never "take the better route"', async () => {
    h.carriesFee.value = true;
    h.getQuote.mockImplementation(async () => withFee('1005000'));
    const buy = await readyToBuy();
    await waitFor(() => expect(routeLine()).toMatch(/Our pool pays/));
    // At the press Jupiter quotes 1.008 with the fee and that transaction is refused; the
    // builder reads our pool once more, at 1.007.
    h.getQuote.mockImplementation(async () => withFee('1008000'));
    h.simulateSwap.mockResolvedValue(REFUSED);
    h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) =>
      a.aggregator.kind === 'quoted' && 1_007_000n < a.aggregator.out
        ? { ok: false, outcome: { status: 'not-sent', stage: 'build', message: OWN_ROUTE_COPY.routeMoved } }
        : { ok: true, prepared: preparedSwap(a, 1_007_000n) },
    );
    fireEvent.click(buy);
    // 1.008 against the 1.007 the swap was built at: the gap is said, small as it is.
    expect(await screen.findByText('Jupiter quoted 0.099% more, but its transaction for this trade failed its test run, so it could not be sent', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.toast.error).not.toHaveBeenCalledWith('Route changed', expect.anything());
    expect((h.prepareVenueSwap.mock.calls.at(-1)![2] as VenueSwapArgs).aggregator).toEqual({ kind: 'refused', out: 1_008_000n });
    expect(h.sendTransaction).not.toHaveBeenCalled();
  });
});

describe('the risk tick-box: never for the venue’s own coins, once per token for the rest', () => {
  const OTHER = 'Dog1111111111111111111111111111111111111111';
  const other = { mint: OTHER, symbol: 'DOGGO', name: 'Doggo', decimals: 6, verified: false };
  const openOn = async (mint: string) => {
    window.history.replaceState(null, '', `/solana?out=${mint}`);
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    return screen.findByRole('button', { name: 'Buy DOGGO' }, { timeout: 20_000 });
  };
  beforeEach(() => {
    // Jupiter is the route for this token: no pool of ours quotes it.
    h.ownOut.value = null;
    h.quoteVenuePools.mockImplementation(() => ({ state: 'absent', candidates: [] }));
    h.resolveMint.mockImplementation(async (mint: string) => (mint === OTHER ? other : null));
  });

  it('a token Jupiter has not verified asks once, and is not asked again on this device', async () => {
    const buy = await openOn(OTHER);
    const box = await screen.findByRole('checkbox');
    await waitFor(() => expect(receive()).toBe('1'));
    expect(buy).toBeDisabled();
    fireEvent.click(box);
    await waitFor(() => expect(buy).toBeEnabled());
    expect(JSON.parse(localStorage.getItem('sol.acks') ?? '[]')).toEqual([OTHER]);

    // The next visit: no box, and Buy is live once the quote is in.
    cleanup();
    const again = await openOn(OTHER);
    await waitFor(() => expect(again).toBeEnabled());
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a remembered tick does not stand in for a Shield answer that never came: the box asks, as it always did', async () => {
    localStorage.setItem('sol.acks', JSON.stringify([OTHER]));
    h.getShield.mockImplementation(async () => { throw new Error('Shield 502'); });
    const buy = await openOn(OTHER);
    await waitFor(() => expect(receive()).toBe('1'));
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
    expect(buy).toBeDisabled();
  });

  it('in the same visit a ticked token is not asked again after the pair is flipped', async () => {
    const buy = await openOn(OTHER);
    fireEvent.click(await screen.findByRole('checkbox'));
    await waitFor(() => expect(buy).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Flip pay and receive tokens' }));
    await waitFor(() => expect(screen.getByLabelText('Amount of DOGGO to pay')).toBeInTheDocument());
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('taking the tick back forgets it', async () => {
    const buy = await openOn(OTHER);
    const box = await screen.findByRole('checkbox');
    fireEvent.click(box);
    await waitFor(() => expect(buy).toBeEnabled());
    fireEvent.click(box);
    await waitFor(() => expect(buy).toBeDisabled());
    expect(JSON.parse(localStorage.getItem('sol.acks') ?? '[]')).toEqual([]);
  });

  it('a line Jupiter Shield marks as dangerous asks every time, remembered tick or not', async () => {
    localStorage.setItem('sol.acks', JSON.stringify([OTHER]));
    h.getShield.mockImplementation(async () => ({ [OTHER]: [{ type: 'HAS_TRANSFER_FEE', message: 'This token takes a fee on every transfer', severity: 'warning' }] }));
    const buy = await openOn(OTHER);
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText('This token takes a fee on every transfer')).toBeInTheDocument();
    await waitFor(() => expect(receive()).toBe('1'));
    expect(buy).toBeDisabled();
  });

  it('the venue’s own BAYLA gets no box and no warning lines, whatever Jupiter Shield says of it', async () => {
    h.getShield.mockImplementation(async () => ({
      [BAYLA_MINT]: [
        { type: 'NOT_VERIFIED', message: 'This token is not verified, make sure the mint address is correct before trading', severity: 'warning' },
        { type: 'LOW_ORGANIC_ACTIVITY', message: 'This token has low organic activity', severity: 'info' },
      ],
    }));
    window.history.replaceState(null, '', `/solana?out=${BAYLA_MINT}`);
    h.ownOut.value = 1_010_000n;
    h.quoteVenuePools.mockImplementation(() => ({ state: 'quoted', candidates: [ownCandidate(1_010_000n)] }));
    await readyToBuy();
    await waitFor(() => expect(h.getShield).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/This token is not verified/)).toBeNull();
    expect(screen.queryByText(/low organic activity/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a verified coin’s ordinary notes are not drawn on the form: only a line that is a real warning', async () => {
    h.getShield.mockImplementation(async () => ({
      [USDC_MINT]: [
        { type: 'HAS_FREEZE_AUTHORITY', message: 'The authority’s owner has the ability to freeze your token account', severity: 'warning' },
        { type: 'HAS_MINT_AUTHORITY', message: 'The authority’s owner has the ability to mint more tokens', severity: 'info' },
      ],
    }));
    // The page opens SOL to $BAYLA; this test is about USDC's notes, so the link names it.
    window.history.replaceState(null, '', `/solana?out=${USDC_MINT}`);
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Enter an amount' });
    expect(screen.getByRole('button', { name: /^USDC/ })).toBeInTheDocument();
    await waitFor(() => expect(h.getShield).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/freeze your token account/)).toBeNull();
    expect(screen.queryByText(/mint more tokens/)).toBeNull();
  });

  it('for a verified token that is not the venue’s, an ordinary note stays off the form and a real warning is drawn', async () => {
    const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
    h.getShield.mockImplementation(async () => ({
      [JUP]: [
        { type: 'HAS_MINT_AUTHORITY', message: 'An ordinary note about this token', severity: 'info' },
        { type: 'HAS_TRANSFER_FEE', message: 'This token takes a fee on every transfer', severity: 'warning' },
      ],
    }));
    window.history.replaceState(null, '', `/solana?out=${JUP}`);
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    expect(await screen.findByText('This token takes a fee on every transfer')).toBeInTheDocument();
    expect(screen.queryByText('An ordinary note about this token')).toBeNull();
    // The warning asks for the tick, though the token is verified.
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });
});

describe('less to read before the button', () => {
  it('slippage and speed are one line until opened, and say what they are set to', async () => {
    await readyToBuy();
    const line = screen.getByText(/^Slippage 0\.5%/);
    expect(line.textContent).toBe('Slippage 0.5% · Speed Fast');
    const fold = line.closest('details')!;
    expect(line.closest('summary')).not.toBeNull();
    expect(fold.open).toBe(false);
    // The controls are inside it, and the line follows them.
    fireEvent.click(screen.getByRole('button', { name: '1%' }));
    expect(line.textContent).toBe('Slippage 1% · Speed Fast');
    fireEvent.click(screen.getByRole('button', { name: 'Turbo' }));
    expect(line.textContent).toBe('Slippage 1% · Speed Turbo');
  });

  it('price impact, minimum received and the route are under one Details line; the fee stays in view', async () => {
    await readyToBuy();
    const fold = screen.getByText('Minimum received').closest('details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary span')!.textContent).toBe('Details');
    expect(fold.contains(screen.getByText('Price impact (pool fee included)'))).toBe(true);
    expect(fold.contains(screen.getByText(/via our pool/))).toBe(true);
    expect(fold.contains(screen.getByTestId('own-pool-fee'))).toBe(false);
  });

  it('the footer says the one thing the rows above do not: the fee', async () => {
    await readyToBuy();
    expect(screen.getByTestId('swap-footer').textContent).toBe('No platform fee on a swap in our own pool.');
  });

  it('paying a token for SOL is a sale, and the button says so', async () => {
    window.history.replaceState(null, '', `/solana?in=${BAYLA_MINT}&out=${SOL_MINT}`);
    h.tokenHeld.value = '9000000000';
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Amount of BAYLA to pay'), { target: { value: '5000' } });
    expect(await screen.findByRole('button', { name: 'Sell BAYLA' }, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Buy SOL' })).toBeNull();
  });
});

describe('a large price impact is said in view, fold or no fold', () => {
  it('on a Jupiter route: the warning is on the form while Details is closed', async () => {
    h.ownOut.value = null;
    h.quoteVenuePools.mockImplementation(() => ({ state: 'absent', candidates: [] }));
    h.getQuote.mockImplementation(async () => ({ ...jupiterQuote('1000000'), priceImpactPct: '0.35' }));
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.change(amountBox(), { target: { value: '0.1' } });
    const warning = await screen.findByTestId('solana-impact-warning', {}, { timeout: 20_000 });
    expect(warning.textContent).toMatch(/This trade moves the price by 35.00%/);
    expect(warning.closest('details')).toBeNull();
    expect(screen.getByText('Minimum received').closest('details')!.open).toBe(false);
  });

  it('a small one says nothing', async () => {
    await readyToBuy();
    expect(screen.queryByTestId('solana-impact-warning')).toBeNull();
  });
});

describe('the token picker tells the venue’s BAYLA from its copies', () => {
  const copy = (n: number) => ({ mint: `Copy${String(n).repeat(39)}`.slice(0, 40) + 'pump', symbol: 'BAYLA', name: 'BAYLA', decimals: 6, verified: false, tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' });
  const openPicker = async () => {
    // The page opens SOL to $BAYLA; these tests open the Buy list from USDC, so the link names it.
    window.history.replaceState(null, '', `/solana?out=${USDC_MINT}`);
    render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /^USDC/ }));
    return screen.findByRole('dialog', { name: 'Buy' });
  };
  const rows = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('[data-token-row]')];

  it('with nothing typed, the venue’s BAYLA is the first coin offered, and marked', async () => {
    const dialog = await openPicker();
    const first = rows(dialog)[0]!;
    expect(first.getAttribute('data-token-row')).toBe(BAYLA_MINT);
    expect(first.textContent).toContain('This venue’s BAYLA');
    expect(first.textContent).not.toContain('Unverified');
  });

  it('a search full of copies still shows ours first; ours shows the head and tail of its address, a copy its whole address', async () => {
    h.searchTokens.mockImplementation(async () => [copy(1), copy(2), copy(3)]);
    const dialog = await openPicker();
    fireEvent.change(screen.getByLabelText('Search tokens'), { target: { value: 'BAYLA' } });
    await waitFor(() => expect(rows(dialog)).toHaveLength(4));
    const [first, second] = rows(dialog);
    expect(first!.getAttribute('data-token-row')).toBe(BAYLA_MINT);
    expect(first!.textContent).toContain('This venue’s BAYLA');
    // Beside its name, as every coin's name wears it (CoinName, island answer twenty-four).
    expect(first!.textContent).toContain('7hmV … pump');
    // A copy says what it is: not verified, and its own address in full (a head and a tail can be grinded to match).
    expect(second!.textContent).toContain('Unverified');
    expect(second!.textContent).toContain(copy(1).mint);
    expect(second!.textContent).not.toContain('Copy11…pump');
    expect(second!.textContent).not.toContain('This venue’s BAYLA');
  });

  it('with the search down, the venue’s coin is still there to pick', async () => {
    h.searchTokens.mockImplementation(async () => { throw new Error('Token search failed (502)'); });
    const dialog = await openPicker();
    fireEvent.change(screen.getByLabelText('Search tokens'), { target: { value: 'bayla' } });
    await waitFor(() => expect(rows(dialog).map((r) => r.getAttribute('data-token-row'))).toEqual([BAYLA_MINT]));
    expect(dialog.textContent).toMatch(/Search is unavailable just now/);
  });
});

describe('the 24h average line (owner, 2026-10-13: "we want the best vwap")', () => {
  // 0.09 SOL a BAYLA on average; the form's trade is 0.1 SOL for 1.01 BAYLA (our pool), 10.0% above.
  beforeEach(() => {
    h.pairAverage.mockImplementation(async () => ({ kind: 'ok', baseMint: BAYLA_MINT, quoteMint: SOL_MINT, price: 0.09 }));
  });
  afterEach(() => {
    h.pairAverage.mockReset();
  });
  const line = (id = 'pair-average-line') => screen.getByTestId(id).textContent;

  it('on the form: the average and this trade against it, in one line; and the same line on the review', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(line()).toBe('BAYLA 24h average: 0.09 SOL · this trade 10.0% above'));
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    // The review's figures are its own transaction's: 0.1 SOL in, 1.01 BAYLA quoted.
    await waitFor(() => expect(line('review-pair-average-line')).toBe('BAYLA 24h average: 0.09 SOL · this trade 10.0% above'));
    // A reference only: Sign is not held by it.
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
  });

  it('a quote for another amount is never compared: the average stands alone until this amount is quoted', async () => {
    h.ownOut.value = null; // Jupiter's route, whose answer is always for 0.1 SOL here.
    await readyToBuy();
    await waitFor(() => expect(line()).toBe('BAYLA 24h average: 0.09 SOL · this trade 11.1% above'));
    fireEvent.change(amountBox(), { target: { value: '0.2' } });
    await waitFor(() => expect(h.getQuote).toHaveBeenCalledWith(expect.objectContaining({ amount: '200000000' })));
    await new Promise((r) => setTimeout(r, 100));
    expect(line()).toBe('BAYLA 24h average: 0.09 SOL');
  });
});
