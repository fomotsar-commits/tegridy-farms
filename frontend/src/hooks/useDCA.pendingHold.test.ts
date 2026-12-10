// A DCA slice is fired by a poller, not a press, but it is a trade like any other: while a trade
// this wallet sent is unanswered it must not send a second one, and the one it sends holds the rest.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError } from 'viem';

const { toast, writeContract, client, w } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writeContract: vi.fn(),
  client: { readContract: vi.fn(), waitForTransactionReceipt: vi.fn(), getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), getTransactionCount: vi.fn() },
  w: { wallet: 'now' as 'now' | 'later', deliver: null as null | (() => void) },
}));

const ADDRESS = '0x1111111111111111111111111111111111111111' as const;
const HASH = `0x${'cd'.repeat(32)}` as const;
const OTHER = `0x${'ee'.repeat(32)}` as const;
const NOTES = `tegridy:swap-pending:v1:1:${ADDRESS}`;

vi.mock('sonner', () => ({ toast }));
vi.mock('../lib/alerts/webNotification', () => ({
  notificationPermission: () => 'denied',
  requestWebNotificationPermission: async () => 'denied',
  showNotification: async () => false,
}));
vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: ADDRESS }),
  usePublicClient: () => client,
  useWriteContract: (opts?: { mutation?: { onSuccess?: (h: string, vars: unknown) => void } }) => ({
    writeContract: (cfg: unknown, call?: { onSuccess?: (h: string) => void }) => {
      writeContract(cfg);
      const answer = () => {
        opts?.mutation?.onSuccess?.(HASH, cfg);
        call?.onSuccess?.(HASH);
      };
      if (w.wallet === 'now') answer();
      else w.deliver = answer;
    },
  }),
}));

import { useDCA } from './useDCA';

const STORAGE_KEY = `tegridy_dca_v1_1_${ADDRESS.toLowerCase()}`;
const POLL_MS = 30_000;
const earlier = (hash = OTHER) => JSON.stringify([{ hash, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]);
const notes = () => JSON.parse(localStorage.getItem(NOTES) ?? '[]') as { hash: string; what: string; other?: boolean }[];

function seedDueSchedule() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    version: 1,
    schedules: [{
      id: 'sched-1',
      fromToken: { symbol: 'ETH', address: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', decimals: 18, isNative: true },
      toToken: { symbol: 'TOWELI', address: `0x${'2'.repeat(40)}`, decimals: 18 },
      amountPerSwap: '0.01',
      interval: 'daily',
      totalSwaps: 5,
      completedSwaps: 0,
      createdAt: 1,
      lastSwapAt: 0, // due now
      status: 'active',
      slippageBps: 50,
    }],
  }));
}
const status = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').schedules?.[0]?.status;
const pendingTx = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}').schedules?.[0]?.pendingTx;
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const firstPoll = () => flush(POLL_MS);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  Object.values(toast).forEach((fn) => fn.mockReset());
  w.wallet = 'now';
  w.deliver = null;
  writeContract.mockReset();
  client.readContract.mockReset().mockImplementation(async ({ functionName }: { functionName: string }) =>
    (functionName === 'getPair' ? '0x00000000000000000000000000000000000000a1' : functionName === 'kLast' ? 7n : [10n ** 16n, 10n ** 21n]));
  client.waitForTransactionReceipt.mockReset().mockReturnValue(new Promise(() => {}));
  client.getTransactionReceipt.mockReset().mockImplementation(async ({ hash }: { hash: `0x${string}` }) => { throw new TransactionReceiptNotFoundError({ hash }); });
  client.getTransaction.mockReset().mockImplementation(async ({ hash }: { hash: `0x${string}` }) => ({ hash, nonce: 4, blockNumber: null }));
  client.getTransactionCount.mockReset().mockResolvedValue(4);
  seedDueSchedule();
});
afterEach(() => vi.useRealTimers());

