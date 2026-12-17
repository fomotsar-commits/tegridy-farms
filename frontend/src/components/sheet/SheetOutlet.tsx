import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { holdSheetOutlet, useSheetOpen, useSheetOutletHead } from '../../lib/sheetStore';
import { SHEET_WAIT, SheetContext, type SheetPlace } from './sheetContext';
import { SheetBaylaRow } from './SheetBaylaRow';
import { ModuleNetworkProvider } from '../layout/moduleNetwork';

// The forms themselves, in the Solana chunk: an outlet is cheap to mount on any Solana section.
const SheetBody = lazy(() => import('./SheetBody'));

/**
 * Draws the open sheet's form, inside the Solana connection it is mounted in, into the sheet's
 * frame (lib/sheetStore.ts). A page's own Solana section mounts one (`page`), so the sheet
 * signs with the page's one connection; the sheet's own connection mounts the other kind,
 * which draws only where no page outlet is mounted.
 */
export function SheetBodyOutlet({ page = true }: { page?: boolean }) {
  const [token] = useState(() => Symbol('sheet-outlet'));
  useEffect(() => (page ? holdSheetOutlet(token) : undefined), [page, token]);
  const head = useSheetOutletHead();
  const open = useSheetOpen();
  // Bumped by `reopen`: the form is drawn afresh on the same coin (SheetBuyRow).
  const [opened, setOpened] = useState(0);
  const place = useMemo<SheetPlace | null>(
    () => (open ? { kind: open.kind, room: open.room, bayla: <SheetBaylaRow />, all: open.all, vwap: open.vwap, reopen: () => setOpened((n) => n + 1) } : null),
    [open],
  );
  if (!open || !place) return null;
  if (page ? head !== token : head !== null) return null;
  return createPortal(
    // The form's network drop-down is the sheet's: a pick changes the sheet's form, and leaves nothing.
    <ModuleNetworkProvider active="solana" pick={open.pickNet}>
    <SheetContext.Provider value={place}>
      <Suspense fallback={<p role="status" className={`text-white/70 text-[13px] py-3 ${SHEET_WAIT[place.kind].line}`}>Reading the pool…</p>}>
        {/* Swap and VWAP are one form: a press between them keeps it, and a VWAP order it is running. */}
        <SheetBody key={`${place.kind}:${place.all ? 'all' : (place.room?.id ?? '')}:${opened}`} />
      </Suspense>
    </SheetContext.Provider>
    </ModuleNetworkProvider>,
    open.slot,
  );
}
