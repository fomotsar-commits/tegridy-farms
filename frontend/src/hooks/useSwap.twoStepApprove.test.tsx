/**
 * A two-step approval (allowance above zero and below the new amount, or unread) is one
 * wait: between its first receipt and the second prompt the turn-round arrow stays off.
 * Found on the second read of #1429: it came on for one frame, and a press there cut the
 * page off from the second approval and left the button dead.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const w = vi.hoisted(() => ({
  wallet: '0x00000000000000000000000000000000000000c1' as `0x${string}`,
  chainId: 1,
  sent: [] as { functionName: string; args?: unknown[] }[],
  open: null as null | { ok: (hash: string) => void; no: (e: Error) => void; observed: boolean },
  receipt: 'waiting' as 'waiting' | 'success',
  /** 0: no two-step in hand. 1: the zero-write is out. 2: the target write is out. */
  step: 0,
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
    useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
    // As TanStack's observer: reset() detaches it, so a later answer reaches the options'
    // callback but never this hook's `data`, `error` or `isPending`.
    useWriteContract: (p?: { mutation?: { onSuccess?: (h: string, v: unknown, c: unknown) => void } }) => {
      const [state, setState] = React.useState<{ data?: string; error?: Error; isPending: boolean; variables?: { functionName: string } }>({ isPending: false });
      return {
        writeContract: (vars: { functionName: string }) => {
          w.sent.push(vars);
          const mine = { observed: true, ok: (_h: string) => {}, no: (_e: Error) => {} };
          mine.ok = (h) => { p?.mutation?.onSuccess?.(h, vars, undefined); if (mine.observed) setState({ data: h, isPending: false, variables: vars }); };
          mine.no = (e) => { if (mine.observed) setState({ error: e, isPending: false, variables: vars }); };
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
    v3: null,
  }),
}));

// The two-step approval as useSwapAllowance runs it: a zero-write, then the target write sent
// by continueMultiStepApprove() from useSwap's success effect.
vi.mock('./useSwapAllowance', () => ({
  useSwapAllowance: (...a: unknown[]) => {
    const write = a[5] as (v: { functionName: string; args?: unknown[] }) => void;
    return {
      needsApproval: false,
      isApprovingMultiStep: w.step > 0,
      approve: () => { w.step = 1; write({ functionName: 'approve', args: ['spender', 0n] }); },
      refetchAllowance: vi.fn(),
      continueMultiStepApprove: () => {
        if (w.step !== 1) { w.step = 0; return false; }
        w.step = 2;
        write({ functionName: 'approve', args: ['spender', 1000n] });
        return true;
      },
      resetMultiStepApprove: () => { w.step = 0; },
    };
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../lib/analytics', () => ({ trackSwap: vi.fn() }));

import { useSwap } from './useSwap';

let wallets = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  wallets += 1;
  w.wallet = `0x${wallets.toString(16).padStart(40, 'e')}`;
  w.sent = [];
  w.open = null;
  w.receipt = 'waiting';
  w.step = 0;
});
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const hashOf = (i: number) => `0x${i.toString(16).padStart(64, 'a')}`;

/** Runs a two-step approval up to the second prompt and returns every frame drawn on the way. */
async function toSecondPrompt() {
  const frames: Array<ReturnType<typeof useSwap>> = [];
  const r = renderHook(() => { const s = useSwap(); frames.push(s); return s; });
  act(() => r.result.current.setInputAmount('0.01'));
  act(() => r.result.current.approve());
  expect(w.sent.map((v) => v.args?.[1])).toEqual([0n]);
  act(() => w.open!.ok(hashOf(1)));
  await settle();
  expect(r.result.current.turnLocked, 'the turn is not locked while the zero-write confirms').toBe(true);
  frames.length = 0;
  w.receipt = 'success';
  r.rerender();
  await settle();
  expect(w.sent.map((v) => v.args?.[1]), 'the second write was not sent').toEqual([0n, 1000n]);
  expect(r.result.current.turnLocked, 'the turn is not locked while the wallet asks for the second approval').toBe(true);
  return { r, frames };
}

describe('the turn between the two steps of a two-step approval', () => {
  it('control: left alone, the second approval lands and the next press reaches the wallet', async () => {
    const { r } = await toSecondPrompt();
    act(() => w.open!.ok(hashOf(2)));
    await settle();
    act(() => r.result.current.executeSwap());
    expect(w.sent, 'the button was dead after an untouched two-step approval').toHaveLength(3);
  });

  it('no frame between the steps draws the arrow on', async () => {
    const { frames } = await toSecondPrompt();
    expect(frames.filter((f) => !f.turnLocked).length, 'a frame between the two steps had the turn unlocked').toBe(0);
  });

  it('a press handled by the frame between the steps does not leave the button dead', async () => {
    const { r, frames } = await toSecondPrompt();
    const gap = frames.find((f) => !f.turnLocked);
    if (!gap) return; // nothing to press: the turn was locked on every frame
    const paid = r.result.current.fromToken?.symbol;
    act(() => gap.flipDirection());
    const turned = r.result.current.fromToken?.symbol !== paid;
    // The wallet says yes to the second approval, and it lands.
    act(() => w.open!.ok(hashOf(2)));
    await settle(30_000);
    if (turned) act(() => r.result.current.flipDirection());
    act(() => r.result.current.setInputAmount('0.01'));
    act(() => r.result.current.executeSwap());
    expect(w.sent, `the button stayed dead: a press between the two approval steps ${turned ? 'turned the pair and ' : ''}cut the page off from the second approval`).toHaveLength(3);
  });
});
