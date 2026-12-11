// The live Solana venue card (components/solana/vaultQueue/SolanaVenueLive.tsx) is on each of the
// trust pages that describe the venue: Security and Contracts here, Treasury in
// TreasuryPage.split.test.tsx (its page needs that file's chain stand-ins). The card itself is
// tested in its own folder; this pins only that each page carries it, with its own art surface.
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../hooks/useSourceVerification', () => ({ useSourceVerification: () => ({}) }));
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/solana/vaultQueue/SolanaVenueLive', () => ({
  SolanaVenueLive: ({ artPageId, artIdx }: { artPageId: string; artIdx: number }) => <div data-testid="venue-card-mount" data-page={artPageId} data-idx={artIdx} />,
}));

import ContractsPage from './ContractsPage';
import SecurityPage from './SecurityPage';

describe('the trust pages carry the live Solana venue card', () => {
  it.each([
    ['Security', SecurityPage, 'security', '23'],
    ['Contracts', ContractsPage, 'contracts', '10'],
  ])('%s', (_name, Page, pageId, idx) => {
    const { container } = render(
      <MemoryRouter>
        <Page />
      </MemoryRouter>,
    );
    const cards = container.querySelectorAll('[data-testid="venue-card-mount"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-page', pageId);
    expect(cards[0]).toHaveAttribute('data-idx', idx);
  });
});
