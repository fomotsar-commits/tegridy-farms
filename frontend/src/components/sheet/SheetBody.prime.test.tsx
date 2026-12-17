// The island, answer forty §6 B: the room's Add sheet searched its pool only once the venue had
// been read. It starts that search beside the venue read now, and the form takes it when it opens.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BAYLA_MINT, BUNGALOWS } from '../../lib/bungalows';
import type { VenueStatus } from '../../lib/solana/cpswap/read';
import { SheetContext, type SheetPlace } from './sheetContext';
import SheetBody from './SheetBody';

const venue = vi.hoisted(() => ({ status: null as VenueStatus | null }));
const readers = vi.hoisted(() => ({ programId: 'P', prime: vi.fn() }));
vi.mock('../../hooks/useVenueStatus', () => ({ useVenueStatus: () => ({ status: venue.status, refresh: () => undefined, retry: () => undefined }) }));
vi.mock('../solana/lp/readers', () => ({ browserLpReaders: () => readers }));
vi.mock('../solana/lp/SolanaLpSection', () => ({ LpInner: () => <div data-testid="lp-inner" /> }));
vi.mock('../../pages/SolanaSwapPage', () => ({ SolanaSwapInner: () => null }));

const BAYLA = BUNGALOWS.find((b) => b.address === BAYLA_MINT)!;
const place = (over: Partial<SheetPlace> = {}): SheetPlace => ({ kind: 'add', room: BAYLA, bayla: null, ...over });
const sheet = (p: SheetPlace) =>
  render(
    <SheetContext.Provider value={p}>
      <SheetBody />
    </SheetContext.Provider>,
  );

beforeEach(() => {
  venue.status = null;
  readers.prime.mockClear();
});

describe('the room’s Add sheet searches its pool while the venue is read', () => {
  it('opened with the venue unread: its pool search is already started, and nothing of it is drawn', () => {
    sheet(place());
    expect(readers.prime).toHaveBeenCalledTimes(1);
    expect(readers.prime).toHaveBeenCalledWith(BAYLA_MINT, BAYLA.venueSolPool);
    expect(screen.queryByTestId('lp-inner')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Reading the pool');
  });

  it('Every pool searches nothing early: it has no one pool to start', () => {
    sheet(place({ all: true }));
    expect(readers.prime).not.toHaveBeenCalled();
  });

  it('Buy starts no pool search', () => {
    sheet(place({ kind: 'buy' }));
    expect(readers.prime).not.toHaveBeenCalled();
  });
});
