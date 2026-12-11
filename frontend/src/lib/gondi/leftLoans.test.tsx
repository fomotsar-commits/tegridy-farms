import { describe, it, expect } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useLeftLoans, type LeftLoan } from './leftLoans';

const H1 = `0x${'e'.repeat(64)}` as const;
const H2 = `0x${'c'.repeat(64)}` as const;
const offer = { lender: '0x4444444444444444444444444444444444444444', offerId: '5', nftCollateralAddress: '0xd774557b647330C91Bf44cfEAB205095f7E6c367' } as LeftLoan['offer'];
const loan = (hash: `0x${string}`): LeftLoan => ({ hash, by: undefined, tokenId: 77n, offer, ended: false });
const within = (client: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
const hashes = (loans: readonly LeftLoan[]) => loans.map((l) => l.hash);

// The section renders one watcher per loan here: a loan held twice is said and saved twice, and
// one left on after its answer is said and saved again when the section mounts again.
describe('the loans no offer card follows', () => {
  it('holds a loan once, however often it is handed over', () => {
    const { result } = renderHook(() => useLeftLoans(), { wrapper: within(new QueryClient()) });
    act(() => {
      result.current.leave(loan(H1));
      result.current.leave(loan(H1));
    });
    expect(hashes(result.current.loans)).toEqual([H1]);
  });

  it('lets an answered loan go, and only that one', () => {
    const { result } = renderHook(() => useLeftLoans(), { wrapper: within(new QueryClient()) });
    act(() => {
      result.current.leave(loan(H1));
      result.current.leave(loan(H2));
    });
    act(() => result.current.forget(H1));
    expect(hashes(result.current.loans)).toEqual([H2]);
  });

  // A card new after a tab or a filter holds its offer while a loan it handed on still waits.
  it("marks one loan's first wait ended, and only that one", () => {
    const { result } = renderHook(() => useLeftLoans(), { wrapper: within(new QueryClient()) });
    act(() => {
      result.current.leave(loan(H1));
      result.current.leave(loan(H2));
    });
    act(() => result.current.end(H1));
    expect(result.current.loans.map((l) => [l.hash, l.ended])).toEqual([
      [H1, true],
      [H2, false],
    ]);
  });

  it('is one list per query client, which the app makes once per page load', () => {
    const client = new QueryClient();
    const card = renderHook(() => useLeftLoans(), { wrapper: within(client) });
    const section = renderHook(() => useLeftLoans(), { wrapper: within(client) });
    const elsewhere = renderHook(() => useLeftLoans(), { wrapper: within(new QueryClient()) });
    act(() => card.result.current.leave(loan(H1)));
    expect(hashes(section.result.current.loans)).toEqual([H1]);
    expect(hashes(elsewhere.result.current.loans)).toEqual([]);
  });
});
