// THE FX LAYER: one switch for every effect on the site, read once at boot.
//
// `html[data-fx]` says how much this device gets:
//   off  : the visitor asked for reduced motion, or for less data. Nothing moves that did not before.
//   lite : a phone, or a small machine. CSS only: light on touch, scroll sequences, a drifting glow
//          over the art. No WebGL.
//   full : a computer or a tablet with room to spare. Adds the live light over the art (WebGL),
//          light that follows the pointer across every card, and the tilt on cards that ask for it.
//
// CSS reads the attribute (styles/fx.css), so a page gains every effect by its markup alone. Nothing
// here changes a word, a number or a button's place: effects are light and motion laid OVER what is
// there. Money forms stay still while they are used (fx.css: `:focus-within` and `[data-fx-still]`).
import { flushSync } from 'react-dom';

export type FxTier = 'off' | 'lite' | 'full';

export interface FxEnv {
  reducedMotion: boolean;
  saveData: boolean;
  coarsePointer: boolean;
  /** The screen's short side, in CSS px. */
  shortSide: number;
  cores: number;
  /** navigator.deviceMemory in GB, when the browser tells. */
  memoryGb: number | null;
}

/** How much this device gets. Pure, so the rules are tested without a browser. */
export function fxTierFor(env: FxEnv): FxTier {
  if (env.reducedMotion || env.saveData) return 'off';
  // A phone held either way (the same test RouteGlitch uses for "never on a phone").
  if (env.coarsePointer && env.shortSide < 768) return 'lite';
  if (env.cores > 0 && env.cores <= 4) return 'lite';
  if (env.memoryGb !== null && env.memoryGb <= 4) return 'lite';
  return 'full';
}

function readEnv(): FxEnv {
  const mq = (q: string) => typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
  const nav = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };
  return {
    reducedMotion: mq('(prefers-reduced-motion: reduce)'),
    saveData: nav.connection?.saveData === true,
    coarsePointer: mq('(pointer: coarse)'),
    shortSide: Math.min(window.innerWidth, window.innerHeight),
    cores: nav.hardwareConcurrency ?? 0,
    memoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
  };
}

let tier: FxTier = 'off';

/** The tier in force now. 'off' before installFx runs and outside a browser. */
export function fxTier(): FxTier {
  return tier;
}

/** A WebGL failure, a lost context or a slow frame budget steps the site down for the rest of the visit. */
export function fxStepDown(to: Exclude<FxTier, 'full'>): void {
  if (tier === 'off' || tier === to) return;
  tier = to;
  document.documentElement.dataset.fx = tier;
  // An entrance named differently on each tier (a lens on computers) would start again under its
  // new name the moment the tier changes: every picture that had arrived, all at once. What had
  // arrived stays arrived: every one-time animation running now ends at once.
  if (typeof document.getAnimations === 'function') document.getAnimations().forEach(settle);
  window.dispatchEvent(new CustomEvent(FX_TIER_EVENT, { detail: tier }));
}

export const FX_TIER_EVENT = 'fx:tier';

/**
 * Every surface that takes light from the pointer. Glass cards and every card that carries
 * CardArt (its art takes the light through a layer inside it, styles/fx.css section 2), plus
 * anything marked `data-fx-surface` or `data-fx-tilt` (a tilt needs the pointer's place). One
 * selector, so CSS and the listener agree.
 */
const FX_SURFACE_NO_HAS =
  '[data-fx-magnet], [data-fx-sheen], [data-fx-tilt], .glass-card, .glass-card-strong, .glass-card-subtle, .glass-card-animated, [data-fx-surface]';
export const FX_SURFACE = `${FX_SURFACE_NO_HAS}, :has(> [data-card-art])`;

let installed = false;

/** Stamps html[data-fx] and starts the one pointer listener. Idempotent; call once from main.tsx. */
export function installFx(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;
  const root = document.documentElement;
  const apply = () => {
    tier = fxTierFor(readEnv());
    root.dataset.fx = tier;
    window.dispatchEvent(new CustomEvent(FX_TIER_EVENT, { detail: tier }));
  };
  apply();
  // A visitor who turns reduced motion on mid-visit is heard at once.
  if (typeof window.matchMedia === 'function') {
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', apply);
  }
  installPointerLight();
  installReveal();
}

