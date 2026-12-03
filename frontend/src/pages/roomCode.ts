/**
 * The code a room's page needs before its door may enter the room (BungalowDoor's `page`). On a page change
 * after the tab's first, a page still loading holds the old one on screen (PageSuspense), so the door waits
 * for this code and writes the room only on a render that goes on to commit. Each loader is the same promise
 * its lazy page loads: one import per page.
 */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= load());
}

export const homePageCode = once(() => import('./HomePage'));
export const earnPageCode = once(() => import('./EarnPage'));
/** Earn's pool panel. EarnPage draws it through SectionHost, whose boundary a later page does not have. */
export const farmPageCode = once(() => import('./FarmPage'));

/**
 * The earn room's code: its page and its pool's panel (the train's second review, #1422). A door that waited
 * for EarnPage alone would enter the room and then suspend on FarmPage's code, so a change given up then
 * would leave the room written under the old page.
 */
export const earnRoomCode = once(() => Promise.all([earnPageCode(), farmPageCode()]));
