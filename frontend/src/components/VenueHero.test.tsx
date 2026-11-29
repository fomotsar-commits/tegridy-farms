/**
 * The venue's own hero. The H1 is title, <br />, line, and a <br> is not text, so the H1
 * test reads textContent: it sees the join exactly, as a screen reader or an unfurl does.
 * The launch floor is read (heatLaunchFloor) and the tier word beside it derived, never
 * typed: at 123 no tier is named, at 300 the sentence says Builder.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The instrument is element B's and has its own suite; here it would only drag
// in wagmi and a network read that this test is not about. It records what the
// hero hands it, which is the half of the first-frame handoff that lives here.
const card = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('./HeatCard', () => ({
  HeatCard: (props: Record<string, unknown>) => {
    card.props = props;
    return null;
  },
}));

const { VenueHero } = await import('./VenueHero');
const { setFirstFrameDraft, setFirstFrameFocus, peekFirstFrameDraft, clearFirstFrameDraft } = await import(
  '../lib/firstFrameDraft'
);

function mount(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <VenueHero />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  clearFirstFrameDraft();
  card.props = null;
});

describe('the title (ruling 3)', () => {
  it('reads MEMETICS.FINANCE with no period, and a real space before the line', () => {
    mount();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent).toBe('MEMETICS.FINANCE Held time counts here.');
  });

  it('keeps the sentence its own period: only the domain lost one', () => {
    mount();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent?.endsWith('Held time counts here.')).toBe(true);
    expect(h1.textContent).not.toContain('FINANCE.');
  });
});

describe('the launch floor sentence (ruling 4)', () => {
  it('names no tier when the floor sits between rungs', () => {
    vi.stubEnv('VITE_HEAT_LAUNCH_FLOOR', '123');
    const { container } = mount();
    expect(screen.getByText('The launch door opens at 123 degrees.')).toBeTruthy();
    // tierFor(123) is Resident, because a floor BETWEEN rungs still sits above
    // one. That is exactly the word that must not appear beside 123.
    expect(container.textContent).not.toMatch(/you reach/);
  });

  it('names the tier the floor sits exactly on, derived and never typed', () => {
    vi.stubEnv('VITE_HEAT_LAUNCH_FLOOR', '300');
    const { container } = mount();
    expect(
      screen.getByText('At 300 degrees you reach Builder, the tier that may plant a launch here.'),
    ).toBeTruthy();
    expect(container.textContent).not.toContain('reach Resident');
  });

  it('reads today’s sentence at the default floor', () => {
    mount();
    expect(
      screen.getByText('At 80 degrees you reach Resident, the tier that may plant a launch here.'),
    ).toBeTruthy();
  });
});

describe('the explainer is the island paragraph opening', () => {
  it('carries exactly its first two sentences, and no sum', () => {
    const { container } = mount();
    expect(
      screen.getByText(
        'Heat counts your warm days: every day you hold, weighted by size and by the coin. Your deepest room sets your heat; every other room adds a quarter of its own, so breadth amplifies depth and never replaces it.',
      ),
    ).toBeTruthy();
    expect(container.textContent).not.toMatch(
      /added together|read per token|as a share of its supply|a fresh bag starts cold|Degrees are the temperature/,
    );
  });

  it('says one person, every wallet, under the instrument', () => {
    const { container } = mount();
    expect(screen.getByText('One person, every wallet: linked wallets read as a single flame.').tagName).toBe('P');
    expect(container.textContent).not.toMatch(/measured per wallet|clock at the move/);
  });
});

// ANSWER TEN, RULING 2: WHAT WAS TYPED BEFORE THE HERO EXISTED.
//
// The first version took the draft inside a useState initializer and was covered only
// by a test of the store itself. In a production build it never worked once: the home
// page's first render suspends, React throws that render away, and the retry found
// the draft already taken. The first test below is that failure, reproduced.
describe('the address typed before the hero arrived (ruling 2)', () => {
  it('reaches the field even when the first render is thrown away by a suspension', async () => {
    setFirstFrameDraft('0xd71caf9f');
    setFirstFrameFocus(true);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let ready = false;
    function SuspendsOnce() {
      if (!ready) throw pending.then(() => { ready = true; });
      return null;
    }
    render(
      <MemoryRouter>
        <Suspense fallback={<p>fallback</p>}>
          <VenueHero />
          <SuspendsOnce />
        </Suspense>
      </MemoryRouter>,
    );
    await act(async () => { release(); await pending; });
    await screen.findByRole('heading', { level: 1 });

    expect(card.props?.initialDraft, 'the typed address did not survive the discarded render').toBe('0xd71caf9f');
    expect(card.props?.focusField).toBe(true);
    // Put in the field, never read: nobody submitted it.
    expect(card.props?.initialAddress).toBeNull();
    // And gone once the hero has it, so no later visit brings it back.
    expect(peekFirstFrameDraft().value).toBeNull();
  });

  it('reads a shared ?heat= link on arrival, which a draft is not', () => {
    mount('/?heat=0xd71caf9fdbbd3dd7f974431edf7f9f2c7ba8f93a');
    expect(card.props?.initialAddress).toBe('0xd71caf9fdbbd3dd7f974431edf7f9f2c7ba8f93a');
    expect(card.props?.initialDraft).toBeNull();
    expect(card.props?.focusField).toBe(false);
  });
});

// Owner, 2026-11-14: "all these functions missing from when youre in no specific bungalow".
// A room's hero has Trade, Add, Stake, Scan, Marketplace and NFT loans; the venue's had none.
const { BAR_NAV, NFT_FINANCE_LIVE } = await import('../lib/navConfig');

describe("the venue's doors, a room's doors with no coin named", () => {
  const barTo = (label: string) => BAR_NAV.find((w) => w.label === label)?.to;

  it('shows every door a room shows, in the room order', () => {
    mount();
    const doors = screen.getByRole('navigation', { name: 'Island actions' });
    const names = Array.from(doors.querySelectorAll('a')).map((a) => a.textContent);
    expect(names).toEqual(['Trade', 'Add', 'Stake', 'Scan', 'Marketplace', ...(NFT_FINANCE_LIVE ? ['NFT loans'] : [])]);
  });

  it('opens what the top bar opens for Trade, Add and Stake, so a door and its word never part', () => {
    mount();
    expect(screen.getByRole('link', { name: 'Trade' }).getAttribute('href')).toBe(barTo('Swap'));
    expect(screen.getByRole('link', { name: 'Add' }).getAttribute('href')).toBe(barTo('Add'));
    expect(screen.getByRole('link', { name: 'Stake' }).getAttribute('href')).toBe(barTo('Earn'));
  });

  // Island answer forty, §3 piece 2: the bar's Add opens the floor of the coin the connected wallet holds,
  // and the hero's Add door is the same door.
  it('Add opens the floor of the coin the connected wallet holds, as the bar’s word does', async () => {
    const { setLastReading } = await import('../lib/heat/heatStore');
    const { setSolanaSurface } = await import('../lib/solanaSurface');
    const { BAYLA_MINT } = await import('../lib/bungalows');
    const wallet = 'Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd';
    const hand = {};
    setSolanaSurface(hand, { open: () => undefined, address: wallet, connecting: false });
    setLastReading({
      address: wallet, degrees: 42, tier: 'Observer', isCold: false, heldSinceUnix: 1, asOfUnix: 2, tokenCount: 1, observedAt: 2, xHandle: null, daysToNextTier: null, daysToPlant: null,
      breakdown: [{ tokenAddress: BAYLA_MINT, chain: 'solana', name: 'Bayla', symbol: 'BAYLA', degrees: 42, firstSeenAtUnix: 1, lastTransferAtUnix: 1, retired: false, roomRank: null, roomHolders: null }],
    });
    try {
      mount();
      expect(screen.getByRole('link', { name: 'Add' }).getAttribute('href')).toBe('/bayla?sheet=add');
    } finally {
      setLastReading(null);
      setSolanaSurface(hand, null);
    }
  });

  it('sends Scan, Marketplace and NFT loans where a room sends them', () => {
    mount();
    expect(screen.getByRole('link', { name: 'Scan' }).getAttribute('href')).toBe('/scan');
    expect(screen.getByRole('link', { name: 'Marketplace' }).getAttribute('href')).toBe('/nakamigos');
    if (NFT_FINANCE_LIVE) expect(screen.getByRole('link', { name: 'NFT loans' }).getAttribute('href')).toBe('/nft-finance');
  });

  it('draws every door as an outline: Read Heat stays the hero’s one filled button', () => {
    mount();
    const doors = screen.getByRole('navigation', { name: 'Island actions' });
    for (const a of Array.from(doors.querySelectorAll('a'))) {
      expect(a.style.background, `${a.textContent} is filled`).toBe('rgba(0, 0, 0, 0.72)');
      expect(a.style.border, `${a.textContent} has no outline`).toMatch(/^1px solid rgba\(/);
    }
  });
});
