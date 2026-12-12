/**
 * A swap that was sent and not answered holds Swap (owner, 2026-12-03).
 *
 * Walked on a fork before the fix: send a swap, leave the page, come back, press Swap
 * again, and a second swap was sent; both landed. Nothing on the page mentioned the
 * first, and if it landed while the visitor was away nothing ever said how it ended.
 *
 * Pinned through the hook's own surface: what reaches writeContract.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const w = vi.hoisted(() => ({
  chainId: 1,
  wallet: '0x00000000000000000000000000000000000000a1' as `0x${string}`,
  sent: [] as { functionName: string }[],
  seq: 0,
  /** What the page's own receipt wait is showing. */
  wait: 'waiting' as 'waiting' | 'unread' | 'success',
  /** What the chain says when it is asked directly. */
  chain: 'pending' as 'pending' | 'success' | 'reverted' | 'moved' | 'mined-unread' | 'down',
  /** Which balances were asked for again: a token's address, or the wallet's own coin. */
  reread: [] as string[],
}));

vi.mock('wagmi', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const viem = await vi.importActual<typeof import('viem')>('viem');
  const down = () => { if (w.chain === 'down') throw new Error('fetch failed'); };
  const client = {
    readContract: vi.fn().mockResolvedValue(0n),
    multicall: vi.fn().mockResolvedValue([]),
    getTransactionReceipt: async ({ hash }: { hash: `0x${string}` }) => {
      down();
      if (w.chain === 'success' || w.chain === 'reverted') return { status: w.chain, transactionHash: hash };
      throw new viem.TransactionReceiptNotFoundError({ hash });
    },
    getTransaction: async ({ hash }: { hash: `0x${string}` }) => {
      down();
      if (w.chain === 'moved') throw new viem.TransactionNotFoundError({ hash });
      return { hash, nonce: 5, blockNumber: w.chain === 'pending' ? null : 100n };
    },
    getTransactionCount: async () => { down(); return w.chain === 'pending' ? 5 : 6; },
  };
  return {
    useAccount: () => ({ address: w.wallet, isConnected: true }),
    useChainId: () => w.chainId,
    useReadContract: (a: { address?: string }) => ({ data: undefined, refetch: () => { w.reread.push(String(a?.address)); } }),
    useReadContracts: () => ({ data: [], refetch: vi.fn() }),
    useBalance: () => ({ data: { value: 10n ** 24n, decimals: 18, symbol: 'ETH' }, refetch: () => { w.reread.push('coin'); } }),
    usePublicClient: () => client,
    useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
    // As wagmi: the hash lands on `data`, and the options' onSuccess runs for it.
    useWriteContract: (p?: { mutation?: { onSuccess?: (h: string, v: unknown, c: unknown) => void } }) => {
      const [data, setData] = React.useState<string>();
      return {
        writeContract: (vars: { functionName: string }) => {
          w.sent.push(vars);
          w.seq += 1;
          const hash = `0x${w.seq.toString(16).padStart(64, 'a')}`;
          p?.mutation?.onSuccess?.(hash, vars, undefined);
          setData(hash);
        },
        data,
        isPending: false,
        error: undefined,
        reset: () => setData(undefined),
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: `0x${string}` }) => {
      const idle = { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      if (!hash) return idle;
      if (w.wait === 'waiting') return { ...idle, isLoading: true };
      if (w.wait === 'unread') return { ...idle, isError: true, error: new viem.TransactionReceiptNotFoundError({ hash }) };
      return { ...idle, isSuccess: true, data: { status: 'success', transactionHash: hash } };
    },
  };
});

vi.mock('./useSwapQuote', () => ({
  QUOTE_MAX_AGE_MS: 30_000,
  useSwapQuote: () => ({
    outputAmount: 1000n * 10n ** 18n,
    outputFormatted: '1000',
    priceImpact: 0.5,
    priceImpactUnread: false,
    minimumReceived: 990n * 10n ** 18n,
    selectedRoute: 'uniswap' as const,
    selectedOnChainRoute: { source: 'uniswap' as const, output: 1000n * 10n ** 18n },
    path: [] as `0x${string}`[],
    isQuoteStale: false,
    refreshQuote: vi.fn(),
  }),
}));

