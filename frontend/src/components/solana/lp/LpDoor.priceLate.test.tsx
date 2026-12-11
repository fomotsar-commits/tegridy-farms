// THE FORM DOES NOT WAIT FOR THE OUTSIDE PRICE (island, answer forty-four; the owner at his
// own add, 2026-12-09 10:16 PM Pacific: the room's Add sheet read "Reading this pool from the
// chain…" for close to a minute). Walked at 390 that night with no wallet: every chain read was
// in by 3.5 s and the form opened at 56.9 s, the moment /api/outside-prices answered (54.1 s:
// one paced loop, paid by the first visitor of a quiet ten minutes). Pinned here:
//   1. A search that names its pool opens that pool's form once the chain has answered. The
//      outside price row reads "not read yet" and takes the price when it lands; the form and
//      what was typed in it stay.
//   2. The home card's pool offers Add the same way.
//   3. A wish that names no pool still waits for the price: the price check places it.
//   4. That holds with an early answer already on the screen.
//   5. A re-read keeps the last whole answer on screen, its price too, until the next whole one.
//   6. A named pool that cannot offer adding on the chain's reads alone (almost empty: its restart
//      needs the price) waits for the whole answer, and its form then opens by itself.
//   7. A named pool the lookup did not return gets no early answer: there is no form to open.
//   8. The room's Add sheet, where the owner met it: the same, in the sheet's own rows.
//
// The write layer is a fake (fakeLpWriteApi.fixture.ts); pools, wallet and Jupiter are fakes.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { LpInner, type LpWritesOverrides } from './SolanaLpSection';
import type { LpReaders } from './readers';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { SOL_QUOTE } from '../../../lib/solana/lp/quotes';
import type { PoolSearchRead, PoolView } from '../../../lib/solana/lp/poolFinder';
import type { OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import { decodeAmmConfig, decodePoolState } from '../../../lib/solana/cpswap/program';
import type { WalletFacts } from '../../../lib/solana/lp/walletFacts';
import { buildPool, key } from '../../../lib/solana/lp/testkit.fixture';
import type { JupiterQuote } from '../../../lib/jupiter';
import { fakeLpApi, LP_PROGRAM, unusedGateRpc } from './fakeLpWriteApi.fixture';
import { SheetContext, type SheetPlace } from '../../sheet/sheetContext';
import type { Bungalow } from '../../../lib/bungalows';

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
vi.mock('../SolanaConnectButton', () => ({ SolanaConnectButton: () => <button type="button">Connect Solana Wallet</button> }));
const jup = vi.hoisted(() => ({ getQuote: undefined as unknown as (p: { amount: string; inputMint: string; outputMint: string }) => Promise<JupiterQuote> }));
vi.mock('../../../lib/jupiter', async (orig) => ({ ...(await orig<typeof import('../../../lib/jupiter')>()), getQuote: (p: never) => jup.getQuote(p) }));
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
    pending: { notes: [], checking: false, message: null, recheck: () => {}, dismiss: () => {}, record: () => {}, sent: () => {}, hold: () => {}, release: () => {}, holdsNow: () => false },
  }),
}));

const MINT = key();
const M = MINT.toBase58();
const SOL = 10n ** 9n;
const UNIT = 10n ** 6n;

