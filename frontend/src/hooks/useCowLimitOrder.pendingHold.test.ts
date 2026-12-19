// A CoW limit order is off-chain, so it writes no note: the order's API answer is the outcome.
// But it is a trade: while one this wallet sent on chain is unanswered, it must not be signed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { toast, writeContractAsync, signTypedDataAsync, client } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writeContractAsync: vi.fn(),
  signTypedDataAsync: vi.fn(),
  client: { readContract: vi.fn(), waitForTransactionReceipt: vi.fn(), getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), getTransactionCount: vi.fn() },
}));

const ME = '0x1111111111111111111111111111111111111111' as const;
const SELL = `0x${'3'.repeat(40)}` as const;
const BUY = `0x${'4'.repeat(40)}` as const;
const OTHER = `0x${'ee'.repeat(32)}`;
const NOTES = `tegridy:swap-pending:v1:1:${ME}`;
const earlier = () => JSON.stringify([{ hash: OTHER, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]);

vi.mock('sonner', () => ({ toast }));
vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: ME }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync }),
  useSignTypedData: () => ({ signTypedDataAsync }),
}));

import { useCowLimitOrder } from './useCowLimitOrder';

const params = {
  sellToken: { symbol: 'WETH', address: SELL, decimals: 18 },
  buyToken: { symbol: 'TOWELI', address: BUY, decimals: 18 },
  sellAmount: 10n ** 18n,
  buyAmount: 10n ** 21n,
  expirySeconds: 3600,
};

beforeEach(() => {
  localStorage.clear();
  Object.values(toast).forEach((fn) => fn.mockReset());
  writeContractAsync.mockReset();
  signTypedDataAsync.mockReset().mockResolvedValue('0xsig');
  // Balance and allowance are enough, so the order goes straight to its signature.
  client.readContract.mockReset().mockResolvedValue(10n ** 30n);
  client.getTransactionReceipt.mockReset().mockRejectedValue(new Error('not found'));
  client.getTransaction.mockReset().mockResolvedValue({ nonce: 4, blockNumber: null });
  client.getTransactionCount.mockReset().mockResolvedValue(4);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify('0xuid') }));
});

describe('useCowLimitOrder — the hold', () => {
  it('signs and places an order when nothing is unanswered, and writes no note', async () => {
    const { result } = renderHook(() => useCowLimitOrder());
    let uid: string | null = null;
    await act(async () => { uid = await result.current.placeOrder(params); });
    expect(uid).toBe('0xuid');
    expect(localStorage.getItem(NOTES)).toBeNull();
  });

  it('does not sign while a trade this wallet sent is unanswered, and says so', async () => {
    localStorage.setItem(NOTES, earlier());
    const { result } = renderHook(() => useCowLimitOrder());
    let uid: string | null = 'x';
    await act(async () => { uid = await result.current.placeOrder(params); });
    expect(uid).toBeNull();
    expect(signTypedDataAsync).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Your earlier swap is not confirmed yet, so this one was not sent.');
  });

  it('asks again after the signature: a trade another tab sent while the wallet was asking stops the post', async () => {
    signTypedDataAsync.mockImplementation(async () => {
      localStorage.setItem(NOTES, earlier());
      return '0xsig';
    });
    const { result } = renderHook(() => useCowLimitOrder());
    let uid: string | null = 'x';
    await act(async () => { uid = await result.current.placeOrder(params); });
    expect(uid).toBeNull();
    expect(fetch, 'the signed order went to the book beside an unanswered trade').not.toHaveBeenCalled();
  });
});
