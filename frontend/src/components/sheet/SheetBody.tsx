// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../../lib/solanaPolyfill';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { LpInner } from '../solana/lp/SolanaLpSection';
import { browserLpReaders } from '../solana/lp/readers';
import { useVenueStatus } from '../../hooks/useVenueStatus';
import { SHEET_WAIT, SheetContext, useSheet } from './sheetContext';
import type { SheetKind } from '../../lib/sheet';

// The swap page's own form, in its sheet mode, as the home's card loads it.
const SolanaSwapInner = lazy(() => import('../../pages/SolanaSwapPage').then((m) => ({ default: m.SolanaSwapInner })));

const reading = (kind: SheetKind) => (
  <p role="status" className={`text-white/70 text-[13px] py-3 ${SHEET_WAIT[kind].line}`}>
    Reading the pool…
  </p>
);

/**
 * The sheet's form (island answer twenty-five, build 3), hosting the logic that already
 * exists: Add is the LP section's Add with one coin on the room's own pool, Buy is the swap
 * page's form on SOL to the coin its bungalow row lights, the room's to start (answer twenty-seven),
 * either coin also pickable from the page's lists.
 * Their checks, review and signing are theirs, unchanged.
 */
export default function SheetBody() {
  const sheet = useSheet();
  if (!sheet) return null;
  if (sheet.kind === 'add') return <SheetAdd />;
  return (
    <Suspense fallback={reading('buy')}>
      <SolanaSwapInner sheet />
    </Suspense>
  );
}

/** As the home's LP card: the form waits for the venue's read, as on /pools. */
function SheetAdd() {
  const sheet = useSheet()!;
  const readers = useMemo(() => browserLpReaders(), []);
  const { status, retry } = useVenueStatus();
  // The room's own pool is searched while the venue is read, not after (island answer forty §6 B):
  // the form below takes that search when it opens. Nothing is shown from it until the venue reads live.
  const homeMint = sheet.all ? undefined : sheet.room?.address;
  const homePool = sheet.all ? undefined : sheet.room?.venueSolPool;
  useEffect(() => {
    if (readers && homeMint && homePool) readers.prime?.(homeMint, homePool);
  }, [readers, homeMint, homePool]);
  // Every pool: /pools' own forms (the finder with Open a pool, your positions with Remove and Claim fees), and none
  // of its lists or reading. Drawn outside the sheet's drawing, so each form is its page form with all its controls.
  if (sheet.all && readers && status?.kind === 'live') {
    return (
      <SheetContext.Provider value={null}>
        <div data-testid="sheet-every-pool">
          <LpInner readers={readers} module />
        </div>
      </SheetContext.Provider>
    );
  }
  const mint = sheet.room?.address;
  const pool = sheet.room?.venueSolPool;
  if (!readers || (!sheet.all && (!mint || !pool))) return null;
  if (status?.kind === 'live' && mint && pool) return <LpInner readers={readers} home={{ mint, pool }} />;
  if (status === null) return reading('add');
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] py-3" data-testid="sheet-lp-unread">
      <p className="text-white/80">{status.kind === 'unreadable' ? 'The pool could not be read just now.' : 'The pool is not open right now.'}</p>
      {status.kind === 'unreadable' && (
        <button type="button" onClick={retry} className="min-h-[44px] underline underline-offset-4" style={{ color: 'var(--color-kyle)' }}>
          Try again
        </button>
      )}
    </div>
  );
}
