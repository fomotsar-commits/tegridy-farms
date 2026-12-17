// The quick card's VWAP tab (owner, 2026-11-28: "i placed the vwap but add a vwap tab here too"):
// the card over any page (lib/sheet.ts `?sheet=vwap`) draws the swap page's own VWAP order form.
// Pinned here with the real card, the real outlet and the real form: one order per wallet,
// whichever place started it; one runner per browser, the card's and the page's together; a
// press between Swap and VWAP keeps the form; and the card says to keep the card open.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';

const { toast, connection, wallet, jup, state, avg } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() },
  connection: {
    getBalance: vi.fn(),
    getParsedTokenAccountsByOwner: vi.fn(),
    getSignatureStatuses: vi.fn(),
    getMultipleAccountsInfo: vi.fn(),
    getLatestBlockhashAndContext: vi.fn(),
    getBlockHeight: vi.fn(),
    isBlockhashValid: vi.fn(),
    sendRawTransaction: vi.fn(),
    simulateTransaction: vi.fn(),
    getTransaction: vi.fn(),
  },
  wallet: { sendTransaction: vi.fn(), signTransaction: vi.fn() },
  jup: { getQuote: vi.fn(), buildSwapTransaction: vi.fn(), simulateSwap: vi.fn(), getTriggerOrders: vi.fn(), getRecurringOrders: vi.fn() },
  state: { tx: null as unknown as FakeTx },
  avg: { fetchPairAverage: vi.fn(), fetchPairVolumeProfile: vi.fn() },
}));

interface FakeTx {
  version: 0;
  message: { recentBlockhash: string; staticAccountKeys: PublicKey[]; compiledInstructions: { programIdIndex: number }[]; header: { numRequiredSignatures: number } };
  signatures: Uint8Array[];
  serialize(): Uint8Array;
}

vi.mock('sonner', () => ({ toast }));
vi.mock('framer-motion', () => ({
  m: { div: ({ children, initial: _i, animate: _a, transition: _t, ...p }: { children?: ReactNode } & Record<string, unknown>) => <div {...p}>{children}</div> },
}));
vi.mock('@solana/wallet-adapter-react', () => ({
  useConnection: () => ({ connection }),
  useWallet: () => ({ publicKey: OWNER, sendTransaction: wallet.sendTransaction, signTransaction: wallet.signTransaction }),
}));
vi.mock('@solana/web3.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@solana/web3.js')>()),
  VersionedTransaction: { deserialize: () => state.tx },
}));
vi.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: false }),
  useChainId: () => 1,
  useSwitchChain: () => ({ switchChain: vi.fn() }),
}));
vi.mock('../components/swap/NetworkForms', () => ({ OffSolanaSwap: () => null, OffSolanaPools: () => null }));
vi.mock('../components/sheet/SheetSolana', () => ({ default: () => <p data-testid="own-connection">own connection</p> }));
vi.mock('../components/sheet/SheetBaylaRow', () => ({ SheetBaylaRow: () => null, SheetPickLine: () => null }));
vi.mock('../components/solana/SolanaProviders', () => ({ SolanaProviders: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../components/solana/SolanaConnectButton', () => ({ SolanaConnectButton: () => null }));
vi.mock('../components/solana/TokenDetail', () => ({ TokenDetail: () => null }));
vi.mock('../components/solana/PairChart', () => ({ PairChart: () => null }));
vi.mock('../components/ClockLine', () => ({ ClockLine: () => null }));
vi.mock('../components/swap/ChainSwitch', () => ({ ChainSwitch: () => null }));
vi.mock('../components/swap/SolanaRouteLine', () => ({ SolanaRouteLine: () => null }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../lib/analytics', () => ({ trackPageView: () => {} }));
vi.mock('../lib/solanaTokenList', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/solanaTokenList')>()),
  fetchTrending: async () => [],
  resolveMint: async () => null,
}));
vi.mock('../lib/jupiter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/jupiter')>()),
  ...jup,
  getUsdPrices: async () => ({}),
  getShield: async () => ({}),
}));
vi.mock('../lib/solana/swap/pairAverage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/solana/swap/pairAverage')>()),
  ...avg,
}));

