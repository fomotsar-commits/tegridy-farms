/**
 * What the hold and the in-flight latch do while the wallet is still asking (the read of
 * #1429, 2026-12-03). The sale that signs a Permit2 message first asks the hold again before
 * it goes to the wallet; and the pair cannot be turned while the wallet is asking or an
 * approval is confirming, which cut the page off from the answer and left the button dead.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const w = vi.hoisted(() => ({
  wallet: '0x00000000000000000000000000000000000000c1' as `0x${string}`,
  chainId: 8453,
  sent: [] as { functionName: string }[],
  sign: null as null | { resolve: (s: `0x${string}`) => void },
  v3: true,
  /** 'hash': the wallet answers at once. 'ask': the prompt stays open until settleWallet(). */
  walletMode: 'hash' as 'hash' | 'ask',
  open: null as null | { ok: (hash: string) => void; no: (e: Error) => void; observed: boolean },
  receipt: 'waiting' as 'waiting' | 'success',
}));

vi.mock('wagmi', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const viem = await vi.importActual<typeof import('viem')>('viem');
  const client = {
    readContract: vi.fn().mockResolvedValue([0n, 0, 0]),
    multicall: vi.fn().mockResolvedValue([]),
    getTransactionReceipt: async ({ hash }: { hash: `0x${string}` }) => { throw new viem.TransactionReceiptNotFoundError({ hash }); },
    getTransaction: async ({ hash }: { hash: `0x${string}` }) => ({ hash, nonce: 5, blockNumber: null }),
    getTransactionCount: async () => 5,
  };
  return {
    useAccount: () => ({ address: w.wallet, isConnected: true }),
    useChainId: () => w.chainId,
    useReadContract: () => ({ data: 10n ** 30n, refetch: vi.fn() }),
    useReadContracts: () => ({ data: [], refetch: vi.fn() }),
    useBalance: () => ({ data: { value: 10n ** 24n, decimals: 18, symbol: 'ETH' }, refetch: vi.fn() }),
    usePublicClient: () => client,
    useSignTypedData: () => ({ signTypedDataAsync: () => new Promise<`0x${string}`>((resolve) => { w.sign = { resolve }; }) }),
    // As TanStack's observer: reset() detaches it, so a later answer reaches the options'
    // callbacks but never this hook's `data`, `error` or `isPending`. `onMutate` runs before
    // the wallet is asked, `onSuccess` or `onError` when it answers.
    useWriteContract: (p?: { mutation?: {
      onMutate?: (v: unknown) => void;
      onSuccess?: (h: string, v: unknown, c: unknown) => void;
      onError?: (e: Error, v: unknown, c: unknown) => void;
    } }) => {
      const [state, setState] = React.useState<{ data?: string; error?: Error; isPending: boolean; variables?: { functionName: string } }>({ isPending: false });
      return {
        writeContract: (vars: { functionName: string }) => {
          w.sent.push(vars);
          p?.mutation?.onMutate?.(vars);
          const hash = `0x${w.sent.length.toString(16).padStart(64, 'a')}`;
          if (w.walletMode === 'hash') {
            p?.mutation?.onSuccess?.(hash, vars, undefined);
            setState({ data: hash, isPending: false, variables: vars });
            return;
          }
          const mine = { observed: true, ok: (_h: string) => {}, no: (_e: Error) => {} };
          mine.ok = (h) => { p?.mutation?.onSuccess?.(h, vars, undefined); if (mine.observed) setState({ data: h, isPending: false, variables: vars }); };
          mine.no = (e) => { p?.mutation?.onError?.(e, vars, undefined); if (mine.observed) setState({ error: e, isPending: false, variables: vars }); };
          w.open = mine;
          setState({ isPending: true, variables: vars });
        },
        data: state.data,
        isPending: state.isPending,
        variables: state.variables,
        error: state.error,
        reset: () => { if (w.open) w.open.observed = false; setState({ isPending: false }); },
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: `0x${string}` }) => {
      const idle = { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      if (!hash) return idle;
      return w.receipt === 'success' ? { ...idle, isSuccess: true, data: { status: 'success', transactionHash: hash } } : { ...idle, isLoading: true };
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
    v3: w.v3
      ? {
          leg: { side: 'sell' as const, coin: '0x00000000000000000000000000000000000000d1' as `0x${string}`, poolFee: 3000, router: '0x00000000000000000000000000000000000000e1' as `0x${string}` },
          feeBips: 50n,
          feeRecipient: '0x00000000000000000000000000000000000000f1' as `0x${string}`,
        }
      : null,
  }),
}));

