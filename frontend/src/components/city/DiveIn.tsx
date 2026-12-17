import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BUNGALOWS, bungalowTradeRoute, type Bungalow } from '../../lib/bungalows';
import { isSolanaSwapLive } from '../../lib/solana';
import { SHEET_PRESS, sheetHref, sheetRoom } from '../../lib/sheet';
import { roomSheetOr } from '../../lib/sheetRooms';
import { fmtUsd } from '../../lib/wallet/walletRows';
import { closeUpSrc } from '../../lib/city/render';
import { rangePoolsVisible } from '../../lib/solana/clmm/programId';
import type { Plot, PoolRead } from '../../lib/city/plan';

interface Door {
  label: string;
  to: string;
  /** Raises the quick card over the island, instead of leaving it. */
  card?: boolean;
}

/** A building's doors: only ones that open. A Solana coin's Buy and Add rise over the island itself. */
function doorsOf(plot: Plot, room: Bungalow | null): Door[] {
  if (!room) {
    const href = plot.civic === 'range' && !rangePoolsVisible() ? undefined : plot.href;
    return href ? [{ label: 'Go in', to: href }] : [];
  }
  const doors: Door[] = [];
  const here = sheetRoom(room.id) !== null;
  const buyThere = here ? null : roomSheetOr(room, 'buy');
  const trade = bungalowTradeRoute(room, isSolanaSwapLive());
  if (here && trade && 'to' in trade) doors.push({ label: `Buy ${room.symbol}`, to: sheetHref('/city', '', 'buy', room.id), card: true });
  else if (buyThere) doors.push({ label: `Buy ${room.symbol}`, to: buyThere, card: true });
  else if (trade && 'to' in trade) doors.push({ label: `Buy ${room.symbol}`, to: trade.to });
  const addThere = here ? sheetHref('/city', '', 'add', room.id) : roomSheetOr(room, 'add');
  if (addThere) doors.push({ label: 'Add to the pool', to: addThere, card: true });
  if (room.stakePool || room.ladderPool) doors.push({ label: 'Stake', to: `/earn/${room.id}` });
  doors.push({ label: 'Go in', to: plot.href ?? `/${room.id}` });
  return doors;
}

/**
 * DIVE IN (owner's pick 1, 2026-12-16). A press on a building flies the camera down to it and its
 * close-up opens over the drawing, with its own doors on it. Back, or Escape, comes back up to where
 * the visitor was. The picture waits for the camera, and for itself: never an empty black frame.
 */
export function DiveIn({ plot, read, onBack }: { plot: Plot; read: PoolRead | undefined; onBack: () => void }) {
  const src = closeUpSrc(plot.id);
  const [seen, setSeen] = useState<string | null>(null);
  const room = plot.kind === 'room' ? (BUNGALOWS.find((b) => b.id === plot.id) ?? null) : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The quick card closes on its own Escape first: while it is up, the island stays where it is.
      if (e.key === 'Escape' && !e.defaultPrevented && !new URLSearchParams(window.location.search).has('sheet')) onBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);
  return (
    <section className="c01-inside" aria-label={`Inside ${plot.name}`} data-testid="city-inside" data-in={seen === src ? '' : undefined}>
      <img className="c01-inside-far" src={src} alt="" aria-hidden="true" />
      <img
        key={src}
        className="c01-inside-shot"
        src={src}
        alt={`${plot.name}, close up`}
        width={1000}
        height={1250}
        decoding="async"
        onLoad={() => setSeen(src)}
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0) setSeen(src);
        }}
      />
      <button type="button" className="c01-inside-back" onClick={onBack}>
        <span aria-hidden="true">←</span> Back to the island
      </button>
      <div className="c01-inside-foot">
        <p className="c01-inside-name">{plot.name}</p>
        {read?.state === 'level' && <p className="c01-inside-usd">{fmtUsd(read.usd)} in its market pool</p>}
        <div className="c01-inside-doors">
          {doorsOf(plot, room).map((d, i) => (
            <Link key={d.label} to={d.to} state={d.card ? SHEET_PRESS : undefined} className="c01-door" data-first={i === 0 ? '' : undefined}>
              {d.label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
