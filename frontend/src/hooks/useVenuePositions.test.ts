// The wallet's share of each pool: a share that did not answer is counted as unread, never as
// "none" (a person whose money is in that pool would read that it is gone), and a pool the wallet
// holds nothing of is not listed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

type Row = { status: 'success'; result: bigint } | { status: 'failure' };
const ME = '0xdddddddddddddddddddddddddddddddddddddddd';
const w = vi.hoisted(() => ({
  address: undefined as string | undefined,
  pending: false,
  answers: {} as Record<string, unknown>,
  asked: [] as { address: string; functionName: string; args?: readonly unknown[]; chainId: number }[],
}));
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: w.address }),
  useReadContracts: ({ contracts, query }: { contracts: typeof w.asked; query: { enabled: boolean } }) => {
    const refetch = vi.fn();
    if (!query.enabled) return { data: undefined, isPending: true, refetch };
    w.asked = contracts;
    if (w.pending) return { data: undefined, isPending: true, refetch };
    return { data: contracts.map((c): Row => (w.answers[`${c.address}:${c.functionName}`] as Row) ?? { status: 'failure' }), isPending: false, refetch };
  },
}));

import { useVenuePositions } from './useVenuePositions';

const A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const;
const B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const;
const C = '0xcccccccccccccccccccccccccccccccccccccccc' as const;
const PAIRS = [A, B, C] as const;
const ok = (result: bigint): Row => ({ status: 'success', result });
const share = (pair: string, lp: Row, supply: Row = ok(1_000n)) => {
  w.answers[`${pair}:balanceOf`] = lp;
  w.answers[`${pair}:totalSupply`] = supply;
};
const read = (pairs: readonly `0x${string}`[] = PAIRS) => renderHook(() => useVenuePositions(8453, pairs)).result.current;

beforeEach(() => {
  w.address = ME;
  w.pending = false;
  w.answers = {};
  w.asked = [];
});

describe('useVenuePositions', () => {
  it('lists the pools held, with the share and the supply of that pool, and not one held at 0', () => {
    share(A, ok(0n));
    share(B, ok(25n), ok(200n));
    share(C, ok(7n));
    const got = read();
    expect(got.status).toBe('read');
    expect(got.held).toEqual([{ pair: B, lp: 25n, supply: 200n }, { pair: C, lp: 7n, supply: 1_000n }]);
    expect(got.unread).toBe(0);
  });

  it('a share, or the supply it is a share of, that did not answer is unread, never none', () => {
    share(A, { status: 'failure' });
    share(B, ok(25n), { status: 'failure' });
    share(C, ok(0n));
    const got = read();
    expect(got.held).toEqual([]);
    expect(got.unread).toBe(2);
  });

  it("asks about this wallet, on the pools' own chain", () => {
    read();
    expect(w.asked.every((c) => c.chainId === 8453)).toBe(true);
    expect(w.asked.filter((c) => c.functionName === 'balanceOf').map((c) => [c.address, c.args])).toEqual(PAIRS.map((p) => [p, [ME]]));
  });

  it('is loading until the read lands, and off with no wallet or no pool', () => {
    w.pending = true;
    expect(read().status).toBe('loading');
    expect(read([]).status).toBe('off');
    w.address = undefined;
    expect(read().status).toBe('off');
  });
});
