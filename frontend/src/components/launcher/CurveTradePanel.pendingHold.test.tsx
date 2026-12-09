/**
 * A curve buy or sell the wallet sent and the chain has not answered holds Buy and Sell:
 * after leaving, after a reload and in another tab. The panel's own `tx` latch dies with the
 * page; the hold (lib/evm/pendingSwap.ts) does not. Approving and finalizing are not trades.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TransactionReceiptNotFoundError, parseEther } from 'viem';
import { toast } from 'sonner';

const USER = '0x1111111111111111111111111111111111111111' as const;
const LAUNCHER = '0x3333333333333333333333333333333333333333' as const;
const TOKEN = '0x4444444444444444444444444444444444444444' as const;
const HASH = `0x${'ab'.repeat(32)}` as const;
const KEY = `tegridy:swap-pending:v1:1:${USER}`;

const w = vi.hoisted(() => ({
  reads: {} as Record<string, unknown>,
  refetch: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>,
  /** Calls the wallet was handed. */
  sent: [] as { functionName: string }[],
  /** 'now': the wallet answers at once. 'later': it is still asking until `deliver()`. */
  wallet: 'now' as 'now' | 'later',
  deliver: null as null | (() => void),
  chain: 'pending' as 'pending' | 'success' | 'down',
}));

vi.mock('wagmi', async () => {
  const { vi: v } = await import('vitest');
  const viem = await vi.importActual<typeof import('viem')>('viem');
  w.refetch = v.fn();
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: `0x${string}` }) => {
      if (w.chain === 'down') throw new Error('network down');
      if (w.chain === 'success') return { status: 'success', transactionHash: hash };
      throw new viem.TransactionReceiptNotFoundError({ hash });
    },
    getTransaction: async ({ hash }: { hash: `0x${string}` }) => ({ hash, nonce: 5, blockNumber: null }),
    getTransactionCount: async () => 5,
  };
  return {
    useAccount: () => ({ address: USER }),
    usePublicClient: () => client,
    useWriteContract: (opts?: { mutation?: { onSuccess?: (h: string, vars: unknown) => void } }) => ({
      writeContract: (cfg: { functionName: string }, call?: { onSuccess?: (h: string) => void }) => {
        w.sent.push(cfg);
        const answer = () => {
          opts?.mutation?.onSuccess?.(HASH, cfg);
          call?.onSuccess?.(HASH);
        };
        if (w.wallet === 'now') answer();
        else w.deliver = answer;
      },
      isPending: false,
    }),
    useReadContract: ({ functionName }: { functionName: string }) => ({ data: w.reads[functionName], isError: false, refetch: w.refetch }),
    useWaitForTransactionReceipt: () => ({ isSuccess: false, isError: false, error: null, data: undefined }),
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../../hooks/useCurveIdentity', () => ({ useCurveIdentity: () => ({ status: 'resolving' }) }));
vi.mock('framer-motion', () => {
  const Div = ({ children, ...props }: { children?: React.ReactNode }) => <div {...props}>{children}</div>;
  const passthrough = new Proxy({}, { get: () => Div });
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});

import { CurveTradePanel } from './CurveTradePanel';

const LAUNCH = {
  creator: USER,
  virtualEth: parseEther('0.2'),
  graduationEth: parseEther('3.8'),
  feeBps: 100,
  creatorFeeShareBps: 4000,
  treasuryFeeShareBps: 2500,
  reserveRecipient: USER,
  saleSupply: 10n ** 27n,
  reserveAmount: 0n,
  ethReserve: parseEther('0.5'),
  tokenReserve: 10n ** 26n,
  graduated: false,
};

const panel = () => render(<MemoryRouter><CurveTradePanel launcher={LAUNCHER} token={TOKEN} chainId={1} tokenSymbol="TWL" /></MemoryRouter>);
const notes = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { hash: string; what: string; other?: boolean }[];
const buy = (amount = '0.1') => {
  fireEvent.change(screen.getByLabelText(/amount to spend/i), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: /^buy twl$/i }));
};