import SolanaSwapPage from './SolanaSwapPage';
import { ActionSheet } from '../components/sheet/ActionSheet';
import { SheetBodyOutlet } from '../components/sheet/SheetOutlet';
import { resetSheetStore } from '../lib/sheetStore';
import { clearReceipt, lastReceipt } from '../lib/receipt';
import { orderStorageKey, type VwapOrder } from '../lib/solana/swap/vwapOrder';

vi.setConfig({ testTimeout: 60_000 });

const OWNER = new PublicKey('8nV9ksXZ1i2V1Hb9mJHDj8wAYNGfZPLpd2WT6Lt6bfHs');
const SIGNED = new Uint8Array(64).fill(5);
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BAYLA_MINT = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const FRESH_HASH = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
/** 1 BAYLA traded for 0.00001 SOL on average over the last 24 hours: 100,000 BAYLA a SOL. */
const AVERAGE = { kind: 'ok', baseMint: BAYLA_MINT, quoteMint: SOL_MINT, price: 0.00001 };

function jupiterTx(): FakeTx {
  return {
    version: 0,
    message: {
      recentBlockhash: new PublicKey(new Uint8Array(32).fill(7)).toBase58(),
      staticAccountKeys: [OWNER, new PublicKey('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')],
      compiledInstructions: [{ programIdIndex: 1 }],
      header: { numRequiredSignatures: 1 },
    },
    signatures: [new Uint8Array(64)],
    serialize: () => new Uint8Array([1, 2, 3]),
  };
}

/** Jupiter's price for `amount` lamports of SOL, at the average: 100 BAYLA base units a lamport. */
const quoteAtAverage = async (p: { amount: string; inputMint: string; outputMint: string }) => ({
  inputMint: p.inputMint,
  outputMint: p.outputMint,
  inAmount: p.amount,
  outAmount: (BigInt(p.amount) * 100n).toString(),
  otherAmountThreshold: (BigInt(p.amount) * 100n).toString(),
  slippageBps: 100,
  priceImpactPct: '0',
  routePlan: [],
});

const confirmed = { context: { slot: 9 }, value: [{ slot: 9, confirmations: 1, err: null, confirmationStatus: 'confirmed' }] };

/** The browser's Web Locks, as the browser keeps them: one holder per name, on this page and across tabs. */
const held = new Set<string>();
function realLocks() {
  held.clear();
  Object.defineProperty(window.navigator, 'locks', {
    configurable: true,
    value: {
      request: vi.fn((name: string, _o: unknown, cb: (lock: unknown) => Promise<unknown>) => {
        if (held.has(name)) return Promise.resolve().then(() => cb(null));
        held.add(name);
        return Promise.resolve()
          .then(() => cb({ name, mode: 'exclusive' }))
          .finally(() => held.delete(name));
      }),
    },
  });
}