/**
 * What arrives (styles/fx.css section 3): a section, a grid's children, a section heading, and
 * anything an area marks `data-fx-reveal` to key its own entrance off `[data-fx-in]`. The Solana
 * cards (components/solana/curve/ui.tsx, `data-ui-card`) are watched by their own mark, so an area
 * sheet keys a card's entrance on it (fx-range's title, the LP sheet's plotter) without the shared
 * card changing. Being stamped moves nothing by itself.
 */
export const FX_REVEAL =
  '.fx-rise, [data-fx-rise], .fx-stagger > *, [data-fx-stagger] > *, h2.heading-luxury, h3.heading-luxury, [data-fx-reveal], [data-ui-card]';

/**
 * Entrances play once, on the clock, as an element comes into view: the observer stamps
 * data-fx-in and fx.css runs the entrance from it. Never tied to the scroll position, so nothing
 * can stop half played where the reader stops (a scroll-scrubbed entrance left whatever rested
 * near the foot of the screen faded and blurred). Whatever is already on screen when it mounts
 * (the first frame, a page that just opened, a list that just loaded in view) never moves: its
 * first notice marks it done.
 *
 * A form in use never moves: an element with focus inside when it comes into view (a field the
 * keyboard scrolled to) is not stamped, and focus landing inside one mid-entrance ends the
 * entrance at once (settleFor). Done here, not with `:not(:focus-within)` in CSS: that drops the
 * animation while focus is inside and re-applies it when focus leaves, which plays it again.
 */
function installReveal(): void {
  if (typeof IntersectionObserver !== 'function' || typeof MutationObserver !== 'function') return;
  const noticed = new WeakSet<Element>();
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target;
        if (!noticed.has(el)) {
          noticed.add(el);
          if (e.isIntersecting) io.unobserve(el);
          continue;
        }
        if (!e.isIntersecting) continue;
        io.unobserve(el);
        if (tier !== 'off' && !el.matches(':focus-within')) el.setAttribute('data-fx-in', '');
      }
    },
    // A little before its top edge shows, so the first pixels to appear are already arriving.
    { rootMargin: '0px 0px 24px 0px' },
  );
  const each = (node: Node, fn: (el: Element) => void) => {
    if (!(node instanceof Element)) return;
    if (node.matches(FX_REVEAL)) fn(node);
    node.querySelectorAll(FX_REVEAL).forEach(fn);
  };
  const watch = (el: Element) => {
    if (!el.hasAttribute('data-fx-in')) io.observe(el);
  };
  each(document.documentElement, watch);
  new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => each(n, watch));
      r.removedNodes.forEach((n) => each(n, (el) => io.unobserve(el)));
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener(
    'focusin',
    (e) => {
      if (!(e.target instanceof Element)) return;
      for (let host = e.target.closest('[data-fx-in]'); host; host = host.parentElement?.closest('[data-fx-in]') ?? null) {
        settleFor(host);
      }
    },
    true,
  );
}

/** Ends at once every one-time animation running in an arrived section (its rest is its end). */
function settleFor(host: Element): void {
  if (typeof host.getAnimations !== 'function') return;
  host.getAnimations({ subtree: true }).forEach(settle);
}

/** Ends one animation at once, if it plays once on the clock (a loop or a scroll gauge is left). */
function settle(a: Animation): void {
  const timing = a.effect?.getComputedTiming();
  if (!timing || timing.iterations === Infinity || a.timeline !== document.timeline || a.playState === 'finished') return;
  try {
    a.finish();
  } catch {
    // An animation that cannot finish is left as it is.
  }
}

/** Where the pointer was last, in viewport fractions: the art's light follows it (FxLight). */
export const fxPointer = { x: 0.5, y: 0.35, at: 0 };

function surfaceSelector(): string {
  try {
    document.querySelector(':has(> *)');
    return FX_SURFACE;
  } catch {
    return FX_SURFACE_NO_HAS;
  }
}

/**
 * One listener for the whole document. The surface under the pointer gets --fx-x/--fx-y (px in
 * its own box) and data-fx-hot; a touch gets data-fx-press for one beat, a ring of light where the
 * finger landed. A rAF batches the writes, so a fast pointer costs one style write a frame.
 */
