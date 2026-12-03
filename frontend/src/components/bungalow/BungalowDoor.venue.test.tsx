// A door changes the skin in place: it writes the choice during its own render,
// paints its children on that same render, announces after commit, and never
// reloads. The venue's door is open when NO bungalow is active, the inverse of
// a room's `activeId === id`; conflating the two would switch the front page on
// every visit, so those no-switch cases are pinned as hard as the switches.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startTransition, Suspense, use } from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { BungalowDoor, DoorKeeper, VENUE_ID } from './BungalowDoor';
import { BUNGALOW_STORAGE_KEY, BUNGALOWS, subscribeActiveBungalow } from '../../lib/bungalows';
import { markPageMounted, resetPageMountedForTests } from '../../lib/pageMounted';

const reload = vi.fn();
const assign = vi.fn();
let realLocation: Location;
const liveId = BUNGALOWS.find((b) => b.live && b.id !== 'toweli' && b.id !== 'bayla')!.id;
const secondId = BUNGALOWS.find((b) => b.live && b.id !== liveId && b.id !== 'bayla')!.id;

beforeEach(() => {
  reload.mockClear();
  assign.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  realLocation = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { href: 'http://localhost/', search: '', pathname: '/', reload, assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: realLocation });
  vi.restoreAllMocks();
});

/** Renders a door and records what its home read from storage on each render. */
function renderDoor(id: string) {
  const seen: (string | null)[] = [];
  function Home() {
    seen.push(localStorage.getItem(BUNGALOW_STORAGE_KEY));
    return <div data-testid="home">home</div>;
  }
  const view = render(
    <BungalowDoor id={id}>
      <Home />
    </BungalowDoor>,
  );
  return { ...view, seen };
}

/** Renders a door while listening to the skin store. */
function renderDoorListening(id: string) {
  const heard = vi.fn();
  const unsubscribe = subscribeActiveBungalow(heard);
  try {
    return { ...renderDoor(id), heard };
  } finally {
    unsubscribe();
  }
}

function expectOpenedInPlace(door: { seen: (string | null)[] }, stored: string) {
  expect(reload, 'a door never reloads the document').not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(stored);
  expect(screen.getByTestId('home')).toBeTruthy();
  expect(door.seen[0], 'the home renders under the new skin on its first render').toBe(stored);
}