vi.mock('./useSwapAllowance', () => ({
  useSwapAllowance: (...a: unknown[]) => ({
    needsApproval: false,
    approve: () => (a[5] as (v: { functionName: string }) => void)({ functionName: 'approve' }),
    refetchAllowance: vi.fn(), continueMultiStepApprove: () => false, resetMultiStepApprove: vi.fn(),
  }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/analytics', () => ({ trackSwap: vi.fn() }));

import { toast } from 'sonner';
import { useSwap } from './useSwap';
import { NO_FUNDS, REQUEST_EXPIRED, walletError } from '../test-utils/walletErrors';

let wallets = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  wallets += 1;
  w.wallet = `0x${wallets.toString(16).padStart(40, 'c')}`;
  w.sent = [];
  w.sign = null;
  w.open = null;
  w.v3 = true;
  w.walletMode = 'hash';
  w.chainId = 8453;
  w.receipt = 'waiting';
});
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('the sale that signs first', () => {
  it('control: with nothing holding Swap, the signed sale reaches the wallet', async () => {
    const r = renderHook(() => useSwap({ chainId: 8453 }));
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.setInputAmount('5'));
    act(() => r.result.current.executeSwap());
    await settle();
    expect(w.sign, `the signature prompt never opened: ${JSON.stringify(vi.mocked(toast.error).mock.calls)}`).not.toBeNull();
    await act(async () => { w.sign!.resolve(`0x${'11'.repeat(65)}`); await vi.advanceTimersByTimeAsync(0); });
    expect(w.sent.map((v) => v.functionName)).toEqual(['execute']);
  });

  it('a swap another tab sent while the wallet was signing holds this sale', async () => {
    const r = renderHook(() => useSwap({ chainId: 8453 }));
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.setInputAmount('5'));
    act(() => r.result.current.executeSwap());
    await settle();
    expect(w.sign, 'the signature prompt never opened').not.toBeNull();
    expect(w.sent).toHaveLength(0);
    const hash = `0x${'c'.repeat(64)}`;
    const key = `tegridy:swap-pending:v1:8453:${w.wallet.toLowerCase()}:${hash}`;
    localStorage.setItem(key, JSON.stringify({ hash, nonce: 5, what: '0.01 ETH for X', sentAt: Date.now() }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
    expect(r.result.current.pendingSwap.held, 'the note from the other tab did not hold this form').toBe(true);
    await act(async () => { w.sign!.resolve(`0x${'11'.repeat(65)}`); await vi.advanceTimersByTimeAsync(0); });
    expect(w.sent, 'the sale went to the wallet while another swap was unanswered').toHaveLength(0);
  });
});

describe('the pair cannot be turned while an answer is awaited', () => {
  it('control: a plain "no" leaves Swap working', async () => {
    w.v3 = false;
    w.chainId = 1;
    w.walletMode = 'ask';
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent).toHaveLength(1);
    act(() => w.open!.no(Object.assign(new Error('User rejected the request.'), { code: 4001 })));
    await settle();
    act(() => r.result.current.executeSwap());
    expect(w.sent, 'a refused prompt left Swap dead').toHaveLength(2);
  });

  it('while an approval confirms: the turn is ignored, and the button works once it lands', async () => {
    w.v3 = false;
    w.chainId = 1;
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.approve());
    await settle();
    const paid = r.result.current.fromToken?.symbol;
    expect(r.result.current.turnLocked).toBe(true);
    act(() => r.result.current.flipDirection());
    expect(r.result.current.fromToken?.symbol).toBe(paid);
    w.receipt = 'success';
    r.rerender();
    await settle();
    act(() => r.result.current.executeSwap());
    expect(w.sent.map((v) => v.functionName), 'the button was left dead after the approval landed').toHaveLength(2);
  });

  it('then the wallet says no: the next press still reaches the wallet', async () => {
    w.v3 = false;
    w.chainId = 1;
    w.walletMode = 'ask';
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent).toHaveLength(1);
    const paid = r.result.current.fromToken?.symbol;
    expect(r.result.current.turnLocked).toBe(true);
    act(() => r.result.current.flipDirection());
    expect(r.result.current.fromToken?.symbol, 'the pair turned while the wallet was asking').toBe(paid);
    act(() => w.open!.no(Object.assign(new Error('User rejected the request.'), { code: 4001 })));
    await settle(30_000);
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent, 'Swap stayed dead: the press after a refused prompt never reached the wallet').toHaveLength(2);
  });
});

