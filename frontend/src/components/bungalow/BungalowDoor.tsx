import { lazy, Suspense, useLayoutEffect, useState, type ComponentType, type ReactNode } from 'react';
import {
  announceActiveBungalow,
  BUNGALOWS,
  getActiveBungalow,
  setActiveBungalow,
} from '../../lib/bungalows';
import { LotFrame } from '../DoorFrame';
import { pageMounted } from '../../lib/pageMounted';

// Lazy so the entry chunk, which imports this door, does not carry the landing.
const BungalowDoorLanding = lazy(() =>
  import('./BungalowDoorLanding').then((m) => ({ default: m.BungalowDoorLanding })),
);

/** The no-bungalow choice: resolves to no bungalow, yet `hasChosenBungalow()` reads true. */
export const VENUE_ID = 'venue';

/**
 * Whether entering `id` changes the stored skin. The venue's door is open when NO bungalow is
 * active, a room's when its own id is; a bungalow that is not live changes nothing (its landing).
 */
function switchesRoom(id: string): boolean {
  const isVenue = id === VENUE_ID;
  if (!isVenue && !BUNGALOWS.some((b) => b.id === id && b.live)) return false;
  const activeId = getActiveBungalow()?.id ?? null;
  return isVenue ? activeId !== null : activeId !== id;
}

/**
 * Makes `id` the active skin; returns whether it wrote. ?bungalow= goes first (the query
 * outranks storage, and the door is the choice). A blocked write leaves the current skin.
 */
function enterDoor(id: string): boolean {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.has('bungalow')) {
      u.searchParams.delete('bungalow');
      window.history.replaceState(window.history.state, '', u);
    }
  } catch { /* no URL API: the stored choice decides */ }
  if (!switchesRoom(id)) return false;
  return setActiveBungalow(id);
}

/**
 * A bungalow's front door (memetics.finance/<id>), and `/` as the venue's own.
 * The skin changes in place, and the page it holds is drawn in the new room on its first render.
 * A bungalow that is not live renders its landing.
 *
 * The tab's first page writes the room on its first render: that render always commits (there is
 * no page to keep and no change to give up), and its page's boundary, under the door, holds its first
 * frame while the code arrives. On a later page change a render may never commit (the change given
 * up, or paused by React while the page being left draws again), and a room written then would be
 * read by a page that never entered it (the train's fourth review, #1422). So a later door that
 * changes the room draws nothing on its first render; its commit writes the room and announces it,
 * and its page is drawn at once, before the browser paints, in the new room.
 *
 * `page`: the code of the page it holds. On a later page change the router keeps the old page on
 * screen until the new one's code is here (PageSuspense, answer forty §6 D). The door waits for that
 * code first, so the page it draws after its commit has its code and is drawn at once.
 */
export function BungalowDoor({ id, page, children }: { id: string; page?: () => Promise<unknown>; children: ReactNode }) {
  // Settled once, as the door mounts: a door already standing never moves under a gate (that would draw it again).
  const [later] = useState(pageMounted);
  if (!later || !page) return <Door id={id} later={later}>{children}</Door>;
  const Gate = gateFor(page);
  return (
    <Gate>
      <Door id={id} later>{children}</Door>
    </Gate>
  );
}

// One gate per page's code, lazy as the page itself is: what it holds is drawn once that code is here.
const gates = new WeakMap<() => Promise<unknown>, ComponentType<{ children: ReactNode }>>();
function gateFor(page: () => Promise<unknown>): ComponentType<{ children: ReactNode }> {
  let gate = gates.get(page);
  if (!gate) {
    gate = lazy(() => page().then(() => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> })));
    gates.set(page, gate);
  }
  return gate;
}

function Door({ id, later, children }: { id: string; later: boolean; children: ReactNode }) {
  // The tab's first page: written now, and drawn on this render. A later page: drawn at once when the room is
  // already the one stored, otherwise once its commit has written it.
  const [entered, setEntered] = useState(() => (later ? !switchesRoom(id) : (enterDoor(id), true)));
  useLayoutEffect(() => {
    // The first page entered on its render; a later one enters now, on its commit.
    if (later) enterDoor(id);
    announceActiveBungalow();
    // The page is drawn in the room just written (a blocked write: in the current one), before paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the room is written on commit, and the page must read it on its first render
    setEntered(true);
  }, [id, later]);

  if (!entered) return null;
  const bungalow = BUNGALOWS.find((b) => b.id === id);
  if (bungalow && !bungalow.live) {
    // The open lot (no address: the landing heads it with the lot's words) holds its
    // static frame while the landing's chunk arrives, so its heading never leaves.
    return (
      <Suspense fallback={bungalow.address ? null : <LotFrame />}>
        <BungalowDoorLanding bungalow={bungalow} />
      </Suspense>
    );
  }
  return <>{children}</>;
}
