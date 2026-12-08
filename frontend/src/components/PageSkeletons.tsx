import React from 'react';

// FX (styles/fx-transitions-loading.css): `data-fx-transitions-loading-skel` lets one light pass over every
// bar at once; `data-fx-transitions-loading-trace` runs light round each card's edge while the page is built.
// Attributes only: every class, inline style and word below is as it was. Off under reduced motion.

/** Swap page skeleton — token inputs, route info, button.
 *  F52 (T11): mirror TradePage's shell — the full-bleed dark backdrop, the
 *  -mt-14 pull-under-nav, the min-h-screen, and the max-w-[600px] pt-20
 *  container — so the Suspense window doesn't flash a dark void with a stray
 *  divider / ghost footer peeking through a too-short, off-width column. */
export const SwapSkeleton = React.memo(function SwapSkeleton() {
  return (
    <div role="status" aria-busy="true" data-route-loading aria-live="polite" aria-label="Loading swap" data-fx-transitions-loading-skel="" className="-mt-14 relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }} />
      <div className="relative z-10 max-w-[600px] mx-auto px-4 md:px-6 pt-20 pb-28 md:pb-12 space-y-4">
        <div className="skeleton h-6 w-32 mb-6" />
        {/* From input */}
        <div data-fx-transitions-loading-trace="" className="rounded-xl p-4 space-y-3" style={{ background: 'var(--color-purple-08)' }}>
          <div className="flex justify-between">
            <div className="skeleton h-4 w-16" />
            <div className="skeleton h-4 w-24" />
          </div>
          <div className="flex justify-between items-center">
            <div className="skeleton h-10 w-40" />
            <div className="skeleton h-10 w-24 rounded-lg" />
          </div>
        </div>
        {/* Arrow */}
        <div className="flex justify-center"><div className="skeleton h-8 w-8 rounded-full" /></div>
        {/* To input */}
        <div data-fx-transitions-loading-trace="" className="rounded-xl p-4 space-y-3" style={{ background: 'var(--color-purple-08)' }}>
          <div className="flex justify-between">
            <div className="skeleton h-4 w-16" />
            <div className="skeleton h-4 w-24" />
          </div>
          <div className="flex justify-between items-center">
            <div className="skeleton h-10 w-40" />
            <div className="skeleton h-10 w-24 rounded-lg" />
          </div>
        </div>
        {/* Route info */}
        <div className="space-y-2">
          <div className="skeleton h-4 w-full" />
          <div className="skeleton h-4 w-3/4" />
        </div>
        {/* Button */}
        <div className="skeleton h-12 w-full rounded-xl" />
      </div>
    </div>
  );
});

/** Farm page skeleton — stats row, staking card, pool cards */
export const FarmSkeleton = React.memo(function FarmSkeleton() {
  return (
    <div role="status" aria-busy="true" data-route-loading aria-live="polite" aria-label="Loading farm" data-fx-transitions-loading-skel="" className="page-column mx-auto pt-8 px-4 space-y-6">
      <div className="skeleton h-8 w-48 mb-2" />
      <div className="skeleton h-5 w-64 mb-6" />
      {/* Stats row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[1,2,3,4].map(i => (
          <div key={i} data-fx-transitions-loading-trace="" className="rounded-xl p-4 space-y-2" style={{ background: 'var(--color-purple-06)' }}>
            <div className="skeleton h-3 w-16" />
            <div className="skeleton h-6 w-24" />
          </div>
        ))}
      </div>
      {/* Staking card */}
      <div data-fx-transitions-loading-trace="" className="rounded-xl p-6 space-y-4" style={{ background: 'var(--color-purple-06)', border: '1px solid var(--color-purple-12)' }}>
        <div className="skeleton h-6 w-32" />
        <div className="skeleton h-12 w-full rounded-lg" />
        <div className="grid grid-cols-4 gap-2">
          {[1,2,3,4].map(i => <div key={i} className="skeleton h-10 rounded-lg" />)}
        </div>
        <div className="skeleton h-12 w-full rounded-xl" />
      </div>
      {/* Pool cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[1,2].map(i => (
          <div key={i} data-fx-transitions-loading-trace="" className="rounded-xl p-5 space-y-3" style={{ background: 'var(--color-purple-06)', border: '1px solid var(--color-purple-12)' }}>
            <div className="flex items-center gap-3">
              <div className="skeleton h-10 w-10 rounded-full" />
              <div className="skeleton h-5 w-32" />
            </div>
            <div className="skeleton h-4 w-full" />
            <div className="skeleton h-4 w-3/4" />
          </div>
        ))}
      </div>
    </div>
  );
});

/** Dashboard page skeleton — stat grid, chart area */
export const DashboardSkeleton = React.memo(function DashboardSkeleton() {
  return (
    <div role="status" aria-busy="true" data-route-loading aria-live="polite" aria-label="Loading dashboard" data-fx-transitions-loading-skel="" className="page-column mx-auto pt-8 px-4 space-y-6">
      <div className="skeleton h-8 w-48 mb-6" />
      {/* Stats grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[1,2,3,4,5,6,7,8].map(i => (
          <div key={i} data-fx-transitions-loading-trace="" className="rounded-xl p-4 space-y-2" style={{ background: 'var(--color-purple-06)' }}>
            <div className="skeleton h-3 w-20" />
            <div className="skeleton h-7 w-28" />
          </div>
        ))}
      </div>
      {/* Chart area */}
      <div data-fx-transitions-loading-trace="" className="rounded-xl p-4" style={{ background: 'var(--color-purple-06)', border: '1px solid var(--color-purple-12)' }}>
        <div className="skeleton h-4 w-24 mb-4" />
        <div className="skeleton h-[300px] w-full rounded-lg" />
      </div>
    </div>
  );
});