describe('the sale that signs first, behind a transaction that is not a swap', () => {
  it('says transaction when it refuses to send the sale', async () => {
    const r = renderHook(() => useSwap({ chainId: 8453 }));
    act(() => r.result.current.flipDirection());
    act(() => r.result.current.setInputAmount('5'));
    act(() => r.result.current.executeSwap());
    await settle();
    expect(w.sign, 'the signature prompt never opened').not.toBeNull();
    const key = `tegridy:swap-pending:v1:8453:${w.wallet.toLowerCase()}`;
    localStorage.setItem(key, JSON.stringify([{ hash: `0x${'c'.repeat(64)}`, nonce: 5, what: 'Zap: Stake', sentAt: Date.now(), other: true }]));
    await act(async () => { w.sign!.resolve(`0x${'11'.repeat(65)}`); await vi.advanceTimersByTimeAsync(0); });
    expect(w.sent).toHaveLength(0);
    expect(vi.mocked(toast.error).mock.calls.map(([t]) => t)).toContain('Your earlier transaction is not confirmed yet, so this one was not sent.');
  });
});

// F1 of the read of #1429: a swap is only noted once the wallet hands back its hash, so a page
// reloaded while the wallet was still asking held nothing, and a second press sent a second
// trade (both landed on a mainnet fork). The wallet's question is noted before it is asked.
describe('a reload while the wallet is still asking', () => {
  const askingKey = () => `tegridy:swap-asking:v1:1:${w.wallet.toLowerCase()}`;
  /** What storage holds for this wallet's marks, however it is laid out. */
  const marks = () => Object.keys(localStorage).filter((k) => k.startsWith(askingKey()));
  const pendingKey = () => `tegridy:swap-pending:v1:1:${w.wallet.toLowerCase()}`;
  const refusal = () => Object.assign(new Error('User rejected the request.'), { code: 4001 });

  function pressAndLeave() {
    w.v3 = false;
    w.chainId = 1;
    w.walletMode = 'ask';
    const first = renderHook(() => useSwap());
    act(() => first.result.current.setInputAmount('0.01'));
    act(() => first.result.current.executeSwap());
    expect(w.sent, 'the first press never reached the wallet').toHaveLength(1);
    return first;
  }
  /** The page is gone: its wallet prompt is never answered to it. A fresh page opens. */
  function reload(first: ReturnType<typeof pressAndLeave>) {
    first.unmount();
    const again = renderHook(() => useSwap());
    act(() => again.result.current.setInputAmount('0.01'));
    return again;
  }

  it('holds Swap on the new page, so a second press sends nothing', async () => {
    const again = reload(pressAndLeave());
    await settle();
    act(() => again.result.current.executeSwap());
    expect(w.sent, 'a second swap went to the wallet while the first was still being asked').toHaveLength(1);
    expect(again.result.current.pendingSwap.held, 'the new page does not know the wallet was asked').toBe(true);
  });

  it('names the swap the wallet was asked about, and the button lets Swap go again', async () => {
    const again = reload(pressAndLeave());
    await settle();
    const { asked } = again.result.current.pendingSwap;
    expect(asked).toHaveLength(1);
    expect(asked[0]?.what).toBe('0.01 ETH for TOWELI');
    act(() => again.result.current.pendingSwap.release());
    expect(again.result.current.pendingSwap.held).toBe(false);
    act(() => again.result.current.executeSwap());
    expect(w.sent, 'after "I checked my wallet" the press did not reach the wallet').toHaveLength(2);
  });

  it('the page that is asking draws no notice of its own prompt, but Swap is held', () => {
    const first = pressAndLeave();
    expect(first.result.current.isPending).toBe(true);
    expect(first.result.current.pendingSwap.held).toBe(true);
    expect(first.result.current.pendingSwap.asked, 'the page showed a notice about the prompt it is itself waiting on').toHaveLength(0);
  });

  it('a "no" from the wallet leaves nothing behind, here or on a page opened after', async () => {
    const first = pressAndLeave();
    act(() => w.open!.no(refusal()));
    await settle();
    expect(first.result.current.pendingSwap.held).toBe(false);
    expect(marks(), 'a refused prompt left its mark').toEqual([]);
    const next = reload(first);
    expect(next.result.current.pendingSwap.held).toBe(false);
  });

  it('the wallet\'s hash turns the mark into the swap\'s own note', async () => {
    const first = pressAndLeave();
    act(() => w.open!.ok(`0x${'ab'.repeat(32)}`));
    await settle();
    expect(marks(), 'the mark was left beside the note').toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith(pendingKey()))).toEqual([`${pendingKey()}:0x${'ab'.repeat(32)}`]);
    const next = reload(first);
    await settle();
    expect(next.result.current.pendingSwap.held).toBe(true);
    expect(next.result.current.pendingSwap.shown).toHaveLength(1);
    expect(next.result.current.pendingSwap.asked).toHaveLength(0);
  });

  // After a swap on this page the sender is still set, so the guard in onMutate is what keeps an
  // approval from being marked as that swap (and, its success skipped, never cleared).
  it('an approval is not a swap: nothing is marked while the wallet asks for one, even after a swap here', async () => {
    w.v3 = false;
    w.chainId = 1;
    w.walletMode = 'ask';
    w.receipt = 'success';
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent.map((v) => v.functionName)).toHaveLength(1);
    expect(marks(), 'control: the swap itself was not marked').not.toEqual([]);
    act(() => w.open!.ok(`0x${'ab'.repeat(32)}`));
    await settle(4500);
    expect(marks(), 'control: the hash did not clear the mark').toEqual([]);
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.approve());
    expect(w.sent.map((v) => v.functionName).at(-1), 'control: the approval never reached the wallet').toBe('approve');
    expect(marks(), 'an approval was marked as a swap the wallet is asking about').toEqual([]);
    expect(r.result.current.pendingSwap.held, 'an approval left Swap held').toBe(false);
  });

  it('a prompt another tab is asking holds this page too, and ends when that tab hears back', async () => {
    w.v3 = false;
    w.chainId = 1;
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    const theirs = `${askingKey()}:othertab1`;
    localStorage.setItem(theirs, JSON.stringify({ id: 'othertab1', what: '0.5 ETH for TOWELI', at: Date.now() }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: theirs })); });
    expect(r.result.current.pendingSwap.held, 'the other tab\'s prompt did not hold this page').toBe(true);
    act(() => r.result.current.executeSwap());
    expect(w.sent).toHaveLength(0);
    localStorage.removeItem(theirs);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: theirs })); });
    expect(r.result.current.pendingSwap.held).toBe(false);
  });
});

