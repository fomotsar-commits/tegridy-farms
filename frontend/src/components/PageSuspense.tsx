import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { markPageMounted, pageMounted } from '../lib/pageMounted';

/**
 * A page whose code may still be on its way (island answer forty §6 D). The tab's first page draws its
 * `fallback` (its first frame, its skeleton) until the code arrives. A page mounted later has no boundary
 * of its own: the router applies each navigation as a transition, so React keeps the old page on screen
 * (AppLayout's one boundary) until the new one's code is all here, and the new one arrives whole. A
 * boundary mounted by the navigation itself would show its fallback at once: the bars over an empty screen.
 */
export function PageSuspense({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  const [own] = useState(() => !pageMounted());
  useEffect(() => markPageMounted(), []);
  return own ? <Suspense fallback={fallback}>{children}</Suspense> : <>{children}</>;
}
