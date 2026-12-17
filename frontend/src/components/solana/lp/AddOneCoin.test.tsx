// "Add with one coin" on a pool card (owner, 2026-10-13; AddOneCoinPanel.tsx). Pinned here:
//   1. It is offered beside Add liquidity, with one line under it and the how-it-works in a
//      closed drop-down.
//   2. The swap share comes from the route's own fresh quote, not a fixed half, and the
//      review is reached with the wallet asked 0 times.
//   3. A step 2 owed by this wallet on this pool opens as step 2: step 1 is not offered.
//   4. A swap this wallet sent that the chain has not answered for holds step 1, and a lost
//      wallet answer says its own limit: 2 minutes at most (D1).
//   5. What step 1 paid is held to the floor of the transaction sent, not the review's (m-1).
//   6. Step 1 landed in another tab: this tab offers step 2, never step 1 again (m-2).
//   7. A new deploy never reloads the page while step 1 is with the wallet (#793's hold).
//   8. Step 1's review says the price change, and the site fee that is really taken: a route
//      whose transaction goes out with none (the 6014 retry) is reviewed again, saying so,
//      before the wallet is asked.
//
// Our own pool's swap code is a stub here that is not ready, so the route is Jupiter's,
// whose quotes are a fake. Nothing here touches a chain.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { LpInner, type LpWritesOverrides } from './SolanaLpSection';
import type { LpReaders } from './readers';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { SOL_QUOTE } from '../../../lib/solana/lp/quotes';
import type { PoolSearchRead, PoolView } from '../../../lib/solana/lp/poolFinder';
import { decodeAmmConfig, decodePoolState } from '../../../lib/solana/cpswap/program';
import type { WalletFacts } from '../../../lib/solana/lp/walletFacts';
import { buildPool, key } from '../../../lib/solana/lp/testkit.fixture';
import type { JupiterQuote, SwapSimulation } from '../../../lib/jupiter';
import { NO_SITE_FEE_ROUTE_COPY } from '../../../lib/solana/swap/jupiterFeeRetry';
import { JupiterBusyError } from '../../../lib/solana/swap/jupiterBusy';
import { clearPendingTrade, LP_PENDING_SCOPE, readPendingTrades, type PendingTrade } from '../curve/pendingTrade';
import { fakeLpApi, LP_PROGRAM, lpDepositSummary, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { prepared } from '../curve/fakeWriteApi.fixture';
import type { LpWriteApi, Prepared } from '../curve/ports';
import { OPEN_ON_REVIEW_MS } from './AddLiquidityPanel';
import { clearStepTwo, readStepTwo, saveStepTwo, type StepTwoNote } from './oneCoinSwap';
import { stepTwo } from '../../../lib/solana/lp/oneCoin';
import { isPlanProblem } from '../../../lib/solana/lp/liquidityMath';
import { HELD_NOT_SENT } from '../../../lib/solana/swap/walletCopy';
import { reloadHeld } from '../../../lib/reloadHold';
import { ONE_COIN_LINE } from './AddOneCoinPanel';
import { SheetContext, type SheetPlace } from '../../sheet/sheetContext';
import type { Bungalow } from '../../../lib/bungalows';
import { HOLD_MS } from '../../../lib/hold';

const OWNER = key();
const wallet = vi.hoisted(() => ({
  publicKey: null as null | PublicKey,
  signTransaction: undefined as undefined | ((t: unknown) => Promise<unknown>),
  sendTransaction: undefined as undefined | ((t: unknown) => Promise<unknown>),
  signMessage: undefined,
  connecting: false,
  wallet: null,
}));
const conn = vi.hoisted(() => ({ connection: { rpcEndpoint: 'fake' } }));
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => wallet, useConnection: () => conn }));
// The final test run and SOL check before the wallet serialize the transaction, which web3
// cannot do under jsdom (its Uint8Array is another realm's): here they pass, and they are
// pinned for real under node (lib/solana/swap/walletSwapSend.test.ts, lib/solana/walletWrite.test.ts).
vi.mock('../../../lib/solana/walletWrite', async (orig) => ({
  ...(await orig<typeof import('../../../lib/solana/walletWrite')>()),
  testBeforeWallet: async () => ({ ok: true, before: 1_000_000_000n, fee: 5_000n, run: { ok: true, err: null, logs: [] } }),
}));
vi.mock('../SolanaConnectButton', () => ({ SolanaConnectButton: () => <button type="button">Connect Solana Wallet</button> }));
// The sheet's green button connects a wallet when none is: the press is seen here.
const connect = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../useSolanaConnect', () => ({ useSolanaConnect: () => connect.open }));
// HOLD THE FLOOR: the sheet's floor engine, its handle recorded, so a held press's pour is seen without a canvas.
// `live`: the wallet of each floor running now, so a test can wait until a wallet's own floor is the one in hand.
const pour = vi.hoisted(() => ({ begin: vi.fn(), abort: vi.fn(), go: vi.fn(), live: [] as string[] }));
vi.mock('../../../lib/floorMoment', async (orig) => {
  const real = await orig<typeof import('../../../lib/floorMoment')>();
  return {
    ...real,
    startFloorMoment: (o: Parameters<typeof real.startFloorMoment>[0]) => {
      const m = real.startFloorMoment(o);
      pour.live.push(o.wallet);
      const stop = () => {
        const at = pour.live.indexOf(o.wallet);
        if (at >= 0) pour.live.splice(at, 1);
        m.stop();
      };
      return { ...m, stop, begin: pour.begin, abort: pour.abort, go: pour.go };
    },
  };
});

// Jupiter's quotes, set in beforeEach. The send path's build and test run are the real ones
// unless a test sets its own; the pair carries the site fee only where a test says so.
type QuoteAsk = { amount: string; inputMint: string; outputMint: string; noPlatformFee?: boolean };
const jup = vi.hoisted(() => ({
  getQuote: undefined as unknown as (p: QuoteAsk) => Promise<JupiterQuote>,
  build: null as null | ((p: { noPlatformFee?: boolean }) => Promise<string>),
  simulate: null as null | ((b64: string) => Promise<SwapSimulation>),
  carries: false,
}));
vi.mock('../../../lib/jupiter', async (orig) => {
  const real = await orig<typeof import('../../../lib/jupiter')>();
  return {
    ...real,
    getQuote: (p: never) => jup.getQuote(p),
    buildSwapTransaction: (p: Parameters<typeof real.buildSwapTransaction>[0]) => (jup.build ?? real.buildSwapTransaction)(p),
    simulateSwap: (b64: string) => (jup.simulate ?? real.simulateSwap)(b64),
    swapCarriesPlatformFee: () => jup.carries,
  };
});

// Step 1's Jupiter send and the read of what it paid: the real ones unless a test sets its own.
type Leg = typeof import('./oneCoinSwap');
const leg = vi.hoisted(() => ({ send: null as null | Leg['sendJupiterLeg'], received: null as null | Leg['receivedBy'] }));
vi.mock('./oneCoinSwap', async (orig) => {
  const real = await orig<Leg>();
  return {
    ...real,
    sendJupiterLeg: (...a: Parameters<Leg['sendJupiterLeg']>) => (leg.send ?? real.sendJupiterLeg)(...a),
    receivedBy: (...a: Parameters<Leg['receivedBy']>) => (leg.received ?? real.receivedBy)(...a),
  };
});

// Our own pool's swap: not ready, with the notes the test puts in.
const venue = vi.hoisted(() => ({ notes: [] as PendingTrade[] }));
vi.mock('../../swap/useVenueSwap', () => ({
  useVenueSwap: () => ({
    loading: false,
    unavailable: 'swaps in our own pools are switched off for now',
    ready: null,
    api: null,
    cfg: null,
    rpc: conn.connection,
    signerState: { kind: 'no-wallet' },
    flow: { state: { step: 'idle' }, locked: false, prepare: async () => {}, confirm: async () => {}, recheck: async () => {}, reset: () => {} },
    pending: {
      notes: venue.notes,
      checking: false,
      message: null,
      recheck: () => {},
      dismiss: () => {},
      record: () => {},
      sent: () => {},
      hold: () => {},
      release: () => {},
      holdsNow: () => venue.notes.length > 0,
    },
  }),
}));

const MINT = key();
const M = MINT.toBase58();
const SOL = 10n ** 9n;
const UNIT = 10n ** 6n;

