import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/analytics', () => ({ trackPageView: vi.fn() }));
// The section has its own tests, and needs a wallet's providers: here, only where it stands.
vi.mock('../components/hyperevm/HyperEvmPoolsSection', () => ({ default: ({ onSheet }: { onSheet?: boolean }) => <div data-testid="section" data-on-sheet={String(onSheet)} /> }));

import HyperEvmPoolsPage from './HyperEvmPoolsPage';

describe('/hyperevm-pools', () => {
  it('is on the sheet every network\'s pools are on, with one heading, and the words folded under it', async () => {
    const { container } = render(<MemoryRouter><HyperEvmPoolsPage /></MemoryRouter>);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Liquidity pools.']);
    expect(container.querySelector('.dwg-sheet[data-sheet="P"]')).toHaveAttribute('data-chain', 'hyperevm');
    expect(container.querySelector('.dwg-sheetno')).toHaveAttribute('data-no', 'P-03');
    expect(await screen.findByTestId('section')).toHaveAttribute('data-on-sheet', 'true');
    const band = container.querySelector<HTMLElement>('[data-dwg="band"]')!;
    expect(band.querySelectorAll('details')).toHaveLength(4);
    expect(band.querySelectorAll('details[open]')).toHaveLength(0);
  });
});
