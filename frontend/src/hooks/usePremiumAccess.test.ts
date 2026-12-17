import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { parseEther, TransactionReceiptNotFoundError } from 'viem';
import { toast } from 'sonner';
import { wagmiMock } from '../test-utils/wagmi-mocks';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../lib/explorer', () => ({ getTxUrl: () => 'https://example.test/tx' }));

import { usePremiumAccess, refundEstimate, cancelErrorMessage } from './usePremiumAccess';
import { PREMIUM_ACCESS_ADDRESS, CHAIN_ID } from '../lib/constants';

const USER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as `0x${string}`;
const NOW = BigInt(Math.floor(Date.now() / 1000));
const DAY = 86_400n;

/** A paid term that started 38 days ago and runs 180 days, 60,000 TOWELI in escrow (the live shape). */
function stubPaidTerm({ lifetime = false, startedDaysAgo = 38n } = {}) {
  const started = NOW - startedDaysAgo * DAY;
  const expires = started + 180n * DAY;
  wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'hasPremium', result: true });
  wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'getSubscription', result: [expires, lifetime, true] });
  wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'subscriptions', result: [expires, false, started] });
  wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'userEscrow', result: parseEther('60000') });
}

describe('refundEstimate: what cancelSubscription() pays back', () => {
  it('is the escrow in proportion to the time left (PremiumAccess.sol)', () => {
    // The live term, read 2026-11-28: started 1792652927, ends 1808204927, 60,000 TOWELI held.
    const r = refundEstimate(parseEther('60000'), 1792652927n, 1808204927n, 1792652927n + 38n * DAY);
    expect(r).toBe((parseEther('60000') * 142n) / 180n);
  });
  it('is nothing after the term, the whole escrow for a zero-length term, never more than the escrow', () => {
    expect(refundEstimate(100n, 0n, 10n, 10n)).toBe(0n);
    expect(refundEstimate(100n, 10n, 10n, 5n)).toBe(100n);
    expect(refundEstimate(100n, 0n, 10n, 0n)).toBe(100n);
  });
});

describe('usePremiumAccess: the retired Gold Card', () => {
  beforeEach(() => {
    wagmiMock.reset();
    wagmiMock.setChainId(CHAIN_ID);
    wagmiMock.setAccount({ address: USER, isConnected: true });
  });

  it('a paid term can be ended, for about the escrow its time left is worth', () => {
    stubPaidTerm();
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.paidTermActive).toBe(true);
    expect(result.current.canEndYet).toBe(true);
    expect(result.current.paidDaysRemaining).toBe(142);
    expect(result.current.refundFormatted).toBeGreaterThan(47_000);
    expect(result.current.refundFormatted).toBeLessThan(47_700);
  });

  // Fable read of #1393, 2026-12-03: the clock was read once at mount, so a tab left open a day
  // showed about 333 TOWELI more than the contract would send.
  it('a tab left open: the refund falls with the clock and is never more than a cancel now gets', () => {
    vi.useFakeTimers();
    try {
      stubPaidTerm();
      const started = NOW - 38n * DAY;
      const expires = started + 180n * DAY;
      const { result } = renderHook(() => usePremiumAccess());
      const before = result.current.refund!;
      act(() => { vi.advanceTimersByTime(86_400_000); });
      const after = result.current.refund!;
      const paysNow = refundEstimate(parseEther('60000'), started, expires, BigInt(Math.floor(Date.now() / 1000)));
      expect(after).toBeLessThanOrEqual(paysNow);
      expect(before - after).toBeGreaterThan(parseEther('330'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a JBAC lifetime holder who also paid still has the paid term to end', () => {
    stubPaidTerm({ lifetime: true });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.isLifetime).toBe(true);
    expect(result.current.paidTermActive).toBe(true);
  });

  it('a lifetime holder with no paid term has nothing to end', () => {
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'hasPremium', result: true });
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'getSubscription', result: [0n, true, true] });
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'subscriptions', result: [0n, false, 0n] });
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'userEscrow', result: 0n });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.paidTermActive).toBe(false);
    expect(result.current.refund).toBeNull();
  });

  it('a term younger than 24 hours cannot be ended yet', () => {
    stubPaidTerm({ startedDaysAgo: 0n });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.paidTermActive).toBe(true);
    expect(result.current.canEndYet).toBe(false);
  });

  it('an unread escrow is unread: no refund figure is stated', () => {
    stubPaidTerm();
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'userEscrow', result: null, status: 'failure' });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.termUnread).toBe(true);
    expect(result.current.refund).toBeNull();
  });

  it('an unread membership is not "no membership"', () => {
    stubPaidTerm();
    wagmiMock.setReadResult({ address: PREMIUM_ACCESS_ADDRESS, functionName: 'hasPremium', result: null, status: 'failure' });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.premiumUnread).toBe(true);
  });

  it('a disconnected visitor is not an outage', () => {
    wagmiMock.setAccount({ address: undefined, isConnected: false });
    const { result } = renderHook(() => usePremiumAccess());
    expect(result.current.premiumUnread).toBe(false);
    expect(result.current.termUnread).toBe(false);
    expect(result.current.paidTermActive).toBe(false);
  });

  it('cancelSubscription calls the contract with no arguments, on Ethereum', () => {
    stubPaidTerm();
    const { result } = renderHook(() => usePremiumAccess());
    result.current.cancelSubscription();
    expect(wagmiMock.writeContract()).toHaveBeenCalledWith(expect.objectContaining({
      chainId: CHAIN_ID,
      address: PREMIUM_ACCESS_ADDRESS,
      functionName: 'cancelSubscription',
    }));
    expect(wagmiMock.writeContract().mock.calls[0][0].args).toBeUndefined();
  });

  it('sends nothing off Ethereum', () => {
    stubPaidTerm();
    wagmiMock.setChainId(8453);
    const { result } = renderHook(() => usePremiumAccess());
    result.current.cancelSubscription();
    expect(wagmiMock.writeContract()).not.toHaveBeenCalled();
  });

  // surfaceUnconfirmedTx writes "if it landed, " before every repeat cost: said twice, it stutters.
  it('an unread cancel says "if it landed" once, then what a second one would do', () => {
    stubPaidTerm();
    const sent = `0x${'9'.repeat(64)}` as const;
    wagmiMock.setWriteStatus({ hash: sent, receiptError: new TransactionReceiptNotFoundError({ hash: sent }) });
    vi.mocked(toast.warning).mockClear();
    renderHook(() => usePremiumAccess());
    const [, shown] = vi.mocked(toast.warning).mock.lastCall as unknown as [string, { description: string }];
    expect(shown.description.match(/if it landed/g)).toHaveLength(1);
    expect(shown.description).toContain('if it landed, your paid term has ended and its TOWELI is in your wallet; a second one only fails.');
  });
});

describe('a refused cancel says why, in words', () => {
  it('names the two reasons the contract gives', () => {
    expect(cancelErrorMessage(new Error('reverted with the following signature: NoActiveSubscription()'))).toBe('This term has already ended.');
    expect(cancelErrorMessage(new Error('The contract function "cancelSubscription" reverted. Error: MinHoldingNotMet()'))).toBe('A term can be ended 24 hours after it starts.');
    expect(cancelErrorMessage(new Error('User rejected the request.'))).toBeNull();
  });
});
