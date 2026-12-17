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
import { askingKey, markAsking, readAsks } from '../lib/evm/walletAsking';

let n = 0;
let wallet: `0x${string}`;
/** The sent swap's note each test starts with, under the key the app writes it to. */
const SEEDED = `0x${'c'.repeat(64)}`;
const seededKey = () => `tegridy:swap-pending:v1:1:${wallet}:${SEEDED}`;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  n += 1;
  wallet = `0x${n.toString(16).padStart(40, 'd')}`;
  w.chain = 'pending';
  localStorage.setItem(seededKey(), JSON.stringify({ hash: SEEDED, nonce: 5, what: '1000 TOWELI for ETH', sentAt: Date.now() }));
});
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function dropSeeded() {
  expect(localStorage.getItem(seededKey()), 'control: no note was seeded').not.toBeNull();
  localStorage.removeItem(seededKey());
}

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

describe('a wallet asked and not heard from', () => {
  beforeEach(dropSeeded);
  const HASH = `0x${'a'.repeat(64)}` as const;

  it('the surface that asked holds, and draws nothing about its own prompt', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('1 ETH for TOWELI');
    act(() => send.asking());
    expect(asker.result.current.held).toBe(true);
    expect(asker.result.current.holdsNow()).toBe(true);
    expect(asker.result.current.asked).toHaveLength(0);
    expect(asker.result.current.waiting).toBe(false);
    // Another surface on the same page, or a page opened after a reload, has not asked: it shows it.
    const other = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    expect(other.result.current.held).toBe(true);
    expect(other.result.current.asked.map((a) => a.what)).toEqual(['1 ETH for TOWELI']);
    expect(other.result.current.waiting).toBe(true);
  });

  it('the hash turns the mark into the swap\'s note, in the same tick, with no gap where nothing holds', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const other = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('1 ETH for TOWELI');
    act(() => send.asking());
    const seen: boolean[] = [];
    const stop = renderHook(() => { const h = useSwapHold({ chainId: 1, wallet }); seen.push(h.held); return h; });
    act(() => send(HASH));
    stop.unmount();
    expect(seen.every(Boolean), 'a render saw nothing holding Swap between the mark and the note').toBe(true);
    expect(readAsks(askingKey(1, wallet))).toHaveLength(0);
    expect(other.result.current.asked).toHaveLength(0);
    expect(other.result.current.shown.map((x) => x.hash)).toEqual([HASH]);
  });

  it('a refusal clears the mark everywhere', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const other = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('x');
    act(() => send.asking());
    expect(other.result.current.held).toBe(true);
    act(() => send.refused());
    expect(asker.result.current.held).toBe(false);
    expect(other.result.current.held).toBe(false);
  });

  it('asks once per press: a second call while one is open writes nothing more', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('x');
    act(() => { send.asking(); send.asking(); });
    expect(readAsks(askingKey(1, wallet))).toHaveLength(1);
    act(() => send.refused());
    act(() => send.refused());
    expect(readAsks(askingKey(1, wallet))).toHaveLength(0);
  });

  it('a surface that is gone leaves its mark standing for the ones that are not', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('x');
    act(() => send.asking());
    asker.unmount();
    const next = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    expect(next.result.current.asked).toHaveLength(1);
    // The old surface's wallet answers after all: the mark becomes the swap's note.
    act(() => send(HASH));
    expect(next.result.current.asked).toHaveLength(0);
    expect(next.result.current.shown).toHaveLength(1);
  });

  it('"I checked my wallet" clears the marks shown, and not the one this surface is itself asking about', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('mine');
    act(() => send.asking());
    markAsking(askingKey(1, wallet), 'othertab1', 'theirs');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: askingKey(1, wallet) })); });
    expect(asker.result.current.asked.map((a) => a.what)).toEqual(['theirs']);
    act(() => asker.result.current.release());
    expect(readAsks(askingKey(1, wallet)).map((a) => a.what)).toEqual(['mine']);
  });

  // A spent approval still reads as Swap until the form reads again (the allowance has no timer),
  // so a mark let go must tell the form as a sent swap's note does.
  it('"I checked my wallet" on a mark tells the form to read its allowance and balances again', async () => {
    markAsking(askingKey(1, wallet), 'ask0001', '1000 TOWELI for ETH');
    const told = vi.fn();
    const form = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: told }));
    await settle();
    expect(form.result.current.asked).toHaveLength(1);
    act(() => form.result.current.release());
    await settle();
    expect(form.result.current.held).toBe(false);
    expect(told, 'the mark is gone and Swap is live, but the form was not told to read again').toHaveBeenCalled();
  });

  it('a mark let go on another surface of the same page tells this one too', async () => {
    markAsking(askingKey(1, wallet), 'ask0002', '1000 TOWELI for ETH');
    const told = vi.fn();
    const form = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: told }));
    const dialog = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    await settle();
    expect(form.result.current.asked).toHaveLength(1);
    act(() => dialog.result.current.release());
    await settle();
    expect(form.result.current.held).toBe(false);
    expect(told, 'this surface was showing the mark and was not told it is gone').toHaveBeenCalled();
  });

  it('the prompt this surface is itself asking about ending is not a mark it was showing: no read', async () => {
    const told = vi.fn();
    const form = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: told }));
    const send = form.result.current.sender('mine');
    act(() => send.asking());
    await settle();
    act(() => send.refused());
    await settle();
    expect(form.result.current.held).toBe(false);
    expect(told).not.toHaveBeenCalled();
  });

  it('a wallet switch or a chain switch is another key: the mark does not follow', () => {
    const asker = renderHook(({ c }) => useSwapHold({ chainId: c, wallet }), { initialProps: { c: 1 } });
    act(() => asker.result.current.sender('x').asking());
    asker.rerender({ c: 8453 });
    expect(asker.result.current.held).toBe(false);
    asker.rerender({ c: 1 });
    expect(asker.result.current.held).toBe(true);
  });

  it('no wallet: nothing is marked, nothing thrown', () => {
    const none = renderHook(() => useSwapHold({ chainId: 1, wallet: undefined }));
    const send = none.result.current.sender('x');
    expect(() => act(() => { send.asking(); send.refused(); })).not.toThrow();
    expect(none.result.current.held).toBe(false);
  });
});

