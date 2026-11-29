// Island answer forty, §3 piece 2: on the add road Bayla's line says "Your brick in $COIN's floor is dark."
// In a room whose pool is on the venue, for the connected Solana wallet when the line speaks from that
// wallet's own reading: one read of its share in that pool. Dark, she says it; lit, or not read, the line
// stays the pool's own. A pasted wallet's reading never asks. An add that lands asks again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BaylaLine } from './BaylaLine';
import { __resetFire } from '../lib/fire';
import { setLastReading } from '../lib/heat/heatStore';
import { clearLanded, markLanded } from '../lib/landed';
import { clearScreenMoves } from '../lib/screenMove';
import { clearReceipt } from '../lib/receipt';
import { setSolanaSurface } from '../lib/solanaSurface';
import { forgetBricks, resetBricksForTests, setBrickReaderForTests, type Brick } from '../lib/brick';
import { BAYLA_MINT, BUNGALOW_STORAGE_KEY, BUNGALOWS } from '../lib/bungalows';
import type { HeatReading } from '../lib/heat/heatOracle';

vi.mock('wagmi', () => ({ useAccount: () => ({ address: undefined }) }));

const WALLET = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
const POOL = BUNGALOWS.find((b) => b.id === 'bayla')!.venueSolPool!;
const HAND = {};
const reading = (address = WALLET): HeatReading => ({
  address, degrees: 12.34, tier: 'Observer', isCold: false, heldSinceUnix: 1, asOfUnix: 2, tokenCount: 1, observedAt: 2, xHandle: null, daysToNextTier: null, daysToPlant: null,
  breakdown: [{ tokenAddress: BAYLA_MINT, chain: 'solana', name: 'Bayla', symbol: 'BAYLA', degrees: 12.34, firstSeenAtUnix: 1, lastTransferAtUnix: 1, retired: false, roomRank: null, roomHolders: null }],
});

let answers: Brick[] = [];
const read = vi.fn(async (_owner: string, _pool: string): Promise<Brick> => answers.shift() ?? 'dark');

function inBaylasRoom() {
  localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
  return render(
    <MemoryRouter initialEntries={['/bayla']}>
      <BaylaLine />
    </MemoryRouter>,
  );
}
const text = () => screen.getByTestId('bayla-line-text').textContent;

beforeEach(() => {
  localStorage.clear();
  setLastReading(null);
  clearLanded();
  clearScreenMoves();
  clearReceipt();
  __resetFire();
  resetBricksForTests();
  setBrickReaderForTests(read);
  read.mockClear();
  answers = [];
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 502 })));
  setSolanaSurface(HAND, { open: () => undefined, address: WALLET, connecting: false });
});
afterEach(() => {
  cleanup();
  setSolanaSurface(HAND, null);
  setBrickReaderForTests(null);
  vi.unstubAllGlobals();
});

describe('Bayla’s line on the add road: the brick', () => {
  it('the connected wallet has no share in the room’s pool: “Your brick in $BAYLA’s floor is dark.”', async () => {
    setLastReading(reading());
    inBaylasRoom();
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(WALLET, POOL);
    expect(text()).toBe("Your brick in $BAYLA's floor is dark.");
    expect(screen.getByRole('link', { name: 'Add BAYLA' })).toBeInTheDocument();
  });

  it('a lit brick keeps the pool’s own line', async () => {
    answers = ['lit'];
    setLastReading(reading());
    inBaylasRoom();
    await act(async () => {});
    expect(text()).toBe('12.34° Observer. Every day in this pool counts double.');
  });

  it('a read that fails says nothing of the brick', async () => {
    read.mockImplementationOnce(async () => {
      throw new Error('the chain did not answer');
    });
    setLastReading(reading());
    inBaylasRoom();
    await act(async () => {});
    expect(text()).toBe('12.34° Observer. Every day in this pool counts double.');
  });

  it('a pasted wallet’s reading never asks: the brick would not be its own', async () => {
    setLastReading(reading('6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY'));
    inBaylasRoom();
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    expect(text()).toBe('12.34° Observer. Every day in this pool counts double.');
  });

  it('asks once for the page, and again after an add lands', async () => {
    answers = ['dark', 'lit'];
    setLastReading(reading());
    inBaylasRoom();
    await act(async () => {});
    cleanup();
    inBaylasRoom();
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    act(() => markLanded('add'));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(2);
    act(() => clearLanded());
    expect(text()).toBe('12.34° Observer. Every day in this pool counts double.');
  });

  // Review of #1400: a removal records no add, and a cached lit brick outlived the share it read.
  it('asks again once a liquidity flow finishes (a removal, a claim): a brick lit before can be dark now', async () => {
    answers = ['lit', 'dark'];
    setLastReading(reading());
    inBaylasRoom();
    await act(async () => {});
    expect(text()).toBe('12.34° Observer. Every day in this pool counts double.');
    await act(async () => forgetBricks());
    expect(read).toHaveBeenCalledTimes(2);
    expect(text()).toBe("Your brick in $BAYLA's floor is dark.");
  });
});
