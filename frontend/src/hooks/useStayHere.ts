import type { MouseEvent } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** The browser's history slot this entry sits in: the router writes it into every entry it makes. */
function slot(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : null;
}

/**
 * A change on its way has already written its history entry: the router pushes it at the press and draws the
 * page once its code is here (PageSuspense.tsx). This steps back to the page on screen through history, so Back
 * after it is never this page again. False when no other entry is ahead: nothing on its way, a change that
 * replaced this page's own entry, or a router with no browser history.
 */
function useStepBack(): () => boolean {
  const navigate = useNavigate();
  const { key } = useLocation();
  const here = useRef<number | null>(null);
  useLayoutEffect(() => {
    here.current = slot();
  }, [key]);
  return () => {
    const now = slot();
    if (here.current === null || now === null || now === here.current) return false;
    void navigate(here.current - now);
    return true;
  };
}

/**
 * A press on the tab already lit (island answer forty §6 D): it goes nowhere new, but takes back a change on its
 * way. Through history when that change wrote an entry; else the address on screen, replaced (useNewPageKey keys
 * on the path, so the page does not move).
 */
export function useStayHere(): () => void {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  const stepBack = useStepBack();
  return () => {
    if (!stepBack()) void navigate(`${pathname}${search}${hash}`, { replace: true });
  };
}

/** A plain press on a link to the page on screen takes back a change on its way, as the lit tab does. */
export function useOwnLinkPress(): (to: string, e: MouseEvent) => void {
  const { pathname, search, hash } = useLocation();
  const stepBack = useStepBack();
  return (to, e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (to === `${pathname}${search}${hash}` && stepBack()) e.preventDefault();
  };
}
