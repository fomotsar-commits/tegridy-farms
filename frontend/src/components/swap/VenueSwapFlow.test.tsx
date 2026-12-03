// The swap's own-pool review (THE HOLD, the island's answer forty; the owner's ruling 11-29): the Buy sheet's buy through
// our own pool opens its review first, so the review's Sign is the press that opens the wallet, and the sheet asks for
// it to be held. VenueSwapFlow carries that ask to the review; with no ask, its Sign is a tap as everywhere else.
import { describe, expect, it } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import VenueSwapFlow from './VenueSwapFlow';
import type { VenueSwap } from './useVenueSwap';
import { useTxFlow } from '../solana/curve/useTxFlow';
import { CREATOR, buySummary, fakeApi, prepared } from '../solana/curve/fakeWriteApi.fixture';
import type { TxSigner, WriteRpc } from '../solana/curve/ports';

const signer: TxSigner = { publicKey: CREATOR, signTransaction: async (t) => t };

async function inReview() {
  const api = fakeApi();
  const { result } = renderHook(() => useTxFlow(api, {} as WriteRpc));
  await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
  return { flow: result.current, api, cfg: null, signerState: { kind: 'ready', signer }, pending: { notes: [] } } as unknown as VenueSwap;
}

describe('the own-pool review the swap shows', () => {
  it('held where the sheet asks: its Sign carries the sheet’s words and is a hold', async () => {
    render(<VenueSwapFlow swap={await inReview()} hold={{ label: 'Hold to buy BAYLA' }} />);
    expect(screen.getByTestId('tx-sign-hold')).toHaveTextContent('Hold to buy BAYLA');
    expect(screen.queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
  });
  it('a tap where nothing asks', async () => {
    render(<VenueSwapFlow swap={await inReview()} />);
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeInTheDocument();
    expect(screen.queryByTestId('tx-sign-hold')).toBeNull();
  });
});