vi.mock('./useSwapAllowance', () => ({
  useSwapAllowance: (...a: unknown[]) => ({
    needsApproval: false,
    approve: () => (a[5] as (v: { functionName: string }) => void)({ functionName: 'approve' }),
    refetchAllowance: vi.fn(),
    continueMultiStepApprove: () => false,
    resetMultiStepApprove: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/analytics', () => ({ trackSwap: vi.fn() }));

import { toast } from 'sonner';
import { useSwap } from './useSwap';

/** Longer than one wait between two looks at the chain. */
const ONE_LOOK = 10_000;
let wallets = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  wallets += 1;
  w.chainId = 1;
  // A wallet of its own per case: a hold must never answer for the next test.
  w.wallet = `0x${wallets.toString(16).padStart(40, 'b')}`;
  w.sent = [];
  w.wait = 'waiting';
  w.chain = 'pending';
  w.reread = [];
});
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function openForm(chainId?: number) {
  const r = renderHook(() => useSwap(chainId ? { chainId } : undefined));
  act(() => r.result.current.setInputAmount('0.01'));
  return r;
}
type Form = ReturnType<typeof openForm>;
const press = (r: Form) => act(() => r.result.current.executeSwap());

/** Send one swap, then leave the page. */
async function sendAndLeave() {
  const r = openForm();
  press(r);
  expect(w.sent, 'the first swap never reached writeContract').toHaveLength(1);
  await settle();
  r.unmount();
}

async function comeBack() {
  const r = openForm();
  await settle(100);
  return r;
}

describe('a sent swap holds Swap', () => {
  it('after leaving the page and coming back', async () => {
    await sendAndLeave();
    const r = await comeBack();
    press(r);
    expect(w.sent, 'a second swap was sent while the first was still pending').toHaveLength(1);
  });

  it('until it lands: coming back says it went through, and the next swap is sent', async () => {
    await sendAndLeave();
    w.chain = 'success';
    const r = await comeBack();
    expect(vi.mocked(toast.success).mock.calls.map(([t]) => t)).toContain('Your earlier swap went through');
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('and when it ends while away, the coin paid and the coin received are read again', async () => {
    await sendAndLeave();
    w.chain = 'success';
    const r = await comeBack();
    const received = r.result.current.toToken!.address;
    expect(w.reread, 'the coin balance still shows what it held before the swap').toContain('coin');
    expect(w.reread, 'the received balance was not read again').toContain(received);
  });

  it('until it is refused: coming back says nothing was swapped, and the next swap is sent', async () => {
    await sendAndLeave();
    w.chain = 'reverted';
    const r = await comeBack();
    expect(vi.mocked(toast.error).mock.calls.map(([t]) => t)).toContain('Your earlier swap failed');
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('when the page that sent it cannot read the receipt', async () => {
    const r = openForm();
    press(r);
    w.wait = 'unread';
    r.rerender();
    await settle();
    press(r);
    expect(w.sent, 'an unread receipt handed back a live Swap').toHaveLength(1);
  });

  it('and is not left dead when the pair is turned round mid-swap and it then lands', async () => {
    const r = openForm();
    press(r);
    // Round and back, so the pair is ETH for the token again when Swap is next pressed.
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.flipDirection());
    w.chain = 'success';
    await settle(ONE_LOOK);
    act(() => r.result.current.setInputAmount('0.01'));
    press(r);
    expect(w.sent, 'Swap stayed dead after the swap it was waiting for landed').toHaveLength(2);
  });

  const dropElsewhere = (wallet: string) => {
    const key = `tegridy:swap-pending:v1:1:${wallet.toLowerCase()}`;
    const entries = Object.keys(localStorage).filter((k) => k.startsWith(key));
    expect(entries, 'control: there was no note for the other tab to drop').not.toHaveLength(0);
    for (const k of entries) {
      localStorage.removeItem(k);
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: k })); });
    }
  };

  it('and is not left dead when the pair was turned round and another tab settles it', async () => {
    const r = openForm();
    press(r);
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.flipDirection());
    dropElsewhere(w.wallet);
    await settle();
    act(() => r.result.current.setInputAmount('0.01'));
    press(r);
    expect(w.sent, 'another tab ended the hold and this form stayed latched').toHaveLength(2);
  });

  it('and is not left dead when another tab settled it before the pair was turned round', async () => {
    const r = openForm();
    press(r);
    dropElsewhere(w.wallet);
    await settle();
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.flipDirection());
    await settle();
    act(() => r.result.current.setInputAmount('0.01'));
    press(r);
    expect(w.sent, 'the form stayed latched for a swap nothing holds any more').toHaveLength(2);
  });

  it('while it is in a block whose result cannot be read', async () => {
    await sendAndLeave();
    w.chain = 'mined-unread';
    const r = await comeBack();
    await settle(ONE_LOOK * 2);
    press(r);
    expect(w.sent).toHaveLength(1);
    expect(r.result.current.pendingSwap.look).toBe('mined');
  });

  it('while the network cannot be asked, and says it could not check', async () => {
    await sendAndLeave();
    w.chain = 'down';
    const r = await comeBack();
    await settle(ONE_LOOK * 2);
    press(r);
    expect(w.sent).toHaveLength(1);
    expect(r.result.current.pendingSwap.look).toBe('unread');
  });
});