describe('a door switches the skin in place', () => {
  it('the venue door clears a stored room and renders home on the same render', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    expectOpenedInPlace(renderDoor(VENUE_ID), VENUE_ID);
  });

  it('a room door switches away from the venue', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, VENUE_ID);
    expectOpenedInPlace(renderDoor(liveId), liveId);
  });

  it('a room door switches away from another room', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    expectOpenedInPlace(renderDoor(liveId), liveId);
  });

  it('a cold arrival at a room door writes the choice and renders home once', () => {
    const door = renderDoor('bayla');
    expectOpenedInPlace(door, 'bayla');
    expect(door.seen).toEqual(['bayla']);
  });

  it('a switch is announced to the skin store after commit', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const door = renderDoorListening(VENUE_ID);
    expect(door.heard).toHaveBeenCalled();
    expect(door.seen[0]).toBe(VENUE_ID);
  });

  it('a door strips a crafted ?bungalow= so the door stays the choice', () => {
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { href: 'http://localhost/bayla?bungalow=toweli', search: '?bungalow=toweli', pathname: '/bayla', reload, assign },
    });
    renderDoor('bayla');
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(String(replaceState.mock.calls[0]![2])).toBe('http://localhost/bayla');
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a door that is already open writes nothing', () => {
  it('a first-time visitor at the venue door', () => {
    renderDoor(VENUE_ID);
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBeNull();
    expect(screen.getByTestId('home')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a visitor already carrying the venue sentinel', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, VENUE_ID);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    renderDoor(VENUE_ID);
    expect(setItem).not.toHaveBeenCalledWith(BUNGALOW_STORAGE_KEY, expect.anything());
    expect(screen.getByTestId('home')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a stored id that is not a live bungalow is already the venue', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'not-a-bungalow');
    renderDoor(VENUE_ID);
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('not-a-bungalow');
    expect(screen.getByTestId('home')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a room door whose skin is already active', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, liveId);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    renderDoor(liveId);
    expect(setItem).not.toHaveBeenCalledWith(BUNGALOW_STORAGE_KEY, expect.anything());
    expect(screen.getByTestId('home')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('blocked storage cannot loop', () => {
  it('renders home under the current skin when the write fails', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    renderDoor(liveId);
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
    expect(screen.getByTestId('home')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('the sentinel cannot collide with a resident', () => {
  // A bungalow with the id 'venue' would make `/` render that bungalow.
  it('no registry bungalow claims the venue id', () => {
    expect(BUNGALOWS.map((b) => b.id)).not.toContain(VENUE_ID);
  });
});

// The train's review (#1422): a page change keeps the old page on screen while the new one's code arrives
// (PageSuspense, answer forty §6 D), so a door rendered then may never commit: a change given up meanwhile
// would leave the room written and the old room on screen. On a later page the door waits for its page's
// code first, and enters the room only on a render that goes on to commit.
describe('a door on a later page change enters its room only once its page can be drawn', () => {
  afterEach(() => resetPageMountedForTests());

  const door = (page: () => Promise<unknown>) => (
    <Suspense fallback={<p data-testid="old-page">old page</p>}>
      <BungalowDoor id={liveId} page={page}>
        <div data-testid="home">home</div>
      </BungalowDoor>
    </Suspense>
  );

  it('writes nothing while its page’s code is on its way, then enters and draws it', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    markPageMounted();
    let arrive: () => void = () => undefined;
    const code = new Promise<void>((r) => (arrive = r));
    render(door(() => code));
    expect(screen.getByTestId('old-page')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
    await act(async () => arrive());
    expect(await screen.findByTestId('home')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
  });

  it('a change given up before its page’s code arrives leaves the room it found', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    markPageMounted();
    const view = render(door(() => new Promise<void>(() => undefined)));
    view.unmount();
    await act(async () => undefined);
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
  });

  it('the tab’s first page enters on its first render, as before: its own boundary commits at once', () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    render(door(() => new Promise<void>(() => undefined)));
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
  });
});

// The train's fourth review (#1422): a page change can still be given up after the door's render (React pauses a
// long render between components, and a change taken back or another page pressed meanwhile replaces it). The door
// wrote the room on that render, which never commits: the next page change committed puts back the room it found.
describe('a door whose render never commits leaves the room it found', () => {
  const never = new Promise<void>(() => undefined);
  /** Under the door: a page that cannot be drawn yet, so the render the door wrote on never commits. */
  function Stuck() {
    use(never);
    return null;
  }

  /** The app's shape: the routes, then the keeper after them. `go` changes the page as the router does, in a transition. */
  function renderApp(at: string) {
    let navigate: ((to: string) => void) | null = null;
    function Hands() {
      navigate = useNavigate();
      return null;
    }
    render(
      <MemoryRouter initialEntries={[at]}>
        <Hands />
        <Suspense fallback={<p data-testid="fallback">loading</p>}>
          <Routes>
            <Route path="/before" element={<p data-testid="before">before</p>} />
            <Route path="/elsewhere" element={<p data-testid="elsewhere">elsewhere</p>} />
            <Route path="/stuck" element={<BungalowDoor id={liveId}><Stuck /></BungalowDoor>} />
            <Route path="/stuck-too" element={<BungalowDoor id={secondId}><Stuck /></BungalowDoor>} />
            <Route path="/room" element={<BungalowDoor id={liveId}><p data-testid="room">room</p></BungalowDoor>} />
          </Routes>
        </Suspense>
        <DoorKeeper />
      </MemoryRouter>,
    );
    return async (to: string) => act(async () => startTransition(() => navigate!(to)));
  }

  it('a change taken back after the door’s render: the room it found is put back, and the skin re-read', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const go = renderApp('/before');
    await go('/stuck');
    // The door has rendered and written; its page cannot be drawn, so the old page stays.
    expect(screen.getByTestId('before')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
    const heard = vi.fn();
    const unsubscribe = subscribeActiveBungalow(heard);
    try {
      await go('/before');
    } finally {
      unsubscribe();
    }
    expect(screen.getByTestId('before')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
    expect(heard).toHaveBeenCalled();
  });

  it('two changes given up in a row: the room from before the first is put back', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const go = renderApp('/before');
    await go('/stuck');
    await go('/stuck-too');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(secondId);
    await go('/before');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('bayla');
  });

  it('a first visit’s change given up: no choice is left behind', async () => {
    const go = renderApp('/before');
    await go('/stuck');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
    await go('/elsewhere');
    expect(screen.getByTestId('elsewhere')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBeNull();
  });

  it('a choice written since by anything else is left as it is', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const go = renderApp('/before');
    await go('/stuck');
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'toweli');
    await go('/before');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe('toweli');
  });

  it('a door that commits keeps its room through every later page change', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const go = renderApp('/before');
    await go('/room');
    expect(screen.getByTestId('room')).toBeTruthy();
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
    await go('/elsewhere');
    await go('/before');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
  });

  it('a door entered after one given up keeps its own room', async () => {
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    const go = renderApp('/before');
    await go('/stuck');
    await go('/room');
    expect(screen.getByTestId('room')).toBeTruthy();
    await go('/elsewhere');
    expect(localStorage.getItem(BUNGALOW_STORAGE_KEY)).toBe(liveId);
  });
});