function installPointerLight(): void {
  const selector = surfaceSelector();
  let hot: HTMLElement | null = null;
  let pending: PointerEvent | null = null;
  let frame = 0;

  const flush = () => {
    frame = 0;
    const e = pending;
    pending = null;
    if (!e || tier === 'off') return;
    const target = e.target instanceof Element ? (e.target.closest(selector) as HTMLElement | null) : null;
    if (target !== hot) {
      hot?.removeAttribute('data-fx-hot');
      hot = target;
      hot?.setAttribute('data-fx-hot', '');
    }
    if (hot) {
      const r = hot.getBoundingClientRect();
      hot.style.setProperty('--fx-x', `${(e.clientX - r.left).toFixed(1)}px`);
      hot.style.setProperty('--fx-y', `${(e.clientY - r.top).toFixed(1)}px`);
      // -0.5 to 0.5 across the box: the tilt and the magnet read these (fx.css).
      hot.style.setProperty('--fx-nx', ((e.clientX - r.left) / Math.max(1, r.width) - 0.5).toFixed(3));
      hot.style.setProperty('--fx-ny', ((e.clientY - r.top) / Math.max(1, r.height) - 0.5).toFixed(3));
    }
  };

  document.addEventListener(
    'pointermove',
    (e) => {
      fxPointer.x = e.clientX / Math.max(1, window.innerWidth);
      fxPointer.y = e.clientY / Math.max(1, window.innerHeight);
      fxPointer.at = performance.now();
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      pending = e;
      if (!frame) frame = requestAnimationFrame(flush);
    },
    { passive: true },
  );
  document.addEventListener(
    'pointerleave',
    () => {
      hot?.removeAttribute('data-fx-hot');
      hot = null;
    },
    { passive: true },
  );
  document.addEventListener(
    'pointerdown',
    (e) => {
      fxPointer.x = e.clientX / Math.max(1, window.innerWidth);
      fxPointer.y = e.clientY / Math.max(1, window.innerHeight);
      fxPointer.at = performance.now();
      if (tier === 'off' || e.pointerType === 'mouse') return;
      const target = e.target instanceof Element ? (e.target.closest(selector) as HTMLElement | null) : null;
      if (!target) return;
      const r = target.getBoundingClientRect();
      target.style.setProperty('--fx-x', `${(e.clientX - r.left).toFixed(1)}px`);
      target.style.setProperty('--fx-y', `${(e.clientY - r.top).toFixed(1)}px`);
      // Restart the beat if the same card is pressed again before it ends.
      target.removeAttribute('data-fx-press');
      void target.offsetWidth;
      target.setAttribute('data-fx-press', '');
      window.setTimeout(() => target.removeAttribute('data-fx-press'), 800);
    },
    { passive: true },
  );
}

/**
 * Runs a state change inside a view transition when the browser has them and the tier allows:
 * what was on screen morphs into what replaces it (a tab's panel, a sheet's step). Elsewhere it
 * is the plain update, at once. Inside a transition the update runs a frame later, once the old
 * frame is captured: never use it for anything a money form reads back in the same handler.
 *
 * `settle`: for a change the router commits (setSearchParams, navigate). React Router wraps those in
 * a React transition, which flushSync does not flush, so the new frame would be captured before the
 * new view exists (the old view melting into itself, then the new one snapping in). With settle the
 * capture waits a beat for the router's commit.
 *
 * A transition the browser aborts (a resize, a second morph on top) is not the page's error: its
 * promises are caught here, and the update has still run.
 */
export function fxMorph(update: () => void, opts: { settle?: boolean } = {}): void {
  type Vt = { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
  const doc = document as Document & { startViewTransition?: (cb: () => void | Promise<void>) => Vt };
  if (tier === 'off' || typeof doc.startViewTransition !== 'function') {
    update();
    return;
  }
  let vt: Vt;
  try {
    vt = doc.startViewTransition(
      opts.settle
        ? async () => {
            flushSync(update);
            await new Promise((resolve) => window.setTimeout(resolve, 80));
          }
        : () => flushSync(update),
    );
  } catch {
    update();
    return;
  }
  const quiet = () => {};
  vt?.ready?.catch(quiet);
  vt?.finished?.catch(quiet);
  vt?.updateCallbackDone?.catch(quiet);
}
