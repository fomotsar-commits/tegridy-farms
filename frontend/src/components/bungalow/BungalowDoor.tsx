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
 * Makes `id` the active skin; returns whether it wrote. The venue's door is open
 * when NO bungalow is active, a room's when its own id is. ?bungalow= goes first
 * (the query outranks storage, and the door is the choice). A blocked write
 * leaves the current skin.
 */
function enterDoor(id: string): boolean {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.has('bungalow')) {
      u.searchParams.delete('bungalow');
      window.history.replaceState(window.history.state, '', u);
    }
  } catch { /* no URL API: the stored choice decides */ }
  const isVenue = id === VENUE_ID;
  if (!isVenue && !BUNGALOWS.some((b) => b.id === id && b.live)) return false;
  const activeId = getActiveBungalow()?.id ?? null;
  if (isVenue ? activeId === null : activeId === id) return false;
  return setActiveBungalow(id);
}

/**
 * A bungalow's front door (memetics.finance/<id>), and `/` as the venue's own.
 * The skin changes in place: written on the first render, so the children render
 * in the new room, and announced after commit, so the nav re-reads before paint.
 * A bungalow that is not live renders its landing.
 *
 * `page`: the code of the page it holds. On a later page change the router keeps the old page on
 * screen until the new one's code is here (PageSuspense, answer forty §6 D), so a render then may
 * never commit: a change given up meanwhile would leave the room written and the old room on screen.
 * The door waits for that code first, and writes only on a render that goes on to commit. The tab's
 * first page has a boundary of its own, which commits at once, and enters on its first render.
 */
export function BungalowDoor({ id, page, children }: { id: string; page?: () => Promise<unknown>; children: ReactNode }) {
  // Settled once, as the door mounts: a door already standing never moves under a gate (that would draw it again).
  const [waits] = useState(() => page !== undefined && pageMounted());
  if (!waits || !page) return <Door id={id}>{children}</Door>;
  const Gate = gateFor(page);
  return (
    <Gate>
      <Door id={id}>{children}</Door>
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

function Door({ id, children }: { id: string; children: ReactNode }) {
  useState(() => enterDoor(id));
  useLayoutEffect(() => {
    announceActiveBungalow();
  }, [id]);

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