beforeEach(() => {
  clearReceipt();
  resetSheetStore();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  localStorage.setItem('tegridy-bungalow', 'bayla');
  Object.values(toast).forEach((fn) => fn.mockReset());
  connection.getBalance.mockReset().mockResolvedValue(10_000_000_000);
  connection.getParsedTokenAccountsByOwner.mockReset().mockResolvedValue({ value: [] });
  connection.getSignatureStatuses.mockReset().mockResolvedValue(confirmed);
  connection.getMultipleAccountsInfo.mockReset().mockImplementation(async (k: PublicKey[]) => k.map(() => ({ owner: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') })));
  connection.getLatestBlockhashAndContext.mockReset().mockResolvedValue({ context: { slot: 500 }, value: { blockhash: FRESH_HASH, lastValidBlockHeight: 1_150 } });
  connection.getBlockHeight.mockReset().mockResolvedValue(1_000);
  connection.isBlockhashValid.mockReset().mockResolvedValue({ context: { slot: 600 }, value: true });
  connection.sendRawTransaction.mockReset().mockResolvedValue('sent');
  connection.simulateTransaction.mockReset().mockResolvedValue({ context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ lamports: 9_000_000_000, data: ['', 'base64'] }] } });
  // What the chain says the slice did: the wallet's BAYLA account gained 25,000 BAYLA.
  connection.getTransaction.mockReset().mockResolvedValue({
    meta: {
      err: null, fee: 5_000, logMessages: [], preBalances: [10_000_000_000], postBalances: [9_749_995_000],
      preTokenBalances: [{ accountIndex: 2, mint: BAYLA_MINT, owner: OWNER.toBase58(), uiTokenAmount: { amount: '0', decimals: 6 } }],
      postTokenBalances: [{ accountIndex: 2, mint: BAYLA_MINT, owner: OWNER.toBase58(), uiTokenAmount: { amount: '25000000000', decimals: 6 } }],
    },
    transaction: { message: { staticAccountKeys: [OWNER] } },
  });
  wallet.sendTransaction.mockReset().mockRejectedValue(new Error('the wallet must not send: this page does'));
  state.tx = jupiterTx();
  wallet.signTransaction.mockReset().mockImplementation(async (tx: FakeTx) => {
    tx.signatures[0] = SIGNED;
    return tx;
  });
  jup.getQuote.mockReset().mockImplementation(quoteAtAverage);
  jup.buildSwapTransaction.mockReset().mockResolvedValue('AAAA');
  jup.simulateSwap.mockReset().mockResolvedValue({ ok: true });
  jup.getTriggerOrders.mockReset().mockResolvedValue([]);
  jup.getRecurringOrders.mockReset().mockResolvedValue([]);
  avg.fetchPairAverage.mockReset().mockResolvedValue(AVERAGE);
  avg.fetchPairVolumeProfile.mockReset().mockResolvedValue(null);
  realLocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
  document.body.style.overflow = '';
  expect(wallet.sendTransaction).not.toHaveBeenCalled();
});

const stored = (): VwapOrder | null => {
  const raw = localStorage.getItem(orderStorageKey(OWNER.toBase58()));
  return raw ? (JSON.parse(raw) as VwapOrder) : null;
};

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{`${pathname}${search}`}</p>;
}

/** The card over a page: /solana (its own form and runner under the card), or a room whose Solana section only hosts the card's form. */
function open(at: string, page: 'solana' | 'room') {
  window.history.replaceState(null, '', at);
  return render(
    <MemoryRouter initialEntries={[at]}>
      <Where />
      <ActionSheet />
      {page === 'solana' ? <SolanaSwapPage /> : <SheetBodyOutlet />}
    </MemoryRouter>,
  );
}

const card = () => screen.getByTestId('action-sheet');
const pill = (word: string) => within(screen.getByTestId('sheet-kind')).getByRole('button', { name: word });

async function startInCard(total = '2') {
  const vwap = await within(card()).findByTestId('sheet-vwap', {}, { timeout: 10_000 });
  fireEvent.change(within(vwap).getByLabelText('Total SOL to spend'), { target: { value: total } });
  const start = within(vwap).getByRole('button', { name: 'Start the VWAP order' });
  await waitFor(() => expect(start).not.toBeDisabled());
  fireEvent.click(start);
}

