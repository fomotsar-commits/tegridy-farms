import { useEffect } from 'react';

// Whether a page of this tab has been mounted: PageSuspense marks it once the tab's first page commits.
let mounted = false;

export function pageMounted(): boolean {
  return mounted;
}

export function markPageMounted(): void {
  mounted = true;
}

/** Tests only: back to a tab that has drawn no page yet. */
export function resetPageMountedForTests(): void {
  mounted = false;
}

/** The layout's: once it has drawn any page, one with PageSuspense or not (the 404 has none), later pages are held. */
export function useMarksPagesMounted(): void {
  useEffect(() => markPageMounted(), []);
}
