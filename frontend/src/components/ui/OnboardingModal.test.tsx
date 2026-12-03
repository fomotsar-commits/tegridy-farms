import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { useState, type HTMLAttributes, type ReactNode } from 'react';
import { renderWithProviders } from '../../test-utils/render';
import { OnboardingModal } from './OnboardingModal';

// Mock framer-motion to avoid animation issues in tests.
// Batch 19: consumers now import `m` (LazyMotion alias) instead of `motion`.
// Both names are exported here so the mock remains back-compat with either
// import shape, and the post-batch code that uses `m.div` picks up the div
// passthrough without hitting the real framer animation engine.
vi.mock('framer-motion', () => {
  const passthrough = {
    div: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  };
  return {
    motion: passthrough,
    m: passthrough,
    AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
    LazyMotion: ({ children }: { children: ReactNode }) => <>{children}</>,
    domAnimation: {},
  };
});

// Shared providers (Router + Theme) — Modal calls useTheme transitively
// and OnboardingModal uses Link, both need their context here.
function renderWithRouter() {
  return renderWithProviders(<OnboardingModal />);
}

describe('OnboardingModal', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('renders when localStorage has no onboarding-seen key', () => {
    renderWithRouter();
    expect(screen.getByText('Welcome to memetics.finance')).toBeInTheDocument();
  });

  it('does NOT render when localStorage has onboarding-seen = 1', () => {
    localStorage.setItem('tegridy-onboarding-seen', '1');
    renderWithRouter();
    expect(screen.queryByText('Welcome to memetics.finance')).not.toBeInTheDocument();
  });

  it('shows step 1 title by default', () => {
    renderWithRouter();
    expect(screen.getByText('Welcome to memetics.finance')).toBeInTheDocument();
  });

  it('advances to step 2 on Next click', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('Bungalows')).toBeInTheDocument();
  });

  it('advances to step 3 on two Next clicks', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('Heat')).toBeInTheDocument();
  });

  it('goes back to step 1 from step 2 via Back button', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('Bungalows')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByText('Welcome to memetics.finance')).toBeInTheDocument();
  });

  // ARRIVAL FLOW 2026-08-31: the venue tour's first move is the island, not the
  // farm. Go to the Farm renders only inside the TOWELI bungalow's tour.
  it('shows Walk the doors + Scan a token on the last step (venue voice)', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('Walk the doors')).toBeInTheDocument();
    expect(screen.getByText('Scan a token')).toBeInTheDocument();
    expect(screen.queryByText('Go to the Farm')).not.toBeInTheDocument();
  });

  it('starts the clock where the island does, at a first hold (venue voice)', () => {
    renderWithRouter();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByText('Next'));
    expect(
      screen.getByText(
        'Walk a door in the hall below, or scan any token on either chain. Your heat already exists. Your clock on a token starts at your first hold.',
      ),
    ).toBeInTheDocument();
  });

  it('Walk the doors sets localStorage and closes modal', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Walk the doors'));
    expect(localStorage.getItem('tegridy-onboarding-seen')).toBe('1');
    expect(screen.queryByText('Stay Safe')).not.toBeInTheDocument();
  });

  it('Escape key closes modal and sets localStorage', () => {
    // R039: Modal primitive handles Escape internally; the only "close" surfaces
    // the user sees are Go to the Farm, the Farm/Trade nav links, and Escape.
    // There is intentionally no X-close button — the onboarding is treated as
    // a TOS-style explicit-acknowledgment flow.
    renderWithRouter();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(localStorage.getItem('tegridy-onboarding-seen')).toBe('1');
    expect(screen.queryByText('Welcome to memetics.finance')).not.toBeInTheDocument();
  });

  it('renders one step dot per venue step', () => {
    const { container } = renderWithRouter();
    const dots = container.querySelectorAll('.rounded-full.w-2');
    expect(dots.length).toBe(5);
  });

  it('Back button is invisible on step 1', () => {
    renderWithRouter();
    const backBtn = screen.getByText('Back');
    expect(backBtn.className).toContain('invisible');
  });

  it('Back button is visible on step 2', () => {
    renderWithRouter();
    fireEvent.click(screen.getByText('Next'));
    const backBtn = screen.getByText('Back');
    expect(backBtn.className).not.toContain('invisible');
  });

  it('clicking backdrop overlay closes the modal (non-blocking, dismissOnBackdrop=true)', () => {
    // 2026-07-18: onboarding is NON-BLOCKING — a backdrop click (or Escape / Skip) dismisses
    // the welcome so a first-timer can start exploring the hero immediately. close() sets
    // the seen flag so it doesn't reappear.
    const { container } = renderWithRouter();
    const backdrop = container.querySelector('.fixed.inset-0') as HTMLElement;
    fireEvent.click(backdrop);
    expect(localStorage.getItem('tegridy-onboarding-seen')).toBe('1');
    expect(screen.queryByText('Welcome to memetics.finance')).not.toBeInTheDocument();
  });

  it('an invited tour reopens at its first step, however far it was walked before it closed', () => {
    // Answer ten made the TOWELI welcome invited and re-tappable ("Take the tour"),
    // and this component stays mounted across routes. Closing never reset the step,
    // so the second tap opened on whatever step the first visit left behind.
    function InvitedTour() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Take the tour</button>
          <OnboardingModal invited invitedOpen={open} onInvitedClose={() => setOpen(false)} />
        </>
      );
    }
    renderWithProviders(<InvitedTour />);
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('3');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Take the tour'));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow'), 'the tour reopened mid-way').toBe('1');
    expect(screen.getByText('Welcome to memetics.finance')).toBeInTheDocument();
  });

  it('ARRIVAL IDENTITY: the classic farm welcome renders inside the TOWELI bungalow', async () => {
    // The steps array resolves at module scope (voice is stable per document,
    // switching bungalows reloads), so the toweli variant needs a fresh
    // module graph with the choice already stored — same contract as prod.
    // Inside the bungalow means on its own page: the stored room speaks nowhere else.
    localStorage.setItem('tegridy-bungalow', 'toweli');
    window.history.replaceState({}, '', '/toweli');
    vi.resetModules();
    // Import the render helper from the SAME fresh module graph — the reset
    // recreates ThemeContext, and mixing old provider with new consumer
    // throws useTheme's guard.
    const [{ OnboardingModal: ToweliModal }, { renderWithProviders: renderFresh }] =
      await Promise.all([import('./OnboardingModal'), import('../../test-utils/render')]);
    renderFresh(<ToweliModal />);
    // RETIRED 2026-08-31 (owner): the brand word is gone from every room, so
    // the TOWELI tour is titled by its bungalow now. What this still pins is
    // the CONTAINMENT — the toweli welcome is a different document from the
    // venue's, and only one of them renders per voice.
    expect(screen.getByText('Welcome to the TOWELI bungalow')).toBeInTheDocument();
    expect(screen.queryByText('Welcome to memetics.finance')).not.toBeInTheDocument();
  });
});
