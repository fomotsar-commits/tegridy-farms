// A hold is more than swaps: a stake, a zap, an order. Its notes may be a wallet's batch id,
// which only the wallet can answer for, and its words say "transaction" unless every unanswered
// note is a swap.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const w = vi.hoisted(() => ({ chain: 'pending' as 'pending' | 'success' | 'reverted' }));

vi.mock('wagmi', async () => {
  const viem = await vi.importActual<typeof import('viem')>('viem');
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: `0x${string}` }) => {
      if (w.chain === 'success' || w.chain === 'reverted') return { status: w.chain, transactionHash: hash };
      throw new viem.TransactionReceiptNotFoundError({ hash });
    },
    getTransaction: async ({ hash }: { hash: `0x${string}` }) => ({ hash, nonce: 5, blockNumber: null }),
    getTransactionCount: async () => 5,
  };
  return { usePublicClient: () => client };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { toast } from 'sonner';
import { useSwapHold } from './useSwapHold';
import { setBatchReader } from '../lib/evm/batchReader';
import { pendingSwapKey, readPendingSwaps } from '../lib/evm/pendingSwap';

let n = 0;
let wallet: `0x${string}`;
const key = () => pendingSwapKey(1, wallet);
const put = (notes: object[]) => localStorage.setItem(key(), JSON.stringify(notes));
const batchNote = { hash: 'batch-9', nonce: null, what: 'Stake 1000 TOWELI', sentAt: Date.now(), batch: true, other: true };
const swapNote = { hash: `0x${'c'.repeat(64)}`, nonce: 5, what: '1 ETH for TOWELI', sentAt: Date.now() };
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  n += 1;
  wallet = `0x${n.toString(16).padStart(40, 'e')}`;
  w.chain = 'pending';
  setBatchReader(null);
});
afterEach(() => {
  setBatchReader(null);
  vi.useRealTimers();
});

describe('a batch note', () => {
  it('holds a fresh page, and keeps holding while the wallet cannot be asked', async () => {
    put([batchNote]);
    const { result } = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(9_000);
    expect(result.current.held).toBe(true);
    expect(result.current.look).toBe('unread');
    expect(readPendingSwaps(key())).toHaveLength(1);
  });

  it('ends when the wallet says it went through, says so, and tells the surface', async () => {
    put([batchNote]);
    const read = vi.fn().mockResolvedValue({ status: 200, receipts: [{ status: '0x1' }] });
    setBatchReader(read);
    const told = vi.fn();
    const { result } = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: told }));
    await settle(0);
    expect(read).toHaveBeenCalledWith('batch-9', 1);
    expect(result.current.held).toBe(false);
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Your earlier transaction went through', expect.objectContaining({ description: 'Stake 1000 TOWELI' }));
    expect(told).toHaveBeenCalled();
  });

  it('keeps holding while the wallet says it is pending, and when its answer cannot be read', async () => {
    put([batchNote]);
    const read = vi.fn().mockResolvedValueOnce({ status: 100 }).mockRejectedValueOnce(new Error('gone')).mockResolvedValue({ status: 'WHO KNOWS' });
    setBatchReader(read);
    const { result } = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(0);
    expect(result.current.held).toBe(true);
    expect(result.current.look).toBe('pending');
    await settle(8_000);
    expect(result.current.held).toBe(true);
    await settle(8_000);
    expect(result.current.held).toBe(true);
    expect(result.current.look).toBe('unread');
  });

  it('says plainly when the wallet refused it before it ran, and when it ended in an error', async () => {
    put([batchNote]);
    setBatchReader(vi.fn().mockResolvedValue({ status: 400 }));
    const a = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(0);
    expect(a.result.current.held).toBe(false);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Your wallet did not run it', expect.objectContaining({ description: expect.stringContaining('Stake 1000 TOWELI') }));
    a.unmount();

    put([{ ...batchNote, hash: 'batch-10' }]);
    setBatchReader(vi.fn().mockResolvedValue({ status: 500 }));
    const b = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(0);
    expect(b.result.current.held).toBe(false);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Your earlier transaction ended with an error', expect.objectContaining({ description: expect.stringContaining('Check') }));
  });

  it('is written by the sender at once; the page that sent it speaks for it, then the notice shows it', async () => {
    const read = vi.fn().mockResolvedValue({ status: 100 });
    setBatchReader(read);
    const { result } = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    act(() => result.current.sender('Stake 1000 TOWELI', { batch: true, other: true })('batch-11'));
    expect(result.current.held).toBe(true);
    expect(result.current.holdsNow()).toBe(true);
    expect(readPendingSwaps(key())[0]).toMatchObject({ batch: true, other: true });
    expect(result.current.shown, 'the sending page has its own words for it').toEqual([]);
    await settle(4_000);
    expect(result.current.shown.map((x) => x.hash)).toEqual(['batch-11']);
  });

  it('is not asked of the wallet while the page that sent it is waiting on it itself', async () => {
    put([batchNote]);
    const read = vi.fn().mockResolvedValue({ status: 200, receipts: [{ status: '0x1' }] });
    setBatchReader(read);
    const { result, rerender } = renderHook(({ on }: { on: string | null }) => useSwapHold({ chainId: 1, wallet, waitingOn: on }), { initialProps: { on: 'batch-9' as string | null } });
    await settle(9_000);
    expect(read).not.toHaveBeenCalled();
    expect(result.current.shown).toEqual([]);
    rerender({ on: null });
    await settle(8_000);
    expect(read).toHaveBeenCalled();
  });
});

describe('the words of a hold', () => {
  it('say swap while every unanswered note is a swap, and transaction when one is not', async () => {
    put([swapNote]);
    const a = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    expect(a.result.current.noun).toBe('swap');
    expect(a.result.current.notSent()).toBe('Your earlier swap is not confirmed yet, so this one was not sent.');
    a.unmount();
    put([swapNote, batchNote]);
    const b = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    expect(b.result.current.noun).toBe('transaction');
    expect(b.result.current.notSent()).toBe('Your earlier transaction is not confirmed yet, so this one was not sent.');
  });

  it('name a transaction that is not a swap when it ends, with the swap words kept for swaps', async () => {
    put([{ ...swapNote, other: true, what: 'DCA: 100 USDC for ETH' }]);
    w.chain = 'reverted';
    renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(0);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Your earlier transaction failed', expect.objectContaining({ description: 'DCA: 100 USDC for ETH: the network fee was spent.' }));
  });
});
