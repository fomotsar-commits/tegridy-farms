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
import { render, screen, cleanup, act, within } from '@testing-library/react';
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
const BIG_BRAIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
const BIG_BRAIN_POOL = 'Dkd19vJ3cgta3TrkghwNpskFBGHLQK54snr6uWGVqB5Z';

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

  // Owner, 2026-12-18: "we need a distinct distinction between bungalows and call to arms". Earn
  // draws it in a block of its own under the island's sheet, named Call to Arms, never as the island's
  // next row, number or count.
  it("is a block of its own on Earn, apart from the island's sheet, list, count and drawing, opening its own page", async () => {
    const { container } = await at('/earn', MAINNET);
    const block = screen.getByRole('region', { name: 'Call to Arms' });
    expect(block).toHaveTextContent(/Not a bungalow/i);
    const own = within(block).getByRole('table', { name: 'Call to Arms' });
    // One block for both of the venue's pools (owner, 2026-12-18: "a call to arms for bigbrain as well"):
    // a row a coin, each opening its own page, so no two ways in share a name.
    expect(within(own).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['btrumpet', 'BIG BRAIN']);
    expect(within(own).getByRole('link', { name: 'Open btrumpet' })).toHaveAttribute('href', '/earn/call-to-arms');
    expect(within(own).getByRole('link', { name: 'Open BIG BRAIN' })).toHaveAttribute('href', '/earn/big-brain');
    expect(screen.queryByRole('link', { name: 'Open Call to Arms' })).toBeNull();
    expect(screen.getAllByRole('region', { name: 'Call to Arms' })).toHaveLength(1);
    // No number of the island's schedule.
    expect(own.querySelector('[data-n]')).toBeNull();

    // The island's list, in the island's sheet, holds the rooms only, numbered 01 to the last room.
    const islandList = screen.getByRole('region', { name: 'Earn across Jungle Bay Island' });
    // Not in the island's sheet at all (its title, drawing and list): under it.
    const sheet = islandList.parentElement!;
    expect(sheet.contains(screen.getByRole('heading', { level: 1, name: 'Earn' }))).toBe(true);
    expect(sheet.contains(block)).toBe(false);
    expect(islandList.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(islandList).getByRole('link', { name: 'Open BAYLA' })).toBeInTheDocument();
    expect(within(islandList).queryByRole('link', { name: /call to arms|btrumpet|big brain/i })).toBeNull();
    const rooms = within(islandList).getAllByRole('link', { name: /^Open / }).length;
    const numbers = [...islandList.querySelectorAll('[data-n]')].map((n) => n.getAttribute('data-n'));
    expect(numbers.at(-1)).toBe(String(rooms).padStart(2, '0'));
    // The sheet's count is the island's: Call to Arms is not one of its pools.
    expect(screen.getByText(/^\d+ pools · \d chains$/)).toHaveTextContent(new RegExp(`^${rooms} pools `));

    // The drawing is drawn: the rooms' houses are there, and this pool's is not.
    expect(container.querySelector('[data-pool="bayla"]')).not.toBeNull();
    expect(container.querySelector('[data-pool="call-to-arms"]')).toBeNull();
    expect(container.querySelector('[data-pool="big-brain"]')).toBeNull();
  }, 30_000);

  it("is not counted on a room's sheet, and its own page takes no number of the island's", async () => {
    const { container, unmount } = await at('/earn/bayla', MAINNET);
    const { islandPoolRows } = await import('../lib/venuePools');
    const rooms = islandPoolRows().length;
    await vi.waitFor(() => expect(container.querySelector('.s01-kicker .dwg-t')).not.toBeNull(), { timeout: 10_000 });
    expect(container.querySelector('.s01-kicker .dwg-t')?.getAttribute('data-t')).toMatch(new RegExp(` / ${String(rooms).padStart(2, '0')}$`));
    unmount();

    const page = await at('/earn/call-to-arms', MAINNET);
    await screen.findByTestId('ladder-card');
    expect(page.container.querySelector('.s01-kicker .dwg-t')?.getAttribute('data-t')).toBe('Sheet S-01 · Not a bungalow');
    expect(page.container.querySelector('[data-cap="Pool"]')).toBeNull();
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

  // Owner, 2026-12-18: "lets build out a call to arms for bigbrain as well with the whole bayla staking ladder".
  it("gives BIG BRAIN a Call to Arms page of its own: its pool, its whole address, its own sheet and pen", async () => {
    const { container } = await at('/earn/big-brain', MAINNET);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Call to Arms\.$/);
    expect(screen.getByText(/The lock ladder is live for BIG BRAIN on Solana\./)).toBeInTheDocument();
    expect(await screen.findByTestId('ladder-card')).toHaveTextContent(`BIG BRAIN ladder ${BIG_BRAIN_POOL} for big-brain`);
    expect(screen.getByText(BIG_BRAIN)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/btrumpet|Jungle Bay Island/);
    // Its own sheet of the venue's set: btrumpet's is S-01.
    expect(container.querySelector('.s01-kicker .dwg-t')?.getAttribute('data-t')).toBe('Sheet S-02 · Not a bungalow');
    expect(container.querySelector('.dwg-sheetno')?.getAttribute('data-no')).toBe('S-02');
    // A chicken pen with the coin's own picture (DEX Screener's, by its address) on the grass.
    const fig = container.querySelector('svg[data-figure]');
    expect(fig?.getAttribute('data-figure')).toBe('pen');
    expect(fig!.querySelector('[data-pen-art] image')?.getAttribute('href')).toContain(BIG_BRAIN);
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

  it.each(['/earn/call-to-arms', '/earn/big-brain'])('does not exist without the mainnet program: %s draws the list', async (path) => {
    await at(path, '');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Earn$/);
    expect(screen.queryByRole('link', { name: /^Open (btrumpet|BIG BRAIN|Call to Arms)$/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Call to Arms' })).toBeNull();
    expect(screen.queryByText(/Not a bungalow/i)).toBeNull();
  }, 30_000);
});
