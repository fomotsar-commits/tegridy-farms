// A zap is the largest thing one press can send, so it holds like Swap: every trade leg is noted
// (a batch under the wallet's own id), the hold is asked again before each leg, a second press in
// the same tab starts nothing, and a leg another surface sent holds this one. An approval is not a trade.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../lib/stakingBetaOver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/stakingBetaOver')>()),
  STAKING_V1_TAKES_NEW_STAKES: true,
}));
import { CHAIN_ID, TOWELI_ADDRESS } from '../lib/constants';
import { planZap, type ZapDescriptor, type ZapPlan } from '../lib/zap/planner';

const WALLET = '0x1111111111111111111111111111111111111111' as const;
const H1 = `0x${'a1'.repeat(32)}`;
const H2 = `0x${'a2'.repeat(32)}`;
const OTHER = `0x${'ee'.repeat(32)}`;
const NOTES = `tegridy:swap-pending:v1:1:${WALLET}`;
const earlier = () => JSON.stringify([{ hash: OTHER, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]);
const notes = () => JSON.parse(localStorage.getItem(NOTES) ?? '[]') as { hash: string; what: string; other?: boolean; batch?: boolean }[];

const state = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  chainId: 1,
  request: null as null | ((args: { method: string; params?: unknown[] }) => Promise<unknown>),
  receipts: {} as Record<string, { status: string } | Error>,
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({
    address: state.address,
    isConnected: !!state.address,
    connector: state.request ? { getProvider: () => Promise.resolve({ request: state.request! }) } : undefined,
  }),
  useChainId: () => state.chainId,
  usePublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) => (functionName === 'allowance' ? 0n : 0n),
    waitForTransactionReceipt: async ({ hash }: { hash: string }) => {
      const r = state.receipts[hash];
      if (r instanceof Error) throw r;
      return r ?? { status: 'success' };
    },
    getTransactionReceipt: async ({ hash }: { hash: string }) => {
      const r = state.receipts[hash];
      if (r instanceof Error) throw r;
      return r ?? null;
    },
    getTransaction: async ({ hash }: { hash: string }) => ({ hash, nonce: 4, blockNumber: null }),
    getTransactionCount: async () => 4,
  }),
}));

import { useZapRun } from './useZapRun';

function toweliLockPlan(): ZapPlan {
  const d: ZapDescriptor = {
    venueId: 'staking-lock', account: WALLET, chainId: 1, inputToken: TOWELI_ADDRESS, inputSymbol: 'TOWELI', inputIsNative: false,
    amountIn: (100n * 10n ** 18n).toString(), slippageBps: 50, lockDurationSeconds: '7776000',
  };
  const r = planZap(d, { toTowelie: null }, 1);
  if (!r.ok) throw new Error(r.detail);
  return r.plan;
}

function stubWallet(options: { capabilities?: unknown; hashes?: string[]; callsStatus?: unknown; onSend?: (args: { method: string }) => void }) {
  const sent: { method: string }[] = [];
  let i = 0;
  state.request = async (args) => {
    if (args.method === 'wallet_getCapabilities') {
      if (options.capabilities === undefined) throw new Error('Method not found');
      return options.capabilities;
    }
    if (args.method === 'wallet_getCallsStatus') return options.callsStatus;
    sent.push(args);
    options.onSend?.(args);
    if (args.method === 'wallet_sendCalls') return { id: '0xbatch' };
    return options.hashes?.[i++] ?? `0xhash${i}`;
  };
  return sent;
}
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

beforeEach(() => {
  localStorage.clear();
  state.address = WALLET;
  state.chainId = CHAIN_ID;
  state.receipts = {};
});