beforeEach(() => {
  localStorage.clear();
  w.reads = { getLaunch: LAUNCH, balanceOf: parseEther('1000'), allowance: 2n ** 255n };
  w.sent = [];
  w.wallet = 'now';
  w.deliver = null;
  w.chain = 'pending';
  w.refetch.mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('a curve buy the chain has not answered', () => {
  it('is noted when the wallet hands back its hash, as a transaction that is not a swap', () => {
    panel();
    buy();
    expect(w.sent.map((c) => c.functionName)).toEqual(['buy']);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: HASH, other: true });
    expect(notes()[0]!.what).toMatch(/^Buy TWL with 0\.1 ETH$/);
  });

  it('is noted even when the page was left while the wallet was still asking', () => {
    w.wallet = 'later';
    const first = panel();
    buy();
    first.unmount();
    act(() => w.deliver?.());
    expect(notes().map((n) => n.hash)).toEqual([HASH]);
  });

  it('holds Buy on a fresh page: the button is off, the notice says why, and a press sends nothing', () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    panel();
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    fireEvent.change(screen.getByLabelText(/amount to spend/i), { target: { value: '0.1' } });
    const button = screen.getByRole('button', { name: /waiting for your earlier transaction/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(w.sent).toEqual([]);
  });

  it('holds Sell as well: the button is off and a press sends nothing', () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    panel();
    fireEvent.click(screen.getByRole('button', { name: /^sell$/i }));
    fireEvent.change(screen.getByLabelText(/amount of twl to sell/i), { target: { value: '10' } });
    const button = screen.getByRole('button', { name: /waiting for your earlier transaction/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(w.sent).toEqual([]);
  });

  it('does not hold an approval: an approval is not a trade', () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    w.reads = { ...w.reads, allowance: 0n };
    panel();
    fireEvent.click(screen.getByRole('button', { name: /^sell$/i }));
    fireEvent.change(screen.getByLabelText(/amount of twl to sell/i), { target: { value: '10' } });
    // A sell needs its approval first, and an approval is not a trade: it stays on.
    fireEvent.click(screen.getByRole('button', { name: /approve twl/i }));
    expect(w.sent.map((c) => c.functionName)).toEqual(['approve']);
    expect(notes()).toHaveLength(1);
  });

  it('asks the hold again at the press: a note another tab wrote after the page drew stops the send', () => {
    panel();
    fireEvent.change(screen.getByLabelText(/amount to spend/i), { target: { value: '0.1' } });
    const button = screen.getByRole('button', { name: /^buy twl$/i });
    // Written without the storage event another tab would fire, so the page has not redrawn.
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    fireEvent.click(button);
    expect(w.sent).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Your earlier transaction is not confirmed yet, so this one was not sent.');
  });

  it('gives the button back on "I checked my wallet", and says it cancels nothing', () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    panel();
    expect(screen.getByRole('status').parentElement!.textContent).toContain('It does not cancel that transaction.');
    fireEvent.click(screen.getByRole('button', { name: 'I checked my wallet, let me trade again' }));
    fireEvent.change(screen.getByLabelText(/amount to spend/i), { target: { value: '0.1' } });
    expect(screen.getByRole('button', { name: /^buy twl$/i })).toBeEnabled();
  });
});

describe('the end of a hold', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it('comes when the chain answers, and the panel reads its balances again', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    panel();
    await settle(0);
    expect(screen.queryByRole('status')).not.toBeNull();
    w.refetch.mockClear();
    w.chain = 'success';
    await settle(9_000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(w.refetch, 'the curve and the balances kept their old readings').toHaveBeenCalled();
  });

  it('never ends on a read that failed', async () => {
    localStorage.setItem(KEY, JSON.stringify([{ hash: HASH, nonce: 5, what: 'Buy TWL with 0.1 ETH', sentAt: Date.now(), other: true }]));
    w.chain = 'down';
    panel();
    await settle(30_000);
    expect(screen.queryByRole('status')).not.toBeNull();
    expect(notes()).toHaveLength(1);
  });
});

void TransactionReceiptNotFoundError;
