import React from 'react';

export const PageSkeleton = React.memo(function PageSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      data-route-loading
      aria-live="polite"
      aria-label="Loading page"
      className="flex flex-col items-center justify-center min-h-[60vh] gap-3"
    >
      {/* FX (styles/fx-transitions-loading.css): a comet of light rides the spinner, an aura breathes under it,
          and a blade of light reads the word. Off under reduced motion. */}
      <div data-fx-transitions-loading-orbit="" className="size-8 sm:size-10 md:size-12 rounded-full border-3 border-primary-dim border-t-primary-glow animate-[spin_0.8s_linear_infinite]" />
      <span data-fx-transitions-loading-word="" className="text-primary-glow text-xs sm:text-sm font-mono animate-[skeleton-pulse_1.5s_ease-in-out_infinite]">
        Loading...
      </span>
    </div>
  );
});