describe('useZapRun — the hold, one leg at a time', () => {
  it('notes a trade leg by its hash, as a transaction that is not a swap, and not the approval before it', async () => {
    state.receipts = { [H2]: new Error('timed out') }; // the stake leg is not read
    stubWallet({ hashes: [H1, H2] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(notes().map((n) => n.hash)).toEqual([H2]);
    expect(notes()[0]).toMatchObject({ other: true });
    expect(notes()[0]!.what).toMatch(/^Zap: /);
  });

  it('is answered by its own receipt: a confirmed zap leaves no note behind', async () => {
    stubWallet({ hashes: [H1, H2] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(result.current.readout?.isComplete).toBe(true);
    expect(notes()).toEqual([]);
  });

  it('is told, not started, while a trade this wallet sent is unanswered', async () => {
    localStorage.setItem(NOTES, earlier());
    const sent = stubWallet({ hashes: [H1, H2] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(sent).toEqual([]);
    expect(result.current.blockedReason).toBe('Your earlier swap is not confirmed yet, so this one was not sent.');
    expect(result.current.run, 'a run record was written for a zap that was never sent').toBeNull();
  });

  it('asks again before each leg: a trade another tab sent during the approval stops the stake', async () => {
    const sent = stubWallet({ hashes: [H1, H2], onSend: () => localStorage.setItem(NOTES, earlier()) });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(sent).toHaveLength(1);
    expect(result.current.blockedReason).toBe('Your earlier swap is not confirmed yet, so this one was not sent.');
    expect(result.current.readout?.isComplete).toBe(false);
  });

  it('starts once however many times it is pressed before the first press has gone anywhere', async () => {
    const sent = stubWallet({ hashes: [H1, H2, `0x${'a3'.repeat(32)}`, `0x${'a4'.repeat(32)}`] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await Promise.all([result.current.start(), result.current.start()]); });
    expect(sent.map((s) => s.method)).toEqual(['eth_sendTransaction', 'eth_sendTransaction']);
  });

  it('puts the hold back when the receipt is read later, not before: an unread leg keeps its note', async () => {
    state.receipts = { [H2]: new Error('timed out') };
    stubWallet({ hashes: [H1, H2] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(notes()).toHaveLength(1);
    expect(result.current.hold.shown.map((n) => n.hash), 'its own wait gave up: the way out is shown').toEqual([H2]);
    state.receipts = { [H2]: { status: 'success' } };
    await act(async () => { await result.current.verifyStep(1); });
    expect(notes(), 'the leg was read, and its note held on').toEqual([]);
  });
});

describe('useZapRun — the hold, a batch', () => {
  const atomic = { '0x1': { atomic: { status: 'supported' } } };

  it('notes the batch under the wallet\'s own id, and keeps it while the batch cannot be read', async () => {
    stubWallet({ capabilities: atomic, callsStatus: { status: 'WHO KNOWS' } });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: '0xbatch', batch: true, other: true });
    expect(result.current.hold.shown.map((n) => n.hash)).toEqual(['0xbatch']);
  });

  it('is answered by the wallet saying how it ended: a confirmed batch leaves no note', async () => {
    stubWallet({ capabilities: atomic, callsStatus: { status: 200, receipts: [{ status: '0x1', transactionHash: '0xbatchtx' }] } });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(result.current.readout?.isComplete).toBe(true);
    expect(notes()).toEqual([]);
  });

  it('is not sent while a trade this wallet sent is unanswered', async () => {
    localStorage.setItem(NOTES, earlier());
    const sent = stubWallet({ capabilities: atomic, callsStatus: { status: 200, receipts: [{ status: '0x1' }] } });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    await act(async () => { await result.current.start(); });
    expect(sent).toEqual([]);
  });
});

// The read of #1466 (2026-12-10).
describe('useZapRun — its own leg', () => {
  it('is not shown as an earlier trade while this page is still waiting for it', async () => {
    state.receipts = { [H2]: new Promise(() => {}) as unknown as { status: string } };
    stubWallet({ hashes: [H1, H2] });
    const { result } = renderHook(() => useZapRun(toweliLockPlan()));
    await settle();
    vi.useFakeTimers();
    try {
      await act(async () => { void result.current.start(); await vi.advanceTimersByTimeAsync(4_000); });
      expect(result.current.hold.held).toBe(true);
      expect(result.current.hold.shown).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
