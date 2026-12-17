// A swap whose answer the page did not wait for is counted when the note's check reads it
// landed (lib/solana/landedCounts.ts keeps it by signature from the send). Read here at
// track(): once on confirmed, never on a refusal, and kept while still unknown.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { track } from '../../../lib/analytics';
import { keepSwapCount, resetKeptSwaps, SOLANA_SWAP_EVENT, type SwapCount } from '../../../lib/solana/landedCounts';
import { SIG } from './fakeWriteApi.fixture';
import { savePendingTrade } from './pendingTrade';
import { usePendingTrades, type CheckSignature } from './usePendingTrades';
import type { TxOutcome } from './ports';

vi.mock('../../../lib/analytics', () => ({ track: vi.fn() }));
const tracked = () => vi.mocked(track).mock.calls.filter(([name]) => name === SOLANA_SWAP_EVENT);

const MINT = 'So11111111111111111111111111111111111111112';
const SWAP: SwapCount = {
  route: 'jupiter',
  pay: { mint: MINT, symbol: 'SOL' },
  buy: { mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', symbol: 'BAYLA' },
  paid: 2_000_000_000n,
  got: 1n,
};

beforeEach(() => {
  sessionStorage.clear();
  resetKeptSwaps();
});

describe('a swap read landed by its note is counted then', () => {
  it('unknown first: kept; then confirmed: counted once', async () => {
    keepSwapCount(SIG, SWAP);
    savePendingTrade(MINT, { kind: 'jupiter-swap', signature: SIG, lastValidBlockHeight: 99 });
    let answer: TxOutcome = { status: 'unknown', signature: SIG, message: 'no record yet' };
    const check = vi.fn<CheckSignature>(async () => answer);
    const { result } = renderHook(() => usePendingTrades(MINT, check, vi.fn()));
    expect(result.current.notes).toHaveLength(1);
    await waitFor(() => expect(check).toHaveBeenCalled());
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(tracked()).toEqual([]);

    answer = { status: 'confirmed', signature: SIG, slot: 7 };
    await act(async () => result.current.recheck());
    await waitFor(() => expect(result.current.notes).toHaveLength(0));
    await act(async () => result.current.recheck());
    expect(tracked()).toEqual([[SOLANA_SWAP_EVENT, { pay: 'SOL', buy: 'BAYLA', route: 'jupiter', size: 'sol:1-10' }]]);
  });

  it('read refused or expired: never counted', async () => {
    keepSwapCount(SIG, SWAP);
    savePendingTrade(MINT, { kind: 'jupiter-swap', signature: SIG, lastValidBlockHeight: 99 });
    const check = vi.fn<CheckSignature>(async () => ({ status: 'expired', signature: SIG, message: '' }));
    const { result } = renderHook(() => usePendingTrades(MINT, check, vi.fn()));
    expect(result.current.notes).toHaveLength(1);
    await waitFor(() => expect(check).toHaveBeenCalled());
    await waitFor(() => expect(result.current.notes).toHaveLength(0));
    expect(tracked()).toEqual([]);
  });
});