// F1 of the read of #1462: any error cleared the mark, and a wallet whose request timed out can
// still send afterwards. Both swaps landed on a mainnet fork, one press apart.
describe('a wallet error that does not say whether the swap was sent', () => {
  const askingKey = () => `tegridy:swap-asking:v1:1:${w.wallet.toLowerCase()}`;
  /** What storage holds for this wallet's marks, however it is laid out. */
  const marks = () => Object.keys(localStorage).filter((k) => k.startsWith(askingKey()));
  // Made by viem itself, before the clock is faked. -32603 is a wallet's bare "internal error":
  // viem hands it back from a contract write labelled as a revert.
  let expired: Error;
  let internal: Error;
  let noFunds: Error;
  beforeAll(async () => {
    expired = await walletError(REQUEST_EXPIRED);
    internal = await walletError({ code: -32603, message: 'request timed out' });
    noFunds = await walletError(NO_FUNDS);
  });

  async function pressThenHear(error: Error) {
    w.v3 = false;
    w.chainId = 1;
    w.walletMode = 'ask';
    const r = renderHook(() => useSwap());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent, 'the press never reached the wallet').toHaveLength(1);
    act(() => w.open!.no(error));
    await settle();
    return r;
  }

  it.each([
    ['a request that expired', () => expired],
    ['a bare internal error', () => internal],
  ])('%s keeps Swap held on the page that asked, which says which swap, and a second press sends nothing', async (_n, error) => {
    const r = await pressThenHear(error());
    expect(r.result.current.pendingSwap.held, 'an unclear error lifted the hold').toBe(true);
    act(() => r.result.current.executeSwap());
    expect(w.sent, 'a second swap went to the wallet while the first could still be sent').toHaveLength(1);
    const { asked } = r.result.current.pendingSwap;
    expect(asked.map((a) => a.what), 'the page that asked does not show its own mark').toEqual(['0.01 ETH for TOWELI']);
    expect(asked[0]?.unclear).toBe(true);
  });

  it('says there was no clear answer, and never that anything reverted', async () => {
    await pressThenHear(internal);
    const said = vi.mocked(toast.error).mock.calls.map((c) => JSON.stringify(c));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Your wallet did not give a clear answer');
    expect(said[0]).toContain('Check your wallet before you swap again.');
    expect(said[0]).not.toMatch(/revert/i);
  });

  it('stays held on a page opened after', async () => {
    const first = await pressThenHear(expired);
    first.unmount();
    const next = renderHook(() => useSwap());
    expect(next.result.current.pendingSwap.held).toBe(true);
    expect(next.result.current.pendingSwap.asked[0]?.unclear).toBe(true);
  });

  it('"I checked my wallet" lets the next press reach the wallet', async () => {
    const r = await pressThenHear(expired);
    act(() => r.result.current.pendingSwap.release());
    expect(r.result.current.pendingSwap.held).toBe(false);
    expect(marks()).toEqual([]);
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent).toHaveLength(2);
  });

  it('control: an error that can only mean nothing was sent leaves nothing held', async () => {
    const r = await pressThenHear(noFunds);
    expect(r.result.current.pendingSwap.held, 'a failure for lack of ETH cost a press of the button').toBe(false);
    expect(marks()).toEqual([]);
    expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).not.toContain('clear answer');
    act(() => r.result.current.executeSwap());
    expect(w.sent).toHaveLength(2);
  });
});
