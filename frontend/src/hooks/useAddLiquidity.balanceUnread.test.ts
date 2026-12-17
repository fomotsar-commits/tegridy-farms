// OUTAGE-AS-EMPTY-WALLET — the hook half. LiquidityTab's tests drive the default
// ETH/TOWELI pair, where side A is native and never reaches batch index [5]. This
// pins both ERC20 legs against their OWN reads: the shared mock answers balanceOf
// by token address, so a desynced index shows up as the wrong side going unread.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { wagmiMock } from '../test-utils/wagmi-mocks';
import type { TokenInfo } from '../lib/tokenList';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { useAddLiquidity } from './useAddLiquidity';

const USER = '0xdddddddddddddddddddddddddddddddddddddddd' as `0x${string}`;
const A: TokenInfo = { address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', symbol: 'AAA', name: 'Token A', decimals: 18, logoURI: '' };
const B: TokenInfo = { address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', symbol: 'BBB', name: 'Token B', decimals: 6, logoURI: '' };

function balance(token: TokenInfo, result: bigint | 'failed') {
  wagmiMock.setReadResult(
    result === 'failed'
      ? { functionName: 'balanceOf', address: token.address, result: undefined, status: 'failure' }
      : { functionName: 'balanceOf', address: token.address, result },
  );
}

beforeEach(() => {
  wagmiMock.reset();
  wagmiMock.setChainId(1);
  wagmiMock.setAccount({ address: USER, isConnected: true });
});

describe('useAddLiquidity — wallet balances are read per side', () => {
  it('an unread token-A balance is unread; token B is judged on its own read', () => {
    balance(A, 'failed');
    balance(B, 0n);
    const { result } = renderHook(() => useAddLiquidity(A, B));

    expect(result.current.tokenABalanceReadOk).toBe(false);
    expect(result.current.tokenABalanceUnread).toBe(true);
    // The collapse stays, deliberately — that is why the flag has to exist.
    expect(result.current.tokenABalance).toBe(0n);
    // B's 0 was READ: a real empty wallet, not an outage.
    expect(result.current.tokenBBalanceReadOk).toBe(true);
    expect(result.current.tokenBBalanceUnread).toBe(false);
  });

  it('an unread token-B balance is unread; token A is judged on its own read', () => {
    balance(A, 0n);
    balance(B, 'failed');
    const { result } = renderHook(() => useAddLiquidity(A, B));

    expect(result.current.tokenABalanceReadOk).toBe(true);
    expect(result.current.tokenABalanceUnread).toBe(false);
    expect(result.current.tokenBBalanceReadOk).toBe(false);
    expect(result.current.tokenBBalanceUnread).toBe(true);
  });

  // The least a take-out may pay is worked out from the pool's amounts and its share count. Unread, both floors would
  // be 0, and the pool could be pushed to any price on the way: nothing may reach the wallet.
  it.each(['getReserves', 'totalSupply', null])('a take-out with %s unread is not sent', (missing) => {
    const PAIR = '0xcccccccccccccccccccccccccccccccccccccccc' as `0x${string}`;
    const write = wagmiMock.writeContract();
    wagmiMock.setReadResult({ functionName: 'getPair', result: PAIR });
    const reads = { getReserves: [1_000n, 2_000n, 0], token0: A.address, totalSupply: 100n, kLast: 0n, balanceOf: 50n } as const;
    for (const [functionName, result] of Object.entries(reads)) {
      wagmiMock.setReadResult(functionName === missing
        ? { functionName, address: PAIR, result: undefined, status: 'failure' }
        : { functionName, address: PAIR, result });
    }
    const { result } = renderHook(() => useAddLiquidity(A, B));
    result.current.removeLiquidity('0.00000000000000005', 100);
    if (missing === null) {
      // Half the pool, less 1%: the same press does send once everything was read.
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0]![0].args.slice(2, 5)).toEqual([50n, 495n, 990n]);
    } else {
      expect(write).not.toHaveBeenCalled();
    }
  });

  // The pool is read with no wallet too since 2026-12-15, so an amount has a price before anyone
  // connects. The wallet's own reads then go to a placeholder address, and whatever that address
  // holds is nobody's: not a balance, not a share, and not "could not be read" either.
  it('with no wallet the pool is read and no figure is claimed for one', () => {
    const PAIR = '0xcccccccccccccccccccccccccccccccccccccccc' as `0x${string}`;
    wagmiMock.setAccount({ address: undefined, isConnected: false });
    wagmiMock.setReadResult({ functionName: 'getPair', result: PAIR });
    wagmiMock.setReadResult({ functionName: 'getReserves', address: PAIR, result: [7n, 9n, 0] });
    wagmiMock.setReadResult({ functionName: 'token0', address: PAIR, result: A.address });
    wagmiMock.setReadResult({ functionName: 'totalSupply', address: PAIR, result: 100n });
    wagmiMock.setReadResult({ functionName: 'kLast', address: PAIR, result: 0n });
    wagmiMock.setReadResult({ functionName: 'balanceOf', address: PAIR, result: 5n });
    wagmiMock.setReadResult({ functionName: 'allowance', result: 11n });
    balance(A, 123n);
    balance(B, 'failed');
    const { result } = renderHook(() => useAddLiquidity(A, B));
    const r = result.current;

    expect([r.pairAddress, r.reserveA, r.reserveB, r.lpTotalSupply, r.venueCut]).toEqual([PAIR, 7n, 9n, 100n, 'off']);
    expect([r.lpBalance, r.lpAllowance, r.tokenABalance, r.tokenAAllowance, r.tokenBAllowance]).toEqual([0n, 0n, 0n, 0n, 0n]);
    expect([r.tokenABalanceReadOk, r.tokenBBalanceReadOk]).toEqual([false, false]);
    expect([r.tokenABalanceUnread, r.tokenBBalanceUnread, r.lpUnread]).toEqual([false, false, false]);
  });
});