describe('useDCA — the hold', () => {
  it('notes the swap it sends, so Swap and every other trade button wait for it', async () => {
    renderHook(() => useDCA());
    await firstPoll();
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: HASH, other: true });
    expect(notes()[0]!.what).toBe('DCA: 0.01 ETH for TOWELI');
  });

  it('notes it even when the page was left while the wallet was still asking', async () => {
    w.wallet = 'later';
    const first = renderHook(() => useDCA());
    await firstPoll();
    expect(writeContract).toHaveBeenCalledTimes(1);
    first.unmount();
    act(() => w.deliver?.());
    expect(notes().map((n) => n.hash)).toEqual([HASH]);
  });

  it('does not send while a trade this wallet sent is unanswered, and keeps the schedule due', async () => {
    localStorage.setItem(NOTES, earlier());
    const { result } = renderHook(() => useDCA());
    await firstPoll();
    await flush(POLL_MS);
    expect(writeContract).not.toHaveBeenCalled();
    expect(status()).toBe('active');
    expect(pendingTx()).toBeUndefined();
    expect(result.current.schedules[0]?.status).toBe('active');
    expect(toast.info).toHaveBeenCalledWith('A DCA swap is waiting for your earlier swap', expect.objectContaining({ id: 'dca-held' }));
  });

  it('asks again right before the wallet: a trade another tab sent during the price reads stops it', async () => {
    client.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'getAmountsOut') localStorage.setItem(NOTES, earlier());
      return functionName === 'getPair' ? '0x00000000000000000000000000000000000000a1' : functionName === 'kLast' ? 7n : [10n ** 16n, 10n ** 21n];
    });
    renderHook(() => useDCA());
    await firstPoll();
    expect(writeContract).not.toHaveBeenCalled();
    expect(status()).toBe('active');
    expect(pendingTx()).toBeUndefined();
  });

  it('sends once the hold ends, on the next poll', async () => {
    localStorage.setItem(NOTES, earlier());
    const { result } = renderHook(() => useDCA());
    await firstPoll();
    expect(writeContract).not.toHaveBeenCalled();
    act(() => result.current.hold.release());
    await flush(POLL_MS);
    expect(writeContract).toHaveBeenCalledTimes(1);
  });

  it('is settled without a second voice: its own wait answers for its note', async () => {
    client.waitForTransactionReceipt.mockResolvedValue({ status: 'success' });
    renderHook(() => useDCA());
    await firstPoll();
    await flush(0);
    expect(notes()).toEqual([]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('DCA swap confirmed on-chain!');
  });
});

// The read of #1466 (2026-12-10).
describe('useDCA — what a waiting order says', () => {
  it('says it is waiting once for a hold, not on every poll', async () => {
    localStorage.setItem(NOTES, earlier());
    renderHook(() => useDCA());
    await firstPoll();
    await flush(POLL_MS);
    await flush(POLL_MS);
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('names what it waits for as the notice does', async () => {
    localStorage.setItem(NOTES, JSON.stringify([{ hash: OTHER, nonce: 4, what: 'Zap: stake', sentAt: Date.now(), other: true }]));
    renderHook(() => useDCA());
    await firstPoll();
    expect(toast.info).toHaveBeenCalledWith('A DCA swap is waiting for your earlier transaction', expect.anything());
  });

  it('does not show its own send as an earlier one while it is still waiting for it', async () => {
    const { result } = renderHook(() => useDCA());
    await firstPoll();
    await flush(4_000);
    expect(writeContract).toHaveBeenCalledTimes(1);
    expect(result.current.hold.held).toBe(true);
    expect(result.current.hold.shown).toEqual([]);
  });

  it('shows it once its own wait has given up', async () => {
    client.waitForTransactionReceipt.mockRejectedValue(new WaitForTransactionReceiptTimeoutError({ hash: HASH }));
    const { result } = renderHook(() => useDCA());
    await firstPoll();
    await flush(4_000);
    expect(result.current.hold.shown.map((n) => n.hash)).toEqual([HASH]);
  });
});
