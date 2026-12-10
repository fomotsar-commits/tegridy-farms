// Roadmap item 18 (2026-12-07): the dashboard's whole total left range positions out, so a range
// LP saw less than they hold, with nothing saying a part was missing. Here the real board hook
// feeds the real dashboard; only the chain reads are answered in their place. A range position
// is part of the whole, and a range read that fails is a part that could not be read, never a
// zero the total quietly adds.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const OWNER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const sol = vi.hoisted(() => ({ range: vi.fn(), stakes: vi.fn() }));
// The Range tab's switch (rangePoolsVisible), open unless a test closes it.
const vis = vi.hoisted(() => ({ rangeOpen: true }));
const none = { status: 'ok', rows: [] } as const;

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined }),
  useBalance: () => ({ isLoading: false, isError: false, data: undefined, refetch: vi.fn() }),
  useReadContracts: () => ({ isLoading: false, data: undefined, refetch: vi.fn() }),
}));
vi.mock('../hooks/useUserPosition', () => ({ useUserPosition: () => ({ isDeployed: false, refetchAll: vi.fn() }) }));
vi.mock('../hooks/useMarketFeed', () => ({ useMarketFeed: () => ({ state: { status: 'loading' }, reload: vi.fn() }) }));
vi.mock('../contexts/PriceContext', () => ({ useTOWELIPriceOptional: () => null }));
vi.mock('../lib/solanaSurface', async (orig) => ({
  ...(await orig<typeof import('../lib/solanaSurface')>()),
  useSolanaSurface: () => ({ surface: { address: OWNER } }),
}));
vi.mock('../lib/wallet/readSolanaWallet', () => ({
  readSolanaHoldings: async () => ({ status: 'ok', rows: [{ key: 'sol', symbol: 'SOL', chain: 'solana', amount: '0.5', usd: 100, roomId: null, to: null }] }),
  readSolanaOtherCoins: async () => none,
  readSolanaLadder: async () => none,
  readSolanaPoolShares: async () => none,
  readSolanaStakes: sol.stakes,
  readSolanaRangePositions: sol.range,
}));
vi.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: ({ children }: { children: (p: { openConnectModal: () => void; mounted: boolean }) => ReactNode }) => children({ openConnectModal: () => {}, mounted: true }) },
}));
vi.mock('./farm/HarvestCard', () => ({ HarvestCard: () => null }));
vi.mock('../lib/solana/clmm/programId', async (orig) => ({
  ...(await orig<typeof import('../lib/solana/clmm/programId')>()),
  rangePoolsVisible: () => vis.rangeOpen,
}));

import { IslandDashboard } from './IslandDashboard';
import { rememberLegs } from '../lib/wallet/boardMemory';

const RANGE_ROW = {
  key: 'range:5mQWnD3xV1x4p2Kq9cRcKf1cG7b3rYhHq6Fv2Wk8NoDe', roomId: 'bayla', chain: 'solana', title: 'BAYLA / SOL range',
  facts: ['in range', '1,000 BAYLA + 1 SOL'], usd: 250, to: '/range-pools',
};

async function mount() {
  render(
    <MemoryRouter>
      <IslandDashboard />
    </MemoryRouter>,
  );
  // Past every retry a Solana part waits through before it says it could not be read
  // (useWalletBoard's 1.5 s and 4 s), in steps, so each read's answer lands between them.
  for (let i = 0; i < 12; i++) await act(() => vi.advanceTimersByTimeAsync(500));
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  sol.range.mockReset();
  vis.rangeOpen = true;
  sol.stakes.mockReset().mockResolvedValue(none);
});
afterEach(() => vi.useRealTimers());

describe('IslandDashboard: a range position is part of the whole', () => {
  it('adds the range position into the total, and lists it under the positions', async () => {
    sol.range.mockResolvedValue({ status: 'ok', rows: [RANGE_ROW] });
    await mount();
    expect(screen.getByTestId('wallet-worth')).toHaveTextContent('$350.00');
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(sol.range).toHaveBeenCalledWith(OWNER);
    expect(within(screen.getByRole('region', { name: 'Positions' })).getByRole('link', { name: /^BAYLA \/ SOL range: \$250\.00,/ })).toBeInTheDocument();
    expect(screen.getByTestId('holdings-worth')).toHaveTextContent('Holdings $100.00');
    expect(screen.getByTestId('positions-worth')).toHaveTextContent('Positions $250.00');
  });

  // PR #1454 review: closing the Range tab (rangePoolsVisible) takes its route away.
  it('a range position whose tab is closed still counts in the total, and its row opens nothing', async () => {
    sol.range.mockResolvedValue({ status: 'ok', rows: [{ ...RANGE_ROW, to: null }] });
    await mount();
    expect(screen.getByTestId('wallet-worth')).toHaveTextContent('$350.00');
    const positions = screen.getByRole('region', { name: 'Positions' });
    expect(within(positions).getByText('BAYLA / SOL range')).toBeInTheDocument();
    expect(within(positions).queryByRole('link', { name: /BAYLA \/ SOL range/ })).toBeNull();
  });

  it('prints no total over a range read that failed, and says that part could not be read', async () => {
    // A stake that did read, so the board has a whole to print: the failed range part must hold it back.
    sol.stakes.mockImplementation(async (_o: string, t: { room: { id: string }; retired: boolean }) => (t.room.id === 'bayla' && !t.retired
      ? { status: 'ok', rows: [{ key: 'stake:S1', roomId: 'bayla', chain: 'solana', title: 'BAYLA stake', facts: ['10,000 BAYLA'], usd: 10, to: '/earn/bayla' }] }
      : none));
    sol.range.mockResolvedValue({ status: 'unread', detail: 'the RPC proxy did not answer' });
    await mount();
    expect(screen.getByTestId('wallet-worth')).toHaveTextContent('—');
    expect(screen.getByTestId('positions-worth')).toHaveTextContent('Positions — not every position read');
    expect(screen.getByText(/Couldn.t read your range positions on Solana just now/)).toBeInTheDocument();
  });

  // PR #1454 review: a row this browser kept from before the Range tab closed is drawn while the
  // new read is out, and it linked the page that is gone.
  it('a range row kept from before the Range tab closed opens nothing either, and keeps its worth', async () => {
    localStorage.clear();
    rememberLegs(OWNER, { 'sol-range': [{ ...RANGE_ROW, to: '/range-pools?mint=M&quote=Q' }] });
    vis.rangeOpen = false;
    sol.range.mockResolvedValue({ status: 'unread', detail: 'the RPC proxy did not answer' });
    await mount();
    const positions = screen.getByRole('region', { name: 'Positions' });
    expect(within(positions).getByText('BAYLA / SOL range')).toBeInTheDocument();
    expect(within(positions).queryByRole('link', { name: /BAYLA \/ SOL range/ })).toBeNull();
    expect(screen.getByTestId('positions-worth')).toHaveTextContent('Positions $250.00');
    localStorage.clear();
  });
  it('while the Range tab is open, a kept range row still opens it', async () => {
    localStorage.clear();
    rememberLegs(OWNER, { 'sol-range': [{ ...RANGE_ROW, to: '/range-pools?mint=M&quote=Q' }] });
    sol.range.mockResolvedValue({ status: 'unread', detail: 'the RPC proxy did not answer' });
    await mount();
    const row = within(screen.getByRole('region', { name: 'Positions' })).getByRole('link', { name: /^BAYLA \/ SOL range: \$250\.00,/ });
    expect(row.getAttribute('href')).toBe('/range-pools?mint=M&quote=Q');
    localStorage.clear();
  });
});
