/**
 * useReceiptOutcome: receiptOutcome() plus the "we can't tell" warning an
 * unreadable receipt is owed, and nothing else.
 *
 * The errors are the real viem types wagmi throws (measurement table in
 * lib/txErrors.ts): a revert is a CallExecutionError from wagmi's replay, and an
 * unreadable receipt is a viem read error.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { CallExecutionError, ExecutionRevertedError, TransactionReceiptNotFoundError } from 'viem';
import { toast } from 'sonner';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

import { useReceiptOutcome } from './useReceiptOutcome';
import { noteReplacement } from '../lib/txErrors';

const HASH = '0xfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeed' as const;
const REPEAT = 'a second one does the thing twice.';
const revert = () => new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {});
const unread = () => new TransactionReceiptNotFoundError({ hash: HASH });

const run = (q: Parameters<typeof useReceiptOutcome>[0], opts: { hash: `0x${string}` | undefined } = { hash: HASH }) =>
  renderHook(() => useReceiptOutcome(q, { hash: opts.hash, chainId: 1, repeatCost: REPEAT })).result.current;

beforeEach(() => {
  vi.mocked(toast.warning).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.dismiss).mockClear();
});

describe('useReceiptOutcome', () => {
  it('a thrown revert is a revert, and draws no "can\'t tell" warning', () => {
    const o = run({ isSuccess: false, isError: true, error: revert() });
    expect(o).toEqual({ isSuccess: false, isReverted: true, isReceiptUnreadable: false, isReplaced: false, replacement: null, isRereading: false, waitEnded: true });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('an unreadable receipt is neither success nor revert, and says so with the hash and the resend cost', () => {
    const o = run({ isSuccess: false, isError: true, error: unread() });
    expect(o).toEqual({ isSuccess: false, isReverted: false, isReceiptUnreadable: true, isReplaced: false, replacement: null, isRereading: false, waitEnded: true });
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const [title, opts] = vi.mocked(toast.warning).mock.calls[0] as [string, Record<string, unknown>];
    expect(title).toMatch(/couldn.?t confirm/i);
    expect(String(opts.description)).toMatch(/can.?t tell whether it went through/i);
    expect(String(opts.description)).toContain(REPEAT);
    expect(String(opts.description)).toMatch(/0xfeedfeed/);
    expect(opts.id).toBe(`unconfirmed-${HASH}`);
    // Never an error toast: nothing is known to have gone wrong.
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a successful receipt is a success and says nothing', () => {
    const o = run({ isSuccess: true, isError: false, data: { status: 'success', transactionHash: HASH } });
    expect(o).toEqual({ isSuccess: true, isReverted: false, isReceiptUnreadable: false, isReplaced: false, replacement: null, isRereading: false, waitEnded: true });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('says nothing without a hash to point at', () => {
    run({ isSuccess: false, isError: true, error: unread() }, { hash: undefined });
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

// viem resolves a replaced wait with the REPLACEMENT's receipt (measured in
// lib/txErrors.receipt.test.ts). Each case submits its own hash, because viem's
// reason is recorded per submitted hash.
describe('useReceiptOutcome: a receipt that is not the submitted transaction', () => {
  const OTHER = '0x0dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd00dd0' as const;
  const submitted = (n: number) => `0x${n.toString(16).padStart(64, 'e')}` as `0x${string}`;
  const landed = { isSuccess: true, isError: false, data: { status: 'success', transactionHash: OTHER } };

  it('a cancel is not a success, and says what was sent did not happen', () => {
    const hash = submitted(1);
    noteReplacement({ reason: 'cancelled', replacedTransaction: { hash } });
    const o = run(landed, { hash });
    expect(o).toEqual({
      isSuccess: false, isReverted: false, isReceiptUnreadable: false,
      isReplaced: true, replacement: { hash: OTHER, reason: 'cancelled' }, isRereading: false, waitEnded: true,
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const [title, opts] = vi.mocked(toast.warning).mock.calls[0] as [string, Record<string, unknown>];
    expect(title).toMatch(/cancel/i);
    expect(String(opts.description)).toMatch(/did not happen/i);
    expect(String(opts.description)).toMatch(/0x0dd00dd0/);
    expect(opts.id).toBe(`replaced-${hash}`);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a speed-up is a success and says nothing: the same call ran', () => {
    const hash = submitted(2);
    noteReplacement({ reason: 'repriced', replacedTransaction: { hash } });
    const o = run(landed, { hash });
    expect(o.isSuccess).toBe(true);
    expect(o.isReplaced).toBe(false);
    expect(o.replacement).toEqual({ hash: OTHER, reason: 'repriced' });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('with no recorded reason it is not a success, and makes no claim either way', () => {
    const o = run(landed, { hash: submitted(3) });
    expect(o.isSuccess).toBe(false);
    expect(o.isReplaced).toBe(true);
    const [, opts] = vi.mocked(toast.warning).mock.calls[0] as [string, Record<string, unknown>];
    expect(String(opts.description)).toMatch(/before you send it again/i);
    expect(String(opts.description)).not.toMatch(/did not happen/i);
  });

  it('matches the submitted hash regardless of case', () => {
    const o = run(
      { isSuccess: true, isError: false, data: { status: 'success', transactionHash: HASH.toUpperCase().replace('0X', '0x') } },
      { hash: HASH },
    );
    expect(o.isSuccess).toBe(true);
    expect(o.replacement).toBeNull();
  });
});

// The warning says "we can't tell whether it went through". Once the same wait has its answer
// that is false, and the surface is about to say what happened.
describe('useReceiptOutcome: the warning comes down once the wait has its answer', () => {
  const sent = (n: number) => `0x${n.toString(16).padStart(64, 'd')}` as `0x${string}`;
  const follow = (hash: `0x${string}`) => {
    let q: Parameters<typeof useReceiptOutcome>[0] = { isSuccess: false, isError: true, error: unread() };
    const { rerender } = renderHook(() => useReceiptOutcome(q, { hash, chainId: 1, repeatCost: REPEAT }));
    return (next: typeof q) => { q = next; rerender(); };
  };

  it('a later read of the same transaction takes its warning down', () => {
    const hash = sent(1);
    const then = follow(hash);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).not.toHaveBeenCalled();
    then({ isSuccess: false, isError: false }); // asked for again, on a return to the tab
    expect(toast.dismiss).not.toHaveBeenCalled();
    then({ isSuccess: true, isError: false, data: { status: 'success', transactionHash: hash } });
    expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${hash}`);
  });

  it('and so does a later revert', () => {
    const hash = sent(2);
    const then = follow(hash);
    then({ isSuccess: false, isError: true, error: revert() });
    expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${hash}`);
  });

  it("and so does a receipt that turns out to be another transaction's: the replaced warning says what happened", () => {
    const hash = sent(4);
    const other = `0x${'0dd0'.repeat(16)}` as const;
    noteReplacement({ reason: 'cancelled', replacedTransaction: { hash } });
    const then = follow(hash);
    then({ isSuccess: true, isError: false, data: { status: 'success', transactionHash: other } });
    expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${hash}`);
    expect(vi.mocked(toast.warning).mock.lastCall?.[1]).toMatchObject({ id: `replaced-${hash}` });
  });

  it('a confirmation with no warning before it withdraws nothing', () => {
    const hash = sent(3);
    renderHook(() =>
      useReceiptOutcome({ isSuccess: true, isError: false, data: { status: 'success', transactionHash: hash } }, { hash, chainId: 1, repeatCost: REPEAT }),
    );
    expect(toast.dismiss).not.toHaveBeenCalled();
  });
});

// A surface that can check the step on the chain itself (the WETH it wrapped, the allowance it
// set) passes `reread` and `landed`. The warning waits for that read, and a step the read shows
// done draws none: "we can't tell" beside the next step's button is false.
describe('useReceiptOutcome: a step the surface can check on the chain', () => {
  const sent = (n: number) => `0x${n.toString(16).padStart(64, 'c')}` as `0x${string}`;
  const unreadQuery = { isSuccess: false, isError: true, error: unread() };

  function check(hash: `0x${string}`, start: { landed: boolean }) {
    const state = { ...start, settle: () => {}, fail: (_: Error) => {} };
    const reread = vi.fn(() => new Promise<void>((resolve, reject) => { state.settle = resolve; state.fail = reject; }));
    const hook = renderHook(() => useReceiptOutcome(unreadQuery, { hash, chainId: 1, repeatCost: REPEAT, reread, landed: state.landed }));
    return { state, reread, ...hook };
  }

  it('waits for the read, and a step the read shows done draws no warning', async () => {
    const { state, reread, result } = check(sent(1), { landed: false });
    expect(reread).toHaveBeenCalledTimes(1);
    expect(result.current.isRereading).toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
    state.landed = true;
    await act(async () => { state.settle(); });
    expect(result.current.isRereading).toBe(false);
    expect(result.current.isReceiptUnreadable).toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('a step the read does not show done warns once the read is back', async () => {
    const hash = sent(2);
    const { state, result } = check(hash, { landed: false });
    expect(toast.warning).not.toHaveBeenCalled();
    await act(async () => { state.settle(); });
    expect(result.current.isRereading).toBe(false);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.warning).mock.calls[0]![1]).toMatchObject({ id: `unconfirmed-${hash}` });
  });

  it('a read that fails proves nothing: the warning is shown', async () => {
    const { state } = check(sent(3), { landed: false });
    await act(async () => { state.fail(new Error('limit exceeded')); });
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('a warning already up comes down when the chain later shows the step done', async () => {
    const hash = sent(4);
    const { state, rerender } = check(hash, { landed: false });
    await act(async () => { state.settle(); });
    expect(toast.warning).toHaveBeenCalledTimes(1);
    state.landed = true;
    rerender();
    expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${hash}`);
  });

  // An approval is asked for again once it is too small for what is owed: a new step, not the old one.
  it('a step seen done stays seen: asked for again later, it does not warn about the old one', async () => {
    const { state, rerender } = check(sent(5), { landed: true });
    await act(async () => { state.settle(); });
    state.landed = false;
    rerender();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('with no re-read to wait for, a step the surface already shows done draws no warning', () => {
    renderHook(() => useReceiptOutcome(unreadQuery, { hash: sent(6), chainId: 1, repeatCost: REPEAT, landed: true }));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  // A node that cannot read a receipt may not answer the read either. The warning is owed.
  it('waits 6 s for the read and no longer; a read back after that can still take the warning down', async () => {
    vi.useFakeTimers();
    try {
      const hash = sent(7);
      const { state, result, rerender } = check(hash, { landed: false });
      act(() => { vi.advanceTimersByTime(5_900); });
      expect(result.current.isRereading).toBe(true);
      expect(toast.warning).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(200); });
      expect(result.current.isRereading).toBe(false);
      expect(toast.warning).toHaveBeenCalledTimes(1);
      state.landed = true;
      await act(async () => { state.settle(); });
      rerender();
      expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${hash}`);
    } finally {
      vi.useRealTimers();
    }
  });

  // The first step's read can outlast its 6 s and the whole of the next step.
  it('a read of an earlier step that answers late does not put the next step back into waiting', async () => {
    vi.useFakeTimers();
    try {
      const reads: (() => void)[] = [];
      const reread = vi.fn(() => new Promise<void>((resolve) => { reads.push(resolve); }));
      const now: { hash: `0x${string}`; query: Parameters<typeof useReceiptOutcome>[0] } = { hash: sent(9), query: unreadQuery };
      const { result, rerender } = renderHook(() =>
        useReceiptOutcome(now.query, { hash: now.hash, chainId: 1, repeatCost: REPEAT, reread, landed: false }),
      );
      act(() => { vi.advanceTimersByTime(6_100); });
      expect(result.current.isRereading).toBe(false);
      // The next step is sent, its wait ends unread too, and its own read answers at once.
      now.hash = sent(10);
      now.query = { isSuccess: false, isError: false };
      rerender();
      now.query = unreadQuery;
      rerender();
      expect(reread).toHaveBeenCalledTimes(2);
      await act(async () => { reads[1]!(); });
      expect(result.current.isRereading).toBe(false);
      // Only now is the first step's read back.
      await act(async () => { reads[0]!(); });
      expect(result.current.isRereading).toBe(false);
      expect(vi.mocked(toast.warning).mock.calls.at(-1)![1]).toMatchObject({ id: `unconfirmed-${sent(10)}` });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a surface that goes away before its read is back leaves no timer running', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = check(sent(8), { landed: false });
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
