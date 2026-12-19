// How a room's pool gets funded. The venue does not control a pump.fun coin's creator fee
// (the island's ledger: BAYLA's goes "Whole, no split."), so no room offers it as a route,
// pump-born or not. The live pool cards are stubbed: their copy is theirs to answer for.
import { describe, it, expect, vi } from 'vitest';
// Harvest (components/farm/HarvestCard.tsx) needs the app's wagmi root; it has its own tests.
vi.mock('../farm/HarvestCard', () => ({ HarvestCard: () => null }));
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BUNGALOWS } from '../../lib/bungalows';

vi.mock('./LighthousePoolLive', () => ({ LighthousePoolLive: () => <div data-testid="pool-card" /> }));
vi.mock('./SolanaLadderPoolLive', () => ({ SolanaLadderPoolLive: () => <div data-testid="pool-card" /> }));
vi.mock('./EvmLadderPoolLive', () => ({ EvmLadderPoolLive: () => <div data-testid="pool-card" /> }));
vi.mock('./EvmLighthousePoolLive', () => ({ EvmLighthousePoolLive: () => <div data-testid="pool-card" /> }));
vi.mock('./SolanaPoolStack', () => ({ SolanaPoolStack: () => <div data-testid="pool-card" /> }));
vi.mock('../ArtImg', () => ({ ArtImg: () => null }));

const { BungalowFarmPanel } = await import('./BungalowFarmPanel');

const ROOMS = BUNGALOWS.filter((b) => b.live && b.id !== 'toweli');

describe("a room's farm offers no creator-fee route", () => {
  it('judges the pump-born rooms, where the route used to show', () => {
    expect(ROOMS.filter((b) => b.address?.endsWith('pump')).map((b) => b.id).sort()).toEqual(
      ['bayla', 'bobo', 'brainlet', 'soy'],
    );
  });

  for (const b of ROOMS) {
    it(`${b.id}: venue swap fees and community top-ups, nothing else`, () => {
      const { unmount } = render(
        <MemoryRouter>
          <BungalowFarmPanel bungalow={b} />
        </MemoryRouter>,
      );
      const card = screen.getByRole('heading', { name: 'How the pool gets funded' }).parentElement!;
      // The routes sit in a closed Details, so they are read as hidden.
      const routes = within(card)
        .getAllByRole('listitem', { hidden: true })
        .map((li) => li.querySelector('strong')?.textContent);
      expect(routes).toEqual(['Venue swap fees', 'Community top-ups']);
      expect(card.textContent).not.toMatch(/creator.fee|pump\.fun/i);
      unmount();
    });
  }
});

// Owner, 2026-12-17: a community top-up on Solana goes to the public staker fund, shown on the
// pool card, never "into the reward pool" (a token account a wallet must not send to); the room's
// own coin given to it is added to its staking rewards (2026-12-18). EVM rooms
// keep their line and never name the fund: it is a Solana address.
describe('community top-ups', () => {
  for (const b of ROOMS) {
    it(`${b.id} (${b.chain}): ${b.chain === 'solana' ? 'the staker fund' : 'the reward pool, no fund'}`, () => {
      const { unmount, container } = render(
        <MemoryRouter>
          <BungalowFarmPanel bungalow={b} />
        </MemoryRouter>,
      );
      const card = screen.getByRole('heading', { name: 'How the pool gets funded' }).parentElement!;
      const topUps = within(card).getAllByRole('listitem', { hidden: true })[1]!.textContent ?? '';
      if (b.chain === 'solana') {
        expect(topUps).toContain(`${b.symbol} sent to the staker fund on the pool card above is added to its staking rewards`);
        expect(topUps).not.toMatch(/into the reward pool/);
      } else {
        expect(topUps).toMatch(/visible transfers into the reward pool/);
        expect(container.textContent).not.toMatch(/staker fund/i);
        expect(container.querySelector('[data-staker-fund]')).toBeNull();
      }
      unmount();
    });
  }
});
