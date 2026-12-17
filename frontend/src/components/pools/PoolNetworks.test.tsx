// Every network the venue has pools on, in view on every pools page (owner, 2026-12-15: "other
// chains need work their lps dont even show"): one link a network, the one the page is on marked.
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { POOLS_SECTION } from '../../lib/navConfig';
import { VENUE_CHAINS, tabServes } from '../../lib/sectionChains';
import { PoolNetworks } from './PoolNetworks';

/** The networks with a pools page of their own in this build (navConfig.ts lists only the pages that are routed). */
const OPEN = VENUE_CHAINS.filter((c) => POOLS_SECTION.items.some((i) => i.to !== '/zap' && tabServes(i.to, c.id)));

function show(active: (typeof VENUE_CHAINS)[number]['id']) {
  render(<MemoryRouter><PoolNetworks active={active} /></MemoryRouter>);
  return within(screen.getByRole('navigation', { name: 'Pools by network' })).getAllByRole('link');
}

describe('PoolNetworks', () => {
  it('has one link a network, each to the page with that network’s pools', () => {
    const links = show('solana');
    expect(links.map((a) => a.textContent)).toEqual(OPEN.map((c) => c.short));
    const to = Object.fromEntries(links.map((a) => [a.getAttribute('data-network'), a.getAttribute('href')]));
    expect(to).toMatchObject({ solana: '/pools', ethereum: '/liquidity?c=1', base: '/liquidity?c=8453', robinhood: '/liquidity?c=4663' });
    expect(new Set(Object.values(to)).size).toBe(links.length);
  });

  // Live on 2026-12-16: Cardano's swap is open and its pools are not, so its chip led to "404 Page Not Found".
  it('links only to pages the menu has: a network with no pools open has no chip', () => {
    const pages = POOLS_SECTION.items.map((i) => i.to);
    const links = show('solana');
    for (const a of links) expect(pages).toContain(a.getAttribute('href')!.split('?')[0]);
    expect(VENUE_CHAINS.map((c) => c.id)).toContain('cardano');
    expect(pages).not.toContain('/cardano-pools');
    expect(links.map((a) => a.getAttribute('data-network'))).not.toContain('cardano');
  });

  it.each(OPEN.map((c) => c.id))('marks %s, and only it, when the page is on it', (id) => {
    const marked = show(id).filter((a) => a.getAttribute('aria-current') === 'page');
    expect(marked.map((a) => a.getAttribute('data-network'))).toEqual([id]);
  });
});