/** A SOL pool for MINT at its own address: 10 SOL and 1,000 tokens (0.01 SOL a token) unless told otherwise. */
function view(o: { q?: bigint; t?: bigint; lpSupply?: bigint } = {}): PoolView {
  const quote = SOL_QUOTE;
  const q = o.q ?? 10n * SOL;
  const t = o.t ?? 1_000n * UNIT;
  const b = buildPool({ plain: true, mint: MINT, quote, configIndex: 1, quoteReserve: q, tokenReserve: t, openTime: 1n, status: 0, ...(o.lpSupply === undefined ? {} : { lpSupply: o.lpSupply }) });
  const pool = decodePoolState(b.address.toBase58(), b.accounts[b.address.toBase58()]!.data)!;
  const config = decodeAmmConfig(b.config.toBase58(), b.accounts[b.config.toBase58()]!.data);
  const quoteIsToken0 = pool.token0Mint === quote.mint;
  return {
    address: b.address.toBase58(),
    origin: 'other',
    snapshot: { pool, vault0Amount: quoteIsToken0 ? q : t, vault1Amount: quoteIsToken0 ? t : q, reserve0: quoteIsToken0 ? q : t, reserve1: quoteIsToken0 ? t : q },
    config,
    tokenMint: M,
    quote,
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

function search(views: PoolView[]): PoolSearchRead {
  return {
    kind: 'ok',
    search: {
      mint: M,
      known: { launchPool: key().toBase58(), standard: [{ index: 1, config: key().toBase58(), address: key().toBase58(), quote: SOL_QUOTE.mint }] },
      index: { kind: 'ok', pools: views.map((v) => v.address), truncated: false },
      pools: views.map((v) => ({ kind: 'pool' as const, view: v })),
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

const PRICE: OutsidePrice = { kind: 'ok', solPerToken: 0.01, source: 'Jupiter' };

/** Readers whose outside price is held open until `land()`: the shared list on a cold edge. */
function lateReaders(views: PoolView[]) {
  const waiting: ((p: OutsidePrice) => void)[] = [];
  const r: LpReaders = {
    programId: LP_PROGRAM,
    safety: vi.fn(async () => new Map([[M, okToken]])),
    findPools: vi.fn(async () => search(views)),
    outsidePrice: vi.fn(() => new Promise<OutsidePrice>((res) => waiting.push(res))),
    positions: vi.fn(async () => ({ kind: 'ok' as const, positions: [], chainNow: 1n, totalShares: 0 })),
    feeTiers: vi.fn(async () => ({ kind: 'ok' as const, openingDeposits: null, tiers: [] })),
    wallet: vi.fn(async () => facts),
    placeShareOnChain: vi.fn(async () => ({ kind: 'not-found' as const })),
  };
  return { r, asked: () => waiting.length, land: () => waiting.splice(0).forEach((res) => res(PRICE)) };
}

function mount(r: LpReaders, path: string, home?: { mint: string; pool: string }) {
  const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => fakeLpApi()), gateRpc: unusedGateRpc };
  render(
    <MemoryRouter initialEntries={[path]}>
      <LpInner readers={r} writes={writes} {...(home ? { home } : {})} />
    </MemoryRouter>,
  );
}

const cardOf = (pool: string) => screen.getAllByTestId('lp-pool').find((c) => c.getAttribute('data-pool') === pool)!;
const pairButtonOf = (pool: string) => within(cardOf(pool)).getByRole('button', { name: 'Add liquidity' });
const settle = () => new Promise((res) => setTimeout(res, 300));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  wallet.publicKey = OWNER;
  wallet.signTransaction = vi.fn(async (t) => t);
  wallet.sendTransaction = vi.fn(async () => '5'.repeat(88));
  Element.prototype.scrollIntoView = vi.fn();
  jup.getQuote = vi.fn(async (p) => ({
    inputMint: p.inputMint, outputMint: p.outputMint, inAmount: p.amount, outAmount: '1', otherAmountThreshold: '1',
    swapMode: 'ExactIn', slippageBps: 100, priceImpactPct: '0', routePlan: [{ swapInfo: { label: 'Pump.fun Amm' } }], platformFee: null,
  }));
});

describe('the form does not wait for the outside price', () => {
  it('the door’s link opens its pool’s form once the chain has answered; the price row fills in when it lands, and the form and its amount stay', async () => {
    const sol = view();
    const { r, asked, land } = lateReaders([sol]);
    mount(r, `/pools?mint=${M}&task=add&pool=${sol.address}`);
    const panel = await screen.findByTestId('lp-one-coin-panel');
    expect(asked()).toBeGreaterThan(0);
    const door = screen.getByTestId('lp-door');
    expect(door).toContainElement(panel);
    expect(within(door).queryByText('Reading this pool from the chain…')).toBeNull();
    const rows = await within(panel).findByTestId('lp-door-facts');
    expect(within(rows).getByText('Price here', { exact: true })).toBeInTheDocument();
    expect(rows).toHaveTextContent('Outside pricenot read yet');
    // Nothing is said about a price that is still on its way.
    expect(screen.queryByTestId('lp-create')).toBeNull();
    fireEvent.change(within(panel).getByLabelText('SOL to put in'), { target: { value: '1' } });
    land();
    await waitFor(() => expect(screen.getByTestId('lp-door-facts')).not.toHaveTextContent('not read yet'));
    expect(screen.getByTestId('lp-one-coin-panel')).toBe(panel);
    expect(within(panel).getByLabelText('SOL to put in')).toHaveValue('1');
    expect(within(panel).getByTestId('lp-one-share')).toHaveTextContent('About 4.76% of the pool, at its price now.');
    expect(await screen.findByTestId('lp-create')).toBeInTheDocument();
  });

  it('the home card’s pool offers Add once the chain has answered', async () => {
    const sol = view();
    const { r, land } = lateReaders([sol]);
    mount(r, '/', { mint: M, pool: sol.address });
    const card = await waitFor(() => cardOf(sol.address));
    expect(await within(card).findByRole('button', { name: 'Add with one coin' })).toBeInTheDocument();
    expect(card).toHaveTextContent('not read yet');
    land();
    await waitFor(() => expect(cardOf(sol.address)).not.toHaveTextContent('not read yet'));
  });

  it('a wish that names no pool still waits for the price', async () => {
    const sol = view();
    const { r, asked, land } = lateReaders([sol]);
    mount(r, `/pools?mint=${M}&task=add`);
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('lp-one-coin-panel')).toBeNull();
    expect(screen.queryByTestId('lp-add-panel')).toBeNull();
    land();
    expect(await screen.findByTestId('lp-one-coin-panel')).toBeInTheDocument();
  });

  it('with an early answer on the screen, a wish that names no pool waits, then passes over the pool whose price is off', async () => {
    // The deep pool is first in the list and 25% above the market; the named one is at the market.
    const deep = view({ q: 100n * SOL, t: 8_000n * UNIT });
    const named = view();
    const { r, land } = lateReaders([deep, named]);
    mount(r, `/pools?mint=${M}&task=add&pool=${named.address}`);
    await screen.findByTestId('lp-one-coin-panel');
    fireEvent.click(within(screen.getByTestId('lp-tasks')).getByRole('button', { name: 'Add liquidity' }));
    await settle();
    expect(screen.queryByTestId('lp-add-panel')).toBeNull();
    expect(pairButtonOf(deep.address)).toHaveAttribute('aria-expanded', 'false');
    land();
    await screen.findByTestId('lp-add-panel');
    expect(pairButtonOf(deep.address)).toHaveAttribute('aria-expanded', 'false');
    expect(pairButtonOf(named.address)).toHaveAttribute('aria-expanded', 'true');
  });

  it('a named pool that needs the price to offer anything waits for it, then opens its restart form by itself', async () => {
    // Everyone has left (the locked 100 shares alone), 25% above the market: only a restart, and a restart needs the price.
    const empty = view({ lpSupply: 100n, t: 800n * UNIT });
    const { r, asked, land } = lateReaders([empty]);
    mount(r, `/pools?mint=${M}&task=add&pool=${empty.address}`);
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('lp-add-panel')).toBeNull();
    expect(screen.queryByTestId('lp-one-coin-panel')).toBeNull();
    expect(screen.queryByTestId('lp-wish-why')).toBeNull();
    land();
    const panel = await screen.findByTestId('lp-add-panel', {}, { timeout: 8_000 });
    expect(panel).toHaveTextContent('Restart this pool at the market price');
  }, 20_000);

  it('a named pool the lookup did not return gets no early answer', async () => {
    const other = view();
    const { r, asked, land } = lateReaders([other]);
    mount(r, `/pools?mint=${M}&task=add&pool=${key().toBase58()}`);
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    await settle();
    expect(screen.getByText('Reading the token and its pools from the chain…')).toBeInTheDocument();
    expect(screen.queryByTestId('lp-pool')).toBeNull();
    land();
    await waitFor(() => expect(cardOf(other.address)).toBeInTheDocument());
  });

  it('the room’s Add sheet opens its form once the chain has answered, and its Outside price row fills in', async () => {
    const sol = view();
    const { r, asked, land } = lateReaders([sol]);
    const room = { id: 'corn', name: 'Corn', symbol: 'CORN', chain: 'solana', address: M, venueSolPool: sol.address, live: true } as unknown as Bungalow;
    const place: SheetPlace = { kind: 'add', room, bayla: <p data-testid="her-line">12.34° Observer. Every day in this pool counts double.</p> };
    const writes: LpWritesOverrides = { mode: 'on', load: vi.fn(async () => fakeLpApi()), gateRpc: unusedGateRpc };
    render(
      <MemoryRouter initialEntries={['/corn?sheet=add']}>
        <SheetContext.Provider value={place}>
          <LpInner readers={r} writes={writes} home={{ mint: M, pool: sol.address }} />
        </SheetContext.Provider>
      </MemoryRouter>,
    );
    const amount = await screen.findByTestId('sheet-amount');
    expect(asked()).toBeGreaterThan(0);
    const panel = screen.getByTestId('lp-one-coin-panel');
    expect(screen.queryByText('Reading this pool from the chain…')).toBeNull();
    const rows = within(panel).getByTestId('lp-door-facts');
    expect(rows).toHaveTextContent('Pool price1 CORN = 0.01 SOL');
    expect(rows).toHaveTextContent('Outside pricenot read yet');
    expect(within(panel).getByRole('button', { name: 'Add SOL + CORN' })).toHaveClass('btn-primary');
    fireEvent.change(amount, { target: { value: '1' } });
    land();
    await waitFor(() => expect(within(panel).getByTestId('lp-door-facts')).toHaveTextContent('Outside price0.01 SOL'));
    expect(screen.getByTestId('lp-one-coin-panel')).toBe(panel);
    expect(screen.getByTestId('sheet-amount')).toHaveValue('1');
  });

  it('a re-read keeps the last whole answer on the screen, its price too', async () => {
    const sol = view();
    const { r, asked, land } = lateReaders([sol]);
    mount(r, `/pools?mint=${M}&task=add&pool=${sol.address}`);
    await screen.findByTestId('lp-one-coin-panel');
    land();
    await waitFor(() => expect(screen.getByTestId('lp-door-facts')).not.toHaveTextContent('not read yet'));
    const before = asked();
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => expect(vi.mocked(r.outsidePrice).mock.calls.length).toBeGreaterThan(1));
    expect(asked()).toBeGreaterThan(before - 1);
    await settle();
    expect(screen.getByTestId('lp-door-facts')).not.toHaveTextContent('not read yet');
    land();
  });
});
