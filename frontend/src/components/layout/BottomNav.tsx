import { Link, useLocation } from 'react-router-dom';
import React, { useEffect, useState } from 'react';
import { BAR_NAV, barWordTo } from '../../lib/navConfig';
import { useHeldFloor } from '../../lib/addRoad';
import { opensSheet, SHEET_PRESS } from '../../lib/sheet';
import { useActiveBungalowId } from '../../hooks/useActiveBungalowId';
import { useOwnLinkPress } from '../../hooks/useStayHere';

// fx-shell-nav-icon: a lit word's icon hops once as it lights (styles/fx-shell-nav.css).
const ICON = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className: 'fx-shell-nav-icon' } as const;

/** One icon per bar word; a NavItem carries none. */
const ICONS: Record<string, React.ReactNode> = {
  // A palm on its island.
  Island: (
    <svg {...ICON}>
      <path d="M4 20c2.4-1.3 5.1-2 8-2s5.6.7 8 2" />
      <path d="M11 18.2c.2-3.4.9-6.4 2.4-9" />
      <path d="M13.4 9.2C11.6 7 8.6 6.4 5.8 7.6" />
      <path d="M13.4 9.2c1.4-2.3 4.2-3.1 6.8-2" />
      <path d="M13.4 9.2c-.4-2.6.6-4.8 2.9-6.2" />
      <path d="M13.4 9.2c-2.3-.4-4.6.6-5.9 2.8" />
    </svg>
  ),
  Earn: (
    <svg {...ICON}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  ),
  Launch: (
    <svg {...ICON}>
      <path d="M12 3c3 2.4 4.5 5.8 4.5 9.8L14.6 16H9.4l-1.9-3.2C7.5 8.8 9 5.4 12 3z" />
      <circle cx="12" cy="9.5" r="1.5" />
      <path d="M9.4 16L7 20l3.2-1.2M14.6 16L17 20l-3.2-1.2" />
    </svg>
  ),
  Swap: (
    <svg {...ICON}>
      <path d="M7 10l5-5 5 5M7 14l5 5 5-5" />
    </svg>
  ),
  // A plus in a circle: the Pools section, where liquidity is added.
  Add: (
    <svg {...ICON}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8.5v7M8.5 12h7" />
    </svg>
  ),
};

/**
 * The phone bar: the same five words as the top bar (navConfig BAR_NAV). Five is the ceiling,
 * a 44px target and a 10px label at 390px, so Dashboard is a drawer row. A word is lit on every
 * page it owns, never by its own URL alone: Island owns the home, each room's door and the island's pages.
 */
export const BottomNav = React.memo(function BottomNav() {
  // Swap's target follows the room, so a door must re-render this memoized bar.
  useActiveBungalowId();
  // Add opens the floor of the coin the hand holds (island answer forty): a reading that lands re-renders it.
  const held = useHeldFloor();
  const { pathname, hash, key } = useLocation();
  // A press lights its word at once (island answer forty §6 D): the page it opens may still be on its way, with
  // the old one held on screen until it is here. It ends with the next commit, whatever that is: the page it opened,
  // a sheet over this one, or a press that took the change back. Back to that address later is not the press again,
  // nor is any Back or Forward. Those are counted: once a held render has reset the press, React can drop a second
  // reset to null as no change.
  const [pops, setPops] = useState(0);
  const [pressed, setPressed] = useState<{ label: string; at: string; pops: number } | null>(null);
  if (pressed !== null && pressed.at !== key) setPressed(null);
  useEffect(() => {
    const popped = () => setPops((n) => n + 1);
    window.addEventListener('popstate', popped);
    return () => window.removeEventListener('popstate', popped);
  }, []);
  const ownLink = useOwnLinkPress();
  const pressedHere = pressed !== null && pressed.at === key && pressed.pops === pops ? pressed.label : null;
  return (
    // Hides at >=800px, where TopNav's words appear; AppLayout's pb and index.css's
    // safe-area-content-bottom end at 799px to match. The inset keeps it above iOS's home bar.
    // data-fx-surface: a tap sends a ring of light across the bar from the finger (styles/fx.css).
    <nav aria-label="Main navigation" className="fixed bottom-0 left-0 right-0 z-50 min-[800px]:hidden"
      data-fx-surface=""
      style={{
        background: 'rgba(6,12,26,0.95)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        borderTop: '1px solid var(--color-purple-75)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}>
      {/* The top bar's current, answered along this bar's edge the other way (styles/fx-shell-nav.css). Clipped, inert. */}
      <span aria-hidden="true" className="fx-shell-nav-edge pointer-events-none absolute inset-0 overflow-hidden">
        <span className="fx-shell-nav-current fx-shell-nav-current-reverse" />
      </span>
      {/* No bottom inset on this row: the nav pads by it, and padding both left a large inset
          (an Android in-app browser) no room for the icons. */}
      <div className="flex items-center justify-around h-16">
        {BAR_NAV.map((word) => {
          const lit = pressedHere !== null ? word.label === pressedHere : word.lit(pathname, hash);
          const to = barWordTo(word, held);
          return (
            <Link key={word.label} to={to} state={opensSheet(to) ? SHEET_PRESS : undefined} aria-label={word.label}
              onClick={(e) => {
                // A press the browser takes (a new tab or window) leaves this page where it is.
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                setPressed({ label: word.label, at: key, pops });
                ownLink(to, e);
              }}
              aria-current={lit ? 'page' : undefined}
              data-lit={lit}
              // min-w-0 lets the label truncate; the 44px floor comes from flex-1 and min-h.
              className={`flex flex-col items-center justify-center gap-0.5 flex-1 min-w-0 min-h-[48px] px-1 py-2 transition-colors ${
                lit ? 'text-purple-400' : 'text-white/60'
              } relative`}>
              {ICONS[word.label]}
              <span className="text-[10px] font-medium leading-tight truncate max-w-full">{word.label}</span>
              {/* The lit word's light: it lands under the icon with a pulse, then breathes (styles/fx-shell-nav.css). */}
              {lit && <span aria-hidden="true" className="fx-shell-nav-pip pointer-events-none absolute" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
});
