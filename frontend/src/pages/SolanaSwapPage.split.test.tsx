import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import type { ReactNode } from 'react';
import { NoRouteError, type JupiterQuote } from '../lib/jupiter';
import type { PreparedTx, SplitSwapArgs, SubmitDeps, VenueSwapArgs } from '../components/solana/curve/ports';
import { SOL_QUOTE } from '../lib/solana/lp/quotes';
import { SPLIT_ROUTE_COPY } from '../lib/solana/swap/splitCopy';
import { JupiterTxRefused } from '../lib/solana/swap/jupiterTxGuard';

/**
 * THE SPLIT ON THE SWAP PAGE. When the order cut between our pool and Jupiter pays more than
 * either alone, the form says the split's figure, the route line says how it is cut, and Buy
 * builds the split (one version 1 transaction) and stops on its review. A wallet that does not
 * sign version 1 is never offered one: Jupiter is not even asked about a part. The cut's maths
 * is splitRoute.test.ts's; here `splitToAsk` is faked so the page's own wiring is what runs.
 * The harness is the range-pool suite's (SolanaSwapPage.rangePool.test.tsx), trimmed.
 */

const USER = new PublicKey('5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BAYLA_MINT = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const PROGRAM = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
const LAUNCH = '64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2';
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const TIER1 = 'CapqvAA9HvERTwzmE26xrtFhMaNcaXXoQUADpBWqWjKy';
const SIG = '5'.repeat(88);

/** 0.1 SOL in all: 0.06 to our pool, 0.04 to Jupiter. */
const ORDER = 100_000_000n;
const OWN_IN = 60_000_000n;
const OTHER_IN = 40_000_000n;
const OWN_PART_OUT = 606_000n;
const OTHER_PART_OUT = 410_000n;

function jupiterQuote(outAmount: string, inAmount = String(ORDER)): JupiterQuote {
  return {
    inputMint: SOL_MINT, outputMint: BAYLA_MINT, inAmount, outAmount, otherAmountThreshold: outAmount,
    swapMode: 'ExactIn', slippageBps: 50, priceImpactPct: '0.001', routePlan: [], platformFee: null,
  };
}

const TIER1_CONFIG = {
  address: TIER1, index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 104_000n, fundFeeRate: 56_000n,
  createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: 'Own1', fundOwner: 'Own2',
};
const ownQuote = (out: bigint) => ({
  poolAddress: POOL, outAmount: out, reserveIn: 24_000_000_000n, reserveOut: 5_000_000_000_000n, priceImpact: 0.004, creatorFeeOnInput: true,
  result: { outputAmount: out, tradeFee: 600_000n, protocolFee: 62_400n, fundFee: 33_600n, creatorFee: 0n, newInputVaultAmount: 0n, newOutputVaultAmount: 0n },
});
const ownCandidate = (out: bigint) => ({
  venue: 'own-pool', outAmount: out, label: 'venue pool', poolAddress: POOL, priceImpact: 0.004,
  view: { address: POOL, config: TIER1_CONFIG, snapshot: { pool: { enableCreatorFee: false } }, quote: SOL_QUOTE }, quote: ownQuote(out),
});

/** The prepared transaction the (fake) builder hands back: enough for the real review to render every row. */
function prepared(a: VenueSwapArgs | SplitSwapArgs, summary: PreparedTx['summary'], out: bigint): PreparedTx {
  return {
    kind: summary.kind as PreparedTx['kind'],
    payer: a.owner,
    wire: { version: 'legacy', tx: {} } as PreparedTx['wire'],
    extraSigners: [],
    blockhash: 'EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N',
    lastValidBlockHeight: 1_000,
    sizeBytes: 1_100,
    simulation: { unitsConsumed: 160_000, logs: [] },
    fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: true, newAccountRentLamports: 2_074_080n },
    steps: [],
    simulated: { signerLamportsDelta: -102_074_080n, tokenDeltas: [{ mint: a.outputMint, account: USER, delta: out, role: 'token', decimals: 6 }] },
    summary,
    check: {} as PreparedTx['check'],
  };
}
const ownSummary = (a: { pool: PublicKey; outputMint: PublicKey }, amountIn: bigint, out: bigint) => ({
  pool: a.pool, origin: 'standard' as const, config: TIER1_CONFIG, tokenMint: a.outputMint, tokenDecimals: 6, coin: SOL_QUOTE,
  paysCoin: true, amountIn, minimumAmountOut: (out * 9_950n) / 10_000n, quoted: ownQuote(out),
});
function preparedSwap(a: VenueSwapArgs): PreparedTx {
  return prepared(a, { kind: 'venue-swap', ...ownSummary(a, a.amountIn, 1_000_000n), aggregator: a.aggregator, unwrapsWsol: true, wsolHeldBefore: 0n, notices: [] } as PreparedTx['summary'], 1_000_000n);
}
function preparedSplit(a: SplitSwapArgs): PreparedTx {
  const otherOut = BigInt(a.aggregator.leg.quote.outAmount);
  return prepared(
    a,
    {
      kind: 'split-swap',
      own: { ...ownSummary(a, a.ownIn, OWN_PART_OUT), transferFee: null },
      aggregator: { label: a.aggregator.label, amountIn: a.amountIn - a.ownIn, quotedOut: otherOut, minimumAmountOut: (otherOut * 9_950n) / 10_000n, feeBps: a.aggregator.leg.feeBps, via: a.aggregator.via },
      ownOnly: 1_000_000n,
      aggregatorOnly: a.aggregator.whole,
      rangeOnly: a.rangeOnly,
      unwrapsWsol: true,
      wsolHeldBefore: 0n,
      notices: [],
    } as PreparedTx['summary'],
    OWN_PART_OUT + otherOut,
  );
}

