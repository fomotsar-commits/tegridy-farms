import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useClosedLoans, useLoansOut, type LoanOut } from './leftLoans';

const H1 = `0x${'e'.repeat(64)}` as const;
const LOAN = '0x5555555555555555555555555555555555555555';
const offer = { lender: '0x4444444444444444444444444444444444444444', offerId: '5', nftCollateralAddress: '0xd774557b647330C91Bf44cfEAB205095f7E6c367' } as LoanOut['offer'];
const pressed = { by: '0x1111111111111111111111111111111111111111', tokenId: 77n, offer } as const;
const within = (client: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };

// The section renders one watcher per sent loan here, and each offer card reads its hold here:
// a loan held twice is said and saved twice, and one left on after its answer holds its offer.
describe('the loans pressed on offer cards', () => {
  it('holds a loan from the press, with no hash until its wallet sends it', () => {
    const { result } = renderHook(() => useLoansOut(), { wrapper: within(new QueryClient()) });
    let key = 0;
    act(() => {
      key = result.current.press(pressed);
    });
    expect(result.current.loans.map((l) => [l.key, l.hash])).toEqual([[key, null]]);
    act(() => result.current.sent(key, H1));
    expect(result.current.loans.map((l) => [l.key, l.hash])).toEqual([[key, H1]]);
  });

  it('marks one press ended, opened or let go, and only that one', () => {
    const { result } = renderHook(() => useLoansOut(), { wrapper: within(new QueryClient()) });
    const keys: number[] = [];
    act(() => {
      keys.push(result.current.press(pressed), result.current.press(pressed), result.current.press(pressed));
    });
    act(() => {
      result.current.end(keys[0]!);
      result.current.open(keys[1]!);
    });
    expect(result.current.loans.map((l) => [l.ended, l.opened])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
    // A wait ends on any answer: one that opened holds its offer again.
    act(() => {
      result.current.end(keys[1]!);
      result.current.open(keys[1]!);
    });
    expect(result.current.loans[1]).toMatchObject({ ended: false, opened: true });
    act(() => result.current.forget(keys[1]!));
    expect(result.current.loans.map((l) => l.key)).toEqual([keys[0], keys[2]]);
  });

  it('is one list per query client, which the app makes once per page load', () => {
    const client = new QueryClient();
    const card = renderHook(() => useLoansOut(), { wrapper: within(client) });
    const section = renderHook(() => useLoansOut(), { wrapper: within(client) });
    const elsewhere = renderHook(() => useLoansOut(), { wrapper: within(new QueryClient()) });
    act(() => {
      card.result.current.press(pressed);
    });
    expect(section.result.current.loans).toHaveLength(1);
    expect(elsewhere.result.current.loans).toHaveLength(0);
  });
});

// A receipt is the chain's word when it was read, and a reorg can take its transaction back.
describe('the loans whose closing step confirmed', () => {
  it('keep how they closed for the page load, by contract and loan', () => {
    const client = new QueryClient();
    const myLoans = renderHook(() => useClosedLoans(), { wrapper: within(client) });
    const shield = renderHook(() => useClosedLoans(), { wrapper: within(client) });
    act(() => myLoans.result.current.note(LOAN, '3', 'repaid'));
    expect(shield.result.current.how(LOAN.toUpperCase().replace('0X', '0x'), '3')).toBe('repaid');
    expect(shield.result.current.how(LOAN, '4')).toBeUndefined();
  });

  it('give way to a read showing the loan open that came back a minute after, and not before', () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const { result } = renderHook(() => useClosedLoans(), { wrapper: within(new QueryClient()) });
      act(() => result.current.note(LOAN, '3', 'repaid'));
      expect(result.current.how(LOAN, '3', now + 59_999)).toBe('repaid');
      expect(result.current.how(LOAN, '3', now + 60_000)).toBeUndefined();
      // Noted again later, the closure keeps its first time: the read still outweighs it.
      clock.mockReturnValue(now + 30_000);
      act(() => result.current.note(LOAN, '3', 'repaid'));
      expect(result.current.how(LOAN, '3', now + 60_000)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });
});
