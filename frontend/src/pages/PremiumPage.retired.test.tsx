// The Gold Card is no longer sold (2026-11-28): it paid no ETH and nothing on the site needs it.
// The page sells nothing, says so, lets a holder of a paid term end it for the TOWELI left, and
// prints no figure it did not read.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const s = vi.hoisted(() => ({ address: undefined as string | undefined, premium: {} as Record<string, unknown> }));

vi.mock('wagmi', () => ({ useAccount: () => ({ address: s.address, isConnected: !!s.address }) }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: () => null }));
vi.mock('framer-motion', () => {
  const passthrough = new Proxy(
    {},
    { get: () => ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> },
  );
  return { m: passthrough, motion: passthrough };
});
vi.mock('../components/ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../components/ui/CardArt', () => ({ CardArt: () => null }));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => undefined }));
vi.mock('../hooks/usePremiumAccess', () => ({ usePremiumAccess: () => s.premium }));
vi.mock('../hooks/useRevenueStats', () => ({
  useRevenueStats: () => ({
    totalDistributed: 0, epochCount: 0, globalUnread: true, pendingRevenue: 0, pendingRevenueBig: 0n,
    referralPending: 0, referralPendingBig: 0n, referredCount: 0, isDataLoading: false, isDataError: false, dataError: null,
    claimRevenue: vi.fn(), claimReferralRewards: vi.fn(), refetch: vi.fn(), isPending: false, isConfirming: false, isSuccess: false, hash: undefined,
  }),
}));

import PremiumPage from './PremiumPage';

const base = () => ({
  totalSubscribers: 0, totalRevenueFormatted: 0, statsUnread: false, statsKnown: false,
  hasPremium: false, premiumUnread: false, subscriptionUnread: false, isLifetime: false, daysRemaining: 0,
  holdsJBAC: true, jbacUnread: false, isDataLoading: false, isDataError: false, dataError: null,
  isPending: false, isConfirming: false, isActionSuccess: false, actionHash: undefined,
  cancelSubscription: vi.fn(), subscribe: vi.fn(), activateNFTPremium: vi.fn(), refetch: vi.fn(),
});

const page = () => render(<MemoryRouter><PremiumPage /></MemoryRouter>);

describe('the Gold Card is retired', () => {
  beforeEach(() => { s.address = '0x1111111111111111111111111111111111111111'; s.premium = base(); });

  it('sells nothing: no plan, no Subscribe, no JBAC activation', () => {
    page();
    expect(screen.queryByText(/Choose Your Plan/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Subscribe/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Activate NFT Premium/i })).toBeNull();
    expect(screen.getAllByText(/no longer sold/i).length).toBeGreaterThan(0);
  });

  it('a holder of a paid term can end it, for the TOWELI left', () => {
    s.premium = { ...base(), hasPremium: true, daysRemaining: 143 };
    page();
    const end = screen.getByRole('button', { name: /End it and get the TOWELI back/i });
    fireEvent.click(end);
    expect(s.premium.cancelSubscription).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/143 days/)).toBeInTheDocument();
  });

  it('a lifetime holder paid nothing, so there is nothing to refund and no button', () => {
    s.premium = { ...base(), hasPremium: true, isLifetime: true };
    page();
    expect(screen.queryByRole('button', { name: /End it/i })).toBeNull();
  });

  it('a visitor with no wallet sees no figure the page did not read, never a zero', () => {
    s.address = undefined;
    page();
    for (const label of ['Active Subscribers', 'Total Revenue']) {
      expect(screen.getByText(label).nextElementSibling?.textContent).toBe('—');
    }
    expect(screen.getByText('Paid to Stakers').nextElementSibling?.textContent).toBe('–');
  });
});