const h = vi.hoisted(() => ({
  /** The connected wallet signs version 1 transactions. */
  v1: { value: true },
  /** The cut the model finds worth a look (splitToAsk), for the 0.1 SOL order only. */
  splitAsk: { value: null as unknown },
  getQuote: vi.fn(),
  buildSwapTransaction: vi.fn(),
  buildSwapInstructions: vi.fn(),
  simulateSwap: vi.fn(),
  sendTransaction: vi.fn(),
  signTransaction: vi.fn(),
  getSignatureStatuses: vi.fn(),
  readVenuePools: vi.fn(),
  quoteVenuePools: vi.fn(),
  readSwapGate: vi.fn(),
  prepareVenueSwap: vi.fn(),
  prepareSplitSwap: vi.fn(),
  submitPrepared: vi.fn(),
  getShield: vi.fn(),
  readVenue: vi.fn(),
  recheckOutcome: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  settleSwapReceipt: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('../lib/solana/swap/pairAverage', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/swap/pairAverage')>()),
  fetchPairAverage: async () => ({ kind: 'unread' }),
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
  searchTokens: vi.fn(async () => []),
  resolveMint: vi.fn(async () => null),
}));
vi.mock('../lib/jupiter', async (orig) => ({
  ...(await orig<typeof import('../lib/jupiter')>()),
  getQuote: h.getQuote,
  buildSwapTransaction: h.buildSwapTransaction,
  buildSwapInstructions: h.buildSwapInstructions,
  simulateSwap: h.simulateSwap,
  swapCarriesPlatformFee: () => false,
  getUsdPrices: vi.fn(async () => ({})),
  getShield: (...a: unknown[]) => h.getShield(...a),
}));
vi.mock('../lib/solana/v1Signer', () => ({ v1SignerOf: () => (h.v1.value ? async () => new Uint8Array(64) : null) }));
vi.mock('../lib/solana/swap/splitRoute', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/swap/splitRoute')>()),
  splitToAsk: (o: { amountIn: bigint }) => (o.amountIn === ORDER ? h.splitAsk.value : null),
}));
// The receipt's figures are read from the confirmed transaction (receiptRead.test.ts): here, how the page asks.
vi.mock('../lib/solana/receiptRead', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/receiptRead')>()),
  settleSwapReceipt: (...a: unknown[]) => h.settleSwapReceipt(...a),
}));
vi.mock('../lib/launcher/solana/curve/rpc', () => ({ browserCurveRpc: () => ({}), browserRpc: () => async () => null }));
vi.mock('../lib/solana/cpswap/read', () => ({ readVenue: (...a: unknown[]) => h.readVenue(...a) }));
vi.mock('../lib/solana/cpswap/program', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/cpswap/program')>()),
  deriveAmmConfig: () => ({ toBase58: () => TIER1 }),
}));
vi.mock('../lib/solana/swap/venuePools', () => ({
  readVenuePools: (...a: unknown[]) => h.readVenuePools(...a),
  quoteVenuePools: (...a: unknown[]) => h.quoteVenuePools(...a),
  rememberingFetch: () => fetch,
}));
vi.mock('../lib/solana/clmm/programId', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/clmm/programId')>()),
  rangePoolsVisible: () => false,
}));
vi.mock('../lib/solana/swap/ownPoolSwapFlag', () => ({ ownPoolSwapsOn: () => true }));
vi.mock('../components/swap/venueSwapApi', () => ({
  loadVenueSwapApi: async () => ({
    swapWriteConfig: () => ({ programId: new PublicKey(LAUNCH), cpSwapProgram: new PublicKey(PROGRAM), cluster: 'mainnet' }),
    readSwapGate: (...a: unknown[]) => h.readSwapGate(...a),
    prepareVenueSwap: (...a: unknown[]) => h.prepareVenueSwap(...a),
    prepareSplitSwap: (...a: unknown[]) => h.prepareSplitSwap(...a),
    submitPrepared: (...a: unknown[]) => h.submitPrepared(...a),
    recheckOutcome: (...a: unknown[]) => h.recheckOutcome(...a),
    explorerTxUrl: (sig: string) => `https://solscan.io/tx/${sig}`,
    meta: { displaySafe: (s: string) => s },
  }),
}));
// One stable wallet and connection: the page's effects key on their identity.
const connection = {
  getBalance: async () => 5_000_000_000,
  getParsedTokenAccountsByOwner: async () => ({ value: [] }),
  getSignatureStatuses: (sigs: string[]) => h.getSignatureStatuses(sigs) as Promise<unknown>,
  getBlockHeight: async () => 10,
};
const wallet = { publicKey: USER, sendTransaction: h.sendTransaction, signTransaction: h.signTransaction, connecting: false, wallet: null };
vi.mock('@solana/wallet-adapter-react', () => ({
  useConnection: () => ({ connection }),
  useWallet: () => wallet,
}));