// The third answer a surface can give: the wallet errored, and may still send (F1 of the read of #1462).
describe('an error that does not say whether the swap was sent', () => {
  // No sent swap's note here: it would hold Swap by itself, and the mark would go unmeasured.
  beforeEach(dropSeeded);

  it('keeps the mark and shows it on the surface that asked, and on every other', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const other = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('1 ETH for TOWELI');
    act(() => send.asking());
    act(() => send.unclear());
    for (const surface of [asker, other]) {
      expect(surface.result.current.held).toBe(true);
      expect(surface.result.current.holdsNow()).toBe(true);
      expect(surface.result.current.asked.map((a) => [a.what, a.unclear])).toEqual([['1 ETH for TOWELI', true]]);
    }
    // The press is answered: a late "no" for it changes nothing.
    act(() => send.refused());
    expect(readAsks(askingKey(1, wallet))).toHaveLength(1);
  });

  it('marks it again when the mark was let go while the wallet was still asking', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const other = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('x');
    act(() => send.asking());
    act(() => other.result.current.release());
    expect(other.result.current.asked).toHaveLength(0);
    act(() => send.unclear());
    expect(other.result.current.asked).toHaveLength(1);
    expect(asker.result.current.held).toBe(true);
    expect(asker.result.current.holdsNow()).toBe(true);
  });

  it('with no question open it writes nothing', () => {
    const asker = renderHook(() => useSwapHold({ chainId: 1, wallet }));
    const send = asker.result.current.sender('x');
    act(() => send.unclear());
    expect(readAsks(askingKey(1, wallet))).toHaveLength(0);
  });

  it('"I checked my wallet" lets it go and tells the surface that asked to read again', async () => {
    const told = vi.fn();
    const form = renderHook(() => useSwapHold({ chainId: 1, wallet, onCleared: told }));
    const send = form.result.current.sender('mine');
    act(() => send.asking());
    act(() => send.unclear());
    await settle();
    expect(form.result.current.held).toBe(true);
    act(() => form.result.current.release());
    await settle();
    expect(form.result.current.held).toBe(false);
    expect(readAsks(askingKey(1, wallet))).toHaveLength(0);
    expect(told, 'Swap is live again and the allowance was not read').toHaveBeenCalled();
  });
});
