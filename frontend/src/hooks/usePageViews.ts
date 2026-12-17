import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { trackPageView } from '../lib/analytics';
import { pageNameOf, sheetViewOf } from '../lib/pageName';

/**
 * The one place a page view is sent (AppLayout): every page under the layout, the home
 * page and the island rooms included, and the sheet when the address opens it. An
 * address counts once it has stood PAGE_SETTLE_MS: a redirect (<Navigate>, an island
 * deep link becoming a sheet) replaces it sooner and is not counted as a visit.
 */
export const PAGE_SETTLE_MS = 100;

function useSettledView(name: string | null): void {
  useEffect(() => {
    if (name === null) return;
    const t = setTimeout(() => trackPageView(name), PAGE_SETTLE_MS);
    return () => clearTimeout(t);
  }, [name]);
}

export function usePageViews(): void {
  const { pathname, search } = useLocation();
  const page = pageNameOf(pathname);
  const sheet = sheetViewOf(search);
  useSettledView(page);
  // Opening the sheet counts it; closing it is no new visit to the page under it.
  useSettledView(sheet ? `${page}?sheet=${sheet}` : null);
}