/** 10 SOL and 1,000 tokens: 0.01 SOL a token. */
function view(lpSupply?: bigint): PoolView {
  const b = buildPool({ plain: true, mint: MINT, quote: SOL_QUOTE, configIndex: 1, quoteReserve: 10n * SOL, tokenReserve: 1_000n * UNIT, openTime: 1n, lpSupply });
  const pool = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
  const config = decodeAmmConfig(b.config.toBase58(), b.accounts[b.config.toBase58()]!.data);
  const quoteIsToken0 = pool.token0Mint === SOL_QUOTE.mint;
  const [q, t] = [10n * SOL, 1_000n * UNIT];
  return {
    address: b.address.toBase58(),
    origin: 'other',
    snapshot: { pool, vault0Amount: quoteIsToken0 ? q : t, vault1Amount: quoteIsToken0 ? t : q, reserve0: quoteIsToken0 ? q : t, reserve1: quoteIsToken0 ? t : q },
    config,
    tokenMint: M,
    quote: SOL_QUOTE,
    quoteIsToken0,
    quoteReserve: q,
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

function search(v: PoolView): PoolSearchRead {
  return {
    kind: 'ok',
    search: {
      mint: M,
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

const facts: WalletFacts = {
  kind: 'ok',
  lamports: 5n * SOL,
  token: { address: key().toBase58(), amount: 500n * UNIT },
  wsol: { exists: false, amount: 0n },
  coin: null,
  lpAccountExists: false,
  rents: { walletFloor: 890_880n, tokenAccount165: 2_039_280n },
};

function readers(v: PoolView, safety: TokenSafety = okToken): LpReaders {
  return {
    programId: LP_PROGRAM,
    safety: vi.fn(async () => new Map([[M, safety]])),
    findPools: vi.fn(async () => search(v)),
    outsidePrice: vi.fn(async (mint: string) => ({ kind: 'ok' as const, solPerToken: mint === M ? 0.01 : 1, source: 'Jupiter' as const })),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => facts),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
  };
}

/** The pool's card, its "Add with one coin" pressed. */
async function openOneCoin(v: PoolView = view(), safety: TokenSafety = okToken, api: LpWriteApi = fakeLpApi()) {
  const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => api), gateRpc: unusedGateRpc };
  render(
    <MemoryRouter initialEntries={[`/pools?mint=${M}`]}>
      <LpInner readers={readers(v, safety)} writes={writes} />
    </MemoryRouter>,
  );
  const card = await screen.findByTestId('lp-pool');
  expect(within(card).getByRole('button', { name: 'Add liquidity' })).toBeInTheDocument();
  fireEvent.click(await within(card).findByRole('button', { name: 'Add with one coin' }));
  return v;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  venue.notes.length = 0;
  leg.send = null;
  leg.received = null;
  jup.build = null;
  jup.simulate = null;
  jup.carries = false;
  wallet.publicKey = OWNER;
  wallet.signTransaction = vi.fn(async (t) => t);
  wallet.sendTransaction = vi.fn(async () => '5'.repeat(88));
  // Jupiter: 49 tokens for every 0.5 SOL, a little under this pool's 50.
  jup.getQuote = vi.fn(async (p) => {
    const out = (BigInt(p.amount) * 49n * UNIT) / (SOL / 2n);
    return {
      inputMint: p.inputMint, outputMint: p.outputMint, inAmount: p.amount, outAmount: out.toString(), otherAmountThreshold: ((out * 99n) / 100n).toString(),
      swapMode: 'ExactIn', slippageBps: 100, priceImpactPct: '0', routePlan: [{ swapInfo: { label: 'Pump.fun Amm' } }], platformFee: null,
    };
  });
});

/**
 * Presses a button on the page's pending card. The card checks once by itself when a note first shows, and a press
 * while that check runs does nothing: the press waits for it.
 */
async function pressCard(name: string | RegExp) {
  const button = within(screen.getByTestId('lp-pending')).getByRole('button', { name });
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'), { timeout: 5_000 });
  fireEvent.click(button);
}

describe('Add with one coin', () => {
  it('is offered beside Add liquidity: one line under the button, the how-it-works in a closed drop-down', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    expect(within(panel).getByTestId('lp-one-line')).toHaveTextContent(ONE_COIN_LINE);
    const how = within(panel).getByText('How it works').closest('details')!;
    expect(how).not.toHaveAttribute('open');
    expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeDisabled();
  });

  it('swaps the share the route’s own quote gives, not half, and reaches the review with the wallet asked 0 times', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const review = await within(panel).findByTestId('lp-one-review');
    // Jupiter pays 49 tokens for 0.5 SOL against this pool's 50, so a little more than half is
    // swapped: 1 SOL × 1,000 × 0.5 / (1,000 × 0.5 + 49 × 10) = 0.505050505 SOL.
    expect(jup.getQuote).toHaveBeenNthCalledWith(1, expect.objectContaining({ amount: '500000000' }));
    expect(jup.getQuote).toHaveBeenNthCalledWith(2, expect.objectContaining({ amount: '505050505' }));
    expect(review).toHaveTextContent('Step 1: swap, through Jupiter');
    expect(review).toHaveTextContent('You pay0.505050505 SOL');
    // This pool's figure for the same swap is said even though its swap is not ready here.
    expect(review).toHaveTextContent(/This pool would pay[\d.,]+ CORN/);
    expect(within(review).getByTestId('lp-one-step2-plan')).toHaveTextContent('Left in your wallet, about');
    expect(within(review).getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it('a coin whose ticker copies USDC is said as "fake USDC" on the form, never as USDC', async () => {
    const copy = { ...okToken, name: 'USD Coin', symbol: 'USDC', verdict: 'warn', warnings: [{ code: 'copies-known-name', text: 'It calls itself USDC, but it is not USDC.' }] } as TokenSafety;
    await openOneCoin(view(), copy);
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const review = await within(panel).findByTestId('lp-one-review');
    expect(review).toHaveTextContent(/This pool would pay[\d.,]+ fake USDC/);
    expect(review).not.toHaveTextContent(/\d USDC/);
  });

  it('a step 2 this wallet owes on this pool opens as step 2: step 1 is not offered', async () => {
    const v = view();
    saveStepTwo(OWNER.toBase58(), { pool: v.address, paid: 'quote', kept: SOL / 2n, got: 49n * UNIT, gotExact: true, bps: 100n, signature: '4'.repeat(88), at: Date.now() });
    await openOneCoin(v);
    const step2 = await screen.findByTestId('lp-one-step2');
    expect(step2).toHaveTextContent('Step 1 is done');
    expect(screen.getByTestId('lp-add-panel')).toHaveTextContent('Step 2: add both coins');
    expect(screen.queryByRole('button', { name: 'Review: add with one coin' })).toBeNull();
  });

  it('a swap this wallet sent and the chain has not answered for holds step 1; a lost answer says 2 minutes at most', async () => {
    venue.notes.push({ kind: 'jupiter-swap', signature: null, lastValidBlockHeight: null, sentAt: Date.now(), pool: null, blockhash: null });
    await openOneCoin();
    const held = await screen.findByTestId('lp-one-held');
    expect(held).toHaveTextContent('2 minutes at most');
    expect(held).not.toHaveTextContent('10 minutes');
    expect(held).toHaveTextContent('Turn step 1 back on now');
    const panel = screen.getByTestId('lp-one-coin-panel');
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeDisabled();
  });
});

describe('Add with one coin: what step 2 puts in is rounded up', () => {
  /** `raw` at `decimals`, rounded up at four decimals, trailing zeros dropped: the review's figure. */
  const up4 = (raw: bigint, decimals: number) => {
    const units = (raw + 10n ** BigInt(decimals - 4) - 1n) / 10n ** BigInt(decimals - 4);
    const frac = (units % 10_000n).toString().padStart(4, '0').replace(/0+$/, '');
    return `${(units / 10_000n).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
  };

  it('step 1’s review says step 2’s "You put in about" rounded up, in SOL and in the token', async () => {
    // A pool of 3,000,000 shares, so each side of what step 2 adds runs past the fourth decimal.
    const v = await openOneCoin(view(3_000_000n));
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const plan = await within(panel).findByTestId('lp-one-step2-plan');
    // Step 1 swaps 0.505050505 SOL for 49,494,949 units (49 tokens per 0.5 SOL); step 2 adds what that leaves.
    expect(jup.getQuote).toHaveBeenNthCalledWith(2, expect.objectContaining({ amount: '505050505' }));
    const two = stepTwo(v.snapshot, { quoteIsToken0: v.quoteIsToken0, paid: 'quote', kept: SOL - 505_050_505n, got: 49_494_949n, bps: 100n });
    if (isPlanProblem(two)) throw new Error('no step 2');
    const cost = v.quoteIsToken0 ? { sol: two.plan.cost0, tok: two.plan.cost1 } : { sol: two.plan.cost1, tok: two.plan.cost0 };
    expect(cost.sol % 100_000n).not.toBe(0n);
    expect(cost.tok % 100n).not.toBe(0n);
    expect(within(plan).getByText('You put in about').nextElementSibling).toHaveTextContent(`${up4(cost.sol, 9)} SOL and ${up4(cost.tok, 6)} CORN`);
  });
});

// Money review 2026-10-14 (m-1, m-2). The review below swaps 0.505050505 SOL for 49,494,949
// units, at least 48,999,999. The send takes a fresh quote: 49,000,000, at least 48,510,000.
const SENT_SIG = '5'.repeat(88);
const OTHER_SIG = '4'.repeat(88);
const sentOn =
  (out: string, floor: string): Leg['sendJupiterLeg'] =>
  async (_d, a) => ({ kind: 'sent', signature: SENT_SIG, outcome: 'confirmed', quote: { ...a.shown, outAmount: out, otherAmountThreshold: floor }, feeWaived: false });
const otherTab = (v: PoolView, over: Partial<StepTwoNote> = {}): StepTwoNote => ({
  pool: v.address, paid: 'quote', kept: SOL / 2n, got: 49n * UNIT, gotExact: true, bps: 100n, signature: OTHER_SIG, at: Date.now(), ...over,
});
const tabWrote = () => fireEvent(window, new StorageEvent('storage', { key: `lp:one-coin:${OWNER.toBase58()}` }));

async function toReview() {
  const v = await openOneCoin();
  const panel = await screen.findByTestId('lp-one-coin-panel');
  await within(panel).findByText(/after both steps/);
  fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
  fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
  const review = await within(panel).findByTestId('lp-one-review');
  return { v, sign: () => fireEvent.click(within(review).getByRole('button', { name: 'Sign in wallet' })) };
}

describe('Add with one coin: what step 1 paid', () => {
  it('paid under the review’s floor but over the sent transaction’s: the figure read is kept, never "could not be read"', async () => {
    const { v, sign } = await toReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    sign();
    const step2 = await screen.findByTestId('lp-one-step2');
    expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ got: 48_700_000n, gotExact: true });
    expect(step2).not.toHaveTextContent('could not be read');
  });

  it('when what it paid cannot be read, step 2 starts from the sent transaction’s floor, not the review’s', async () => {
    const { v, sign } = await toReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => null);
    sign();
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('at least');
    expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ got: 48_510_000n, gotExact: false });
  });

  it('is written down before what it paid is read, so no tab offers step 1 meanwhile', async () => {
    const { v, sign } = await toReview();
    let answer: (x: bigint | null) => void = () => {};
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(() => new Promise<bigint | null>((r) => (answer = r)));
    sign();
    await waitFor(() => expect(leg.received).toHaveBeenCalled());
    expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ signature: SENT_SIG, got: 48_510_000n, gotExact: false });
    await act(async () => answer(48_700_000n));
    await screen.findByTestId('lp-one-step2');
    expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ got: 48_700_000n, gotExact: true });
  });
});

// The train's third review (#1422): while what step 1 paid is read, another tab can work on the same step 2.
describe('Add with one coin: what step 1 paid, read while another tab works', () => {
  const LANDED_DEPOSIT = '8'.repeat(88);
  it('a deposit another tab sent from the floor meanwhile is kept on the note the exact figure goes onto', async () => {
    const { v, sign } = await toReview();
    let answer: (x: bigint | null) => void = () => {};
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(() => new Promise<bigint | null>((r) => (answer = r)));
    sign();
    await waitFor(() => expect(leg.received).toHaveBeenCalled());
    saveStepTwo(OWNER.toBase58(), { ...readStepTwo(OWNER.toBase58(), v.address)!, deposit: LANDED_DEPOSIT });
    await act(async () => answer(48_700_000n));
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ got: 48_700_000n, gotExact: true, deposit: LANDED_DEPOSIT }));
  });

  it('a deposit another tab sent from the floor and saw land: step 2 is not offered here, the form is back', async () => {
    const v = view();
    const api = fakeLpApi();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: LANDED_DEPOSIT, slot: 1 });
    await openOneCoin(v, okToken, api);
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const review = await within(panel).findByTestId('lp-one-review');
    let answer: (x: bigint | null) => void = () => {};
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(() => new Promise<bigint | null>((r) => (answer = r)));
    fireEvent.click(within(review).getByRole('button', { name: 'Sign in wallet' }));
    await waitFor(() => expect(leg.received).toHaveBeenCalled());
    saveStepTwo(OWNER.toBase58(), { ...readStepTwo(OWNER.toBase58(), v.address)!, deposit: LANDED_DEPOSIT });
    await act(async () => answer(48_700_000n));
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeEnabled(), { timeout: 5_000 });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it('a step 2 another tab finished meanwhile is not written again, nor offered here: the form is back', async () => {
    const { v, sign } = await toReview();
    let answer: (x: bigint | null) => void = () => {};
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(() => new Promise<bigint | null>((r) => (answer = r)));
    sign();
    await waitFor(() => expect(leg.received).toHaveBeenCalled());
    clearStepTwo(OWNER.toBase58(), v.address);
    await act(async () => answer(48_700_000n));
    const panel = screen.getByTestId('lp-one-coin-panel');
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeEnabled(), { timeout: 5_000 });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });
});

describe('Add with one coin: step 1 landed in another tab', () => {
  it('turns this tab’s open form into step 2', async () => {
    const v = await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeInTheDocument();
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    tabWrote();
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('444444…4444');
    expect(screen.queryByRole('button', { name: 'Review: add with one coin' })).toBeNull();
  });

  it('Review reads it first: step 2 opens and Jupiter is not asked', async () => {
    const v = await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    await screen.findByTestId('lp-one-step2');
    expect(jup.getQuote).not.toHaveBeenCalled();
  });

  it('one that lands while Review reads the prices opens step 2, not a review', async () => {
    const v = await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    const price = jup.getQuote;
    jup.getQuote = vi.fn(async (p) => {
      saveStepTwo(OWNER.toBase58(), otherTab(v));
      return price(p);
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('444444…4444');
    expect(screen.queryByTestId('lp-one-review')).toBeNull();
  });

  it('one found while Review reads the prices, whose deposit already landed: Review is not left reading, the form is back', async () => {
    const v = view();
    const api = fakeLpApi();
    const LANDED = '8'.repeat(88);
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: LANDED, slot: 1 });
    await openOneCoin(v, okToken, api);
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    const price = jup.getQuote;
    jup.getQuote = vi.fn(async (q) => {
      saveStepTwo(OWNER.toBase58(), otherTab(v, { deposit: LANDED }));
      return price(q);
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull(), { timeout: 5_000 });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Review: add with one coin' })).toBeEnabled(), { timeout: 5_000 });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
  });

  it('Sign reads it again: step 2 opens and nothing is sent', async () => {
    const { v, sign } = await toReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    sign();
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('444444…4444');
    expect(leg.send).not.toHaveBeenCalled();
  });

  it('one that lands while the press is on its way stops it right before the wallet', async () => {
    const { v, sign } = await toReview();
    leg.send = vi.fn<Leg['sendJupiterLeg']>(async (d, a) => {
      saveStepTwo(OWNER.toBase58(), otherTab(v));
      if (d.holdsNow()) return { kind: 'not-sent', title: 'Not sent', message: HELD_NOT_SENT };
      return { kind: 'sent', signature: SENT_SIG, outcome: 'confirmed', quote: a.shown, feeWaived: false };
    });
    sign();
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('444444…4444');
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(OTHER_SIG);
  });

  it('a tab that opened step 2 on the floor takes the figure once the other tab has read it', async () => {
    const v = await openOneCoin();
    await screen.findByTestId('lp-one-coin-panel');
    saveStepTwo(OWNER.toBase58(), otherTab(v, { got: 48_510_000n, gotExact: false }));
    tabWrote();
    expect(await screen.findByTestId('lp-one-step2')).toHaveTextContent('could not be read');
    saveStepTwo(OWNER.toBase58(), otherTab(v, { got: 48_700_000n, gotExact: true }));
    tabWrote();
    await waitFor(() => expect(screen.getByTestId('lp-one-step2')).not.toHaveTextContent('could not be read'));
  });
});

describe('Add with one coin: a new deploy never reloads the page under step 1', () => {
  it('holds the reload from Sign until step 1 is answered, as the swap page does', async () => {
    const { sign } = await toReview();
    let answer: () => void = () => {};
    leg.received = vi.fn(async () => 49_000_000n);
    leg.send = vi.fn<Leg['sendJupiterLeg']>(
      (_d, a) => new Promise((r) => (answer = () => r({ kind: 'sent', signature: SENT_SIG, outcome: 'confirmed', quote: a.shown, feeWaived: false }))),
    );
    expect(reloadHeld()).toBe(false);
    sign();
    await waitFor(() => expect(leg.send).toHaveBeenCalled());
    expect(reloadHeld()).toBe(true);
    await act(async () => answer());
    await screen.findByTestId('lp-one-step2');
    expect(reloadHeld()).toBe(false);
  });
});

describe('Add with one coin: step 1’s review says what is sent', () => {
  it('says the price change from Jupiter’s quote, as the swap page does', async () => {
    const priced = jup.getQuote;
    jup.getQuote = vi.fn(async (p: QuoteAsk) => ({ ...(await priced(p)), priceImpactPct: '0.0123' }));
    await toReview();
    const review = screen.getByTestId('lp-one-review');
    expect(within(review).getByText('Price change').nextElementSibling).toHaveTextContent(/^1\.23%$/);
    expect(review).not.toHaveTextContent('This trade moves the price');
  });

  it('a large price change carries the swap page’s warning', async () => {
    const priced = jup.getQuote;
    jup.getQuote = vi.fn(async (p: QuoteAsk) => ({ ...(await priced(p)), priceImpactPct: '0.08' }));
    await toReview();
    const review = screen.getByTestId('lp-one-review');
    expect(within(review).getByText('Price change').nextElementSibling).toHaveTextContent(/^8\.00%$/);
    expect(review).toHaveTextContent('This trade moves the price by 8.00%. You get noticeably less than the current price suggests.');
  });

  it('a price change Jupiter did not give is "could not be read", never 0%', async () => {
    const priced = jup.getQuote;
    jup.getQuote = vi.fn(async (p: QuoteAsk) => ({ ...(await priced(p)), priceImpactPct: 'n/a' }));
    await toReview();
    expect(within(screen.getByTestId('lp-one-review')).getByText('Price change').nextElementSibling).toHaveTextContent(/^could not be read$/);
  });

  describe('on a route whose transaction cannot take the site fee (BAYLA’s pump.fun route, the 6014 retry)', () => {
    // An empty v0 transaction, as Jupiter's build hands one back (made under node: web3 cannot serialize under jsdom),
    // paid by the connected wallet as Jupiter builds it for `user`: its fee payer, at byte 70, is OWNER.
    const NO_FEE_TX = (() => {
      const b = Uint8Array.from(atob('AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAAAQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcAAA=='), (c) => c.charCodeAt(0));
      b.set(OWNER.toBytes(), 70);
      return btoa(String.fromCharCode(...b));
    })();
    const SIXTY_FOURTEEN: SwapSimulation = { ok: false, reason: 'custom program error: 0x177e', jupiterIncorrectTokenProgram: true };
    beforeEach(() => {
      jup.carries = true;
      // The site's 0.5% inside every quote, unless one with no fee is asked for.
      const priced = jup.getQuote;
      jup.getQuote = vi.fn(async (p: QuoteAsk) => {
        const q = await priced(p);
        if (p.noPlatformFee) return q;
        const out = (BigInt(q.outAmount) * 995n) / 1000n;
        return { ...q, outAmount: out.toString(), otherAmountThreshold: ((out * 99n) / 100n).toString(), platformFee: { amount: '1', feeBps: 50 } };
      });
      // The fee-bearing transaction fails its test run with Jupiter's 6014; the no-fee one passes.
      jup.build = vi.fn(async (p: { noPlatformFee?: boolean }) => (p.noPlatformFee ? NO_FEE_TX : 'fee-bearing'));
      jup.simulate = vi.fn(async (b64: string) => (b64 === NO_FEE_TX ? { ok: true, reason: null, jupiterIncorrectTokenProgram: false } : SIXTY_FOURTEEN));
    });

    it('a review that said 0.50% is made again, saying no site fee, and the wallet is not asked', async () => {
      const { sign } = await toReview();
      const first = screen.getByTestId('lp-one-review');
      expect(within(first).getByText('Site fee').nextElementSibling).toHaveTextContent('0.50%, inside the quote');
      expect(within(first).queryByTestId('lp-one-no-fee')).toBeNull();
      sign();
      const panel = screen.getByTestId('lp-one-coin-panel');
      const noFee = await within(panel).findByTestId('lp-one-no-fee');
      expect(noFee).toHaveTextContent(NO_SITE_FEE_ROUTE_COPY);
      expect(within(panel).getByTestId('lp-one-said')).toHaveTextContent('Quote changed: The site fee cannot be taken on this route, so the figures changed. Nothing was sent.');
      const again = screen.getByTestId('lp-one-review');
      expect(within(again).getByText('Site fee').nextElementSibling).toHaveTextContent('none on this route');
      // The review made again is the no-fee quote, which is what the next Sign sends.
      expect(jup.getQuote).toHaveBeenLastCalledWith(expect.objectContaining({ noPlatformFee: true }));
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
      expect(within(again).getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
    });

    it('a build Jupiter refuses once at Sign is asked again: the press goes on to the no-fee review', async () => {
      const built = jup.build!;
      let refused = 0;
      jup.build = vi.fn(async (p: { noPlatformFee?: boolean }) => {
        if (refused++ === 0) throw new JupiterBusyError('Could not build swap (502)', 502);
        return built(p);
      });
      const { sign } = await toReview();
      sign();
      const panel = screen.getByTestId('lp-one-coin-panel');
      await within(panel).findByTestId('lp-one-no-fee', {}, { timeout: 8_000 });
      expect(jup.build).toHaveBeenCalledTimes(3);
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
    }, 20_000);

    it('the next Sign sends what that review said: the no-fee transaction, to the wallet once', async () => {
      const real = await vi.importActual<Leg>('./oneCoinSwap');
      // The real send path; only the chain reads after the wallet are stood in for. Through the
      // wallet's own send (no `sign`): web3 cannot serialize what a wallet signed under jsdom, and
      // the page's send of signed bytes is pinned under node (lib/solana/swap/walletSwapSend.test.ts).
      const rpc = { getBlockHeight: async () => 1_000, getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [null] }) };
      leg.send = vi.fn<Leg['sendJupiterLeg']>((d, a) => real.sendJupiterLeg({ ...d, sign: undefined, rpc: rpc as never, confirm: async () => 'confirmed' }, a));
      leg.received = vi.fn(async () => 50_000_000n);
      const { sign } = await toReview();
      sign();
      const again = await screen.findByTestId('lp-one-no-fee');
      expect(wallet.sendTransaction).not.toHaveBeenCalled();
      fireEvent.click(within(again.closest('[data-testid="lp-one-review"]') as HTMLElement).getByRole('button', { name: 'Sign in wallet' }));
      await screen.findByTestId('lp-one-step2');
      expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
      // What reached the wallet is the one no-fee rebuild, after its test run passed.
      expect(jup.build).toHaveBeenLastCalledWith(expect.objectContaining({ noPlatformFee: true }));
      expect(jup.simulate).toHaveBeenLastCalledWith(NO_FEE_TX);
      expect(leg.send).toHaveBeenCalledTimes(2);
      expect(leg.send).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ shown: expect.objectContaining({ platformFee: null }) }));
    });
  });

  it('a quote Jupiter refuses once while the review is made is asked again: the review comes', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    const priced = jup.getQuote;
    let refused = 0;
    jup.getQuote = vi.fn(async (p: QuoteAsk) => {
      if (refused++ === 0) throw new JupiterBusyError('Quote unavailable (502)', 502);
      return priced(p);
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const review = await within(panel).findByTestId('lp-one-review', {}, { timeout: 8_000 });
    expect(review).toHaveTextContent('You pay0.505050505 SOL');
    expect(jup.getQuote).toHaveBeenNthCalledWith(2, expect.objectContaining({ amount: '500000000' }));
  }, 20_000);

  it('a pair that carries no site fee says "none on this pair", with no no-fee line', async () => {
    await toReview();
    const review = screen.getByTestId('lp-one-review');
    expect(within(review).getByText('Site fee').nextElementSibling).toHaveTextContent(/^none on this pair$/);
    expect(within(review).queryByTestId('lp-one-no-fee')).toBeNull();
  });
});

// Island answer twenty-four: the amount's chips, and the coin's name as a press that copies its address.
describe('Add with one coin: the amount’s chips and the coin’s name', () => {
  const writeText = vi.fn(async () => {});
  const vibrate = vi.fn(() => true);
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
  });

  it('paying SOL: 0.05 SOL, 0.5 SOL and Max, each 44px and a tick; Max keeps both steps’ fees back', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    const hint = await within(panel).findByText(/after both steps/);
    const most = hint.textContent!.match(/Up to ([\d.,]+) SOL/)![1]!.replace(/,/g, '');
    const box = within(panel).getByLabelText('SOL to put in') as HTMLInputElement;
    const chips = ['0.05 SOL', '0.5 SOL', 'Max SOL'].map((name) => within(panel).getByRole('button', { name }));
    for (const c of chips) expect(c.className).toContain('min-h-[44px]');
    // In the box's own row, after it: the door's first screen gets no new line (e2e/door-lands.spec.ts),
    // and the field's label still names the box.
    for (const c of chips) expect(c.parentElement).toBe(box.parentElement);
    expect(box.compareDocumentPosition(chips[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(chips[0]!);
    expect(box.value).toBe('0.05');
    fireEvent.click(chips[1]!);
    expect(box.value).toBe('0.5');
    fireEvent.click(chips[2]!);
    expect(Number(box.value)).toBe(Number(most));
    expect(vibrate).toHaveBeenCalledTimes(3);
  });

  it('paying the token: Max alone, the whole balance, and no SOL amounts', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.click(within(within(panel).getByRole('group', { name: 'Pay with' })).getByRole('button', { name: 'CORN' }));
    expect(within(panel).queryByRole('button', { name: '0.05 SOL' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: '0.5 SOL' })).toBeNull();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Max CORN' }));
    expect(Number((within(panel).getByLabelText('CORN to put in') as HTMLInputElement).value)).toBe(500);
  });

  it('names the token as a 44px press that copies its whole address', async () => {
    await openOneCoin();
    const panel = await screen.findByTestId('lp-one-coin-panel');
    const name = within(panel).getByTestId('coin-name');
    expect(name).toHaveAccessibleName(`CORN: copy its address ${M}`);
    expect(name.className).toContain('min-h-[44px]');
    // On the heading's line, its reach taken back, so the door's first screen gets no new line.
    expect(name.parentElement).toBe(within(panel).getByRole('heading', { name: 'Add with one coin' }).parentElement);
    expect(name.className).toContain('-my-3');
    await act(async () => {
      fireEvent.click(name);
    });
    expect(writeText).toHaveBeenCalledWith(M);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });
});

// Island answer twenty-five, screen 1: the sheet hosts this form, drawn as the island drew it.
describe('Add with one coin, in the sheet', () => {
  function inSheet(v: PoolView = view(), rs: LpReaders = readers(v)) {
    const room = { id: 'corn', name: 'Corn', symbol: 'CORN', chain: 'solana', address: M, venueSolPool: v.address, live: true } as unknown as Bungalow;
    const place: SheetPlace = { kind: 'add', room, bayla: <p data-testid="her-line">12.34° Observer. Every day in this pool counts double.</p> };
    const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => fakeLpApi()), gateRpc: unusedGateRpc };
    render(
      <MemoryRouter initialEntries={['/corn?sheet=add']}>
        <SheetContext.Provider value={place}>
          <LpInner readers={rs} writes={writes} home={{ mint: M, pool: v.address }} />
        </SheetContext.Provider>
      </MemoryRouter>,
    );
    return v;
  }

  it('opens by itself and holds only what was drawn: the amount, three chips, two rows, the fee line, her line, one green button', async () => {
    inSheet();
    const amount = await screen.findByTestId('sheet-amount');
    const panel = screen.getByTestId('lp-one-coin-panel');
    expect(amount).toHaveAttribute('placeholder', '0');
    expect(within(panel).getByRole('group', { name: 'How much SOL' }).querySelectorAll('button')).toHaveLength(3);
    for (const chip of ['0.05 SOL', '0.5 SOL', 'Max SOL']) expect(within(panel).getByRole('button', { name: chip })).toBeInTheDocument();
    const facts = within(panel).getByTestId('lp-door-facts');
    expect(facts).toHaveTextContent('Pool price1 CORN = 0.01 SOL');
    expect(facts).toHaveTextContent('Outside price0.01 SOL');
    expect(within(facts).getByTestId('sheet-fee-line').textContent).toMatch(/^LPs keep \d+\.\d{3}% of each trade, the venue \d+\.\d{3}%\.$/);
    expect(within(panel).getByTestId('her-line')).toBeInTheDocument();
    // One green button on the sheet, and it says the island's words.
    expect(panel.querySelectorAll('.btn-primary')).toHaveLength(1);
    expect(within(panel).getByRole('button', { name: 'Add SOL + CORN' })).toHaveClass('btn-primary');
    // Nothing else: no pay-with toggle, no paragraph, no how-it-works, no second button, no slippage.
    expect(within(panel).queryByRole('group', { name: 'Pay with' })).toBeNull();
    expect(within(panel).queryByTestId('lp-one-what')).toBeNull();
    expect(within(panel).queryByTestId('lp-one-line')).toBeNull();
    expect(within(panel).queryByText('How it works')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'I have both coins' })).toBeNull();
    expect(within(panel).queryByText(/Slippage/)).toBeNull();
    // The card the form rides on is not seen: only the door's slot is.
    expect(screen.getByTestId('lp-pool').closest('[hidden]')).not.toBeNull();
  });

  it('a chip fills the amount and is the chosen one until a key is typed', async () => {
    inSheet();
    const amount = await screen.findByTestId('sheet-amount');
    const half = screen.getByRole('button', { name: '0.5 SOL' });
    fireEvent.click(half);
    expect(amount).toHaveValue('0.5');
    expect(half).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(amount, { target: { value: '0.3' } });
    expect(half).toHaveAttribute('aria-pressed', 'false');
  });

  it('the green button asks the same review Review asked, inside the sheet', async () => {
    inSheet();
    const amount = await screen.findByTestId('sheet-amount');
    const panel = screen.getByTestId('lp-one-coin-panel');
    await within(panel).findByText('Max SOL');
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Max SOL' })).toBeEnabled());
    fireEvent.change(amount, { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add SOL + CORN' }));
    const review = await within(panel).findByTestId('lp-one-review');
    expect(review).toHaveTextContent('Step 1: swap, through Jupiter');
    expect(wallet.sendTransaction).not.toHaveBeenCalled();
  });

  it('a pool that could not be read says so, with its way on: never an empty sheet', async () => {
    const v = view();
    const rs = { ...readers(v), findPools: vi.fn(async () => ({ kind: 'unread', detail: 'the RPC refused' }) as PoolSearchRead) };
    inSheet(v, rs);
    expect(await screen.findByText('The pool could not be read just now.')).toBeVisible();
    expect(screen.getByRole('button', { name: /Read again/ })).toBeVisible();
    expect(screen.queryByTestId('sheet-amount')).toBeNull();
  });

  it('while the pool is read, the sheet says so', async () => {
    const v = view();
    const rs = { ...readers(v), findPools: vi.fn(() => new Promise<PoolSearchRead>(() => {})) };
    inSheet(v, rs);
    expect(await screen.findByText('Reading the token and its pools from the chain…')).toBeVisible();
  });

  it('with no wallet the green button connects one, never a second button', async () => {
    wallet.publicKey = null;
    connect.open.mockClear();
    inSheet();
    await screen.findByTestId('sheet-amount');
    const go = screen.getByRole('button', { name: 'Add SOL + CORN' });
    expect(go).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Connect Solana Wallet' })).toBeNull();
    fireEvent.click(go);
    expect(connect.open).toHaveBeenCalledTimes(1);
  });
});

// Island answer thirty-five: THE SECOND SIGNATURE IS THE SECOND TAP. Step 2 opened as the Add
// liquidity form on what step 1 left, two boxes to type in. The owner, who had chosen 0.1 SOL,
// read 0.0498 SOL as the wrong amount, typed 0.1 again and added double (2026-11-11, his
// frames and the chain). Pinned here: step 2 opens ON its review, asked for once from exactly
// what step 1 left; the line above says the amount chosen and where each part went; Cancel is
// the form, as it always was; and what cannot be reviewed opens the form with its own words.
describe('Add with one coin: step 2 opens on its review', () => {
  /** An API whose deposit builds: the review a real builder would hand back. */
  const reviewing = (v: PoolView) =>
    fakeLpApi({ prepareLpDeposit: vi.fn(async (): Promise<Prepared> => ({ ok: true, prepared: prepared(lpDepositSummary(new PublicKey(v.address), MINT)) })) });
  /** The pool's card with this API and these readers, its "Add with one coin" pressed. */
  async function openWith(api: LpWriteApi, v: PoolView, r: LpReaders = readers(v)) {
    const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => api), gateRpc: unusedGateRpc };
    render(
      <MemoryRouter initialEntries={[`/pools?mint=${M}`]}>
        <LpInner readers={r} writes={writes} />
      </MemoryRouter>,
    );
    const card = await screen.findByTestId('lp-pool');
    fireEvent.click(await within(card).findByRole('button', { name: 'Add with one coin' }));
  }
  /** Step 1 reviewed for 1 SOL, signed and landed: it swapped 0.505050505 SOL and paid 48.7 CORN. */
  async function stepOneLands(api: LpWriteApi, v: PoolView) {
    await openWith(api, v);
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await within(panel).findByText(/after both steps/);
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Review: add with one coin' }));
    const review = await within(panel).findByTestId('lp-one-review');
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    fireEvent.click(within(review).getByRole('button', { name: 'Sign in wallet' }));
    return screen.findByTestId('lp-one-step2');
  }
  const boxes = () => [screen.queryByLabelText('SOL to add'), screen.queryByLabelText('CORN to add'), screen.queryByRole('button', { name: 'Review: add liquidity' })];

  it('after step 1 lands there is nothing to type: the deposit is asked for once, from what step 1 left, and its held Sign is on the screen', async () => {
    const v = view();
    const api = reviewing(v);
    await stepOneLands(api, v);
    const add = screen.getByTestId('lp-add-panel');
    const hold = await within(add).findByTestId('tx-sign-hold');
    expect(hold).toBeEnabled();
    // Held to send, on the pools page as on the sheet: no tap opens the wallet.
    expect(hold).toHaveTextContent('Hold to add liquidity');
    expect(within(add).queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    expect(add).toHaveTextContent('Step 2: add both coins');
    for (const el of boxes()) expect(el).toBeNull();
    // 1 SOL chosen, 0.505050505 swapped: 0.494949495 SOL kept, 48.7 CORN got. At this pool's 0.01 SOL a
    // token the SOL kept would need more CORN than step 1 paid, so the CORN drives, at all of it.
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
    expect(api.prepareLpDeposit).toHaveBeenCalledWith(conn.connection, expect.objectContaining({ kind: 'open' }), expect.anything(), expect.objectContaining({ driving: 'token', maxIn: 48_700_000n, slippageBps: 100n }));
    // Nothing reached the wallet for step 2: the review is read first, and signed by a press.
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('the line above it says the amount chosen, what step 1 swapped of it, and what that left', async () => {
    const v = view();
    const step2 = await stepOneLands(reviewing(v), v);
    // 0.505050505 + 0.494949495 = 1: the two parts of the paid coin are exact and add up to the amount chosen.
    expect(step2).toHaveTextContent('You chose 1 SOL. Step 1 (555555…5555) swapped 0.505050505 SOL of it for 48.7 CORN. That left 0.494949495 SOL and that CORN for step 2: one more signature.');
    expect(readStepTwo(OWNER.toBase58(), v.address)).toMatchObject({ total: SOL, kept: 494_949_495n, got: 48_700_000n });
  });

  it('Cancel on that review is the form, filled with what step 1 left, and no review opens by itself again', async () => {
    const v = view();
    const api = reviewing(v);
    await stepOneLands(api, v);
    const add = screen.getByTestId('lp-add-panel');
    fireEvent.click(await within(add).findByRole('button', { name: 'Cancel' }));
    expect(await within(add).findByLabelText('CORN to add')).toHaveValue('48.7');
    expect(within(add).getByRole('button', { name: 'Review: add liquidity' })).toBeEnabled();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
    expect(within(add).queryByTestId('tx-sign-hold')).toBeNull();
    // The form is the ordinary one from here: its own Review asks again.
    fireEvent.click(within(add).getByRole('button', { name: 'Review: add liquidity' }));
    expect(await within(add).findByTestId('tx-sign-hold')).toBeEnabled();
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(2);
  });

  it('a step 2 owed from before (a reload, another tab) opens on its review too, and a note with no total keeps the sentence it had', async () => {
    const v = view();
    const api = reviewing(v);
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    await openWith(api, v);
    const step2 = await screen.findByTestId('lp-one-step2');
    expect(step2).toHaveTextContent('Step 1 is done (444444…4444). It left you 0.5 SOL and 49 CORN to add.');
    expect(step2).not.toHaveTextContent('You chose');
    expect(await within(screen.getByTestId('lp-add-panel')).findByTestId('tx-sign-hold')).toBeEnabled();
    for (const el of boxes()) expect(el).toBeNull();
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
  });

  it('a review the builder refuses is said as any refusal is, and Start over is the form', async () => {
    const v = view();
    const api = fakeLpApi({ prepareLpDeposit: vi.fn(async (): Promise<Prepared> => ({ ok: false, outcome: { status: 'not-sent', stage: 'build', message: 'the price moved' } })) });
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    await openWith(api, v);
    const add = await screen.findByTestId('lp-add-panel');
    expect(await within(add).findByText(/the price moved/)).toBeInTheDocument();
    fireEvent.click(within(add).getByRole('button', { name: 'Start over' }));
    // Asked for again on each look: the box is drawn anew when the wallet is read again after an outcome.
    await waitFor(() => expect(within(add).getByLabelText('SOL to add')).toBeInTheDocument());
    expect(within(add).queryByTestId('tx-sign-hold')).toBeNull();
    expect(api.prepareLpDeposit).toHaveBeenCalledTimes(1);
  });

  it('balances that cannot be read open the form at once, as before, and nothing is asked for', async () => {
    const v = view();
    const api = reviewing(v);
    const r = readers(v);
    r.wallet = vi.fn(async () => ({ kind: 'unread' as const, detail: 'the network did not answer' }));
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    await openWith(api, v, r);
    const add = await screen.findByTestId('lp-add-panel');
    expect(await within(add).findByLabelText('SOL to add')).toBeInTheDocument();
    expect(within(add).getByRole('button', { name: 'Review: add liquidity' })).toBeInTheDocument();
    expect(within(add).queryByTestId('lp-add-opening')).toBeNull();
    expect(api.prepareLpDeposit).not.toHaveBeenCalled();
  });

  it('amounts this wallet cannot fund open the form with its own words for why, and nothing is asked for', async () => {
    const v = view();
    const api = reviewing(v);
    const r = readers(v);
    // The wallet no longer holds the CORN step 1 paid.
    r.wallet = vi.fn(async () => ({ ...facts, token: { address: key().toBase58(), amount: 1n } }));
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    await openWith(api, v, r);
    const add = await screen.findByTestId('lp-add-panel');
    expect(await within(add).findByLabelText('CORN to add')).toBeInTheDocument();
    expect(within(add).getByRole('button', { name: 'Review: add liquidity' })).toBeDisabled();
    expect(api.prepareLpDeposit).not.toHaveBeenCalled();
  });

  it('while the balances are read the form’s boxes are never drawn; past the wait, the form opens', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const v = view();
      const api = reviewing(v);
      const r = readers(v);
      r.wallet = vi.fn(() => new Promise<WalletFacts>(() => {}));
      saveStepTwo(OWNER.toBase58(), otherTab(v));
      await openWith(api, v, r);
      const add = await screen.findByTestId('lp-add-panel');
      expect(within(add).getByTestId('lp-add-opening')).toHaveTextContent('Reading the pool and the price again');
      for (const el of boxes()) expect(el).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(OPEN_ON_REVIEW_MS + 50); });
      expect(within(add).queryByTestId('lp-add-opening')).toBeNull();
      expect(within(add).getByLabelText('SOL to add')).toBeInTheDocument();
      expect(api.prepareLpDeposit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// THE HOLD on the Add sheet (island answer forty, step 2b; the owner's ruling 11-29: the press that opens the wallet is
// held for one second, never tapped). In the sheet, step 1's Sign (Jupiter's review here) and step 2's Sign (the deposit,
// "Hold the floor") are held; on the pools page step 1 stays a tap, and every deposit is held (AddLiquidityPanel).
describe('THE HOLD on the Add sheet', () => {
  const reviewing = (v: PoolView) =>
    fakeLpApi({ prepareLpDeposit: vi.fn(async (): Promise<Prepared> => ({ ok: true, prepared: prepared(lpDepositSummary(new PublicKey(v.address), MINT)) })) });
  function sheetTree(api: LpWriteApi, v: PoolView = view(), extra: Partial<LpReaders> = {}) {
    const room = { id: 'corn', name: 'Corn', symbol: 'CORN', chain: 'solana', address: M, venueSolPool: v.address, live: true } as unknown as Bungalow;
    const place: SheetPlace = { kind: 'add', room, bayla: <p data-testid="her-line">12.34° Observer.</p> };
    const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => api), gateRpc: unusedGateRpc };
    return () => (
      <MemoryRouter initialEntries={['/corn?sheet=add']}>
        <SheetContext.Provider value={place}>
          <LpInner readers={{ ...readers(v), ...extra }} writes={writes} home={{ mint: M, pool: v.address }} />
        </SheetContext.Provider>
      </MemoryRouter>
    );
  }
  function inSheetWith(api: LpWriteApi, v: PoolView = view(), extra: Partial<LpReaders> = {}) {
    render(sheetTree(api, v, extra)());
    return v;
  }
  /** A finger's tap: its press, let go at once, then its click. */
  const tap = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1 });
    fireEvent.click(el);
  };
  /** Held a whole second by the clock, then let go. */
  const holdFor = async (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await act(async () => void (await new Promise((r) => setTimeout(r, HOLD_MS + 60))));
    fireEvent.pointerUp(el, { button: 0, pointerId: 1 });
  };
  async function toSheetReview() {
    const amount = await screen.findByTestId('sheet-amount');
    const panel = screen.getByTestId('lp-one-coin-panel');
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Max SOL' })).toBeEnabled());
    fireEvent.change(amount, { target: { value: '1' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add SOL + CORN' }));
    return within(panel).findByTestId('lp-one-review');
  }

  it('step 1’s Sign through Jupiter is held: a tap sends nothing and says so; a whole second sends it once', async () => {
    inSheetWith(reviewing(view()));
    const review = await toSheetReview();
    expect(within(review).queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    const go = within(review).getByTestId('lp-one-sign-hold');
    expect(go).toHaveTextContent('Hold to swap, step 1 of 2');
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    tap(go);
    await act(async () => void (await new Promise((r) => setTimeout(r, 1_200))));
    expect(leg.send).not.toHaveBeenCalled();
    expect(within(review).getByTestId('lp-one-sign-hold-hint')).toHaveTextContent('Nothing was sent.');
    await holdFor(go);
    await waitFor(() => expect(leg.send).toHaveBeenCalledTimes(1));
  });

  it('step 2’s Sign, the deposit, is “Hold the floor”: a tap submits nothing, a whole second submits it once', async () => {
    const v = view();
    const api = reviewing(v);
    api.submitPrepared = vi.fn(async () => ({ status: 'confirmed' as const, signature: SENT_SIG, slot: 1 }));
    inSheetWith(api, v);
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    expect(floor).toHaveTextContent('Hold the floor');
    expect(within(add).queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    await waitFor(() => expect(floor).toBeEnabled());
    tap(floor);
    await act(async () => void (await new Promise((r) => setTimeout(r, 1_200))));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
  });

  // HOLD THE FLOOR (island answer forty §3, piece 1): the pool stands at the sheet's head from the start, and step 2's
  // held press pours: begin under the thumb, abort when let go early, go when the signature lands.
  it('the form keeps its one screen: no floor head over it (the green button stays on the screen at 660 tall)', async () => {
    inSheetWith(reviewing(view()));
    const panel = await screen.findByTestId('lp-one-coin-panel');
    await screen.findByTestId('sheet-amount');
    expect(within(panel).queryByTestId('floor-head')).toBeNull();
  });

  it('step 2’s held press pours: begin under the thumb, abort when let go early, go when the signature lands', async () => {
    const v = view();
    const api = reviewing(v);
    api.submitPrepared = vi.fn(async () => ({ status: 'confirmed' as const, signature: SENT_SIG, slot: 1 }));
    inSheetWith(api, v);
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    // Step 2's screen: the pool at its head, the sheet's own (its corners round, room for its ring).
    expect(screen.getByTestId('floor-head')).toHaveClass('sheet-floor');
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    pour.begin.mockClear();
    pour.abort.mockClear();
    pour.go.mockClear();
    tap(floor);
    expect(pour.begin).toHaveBeenCalledTimes(1);
    expect(pour.abort).toHaveBeenCalledTimes(1);
    await act(async () => void (await new Promise((r) => setTimeout(r, 1_200))));
    await holdFor(floor);
    expect(pour.begin).toHaveBeenCalledTimes(2);
    expect(pour.abort).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(pour.go).toHaveBeenCalledTimes(1), { timeout: 5_000 });
  });

  it('a deposit that could not be confirmed keeps the pour at its edge: its signature can still be checked', async () => {
    const v = view();
    const api = reviewing(v);
    api.submitPrepared = vi.fn(async () => ({ status: 'unknown' as const, signature: SENT_SIG, message: 'not seen yet' }));
    inSheetWith(api, v);
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    pour.abort.mockClear();
    pour.go.mockClear();
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(pour.abort).not.toHaveBeenCalled();
    expect(pour.go).not.toHaveBeenCalled();
  });

  it.each<[string, 'check' | 'dismiss', 'go' | 'abort']>([
    ['the page’s own Check again finds it landed: the brick is laid', 'check', 'go'],
    ['“I checked my wallet”: no answer, so the water settles', 'dismiss', 'abort'],
  ])('a deposit that could not be confirmed, then %s', async (_what, how, then) => {
    const v = view();
    const api = reviewing(v);
    api.submitPrepared = vi.fn(async () => ({ status: 'unknown' as const, signature: SENT_SIG, message: 'not seen yet' }));
    inSheetWith(api, v);
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    const card = await screen.findByTestId('lp-pending', {}, { timeout: 5_000 });
    pour.abort.mockClear();
    pour.go.mockClear();
    // Let go by hand, the chain is asked too (the train's third review, #1422): here it has no answer.
    vi.mocked(api.recheckOutcome).mockResolvedValue(
      how === 'check' ? { status: 'confirmed', signature: SENT_SIG, slot: 1 } : { status: 'unknown', signature: SENT_SIG, message: 'not seen yet' },
    );
    expect(card).toBeInTheDocument();
    await pressCard(how === 'check' ? 'Check again' : /I checked my wallet/);
    await waitFor(() => expect(pour[then]).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    expect(pour[then === 'go' ? 'abort' : 'go']).not.toHaveBeenCalled();
    if (then === 'go') {
      // The panel follows the page's answer through its own settlement: its outcome, both steps done, the step-2 note gone.
      await waitFor(() => expect(screen.getByTestId('lp-one-step2')).toHaveTextContent('Both steps are done.'), { timeout: 5_000 });
      expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
    }
  });

  it('a deposit that could not be confirmed, then Skip step 2 and step 1 again: its late landing ends nothing of the new step 2', async () => {
    const v = view();
    const api = reviewing(v);
    const DEPOSIT = '7'.repeat(88);
    api.submitPrepared = vi.fn(async () => ({ status: 'unknown' as const, signature: DEPOSIT, message: 'not seen yet' }));
    inSheetWith(api, v);
    let review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    await screen.findByTestId('lp-pending', {}, { timeout: 5_000 });
    fireEvent.click(within(screen.getByTestId('lp-one-step2')).getByRole('button', { name: 'Skip step 2' }));
    // Step 1 again, in the same panel: a new swap, so a new step 2.
    review = await toSheetReview();
    const again: Leg['sendJupiterLeg'] = async (_d, a) => ({
      kind: 'sent', signature: OTHER_SIG, outcome: 'confirmed', quote: { ...a.shown, outAmount: '49000000', otherAmountThreshold: '48510000' }, feeWaived: false,
    });
    leg.send = vi.fn(again);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(OTHER_SIG), { timeout: 5_000 });
    pour.abort.mockClear();
    pour.go.mockClear();
    // Now the first deposit is found landed, by the page's own card.
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(screen.queryByTestId('lp-pending')).toBeNull(), { timeout: 5_000 });
    await act(async () => undefined);
    expect(pour.go).not.toHaveBeenCalled();
    expect(screen.getByTestId('lp-one-step2')).not.toHaveTextContent('Both steps are done.');
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(OTHER_SIG);
  }, 20_000);

  // The train's second review (#1422): a step 2 is its own wallet's, and its deposit is saved with it.
  const DEPOSIT = '7'.repeat(88);
  const STRANGER = key();
  /** Step 1 lands, step 2's deposit goes out and the chain has no answer for it yet: the page's card holds it. */
  async function depositUnanswered(api: LpWriteApi) {
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'unknown', signature: DEPOSIT, message: 'not seen yet' });
    api.submitPrepared = vi.fn(async () => ({ status: 'unknown' as const, signature: DEPOSIT, message: 'not seen yet' }));
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    await screen.findByTestId('lp-pending', {}, { timeout: 5_000 });
  }

  it('a deposit with no answer is saved with its step 2, and another wallet puts that step 2 away: its landing then ends it, and says nothing done to that wallet', async () => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    expect(readStepTwo(OWNER.toBase58(), v.address)?.deposit).toBe(DEPOSIT);
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await waitFor(() => expect(screen.queryByTestId('lp-one-step2')).toBeNull(), { timeout: 5_000 });
    pour.abort.mockClear();
    pour.go.mockClear();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(screen.queryByTestId('lp-pending')).toBeNull(), { timeout: 5_000 });
    await act(async () => undefined);
    expect(pour.go).not.toHaveBeenCalled();
    expect(screen.queryByText('Both steps are done.')).toBeNull();
    // The first wallet's step 2 is done: its note is gone, so it is not offered to it again.
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it('a deposit with no answer, the sheet closed, and it landed meanwhile: opened again, step 2 is not offered and its note is gone', async () => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    sheet.unmount();
    // Answered while the sheet was away (another card, an earlier visit): the page's note for it is gone.
    clearPendingTrade(LP_PENDING_SCOPE, DEPOSIT);
    expect(readPendingTrades(LP_PENDING_SCOPE)).toEqual([]);
    vi.mocked(api.recheckOutcome).mockClear().mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    render(tree());
    await screen.findByTestId('lp-one-coin-panel', {}, { timeout: 5_000 });
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull(), { timeout: 5_000 });
    await act(async () => undefined);
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(api.recheckOutcome).toHaveBeenCalledWith(expect.anything(), DEPOSIT, expect.objectContaining({ kind: 'lp-deposit' }));
  });

  it('a deposit with no answer, the sheet closed, and the chain refused it: opened again, step 2 is owed with no deposit to wait on', async () => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    sheet.unmount();
    clearPendingTrade(LP_PENDING_SCOPE, DEPOSIT);
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'reverted', signature: DEPOSIT, program: 'other', code: null, message: 'refused' });
    render(tree());
    expect(await screen.findByTestId('lp-one-step2', {}, { timeout: 5_000 })).not.toHaveTextContent('Both steps are done.');
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)?.deposit).toBeUndefined());
    expect(readStepTwo(OWNER.toBase58(), v.address)).not.toBeNull();
  });

  it('a deposit with no answer, the sheet closed and opened again while the page still waits on it: once it lands, step 2 is not offered again', async () => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    sheet.unmount();
    render(tree());
    // The page's card holds the sheet while the chain has not answered.
    const card = await screen.findByTestId('lp-pending', {}, { timeout: 5_000 });
    expect(card).toBeInTheDocument();
    pour.go.mockClear();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(screen.queryByTestId('lp-pending')).toBeNull(), { timeout: 5_000 });
    // The sheet opened under the card, so the pool's card is what it shows: Add with one coin, pressed.
    const one = await screen.findByText('Add with one coin', { selector: 'button' }, { timeout: 5_000 });
    await waitFor(() => expect(one).toBeEnabled(), { timeout: 5_000 });
    fireEvent.click(one);
    await screen.findByTestId('lp-one-coin-panel', {}, { timeout: 5_000 });
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull(), { timeout: 5_000 });
    await act(async () => undefined);
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(pour.go).not.toHaveBeenCalled();
  });

  it('a deposit with no answer, another wallet and back: the step 2 opened again does not say "done" over a deposit it offers again; when it lands, step 2 is put away', async () => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await waitFor(() => expect(screen.queryByTestId('lp-one-step2')).toBeNull(), { timeout: 5_000 });
    wallet.publicKey = OWNER;
    sheet.rerender(tree());
    await screen.findByTestId('lp-one-step2', {}, { timeout: 5_000 });
    pour.go.mockClear();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(screen.queryByTestId('lp-one-step2')).toBeNull(), { timeout: 5_000 });
    expect(pour.go).not.toHaveBeenCalled();
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it('another wallet while the deposit is with the wallet: its answer is saved with the step 2 it was for, never another wallet’s', async () => {
    const v = view();
    const api = reviewing(v);
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'unknown', signature: DEPOSIT, message: 'not seen yet' });
    let answer: () => void = () => undefined;
    api.submitPrepared = vi.fn(
      () => new Promise<{ status: 'unknown'; signature: string; message: string }>((r) => (answer = () => r({ status: 'unknown', signature: DEPOSIT, message: 'not seen yet' }))),
    );
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    saveStepTwo(STRANGER.toBase58(), { ...otherTab(v), signature: OTHER_SIG });
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await act(async () => answer());
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(readStepTwo(OWNER.toBase58(), v.address)?.deposit).toBe(DEPOSIT);
    expect(readStepTwo(STRANGER.toBase58(), v.address)?.deposit).toBeUndefined();
  });

  it.each<[string, 'check' | 'dismiss', 'reverted' | 'unknown']>([
    ['the page’s card finds it refused: step 2 stays owed, with no deposit to wait on', 'check', 'reverted'],
    ['“I checked my wallet” and the chain says refused: step 2 stays owed, with no deposit to wait on', 'dismiss', 'reverted'],
    ['“I checked my wallet” and the chain has no answer: the deposit stays saved, so the next opening asks again', 'dismiss', 'unknown'],
  ])('a deposit with no answer, then %s', async (_what, how, chain) => {
    const v = view();
    const api = reviewing(v);
    inSheetWith(api, v);
    await depositUnanswered(api);
    expect(readStepTwo(OWNER.toBase58(), v.address)?.deposit).toBe(DEPOSIT);
    vi.mocked(api.recheckOutcome).mockResolvedValue(
      chain === 'reverted'
        ? { status: 'reverted', signature: DEPOSIT, program: 'other', code: null, message: 'refused' }
        : { status: 'unknown', signature: DEPOSIT, message: 'not seen yet' },
    );
    await pressCard(how === 'check' ? 'Check again' : /I checked my wallet/);
    await waitFor(() => expect(screen.queryByTestId('lp-pending')).toBeNull(), { timeout: 5_000 });
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(readStepTwo(OWNER.toBase58(), v.address)?.deposit).toBe(chain === 'reverted' ? undefined : DEPOSIT);
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(SENT_SIG);
  });

  it('a deposit with no answer, then “I checked my wallet” and the chain says it landed: the brick is laid and both steps are done', async () => {
    const v = view();
    const api = reviewing(v);
    inSheetWith(api, v);
    await depositUnanswered(api);
    pour.go.mockClear();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    // The card's own check runs only on Check again: letting it go asks nothing of its own.
    fireEvent.click(within(screen.getByTestId('lp-pending')).getByRole('button', { name: /I checked my wallet/ }));
    await waitFor(() => expect(screen.getByTestId('lp-one-step2')).toHaveTextContent('Both steps are done.'), { timeout: 5_000 });
    expect(pour.go).toHaveBeenCalledTimes(1);
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it('a deposit with no answer, another wallet and back, and it lands while its step 2 is still opening: that step 2 is not offered', async () => {
    const v = view();
    const api = reviewing(v);
    let holdOn = false;
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((r) => (letGo = r));
    let holding = 0;
    const findPools = vi.fn(async () => {
      if (holdOn && document.querySelector('[data-testid="lp-one-coin-panel"]')) {
        holding++;
        await held;
      }
      return search(v);
    });
    const tree = sheetTree(api, v, { findPools });
    const sheet = render(tree());
    await depositUnanswered(api);
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await waitFor(() => expect(screen.queryByTestId('lp-one-step2')).toBeNull(), { timeout: 5_000 });
    holdOn = true;
    wallet.publicKey = OWNER;
    sheet.rerender(tree());
    await waitFor(() => expect(holding).toBeGreaterThan(0), { timeout: 5_000 });
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull(), { timeout: 5_000 });
    await act(async () => {
      letGo();
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
  });

  it('a step 2 still opening when another wallet connects is not opened for it', async () => {
    const v = view();
    const api = reviewing(v);
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    // The sheet's own reads answer; the pool read the opening step 2 makes (the panel is up by then) waits until let go.
    let holding = 0;
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((r) => (letGo = r));
    const findPools = vi.fn(async () => {
      if (document.querySelector('[data-testid="lp-one-coin-panel"]')) {
        holding++;
        await held;
      }
      return search(v);
    });
    const tree = sheetTree(api, v, { findPools });
    const sheet = render(tree());
    await waitFor(() => expect(holding).toBeGreaterThan(0), { timeout: 5_000 });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await act(async () => {
      letGo();
      await new Promise((r) => setTimeout(r, 50));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    // Its own wallet, back: its step 2 opens for it.
    wallet.publicKey = OWNER;
    sheet.rerender(tree());
    expect(await screen.findByTestId('lp-one-step2', {}, { timeout: 5_000 })).toBeInTheDocument();
  });

  // The train's fourth review (#1422): a step 2 is read again, with any deposit first seen there, right before it opens;
  // and an answer that arrives after its step 2 left the screen never moves the floor under the step 2 on screen now.
  /** Another wallet with a step 2 of its own: connected, and that step 2 is on screen. */
  async function toStrangersStepTwo(sheet: ReturnType<typeof render>, tree: () => React.ReactElement, v: PoolView) {
    saveStepTwo(STRANGER.toBase58(), otherTab(v));
    wallet.publicKey = STRANGER;
    sheet.rerender(tree());
    await waitFor(() => expect(screen.getByTestId('lp-one-step2')).toHaveTextContent('444444'), { timeout: 5_000 });
    // Its own floor is the one in hand: a pour sent to the floor now reaches it, never a floor already gone.
    await waitFor(() => expect(pour.live).toEqual([STRANGER.toBase58()]), { timeout: 5_000 });
  }

  it('a step 2 saved from before, whose deposit another tab sends and sees land while the pool is read for it: it is not offered', async () => {
    const v = view();
    const api = reviewing(v);
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: DEPOSIT, slot: 1 });
    saveStepTwo(OWNER.toBase58(), otherTab(v));
    let holding = 0;
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((r) => (letGo = r));
    const findPools = vi.fn(async () => {
      if (document.querySelector('[data-testid="lp-one-coin-panel"]')) {
        holding++;
        await held;
      }
      return search(v);
    });
    render(sheetTree(api, v, { findPools })());
    await waitFor(() => expect(holding).toBeGreaterThan(0), { timeout: 5_000 });
    saveStepTwo(OWNER.toBase58(), otherTab(v, { deposit: DEPOSIT }));
    await act(async () => {
      letGo();
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it('step 1 lands, and another tab ends its step 2 while the pool is read for it: step 2 is not offered here', async () => {
    const v = view();
    const api = reviewing(v);
    let holdOn = false;
    let holding = 0;
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((r) => (letGo = r));
    const findPools = vi.fn(async () => {
      if (holdOn) {
        holding++;
        await held;
      }
      return search(v);
    });
    render(sheetTree(api, v, { findPools })());
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    // What step 1 paid is read; the next read of the pool is step 2's own, and it waits until let go.
    leg.received = vi.fn(async () => {
      holdOn = true;
      return 48_700_000n;
    });
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    await waitFor(() => expect(holding).toBeGreaterThan(0), { timeout: 5_000 });
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(SENT_SIG);
    clearStepTwo(OWNER.toBase58(), v.address);
    await act(async () => {
      letGo();
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(screen.queryByTestId('lp-one-step2')).toBeNull();
    expect(readStepTwo(OWNER.toBase58(), v.address)).toBeNull();
  });

  it.each<[string, 'confirmed' | 'unknown']>([
    ['says it landed', 'confirmed'],
    ['has no answer', 'unknown'],
  ])('a deposit let go with no answer, another wallet’s step 2 up while the chain is asked, and the chain %s: that floor is not moved', async (_what, chain) => {
    const v = view();
    const api = reviewing(v);
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    await depositUnanswered(api);
    let answerChain: (x: Awaited<ReturnType<LpWriteApi['recheckOutcome']>>) => void = () => undefined;
    // The card's own first check ends first; then letting it go asks the chain, and that answer waits.
    const card = screen.getByTestId('lp-pending');
    const letItGo = within(card).getByRole('button', { name: /I checked my wallet/ });
    await waitFor(() => expect(letItGo).not.toHaveAttribute('aria-disabled'), { timeout: 5_000 });
    const asked = vi.mocked(api.recheckOutcome).mock.calls.length;
    vi.mocked(api.recheckOutcome).mockImplementation(() => new Promise((r) => (answerChain = r)));
    fireEvent.click(letItGo);
    await waitFor(() => expect(vi.mocked(api.recheckOutcome).mock.calls.length).toBeGreaterThan(asked), { timeout: 5_000 });
    await toStrangersStepTwo(sheet, tree, v);
    pour.go.mockClear();
    pour.abort.mockClear();
    await act(async () => {
      answerChain(chain === 'confirmed' ? { status: 'confirmed', signature: DEPOSIT, slot: 1 } : { status: 'unknown', signature: DEPOSIT, message: 'not seen yet' });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(pour.go).not.toHaveBeenCalled();
    expect(pour.abort).not.toHaveBeenCalled();
    expect(screen.getByTestId('lp-one-step2')).not.toHaveTextContent('Both steps are done.');
    // That step's own record still follows the answer: landed, the first wallet's step 2 is over.
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(chain === 'confirmed' ? undefined : SENT_SIG);
  });

  it.each<[string, 'confirmed' | 'reverted']>([
    ['lands', 'confirmed'],
    ['is refused', 'reverted'],
  ])('a deposit still with the wallet when another wallet’s step 2 opens, and it %s: that floor is not moved', async (_what, how) => {
    const v = view();
    const api = reviewing(v);
    let answer: () => void = () => undefined;
    api.submitPrepared = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<LpWriteApi['submitPrepared']>>>(
          (r) =>
            (answer = () =>
              r(how === 'confirmed' ? { status: 'confirmed', signature: DEPOSIT, slot: 1 } : { status: 'reverted', signature: DEPOSIT, program: 'other', code: null, message: 'refused' })),
        ),
    );
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    await toStrangersStepTwo(sheet, tree, v);
    pour.go.mockClear();
    pour.abort.mockClear();
    await act(async () => {
      answer();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(pour.go).not.toHaveBeenCalled();
    expect(pour.abort).not.toHaveBeenCalled();
    expect(screen.getByTestId('lp-one-step2')).not.toHaveTextContent('Both steps are done.');
    expect(readStepTwo(OWNER.toBase58(), v.address)?.signature).toBe(how === 'confirmed' ? undefined : SENT_SIG);
  });

  it('a refused deposit answered after its step 2 left never drops the deposit the step 2 on screen waits on: that one landing lays its brick', async () => {
    const v = view();
    const api = reviewing(v);
    const THEIRS = '6'.repeat(88);
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'unknown', signature: THEIRS, message: 'not seen yet' });
    let refuse: () => void = () => undefined;
    api.submitPrepared = vi
      .fn<LpWriteApi['submitPrepared']>()
      .mockImplementationOnce(() => new Promise((r) => (refuse = () => r({ status: 'reverted', signature: DEPOSIT, program: 'other', code: null, message: 'refused' }))))
      .mockImplementationOnce(async () => ({ status: 'unknown', signature: THEIRS, message: 'not seen yet' }));
    const tree = sheetTree(api, v);
    const sheet = render(tree());
    const review = await toSheetReview();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    const add = await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    const floor = await within(add).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(floor).toBeEnabled());
    await holdFor(floor);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    // The other wallet's step 2 sends its own deposit, which goes out with no answer yet: the page's card holds it.
    await toStrangersStepTwo(sheet, tree, v);
    const theirs = await within(screen.getByTestId('lp-add-panel')).findByTestId('tx-sign-hold', {}, { timeout: 5_000 });
    await waitFor(() => expect(theirs).toBeEnabled());
    await holdFor(theirs);
    await waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(2));
    await screen.findByTestId('lp-pending', {}, { timeout: 5_000 });
    // The first wallet's deposit is refused only now.
    await act(async () => {
      refuse();
      await new Promise((r) => setTimeout(r, 50));
    });
    pour.go.mockClear();
    vi.mocked(api.recheckOutcome).mockResolvedValue({ status: 'confirmed', signature: THEIRS, slot: 1 });
    await pressCard('Check again');
    await waitFor(() => expect(screen.getByTestId('lp-one-step2')).toHaveTextContent('Both steps are done.'), { timeout: 5_000 });
    expect(pour.go).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('the pool’s holders are read for step 2’s picture, never on step 1’s form', async () => {
    const v = view();
    const api = reviewing(v);
    api.submitPrepared = vi.fn(async () => ({ status: 'confirmed' as const, signature: SENT_SIG, slot: 1 }));
    const holders = vi.fn(async () => ({ kind: 'ok' as const, holders: [] }));
    inSheetWith(api, v, { holders } as unknown as Partial<LpReaders>);
    const review = await toSheetReview();
    expect(holders).not.toHaveBeenCalled();
    leg.send = vi.fn(sentOn('49000000', '48510000'));
    leg.received = vi.fn(async () => 48_700_000n);
    await holdFor(within(review).getByTestId('lp-one-sign-hold'));
    await screen.findByTestId('lp-add-panel', {}, { timeout: 5_000 });
    await waitFor(() => expect(holders).toHaveBeenCalledTimes(1));
  });
});
