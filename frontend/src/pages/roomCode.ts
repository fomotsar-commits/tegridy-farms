import { createElement, use, type ComponentType } from 'react';

/**
 * The code a room's page needs before its door may enter the room (BungalowDoor's `page`). On a page change
 * after the tab's first, a page still loading holds the old one on screen (PageSuspense), so the door waits
 * for this code and writes the room only on a render that goes on to commit. Each loader is the same promise
 * its page loads (`pageFrom`): one import per page.
 */
export interface Once<T> {
  (): Promise<T>;
  /** What it brought, once it has; undefined until then. */
  now(): T | undefined;
}
export function once<T>(load: () => Promise<T>): Once<T> {
  let p: Promise<T> | null = null;
  let got: { value: T } | null = null;
  const run = () =>
    (p ??= load().then((value) => {
      got = { value };
      return value;
    }));
  return Object.assign(run, { now: () => got?.value });
}

/**
 * A page drawn from `code`, as React.lazy would draw it, except that once its code is here it is drawn on its
 * first render. React.lazy waits a tick on a first render even then, so a door that entered its room on that
 * render would have written the room on a render that a change given up meanwhile never commits (the train's
 * third review, #1422). Until its code is here, it waits for it as React.lazy does.
 * Never hand one of these loaders to React.lazy as well: React 19.3.1 spins forever on a lazy whose promise it
 * has already seen settle, as `use` here and a first lazy both mark it.
 */
export function pageFrom<P extends object>(code: Once<{ default: ComponentType<P> }>): ComponentType<P> {
  return function Page(props: P) {
    const page = code.now() ?? use(code());
    return createElement(page.default, props);
  };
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
