import { useLayoutEffect, useRef } from 'react';

/** The sheet's panel (ActionSheet.tsx), found from inside it. */
const PANEL = '[data-testid="action-sheet"]';

/**
 * Keeps the sheet's top where it is while something drawn late inside it (the vault's line, whose
 * answer can come seconds after the sheet) comes, changes or goes. The sheet stands on the screen's
 * bottom and is as tall as what it holds, so anything added in it lifts its top: at 390 wide by 51 px
 * for the quiet line, 99 for amber and 177 for red (the independent read, 2026-12-11), against the
 * island's 60 (e2e/door-lands.spec.ts). So the sheet is held at the height it would have without that
 * content, and the content takes its room inside it: what is under it moves down the sheet's own
 * scroll, and the top stays. A loud line is held as a quiet one.
 *
 * Measured, not guessed: the sheet is measured with the content set aside, then held at that height,
 * always before a frame is drawn: in a layout effect on every render of the caller (which re-renders
 * as its content does), on any change drawn anywhere in the sheet (a MutationObserver: the form or
 * its waiting line, landing in a later commit, is measured before the frame that shows it), and on
 * any resize (a drop-down opened, the screen turned). Outside a sheet it does nothing. With nothing
 * drawn, the sheet is left to its own height.
 */
export function useSheetKeepsItsTop<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const fit = useRef<() => void>(() => {});

  // Every render: the caller re-renders when its content does, so the sheet is held in that commit.
  useLayoutEffect(() => {
    fit.current();
  });

  useLayoutEffect(() => {
    const el = ref.current;
    const panel = el?.closest<HTMLElement>(PANEL);
    if (!el || !panel) return;
    fit.current = () => {
      if (el.offsetHeight === 0) {
        if (panel.style.height) panel.style.height = '';
        return;
      }
      panel.style.height = '';
      const shown = el.style.display;
      el.style.display = 'none';
      const without = panel.offsetHeight;
      el.style.display = shown;
      panel.style.height = `${without}px`;
    };
    fit.current();
    const refit = () => fit.current();
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(refit) : null;
    resized?.observe(el);
    // What the sheet draws: nodes, text and classes. Not `style`, which this hook writes itself.
    const drawn = typeof MutationObserver === 'function' ? new MutationObserver(refit) : null;
    drawn?.observe(panel, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
    window.addEventListener('resize', refit);
    return () => {
      resized?.disconnect();
      drawn?.disconnect();
      window.removeEventListener('resize', refit);
      fit.current = () => {};
      panel.style.height = '';
    };
  }, []);

  return ref;
}