import SolanaSwapPage, { SolanaSwapInner } from './SolanaSwapPage';
import { SheetContext, type SheetPlace } from '../components/sheet/sheetContext';
import { BUNGALOWS } from '../lib/bungalows';
import { getActivity } from '../lib/solanaActivity';
import { clearReceipt, lastReceipt } from '../lib/receipt';

vi.setConfig({ testTimeout: 90_000 });
configure({ asyncUtilTimeout: 20_000 });

const OPEN_GATE = { kind: 'open', cfg: { programId: new PublicKey(LAUNCH), cpSwapProgram: new PublicKey(PROGRAM), cluster: 'mainnet' } };
/** Jupiter's one swap instruction for its part, as swap-instructions answered (lib/jupiter.ts checks it). */
const LEG = { ix: new TransactionInstruction({ programId: new PublicKey(JUPITER), keys: [], data: Buffer.from([1, 2, 3]) }), feeBps: 0, feeAccount: null };
const asksForAPart = () => h.getQuote.mock.calls.filter(([p]) => (p as { maxAccounts?: number }).maxAccounts !== undefined);

beforeEach(() => {
  clearReceipt();
  window.history.replaceState(null, '', `/solana?out=${BAYLA_MINT}`);
  localStorage.clear();
  sessionStorage.clear();
  h.v1.value = true;
  // Both venues quote the whole order the same (a tie is our pool's); the cut pays more.
  h.splitAsk.value = {
    pool: ownCandidate(1_000_000n),
    plan: { ownIn: OWN_IN, ownOut: OWN_PART_OUT, otherIn: OTHER_IN, otherOut: 405_000n, total: OWN_PART_OUT + 405_000n },
    ownOnly: 1_000_000n,
    aggregatorOnly: 1_000_000n,
    rangeOnly: 0n,
    ownImpact: 0.003,
  };
  h.recheckOutcome.mockImplementation(async (_rpc: unknown, signature: string) => ({ status: 'unknown', signature, message: 'not asked' }));
  h.readVenue.mockImplementation(async () => ({ kind: 'live', programId: PROGRAM, config: TIER1_CONFIG }));
  h.getQuote.mockImplementation(async (p: { amount: string }) => (p.amount === String(OTHER_IN) ? jupiterQuote(String(OTHER_PART_OUT), p.amount) : jupiterQuote('1000000')));
  h.buildSwapInstructions.mockImplementation(async () => LEG);
  h.simulateSwap.mockResolvedValue({ ok: true, reason: null, jupiterIncorrectTokenProgram: false });
  h.sendTransaction.mockImplementation(async () => SIG);
  h.getSignatureStatuses.mockImplementation(async () => ({ value: [{ err: null, confirmationStatus: 'confirmed' }] }));
  h.readVenuePools.mockImplementation(async () => ({ kind: 'ok' }));
  h.quoteVenuePools.mockImplementation(() => ({ state: 'quoted', candidates: [ownCandidate(1_000_000n)] }));
  h.readSwapGate.mockImplementation(async () => OPEN_GATE);
  h.getShield.mockImplementation(async () => ({}));
  h.prepareVenueSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: VenueSwapArgs) => ({ ok: true, prepared: preparedSwap(a) }));
  h.prepareSplitSwap.mockImplementation(async (_rpc: unknown, _gate: unknown, a: SplitSwapArgs) => ({ ok: true, prepared: preparedSplit(a) }));
  h.submitPrepared.mockImplementation(async (_rpc: unknown, _signer: unknown, p: PreparedTx, deps?: SubmitDeps) => {
    deps?.onSent?.(SIG, p.lastValidBlockHeight);
    return { status: 'confirmed', signature: SIG, slot: 7 };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Type 0.1 SOL for BAYLA and return the Buy button, once our pool's swap code and gate answered. */
async function readyToBuy() {
  render(<MemoryRouter><SolanaSwapPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Amount of SOL to pay'), { target: { value: '0.1' } });
  const buy = await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 });
  await waitFor(() => expect(h.quoteVenuePools).toHaveBeenCalled());
  await waitFor(() => expect(h.readSwapGate).toHaveBeenCalled());
  await waitFor(() => expect(buy).toBeEnabled());
  return buy;
}
const receive = () => document.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent ?? null;

describe('a split on the swap page', () => {
  it('is said on the form and built on Buy: one transaction, its review, then the wallet', async () => {
    const buy = await readyToBuy();
    // The two parts together: 0.606 + 0.41.
    await waitFor(() => expect(receive()).toBe('1.016'));
    expect(screen.getByTestId('solana-route-line').textContent).toBe('RouteSplit: 60% in our pool, 40% through Jupiter, in one transaction. Pays 1.6% more than all in our pool.');
    expect(screen.getByTestId('split-route').textContent).toBe('Route60% our pool Ervz…z5w4 · 40% via Jupiter');
    expect(screen.getByText("Platform fee on Jupiter's part")).toBeInTheDocument();
    expect(screen.getByTestId('swap-footer').textContent).toMatch(/^No platform fee on our pool's part of a split\. /);
    // Jupiter was asked about its part once, for exactly the part, fitted to sit beside our swap.
    expect(asksForAPart()).toHaveLength(1);
    expect(asksForAPart()[0]![0]).toMatchObject({ amount: String(OTHER_IN), maxAccounts: 40, split: true });
    // The form's own quote is an ordinary one: only a split's asks are marked as the split's
    // (the proxy holds those to the split's own share of Jupiter, api/aggregator.js).
    const formQuotes = h.getQuote.mock.calls.filter(([p]) => (p as { maxAccounts?: number }).maxAccounts === undefined);
    expect(formQuotes.length).toBeGreaterThan(0);
    expect(formQuotes.map(([p]) => (p as { split?: boolean }).split)).toEqual(formQuotes.map(() => undefined));
    const asksBeforePress = h.getQuote.mock.calls.length;

    fireEvent.click(buy);
    expect(await screen.findByText('Review your split swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    // At the press, Jupiter's quote for the whole order and for its part, both asked as the split's.
    expect(h.getQuote.mock.calls.slice(asksBeforePress).map(([p]) => p)).toEqual([
      expect.objectContaining({ amount: String(ORDER), split: true }),
      expect.objectContaining({ amount: String(OTHER_IN), maxAccounts: 40, split: true }),
    ]);
    // The review says the cut the transaction holds, in the line's words.
    expect(screen.getByText('Split: 60% in our pool, 40% through Jupiter')).toBeInTheDocument();
    // What this site holds it to once the wallet has signed, and what only the network holds after that.
    expect(
      screen.getByText(
        "After your wallet signs, the test is run once more just before sending, and if it no longer matches this screen, nothing is sent. Between that test and the network running it (a few seconds), only each part's floor still holds.",
      ),
    ).toBeInTheDocument();
    expect(h.prepareVenueSwap).not.toHaveBeenCalled();
    expect(h.prepareSplitSwap).toHaveBeenCalledTimes(1);
    const args = h.prepareSplitSwap.mock.calls[0]![2] as SplitSwapArgs;
    expect(args.pool.toBase58()).toBe(POOL);
    expect(args).toMatchObject({ txVersion: 1, amountIn: ORDER, ownIn: OWN_IN, slippageBps: 50n, rangeOnly: 0n });
    // With no range pool of ours quoting, the review compares with our pool and Jupiter only.
    expect(screen.getByText('Compared with one route').parentElement!.textContent).not.toMatch(/range pool/);
    // Fresh at the press: Jupiter's whole-order quote to beat, and its part built from its own fresh quote.
    expect(args.aggregator).toMatchObject({ label: 'Jupiter', whole: 1_000_000n, leg: { quote: { inAmount: String(OTHER_IN), outAmount: String(OTHER_PART_OUT), slippageBps: 50 }, feeBps: 0, feeAccount: null } });
    expect(args.aggregator.ix).toBe(LEG.ix);
    expect(h.buildSwapInstructions).toHaveBeenCalledWith(expect.objectContaining({ quote: expect.objectContaining({ inAmount: String(OTHER_IN) }), userPublicKey: USER.toBase58() }));

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in wallet' }, { timeout: 20_000 }));
    await waitFor(() => expect(h.submitPrepared).toHaveBeenCalledTimes(1));
    expect((h.submitPrepared.mock.calls[0]![2] as PreparedTx).kind).toBe('split-swap');
    await waitFor(() => expect(lastReceipt()).toMatchObject({ signature: SIG, action: 'bought', coin: { symbol: 'BAYLA' } }));
    // Read as a split: what the wallet got in all, the pool's fee rows and the site fee on Jupiter's part.
    expect(h.settleSwapReceipt.mock.calls[0]![2]).toMatchObject({ sent: ORDER, route: { kind: 'split', pool: POOL, rates: { protocolFeeRate: 104_000n, fundFeeRate: 56_000n } } });
    expect(getActivity(USER.toBase58())[0]).toMatchObject({ sig: SIG, summary: 'Bought ≈1.016 BAYLA with 0.1 SOL, split between our pool and Jupiter' });
  });

  it('beside a range pool of ours that quoted: said against it, held to it at the press, and named in the review', async () => {
    // Our range pool pays 1.01 for the whole order: more than our other pool (1) and Jupiter (1), less than the split (1.016).
    h.splitAsk.value = { ...(h.splitAsk.value as object), rangeOnly: 1_010_000n };
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    expect(screen.getByTestId('solana-route-line').textContent).toBe('RouteSplit: 60% in our pool, 40% through Jupiter, in one transaction. Pays 0.594% more than all in our pool.');
    fireEvent.click(buy);
    expect(await screen.findByText('Review your split swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    // The builder is handed the range pool's figure from the form, and refuses a split that does not beat it.
    expect((h.prepareSplitSwap.mock.calls[0]![2] as SplitSwapArgs).rangeOnly).toBe(1_010_000n);
    expect(screen.getByText('Compared with one route').parentElement!.textContent).toMatch(/as each quoted just before this was built\. 0\.594% more than all in our range pool, as the form showed it$/);
  });

  it('is never looked for with a wallet that does not sign version 1: Jupiter is not asked about a part, and the tie stays in our pool', async () => {
    h.v1.value = false;
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1'));
    expect(asksForAPart()).toHaveLength(0);
    expect(screen.queryByTestId('split-route')).toBeNull();
    fireEvent.click(buy);
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    expect(h.prepareSplitSwap).not.toHaveBeenCalled();
  });

  it('builds nothing when Jupiter cannot prepare its part, and says so', async () => {
    h.buildSwapInstructions.mockRejectedValue(new Error('Could not build swap (the split does not take that)'));
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    fireEvent.click(buy);
    expect(await screen.findByText(SPLIT_ROUTE_COPY.jupiterUnasked, {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareSplitSwap).not.toHaveBeenCalled();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('a split that no longer pays more at the press returns to the form with one line: the route changed', async () => {
    h.prepareSplitSwap.mockResolvedValue({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: SPLIT_ROUTE_COPY.noLongerBetter } });
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    fireEvent.click(buy);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Route changed', { description: SPLIT_ROUTE_COPY.noLongerBetter }));
    expect(screen.queryByText('Review your split swap')).toBeNull();
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });

  it('a split its builder refused is not built again for that trade: the next press goes to the best single route', async () => {
    const BLOCKED = 'Blocked: the simulation shows more SOL leaving your wallet than this screen says.';
    h.prepareSplitSwap.mockResolvedValue({ ok: false, outcome: { status: 'not-sent', stage: 'simulate', message: BLOCKED } });
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    fireEvent.click(buy);
    expect(await screen.findByText(BLOCKED, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    // The form no longer offers the split for this trade: the tie stays in our pool.
    await waitFor(() => expect(screen.queryByTestId('split-route')).toBeNull());
    expect(screen.getByTestId('solana-route-line').textContent).not.toMatch(/Split/);
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    expect(h.prepareSplitSwap).toHaveBeenCalledTimes(1);
  });

  it('nor when Jupiter’s part failed this site’s checks; a part Jupiter did not answer for is asked again', async () => {
    h.buildSwapInstructions.mockRejectedValueOnce(new Error('Could not build swap (429)'));
    h.buildSwapInstructions.mockRejectedValueOnce(new JupiterTxRefused('it needs another signer than your wallet'));
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    // No answer: nothing was learned about the split, so it is said as a check that could not run, and stays.
    fireEvent.click(buy);
    expect(await screen.findByText(/A check this transaction needs could not be run just now/, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.getByTestId('split-route')).toBeInTheDocument());
    // Refused by this site's checks: that trade is not split again.
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    expect(await screen.findByText(SPLIT_ROUTE_COPY.jupiterRefused, {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.buildSwapInstructions).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.queryByTestId('split-route')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
    expect(h.prepareSplitSwap).not.toHaveBeenCalled();
  });

  it('a part Jupiter keeps failing to prepare is asked for twice; then that trade goes to the best single route', async () => {
    // The proxy answers every Jupiter error alike: one that keeps failing reads as no answer.
    h.buildSwapInstructions.mockRejectedValue(new Error('Could not build swap (502)'));
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    fireEvent.click(buy);
    expect(await screen.findByText(SPLIT_ROUTE_COPY.jupiterUnasked, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.getByTestId('split-route')).toBeInTheDocument());
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    expect(await screen.findByText(`${SPLIT_ROUTE_COPY.jupiterUnasked} ${SPLIT_ROUTE_COPY.notSplitAgain}`, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.queryByTestId('split-route')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.buildSwapInstructions).toHaveBeenCalledTimes(2);
    expect(h.prepareVenueSwap).toHaveBeenCalledTimes(1);
  });

  it('a read its builder could not make twice in a row does the same; a split built between them starts the count again', async () => {
    const UNREAD = 'We could not read the pool just now, so nothing was built. Try again in a moment.';
    const unread = { ok: false, outcome: { status: 'not-sent', stage: 'build', message: UNREAD, retry: true } };
    h.prepareSplitSwap.mockResolvedValueOnce(unread);
    h.prepareSplitSwap.mockImplementationOnce(async (_rpc: unknown, _gate: unknown, a: SplitSwapArgs) => ({ ok: true, prepared: preparedSplit(a) }));
    h.prepareSplitSwap.mockResolvedValue(unread);
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    const press = async () => fireEvent.click(await screen.findByRole('button', { name: 'Buy BAYLA' }, { timeout: 20_000 }));
    fireEvent.click(buy);
    expect(await screen.findByText(UNREAD, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    // Built: the count starts again, so the next failure is the first.
    await press();
    expect(await screen.findByText('Review your split swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await press();
    expect(await screen.findByText(UNREAD, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.getByTestId('split-route')).toBeInTheDocument());
    // The second failure in a row: that trade is not split again.
    await press();
    expect(await screen.findByText(`${UNREAD} ${SPLIT_ROUTE_COPY.notSplitAgain}`, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.queryByTestId('split-route')).toBeNull());
    await press();
    expect(await screen.findByText('Review your swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareSplitSwap).toHaveBeenCalledTimes(4);
  });

  it('Jupiter having no route for its part at the press: that trade is not split again', async () => {
    const buy = await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    // The press asks for the whole order, then the part: the part has no route.
    h.getQuote.mockImplementationOnce(async () => jupiterQuote('1000000'));
    h.getQuote.mockImplementationOnce(async () => {
      throw new NoRouteError();
    });
    fireEvent.click(buy);
    expect(await screen.findByText(SPLIT_ROUTE_COPY.jupiterNoRoute, {}, { timeout: 20_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await waitFor(() => expect(screen.queryByTestId('split-route')).toBeNull());
    expect(h.buildSwapInstructions).not.toHaveBeenCalled();
  });

  it('says its price impact as the higher of the two parts’', async () => {
    await readyToBuy();
    await waitFor(() => expect(receive()).toBe('1.016'));
    expect(screen.getByText('Higher price impact of the two parts')).toBeInTheDocument();
    expect(screen.queryByText(/the larger part/)).toBeNull();
  });

  it('in a coin’s sheet: the fee line names both parts’ fees, and Buy is a tap that opens the split’s review (its Sign is the held press)', async () => {
    const place: SheetPlace = { kind: 'buy', room: BUNGALOWS.find((b) => b.id === 'bayla')!, bayla: <p>her line</p> };
    render(
      <MemoryRouter initialEntries={['/bayla?sheet=buy']}>
        <SheetContext.Provider value={place}>
          <SolanaSwapInner sheet />
        </SheetContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByTestId('sheet-amount', {}, { timeout: 20_000 }), { target: { value: '0.1' } });
    await waitFor(() => expect(screen.getByTestId('sheet-you-get')).toHaveTextContent(/≈ 1\.016\s*BAYLA/));
    // How money moves on each part: our pool's split on our part, the venue's take on Jupiter's (none on this test build).
    expect(screen.getByTestId('sheet-fee-line')).toHaveTextContent(/^On our pool's part, LPs keep 0\.840% of each trade, the venue 0\.160%\. On Jupiter's part, the venue takes no fee\.$/);
    const go = screen.getByTestId('sheet-go');
    await waitFor(() => expect(go).toBeEnabled());
    expect(go.textContent).not.toMatch(/^Hold/);
    fireEvent.click(go);
    expect(await screen.findByText('Review your split swap', {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(h.prepareSplitSwap).toHaveBeenCalledTimes(1);
    expect(h.submitPrepared).not.toHaveBeenCalled();
  });
});
