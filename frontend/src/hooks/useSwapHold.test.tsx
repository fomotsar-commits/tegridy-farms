// The hold's own endings, through useSwapHold: every surface on a page is told, whoever
// dropped the note, and each ending says what happened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const w = vi.hoisted(() => ({ chain: 'pending' as 'pending' | 'success' | 'reverted' | 'moved' }));

vi.mock('wagmi', async () => {
  const viem = await vi.importActual<typeof import('viem')>('viem');
  const client = {
    getTransactionReceipt: async ({ hash }: { hash: `0x${string}` }) => {
      if (w.chain === 'success' || w.chain === 'reverted') return { status: w.chain, transactionHash: hash };
      throw new viem.TransactionReceiptNotFoundError({ hash });
    },
    getTransaction: async ({ hash }: { hash: `0x${string}` }) => {
      if (w.chain === 'moved') throw new viem.TransactionNotFoundError({ hash });
      return { hash, nonce: 5, blockNumber: null };
    },
    getTransactionCount: async () => (w.chain === 'moved' ? 6 : 5),
  };
  return { usePublicClient: () => client };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { toast } from 'sonner';
import { useSwapHold } from './useSwapHold';

let n = 0;
let wallet: `0x${string}`;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  n += 1;
  wallet = `0x${n.toString(16).padStart(40, 'd')}`;
  w.chain = 'pending';
  localStorage.setItem(`tegridy:swap-pending:v1:1:${wallet}`, JSON.stringify([{ hash: `0x${'c'.repeat(64)}`, nonce: 5, what: '1000 TOWELI for ETH', sentAt: Date.now() }]));
});
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('a hold that ends by itself', () => {
  it('tells every surface on the page, and is said once', async () => {
    const basketTold = vi.fn();
    const formTold = vi.fn();
    // The island order is a child of the form, so its look starts first.
    const basket = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: basketTold }));
    const form = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: formTold }));
    await settle();
    w.chain = 'success';
    await settle(9_000);
    expect(basket.result.current.held).toBe(false);
    expect(form.result.current.held).toBe(false);
    expect(vi.mocked(toast.success)).toHaveBeenCalledTimes(1);
    expect(basketTold).toHaveBeenCalled();
    expect(formTold, 'the form was not told: its allowance and balances stay as they were').toHaveBeenCalled();
  });

  it('refused: says the swap failed', async () => {
    w.chain = 'reverted';
    renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(100);
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe('Your earlier swap failed');
  });

  it('replaced: says so, and opens the wallet\'s own page, not the dead hash', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    w.chain = 'moved';
    renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle(9_000);
    const [title, opts] = vi.mocked(toast.warning).mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    expect(title).toBe('That swap was replaced in your wallet');
    opts.action.onClick();
    expect(String(open.mock.calls[0]?.[0])).toContain(`/address/${wallet}`);
    open.mockRestore();
  });
});
