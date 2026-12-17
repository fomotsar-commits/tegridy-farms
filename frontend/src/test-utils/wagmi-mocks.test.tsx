import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
// The double first: importing it is what puts it in wagmi's place.
import { wagmiMock } from './wagmi-mocks';
import { useWaitForTransactionReceipt } from 'wagmi';

const H1 = `0x${'a1'.repeat(32)}` as const;
const H2 = `0x${'b2'.repeat(32)}` as const;

beforeEach(() => wagmiMock.reset());

// The double stands in for wagmi in every wallet test: a test that passes on the wrong receipt
// proves nothing about the code it covers.
describe('the wagmi double, one write hook at a time', () => {
  it("never hands one transaction's receipt to a wait for another", () => {
    wagmiMock.pendingPerHook();
    wagmiMock.setWriteStatus({ hash: H2, isSuccess: true });
    const { result } = renderHook(() => useWaitForTransactionReceipt({ hash: H1 }));
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.isLoading).toBe(true);
  });

  it("hands the write's receipt to a wait for the write's own hash", () => {
    wagmiMock.pendingPerHook();
    wagmiMock.setWriteStatus({ hash: H2, isSuccess: true });
    const { result } = renderHook(() => useWaitForTransactionReceipt({ hash: H2 }));
    expect(result.current.isSuccess).toBe(true);
  });
});