describe('the quick card’s VWAP tab', () => {
  it('draws the swap page’s VWAP form in the card, in the card’s words, and a start there asks the wallet once', async () => {
    open('/bayla?sheet=buy', 'room');
    await within(card()).findByTestId('sheet-buy', {}, { timeout: 10_000 });
    fireEvent.click(pill('VWAP'));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/bayla\?sheet=vwap$/);
    const vwap = await within(card()).findByTestId('sheet-vwap');
    expect(within(card()).queryByTestId('sheet-buy')).toBeNull();
    // The page's form, on the room's coin: SOL spent on BAYLA.
    expect(within(vwap).getByLabelText('Total SOL to spend')).toBeInTheDocument();
    expect(within(vwap).getByRole('button', { name: /^BAYLA/ })).toBeInTheDocument();
    expect(vwap).toHaveTextContent('Your wallet approves each one, so keep this card open.');
    await startInCard();
    await waitFor(() => expect(stored()?.slices[0]?.state).toBe('filled'));
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1);
    expect(connection.sendRawTransaction).toHaveBeenCalled();
    expect(stored()!.slices[0]).toMatchObject({ paid: '250000000', got: '25000000000', gotExact: true });
    expect(toast.success).toHaveBeenCalledWith('VWAP order started', { description: 'Your wallet asks you to approve the first slice now. Keep this card open.' });
    // The slice landed: a toast, not the receipt card, which would close the card and stop its runner.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('VWAP slice landed', { description: '0.25 SOL → BAYLA' }));
    expect(lastReceipt()).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/bayla\?sheet=vwap$/);
    expect(await within(card()).findByTestId('vwap-spent')).toHaveTextContent('0.25 of 2 SOL · 1 of 8 slices');
    expect(within(card()).getByTestId('vwap-where')).toHaveTextContent('Running in this tab. Keep this card open.');
    // Every slice goes through Jupiter: a swap of our own pool is never what a slice signs.
    expect(jup.buildSwapTransaction).toHaveBeenCalledTimes(1);
  });

  it('over /solana: the page’s runner and the card’s are one, the card says it runs in this tab, and the page’s tab shows the same order', async () => {
    open('/solana?sheet=vwap', 'solana');
    await startInCard();
    await waitFor(() => expect(stored()?.slices[0]?.state).toBe('filled'));
    // The page's runner sent it, and the card over the page stays up: a toast, not the receipt card.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('VWAP slice landed', { description: '0.25 SOL → BAYLA' }));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/solana\?sheet=vwap$/);
    expect(await within(card()).findByTestId('vwap-spent')).toHaveTextContent('0.25 of 2 SOL · 1 of 8 slices');
    // Two forms are up, each with its runner: the lock lets one run. The other one's view says this tab, which it is.
    await waitFor(() => expect(within(card()).getByTestId('vwap-where')).toHaveTextContent('Running in this tab. Keep this card open.'));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1);
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(1);
    // Back closes the card; the page's own VWAP tab shows the order the card started, running here.
    fireEvent.click(within(card()).getByRole('button', { name: 'Back' }));
    expect(screen.queryByTestId('action-sheet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'VWAP' }));
    expect(await screen.findByTestId('vwap-spent')).toHaveTextContent('0.25 of 2 SOL · 1 of 8 slices');
    await waitFor(() => expect(screen.getByTestId('vwap-where')).toHaveTextContent('Running in this tab. Keep this page open.'));
  });

  it('an order started on /solana’s tab is the one the card shows, and the card runs it without asking again', async () => {
    window.history.replaceState(null, '', '/solana');
    render(
      <MemoryRouter initialEntries={['/solana']}>
        <SolanaSwapPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'VWAP' }, { timeout: 10_000 }));
    fireEvent.change(screen.getByLabelText('Total SOL to spend'), { target: { value: '2' } });
    const start = screen.getByRole('button', { name: 'Start the VWAP order' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    await waitFor(() => expect(stored()?.slices[0]?.state).toBe('filled'));
    // With no card up, a landed slice is the page's receipt card, as before.
    expect(toast.success).not.toHaveBeenCalledWith('VWAP slice landed', expect.anything());
    await waitFor(() => expect(lastReceipt()?.action).toBe('bought'));
    cleanup();
    resetSheetStore();
    // The visitor closed the receipt card.
    clearReceipt();
    open('/bayla?sheet=vwap', 'room');
    expect(await within(card()).findByTestId('vwap-spent', {}, { timeout: 10_000 })).toHaveTextContent('0.25 of 2 SOL · 1 of 8 slices');
    // The page's runner lets go of the lock as it closes; the card asks again within one look (20 s) and runs it.
    await vi.advanceTimersByTimeAsync(25_000);
    await waitFor(() => expect(within(card()).getByTestId('vwap-where')).toHaveTextContent('Running in this tab. Keep this card open.'));
    // Its next slice is half an hour away: nothing more is asked of the wallet.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1);
    expect(stored()!.slices[1]!.state).toBe('waiting');
  });

  it('a press between Swap and VWAP keeps the form: what was typed and the coin picked stay', async () => {
    open('/bayla?sheet=buy', 'room');
    const amount = await within(card()).findByTestId('sheet-amount', {}, { timeout: 10_000 });
    fireEvent.change(amount, { target: { value: '0.3' } });
    fireEvent.click(pill('VWAP'));
    await within(card()).findByTestId('sheet-vwap');
    fireEvent.click(pill('Swap'));
    expect(await within(card()).findByTestId('sheet-amount')).toHaveValue('0.3');
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/bayla\?sheet=buy$/);
  });
});