describe('what lets it go', () => {
  it('the wallet moving past it, seen twice, with a warning to check the wallet', async () => {
    await sendAndLeave();
    w.chain = 'moved';
    const r = await comeBack();
    press(r);
    expect(w.sent, 'one look is not enough to call a swap replaced').toHaveLength(1);
    await settle(ONE_LOOK);
    expect(vi.mocked(toast.warning).mock.calls.map(([t]) => t)).toContain('That swap was replaced in your wallet');
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('"I checked my wallet"', async () => {
    await sendAndLeave();
    const r = await comeBack();
    expect(r.result.current.pendingSwap.held).toBe(true);
    act(() => r.result.current.pendingSwap.release());
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('"I checked my wallet" also frees the page that sent it', async () => {
    const r = openForm();
    press(r);
    w.wait = 'unread';
    r.rerender();
    await settle();
    act(() => r.result.current.pendingSwap.release());
    press(r);
    expect(w.sent).toHaveLength(2);
  });
});

describe('what it does not hold', () => {
  it('another wallet', async () => {
    await sendAndLeave();
    w.wallet = '0x00000000000000000000000000000000000000ff';
    const r = await comeBack();
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('the same wallet on another chain', async () => {
    await sendAndLeave();
    w.chainId = 8453;
    const r = openForm(8453);
    await settle(100);
    press(r);
    expect(w.sent).toHaveLength(2);
  });

  it('anything, after an approval alone', async () => {
    const first = openForm();
    act(() => first.result.current.approve());
    await settle();
    first.unmount();
    const r = await comeBack();
    press(r);
    expect(w.sent.map((v) => v.functionName)).toHaveLength(2);
  });
});

describe('storage', () => {
  const key = () => `tegridy:swap-pending:v1:1:${w.wallet.toLowerCase()}`;
  const note = { hash: `0x${'c'.repeat(64)}`, nonce: 5, what: '0.01 ETH for TOWELI', sentAt: Date.now() };

  it('a note another tab wrote holds this form at once', async () => {
    const r = await comeBack();
    localStorage.setItem(`${key()}:${note.hash}`, JSON.stringify(note));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: `${key()}:${note.hash}` })); });
    expect(r.result.current.pendingSwap.held).toBe(true);
    press(r);
    expect(w.sent).toHaveLength(0);
  });

  it('junk neither holds nor breaks the form', async () => {
    localStorage.setItem(key(), JSON.stringify([{ ...note, hash: 'javascript:alert(1)' }, { ...note, what: 'x'.repeat(4000) }, null, 7]));
    const r = await comeBack();
    expect(r.result.current.pendingSwap.held).toBe(false);
    press(r);
    expect(w.sent).toHaveLength(1);
  });

  it('when it throws, the hold still stands for this visit', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    try {
      await sendAndLeave();
      const r = await comeBack();
      press(r);
      expect(w.sent).toHaveLength(1);
    } finally {
      set.mockRestore();
    }
  });
});
