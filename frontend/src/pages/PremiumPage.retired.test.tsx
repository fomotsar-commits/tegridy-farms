// The Gold Card: this site no longer sells it (2026-11-28). It paid no ETH and nothing on the site
// needs it. The page sells nothing, lets the holder of a paid term end it for about the TOWELI its
// time left is worth (stated before the press), and prints no figure it did not read.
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
    totalDistributed: 0, epochCount: 0, globalUnread: true, pendingUnread: false, pendingRevenue: 0, pendingRevenueBig: 0n,
    referralPending: 0, referralPendingBig: 0n, referredCount: 0, isDataLoading: false, isDataError: false, dataError: null,
    claimRevenue: vi.fn(), claimReferralRewards: vi.fn(), refetch: vi.fn(), isPending: false, isConfirming: false, isSuccess: false, hash: undefined,
  }),
}));

import PremiumPage from './PremiumPage';

const base = () => ({
  hasPremium: false, premiumUnread: false, subscriptionUnread: false, termUnread: false, isLifetime: false,
  paidTermActive: false, paidDaysRemaining: 0, canEndYet: false, refund: null, refundFormatted: null,
  isDataLoading: false, isDataError: false, dataError: null,
  isPending: false, isConfirming: false, isSuccess: false, actionHash: undefined,
  cancelSubscription: vi.fn(), refetch: vi.fn(),
});
const paid = (over: Record<string, unknown> = {}) => ({
  ...base(), hasPremium: true, paidTermActive: true, paidDaysRemaining: 142, canEndYet: true,
  refund: 47_333n * 10n ** 18n, refundFormatted: 47_333, ...over,
});

const page = () => render(<MemoryRouter><PremiumPage /></MemoryRouter>);

describe('the retired Gold Card page', () => {
  beforeEach(() => { s.address = '0x1111111111111111111111111111111111111111'; s.premium = base(); });

  it('sells nothing: no plan, no Subscribe, no JBAC activation, no price', () => {
    page();
    expect(screen.queryByText(/Choose Your Plan/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Subscribe/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Activate NFT Premium/i })).toBeNull();
    expect(screen.queryByText(/Monthly Fee/i)).toBeNull();
  });

  it('a paid holder is told about how much comes back, and the button carries the figure', () => {
    s.premium = paid();
    page();
    expect(screen.getByText(/142 days left on your paid term/)).toBeInTheDocument();
    expect(screen.getByText(/sends about 47,333 TOWELI back to this wallet in the same transaction/)).toBeInTheDocument();
    const end = screen.getByRole('button', { name: /End it: about 47,333 TOWELI back/ });
    fireEvent.click(end);
    expect(s.premium.cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it('a JBAC lifetime wallet that also paid still gets the button', () => {
    s.premium = paid({ isLifetime: true });
    page();
    expect(screen.getByRole('button', { name: /End it: about/ })).toBeInTheDocument();
  });

  it('a lifetime holder who paid nothing has nothing to refund and no button', () => {
    s.premium = { ...base(), hasPremium: true, isLifetime: true };
    page();
    expect(screen.queryByRole('button', { name: /End it/i })).toBeNull();
    expect(screen.getByText(/nothing was paid, so there is nothing to refund/)).toBeInTheDocument();
  });

  it('a term younger than 24 hours says so and offers no button', () => {
    s.premium = paid({ canEndYet: false });
    page();
    expect(screen.queryByRole('button', { name: /End it/i })).toBeNull();
    expect(screen.getByText(/can be ended 24 hours after it starts/)).toBeInTheDocument();
  });

  it('an unread term hides the button and says why, with no renewal advice', () => {
    s.premium = paid({ termUnread: true });
    page();
    expect(screen.queryByRole('button', { name: /End it/i })).toBeNull();
    expect(screen.getByText(/could not read your term just now/)).toBeInTheDocument();
    expect(screen.queryByText(/renew/i)).toBeNull();
  });

  it('a visitor with no wallet sees no figure the page did not read, never a zero', () => {
    s.address = undefined;
    page();
    expect(screen.getByText('Paid to Stakers').nextElementSibling?.textContent).toBe('–');
    expect(screen.getByText('Your Pending').nextElementSibling?.textContent).toBe('—');
    expect(screen.getByText('Referral Earnings').nextElementSibling?.textContent).toBe('—');
    expect(screen.queryByText(/0\.000000 ETH/)).toBeNull();
    expect(screen.queryByText(/Active Subscribers|Total Revenue/)).toBeNull();
  });
});
