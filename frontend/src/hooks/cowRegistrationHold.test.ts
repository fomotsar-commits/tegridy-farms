// A TWAP or a stop-loss registration the wallet sent and the chain has not answered holds the next
// trade, and a trade this wallet sent holds the registration. From a Safe the hash it hands back
// may be a queue hash the chain never mines, so only the person's "I checked my wallet" ends that.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { WaitForTransactionReceiptTimeoutError } from 'viem';

const { toast, writeContractAsync, client } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writeContractAsync: vi.fn(),
  client: {
    getCode: vi.fn(),
    readContract: vi.fn(),
    waitForTransactionReceipt: vi.fn(),
    getTransactionReceipt: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionCount: vi.fn(),
  },
}));

const SAFE = '0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe' as const;
const HASH = `0x${'77'.repeat(32)}` as const;
const OTHER = `0x${'ee'.repeat(32)}`;
const SELL = `0x${'3'.repeat(40)}` as const;
const BUY = `0x${'4'.repeat(40)}` as const;
const NOTES = `tegridy:swap-pending:v1:1:${SAFE}`;
const earlier = () => JSON.stringify([{ hash: OTHER, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]);
const notes = () => JSON.parse(localStorage.getItem(NOTES) ?? '[]') as { hash: string; what: string; other?: boolean }[];

vi.mock('sonner', () => ({ toast }));
vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: SAFE }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync }),
}));
vi.mock('../lib/triggers/armState', () => ({
  triggerArmState: () => ({
    armed: true,
    path: 'safe-composable-cow',
    blockers: [],
    handler: `0x${'5'.repeat(40)}`,
    sellFeed: { token: SELL, feed: `0x${'6'.repeat(40)}` },
    buyFeed: { token: BUY, feed: `0x${'7'.repeat(40)}` },
  }),
}));
vi.mock('../lib/triggers/triggerPlan', () => ({ stopLossDataFromLeg: () => ({ sellAmount: 1n }) }));
vi.mock('../lib/triggers/stopLossHandler', () => ({
  buildCreateStopLossCalldata: () => '0x',
  encodeStopLossStaticInput: () => '0x',
}));

import { useCowTwap } from './useCowTwap';
import { useTriggerOrders } from './useTriggerOrders';
import type { TriggerPlan } from '../lib/triggers/triggerPlan';

const twapData = {
  sellToken: SELL, buyToken: BUY, receiver: SAFE,
  partSellAmount: 10n ** 18n, minPartLimit: 1n, t0: 0n, n: 4n, t: 3600n, span: 0n,
  appData: `0x${'0'.repeat(64)}` as const,
};
const plan = { valid: true, error: null, kind: 'stop-loss', legs: [{}] } as unknown as TriggerPlan;
const ctx = { sellToken: SELL, buyToken: BUY, receiver: SAFE };

beforeEach(() => {
  localStorage.clear();
  Object.values(toast).forEach((fn) => fn.mockReset());
  writeContractAsync.mockReset().mockResolvedValue(HASH);
  client.getCode.mockReset().mockResolvedValue('0x6080');
  client.readContract.mockReset().mockResolvedValue(2n ** 255n); // allowance already set
  client.waitForTransactionReceipt.mockReset().mockRejectedValue(new WaitForTransactionReceiptTimeoutError({ hash: HASH }));
  client.getTransactionReceipt.mockReset().mockRejectedValue(new Error('not found'));
  client.getTransaction.mockReset().mockResolvedValue({ nonce: 4, blockNumber: null });
  client.getTransactionCount.mockReset().mockResolvedValue(4);
});

const twap = async () => {
  const hook = renderHook(() => useCowTwap());
  await waitFor(() => expect(hook.result.current.walletKind).toBe('contract'));
  return { ...hook, submit: () => act(async () => hook.result.current.submitTwap(twapData)) };
};
const trigger = async () => {
  const hook = renderHook(() => useTriggerOrders({ kind: 'stop-loss', sellToken: SELL, buyToken: BUY }));
  await waitFor(() => expect(client.getCode).toHaveBeenCalled());
  return { ...hook, submit: () => act(async () => hook.result.current.submit(plan, ctx)) };
};

describe.each([
  ['TWAP', twap, 'TWAP registration, 4 parts'],
  ['stop-loss', trigger, 'Stop-loss registration'],
] as const)('a %s registration', (_name, make, what) => {
  it('is noted when the wallet hands back its hash, as a transaction that is not a swap', async () => {
    const { submit } = await make();
    await submit();
    expect(writeContractAsync).toHaveBeenCalledTimes(1);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: HASH, other: true, queue: true, what });
  });

  it('is not sent again while the first is unanswered: the second press sends nothing', async () => {
    const { submit } = await make();
    await submit(); // its receipt is unreadable, so the form is armed again
    await submit();
    expect(writeContractAsync).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Your earlier transaction is not confirmed yet, so this one was not sent.');
  });

  it('is not sent beside a trade this wallet sent and has not heard back', async () => {
    localStorage.setItem(NOTES, earlier());
    const { submit } = await make();
    await submit();
    expect(writeContractAsync).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Your earlier swap is not confirmed yet, so this one was not sent.');
  });

  it('asks again right before the wallet: a trade another tab sent during the approval stops it', async () => {
    client.readContract.mockResolvedValue(0n); // the approval is needed first
    client.waitForTransactionReceipt.mockImplementation(async () => {
      localStorage.setItem(NOTES, earlier());
      return { status: 'success' };
    });
    const { submit } = await make();
    await submit();
    expect(writeContractAsync).toHaveBeenCalledTimes(1); // the approval only
    expect(writeContractAsync.mock.calls[0]![0].functionName).toBe('approve');
  });

  it('is answered by its own receipt: a confirmed one leaves no note, and neither does a reverted one', async () => {
    client.waitForTransactionReceipt.mockResolvedValue({ status: 'success' });
    const first = await make();
    await first.submit();
    expect(notes()).toEqual([]);
    first.unmount();

    client.waitForTransactionReceipt.mockResolvedValue({ status: 'reverted' });
    const second = await make();
    await second.submit();
    expect(notes()).toEqual([]);
  });

  it('does not show its own registration as an earlier one while it is still waiting for it', async () => {
    client.waitForTransactionReceipt.mockReturnValue(new Promise(() => {}));
    const hook = await make();
    vi.useFakeTimers();
    try {
      await act(async () => {
        const r = hook.result.current as { submitTwap?: (d: unknown) => unknown; submit?: (p: unknown, c: unknown) => unknown };
        void (r.submitTwap ? r.submitTwap(twapData) : r.submit!(plan, ctx));
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(hook.result.current.hold.held).toBe(true);
      expect(hook.result.current.hold.shown).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is kept by an unreadable receipt, for the hold to go on looking at', async () => {
    const { submit } = await make();
    await submit();
    expect(notes().map((n) => n.hash)).toEqual([HASH]);
  });

  it('shows it, with the way out, once its own wait has given up', async () => {
    const hook = await make();
    await hook.submit();
    await waitFor(() => expect(hook.result.current.hold.shown.map((n) => n.hash)).toEqual([HASH]));
  });
});
