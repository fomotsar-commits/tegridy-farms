/**
 * CALL TO ARMS (owner, 2026-12-17): "i would like to make a staking module for btrumpet same like
 * bayla", then, on where its card lives: "its own earn page but call it call to arms".
 *
 * btrumpet is not an island resident, so its pool is a pool of the venue (VENUE_LADDERS), never a
 * row of BUNGALOWS: it has its own page at /earn/call-to-arms and a row in Earn's list, and the
 * island's drawing on /earn stays the island's (a house there opens its bungalow, and this pool has
 * none). The pool mounts only when the build points at the mainnet ladder program, as the rooms' do.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined, isConnected: false, isReconnecting: false, isConnecting: false }),
  useBalance: () => ({ data: undefined }),
  useChainId: () => 1,
  useReadContract: () => ({ data: undefined, isLoading: false, isError: false }),
  useReadContracts: () => ({ data: undefined, isLoading: false, isError: false }),
  useWriteContract: () => ({ writeContract: vi.fn(), data: undefined, isPending: false, reset: vi.fn() }),
  useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false }),
}));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => undefined }));
vi.mock('../components/bungalow/HeatCard', () => ({ HeatCard: () => <p>THE ISLAND HEAT CARD</p> }));
vi.mock('../components/farm/HarvestCard', () => ({ HarvestCard: () => null }));
// The ladder card is lazy and has its own tests: here it only says which pool it was given.
vi.mock('../components/bungalow/SolanaLadderPoolLive', () => ({
  SolanaLadderPoolLive: ({ bungalow }: { bungalow: { id: string; ladderPool: string; symbol: string } }) => (
    <p data-testid="ladder-card">{`${bungalow.symbol} ladder ${bungalow.ladderPool} for ${bungalow.id}`}</p>
  ),
}));

// jsdom loads no picture: say every picture was read, so the drawings lay their art.
vi.mock('../lib/isoMural', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/isoMural')>()),
  usePictures: () => undefined,
  pictureFacts: () => ({ w: 480, h: 480, luma: 0.3 }),
}));

const MAINNET = 'EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ';
const BTRUMPET = '5EXxJQ7cM7UmHiLbHWicT66RTtfM8AMqq4J3ibuhpump';
const POOL = '9jFFoisaLGVFyHMCeM4F2sUoia9xuS5RjwJ5bjDd5uF4';

async function at(path: string, program: string) {
  vi.resetModules();
  vi.stubEnv('VITE_BAYLA_LADDER_PROGRAM', program);
  const { default: FarmPage } = await import('./FarmPage');
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/earn" element={<FarmPage />} />
        <Route path="/earn/:poolId" element={<FarmPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

describe('Call to Arms: btrumpet stakes like BAYLA, on a page of its own', () => {
  it('names the page, the coin with its whole address, and mounts the ladder card on its pool', async () => {
    await at('/earn/call-to-arms', MAINNET);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Call to Arms\.$/);
    expect(screen.getByText(/The lock ladder is live for btrumpet on Solana\./)).toBeInTheDocument();
    expect(await screen.findByTestId('ladder-card')).toHaveTextContent(`btrumpet ladder ${POOL} for call-to-arms`);
    // Every coin shows its ticker and its whole address: a ticker alone can be copied.
    expect(screen.getByText(BTRUMPET)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to earn/i })).toHaveAttribute('href', '/earn');
  }, 30_000);

  it('speaks as the venue, not as an island room', async () => {
    const { container } = await at('/earn/call-to-arms', MAINNET);
    await screen.findByTestId('ladder-card');
    expect(container.textContent).not.toMatch(/Jungle Bay Island/);
    expect(screen.queryByText('THE ISLAND HEAT CARD')).toBeNull();
  }, 30_000);

  it("is a row in Earn's list, opening its own page, and no house on the island's drawing", async () => {
    const { container } = await at('/earn', MAINNET);
    const open = screen.getByRole('link', { name: 'Open btrumpet' });
    expect(open).toHaveAttribute('href', '/earn/call-to-arms');
    // The drawing is drawn: the rooms' houses are there, and this pool's is not.
    expect(container.querySelector('[data-pool="bayla"]')).not.toBeNull();
    expect(container.querySelector('[data-pool="call-to-arms"]')).toBeNull();
  }, 30_000);

  // Owner, 2026-12-17: "btrumpet doesnt have a house as the visual instead give it a chicken pen with
  // its art on the grass ... i just dont want to confuse bungalows with call to arms".
  it('draws a chicken pen with the coin on its grass, not a house, and no doorway', async () => {
    const { container } = await at('/earn/call-to-arms', MAINNET);
    await screen.findByTestId('ladder-card');
    const fig = container.querySelector('svg[data-figure]');
    expect(fig?.getAttribute('data-figure')).toBe('pen');
    expect(container.querySelector('svg[data-figure="house"]')).toBeNull();
    expect(fig!.querySelector('[data-pen-art] image')?.getAttribute('href')).toMatch(/btrumpet/);
    expect(fig!.querySelectorAll('[data-chicken]').length).toBeGreaterThan(0);
    // The lock ladder is still drawn, leaning on the roost.
    expect(fig!.querySelector('[data-ladder]')).not.toBeNull();
    expect(fig!.querySelector('[data-pen-roost]')).not.toBeNull();
    // A bungalow's doorway (Fig. 02) is not on this page.
    expect(container.querySelector('.s01-door')).toBeNull();
    expect(container.querySelector('[data-door]')).toBeNull();
  }, 30_000);

  it("fills its word with the rewards still to be paid, as the rooms' pages do", async () => {
    await at('/earn/call-to-arms', MAINNET);
    await screen.findByTestId('ladder-card');
    expect(screen.queryByTestId('reward-level')).toBeNull();
    // The card publishes what it read under the pool's id; the same module the page was loaded with.
    const { publishRewardLevel } = await import('../lib/rewardLevel');
    act(() => publishRewardLevel('call-to-arms', { left: 0.75, text: '75% of 10,000,000 btrumpet left, to Dec 16' }));
    expect(await screen.findByTestId('reward-level')).toHaveTextContent('75% of 10,000,000 btrumpet left');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Call to Arms\./);
  }, 30_000);

  it("leaves a room's page its house", async () => {
    const { container } = await at('/earn/bayla', MAINNET);
    await vi.waitFor(() => expect(container.querySelector('svg[data-figure]')).not.toBeNull(), { timeout: 10_000 });
    expect(container.querySelector('svg[data-figure]')?.getAttribute('data-figure')).toBe('house');
    expect(container.querySelector('[data-pen]')).toBeNull();
  }, 30_000);

  it('does not exist without the mainnet program: the address draws the list', async () => {
    await at('/earn/call-to-arms', '');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Earn$/);
    expect(screen.queryByRole('link', { name: 'Open btrumpet' })).toBeNull();
  }, 30_000);
});
