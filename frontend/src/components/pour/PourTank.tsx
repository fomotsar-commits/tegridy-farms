import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { HOLD_ASSIST_GAP_MS, HOLD_DRAIN_PER_S, HOLD_MS } from '../../lib/hold';
import { pourHues, pourSpeed, type PourSide } from '../../lib/pour/pourMath';
import { createPourScene, tankBox, type PourTargets } from '../../lib/pour/pourScene';
import { tick, tickPattern } from '../../lib/tick';

export interface PourCoin {
  symbol: string;
  /** Its picture, or null for its first letter. */
  logo?: string | null;
  /** How high its water stands, 0 to 1 (lib/pour/pourMath.ts). */
  level: number;
  /** The highest a pour can take it: its balance. */
  max: number;
  /** Its tap runs: there is a balance to pour from. */
  canPour: boolean;
  /** The amount in its box, as it reads ("0.25 SOL"): what a screen reader hears at each level. */
  amount: string;
}

export type PourGate =
  /** Shut: the two coins are apart. */
  | 'shut'
  /** The last button is held: the gate rises with its ring. */
  | 'rising'
  /** Let go after the whole second: up, and the waters mix while the wallet and the network answer. */
  | 'mixing'
  /** Landed. */
  | 'open';

const COMMIT_MS = 50;
const still = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * THE POUR (owner, 2026-12-15: opening a pool "should be fun and interactive like the hold to buy button, use that
 * as inspiration but take our build to the next level"). A pool is a tank, as the Pools page draws it. Hold a coin
 * and it pours in; drag its water to set it; or type in the boxes under it. The water is each side's WORTH, so
 * level water is a pool at the market price. Holding the last button lifts the gate between the two coins.
 *
 * It only ever fills the form's two boxes (`onLevel`): what may be sent, and every check of it, is the form's.
 * `sealed`: no taps and no grips, while a review, the wallet or the network has the form.
 */
export function PourTank({
  a,
  b,
  gate = 'shut',
  linked = false,
  sealed = false,
  onLevel,
  onBlocked,
  tall = false,
  testId = 'pour',
}: {
  a: PourCoin;
  b: PourCoin;
  gate?: PourGate;
  /** Both taps run together: the other coin follows at the price. */
  linked?: boolean;
  sealed?: boolean;
  onLevel?: (side: PourSide, level: number) => void;
  /** A tap that has nothing to pour was pressed: the form says what is missing. */
  onBlocked?: (side: PourSide) => void;
  /** Sealed, it keeps its height: for a form that sends from where it stands, so nothing moves under the finger. */
  tall?: boolean;
  testId?: string;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [scene] = useState(createPourScene);
  const [size, setSize] = useState({ w: 340, h: sealed && !tall ? 150 : 250 });
  const [pouring, setPouring] = useState<PourSide | null>(null);
  const raf = useRef(0);
  const last = useRef(0);
  const lift = useRef(gate === 'open' || gate === 'mixing' ? 1 : 0);
  const first = useRef(true);
  const onScreen = useRef(true);
  /** The pour under way: which tap, since when, how high it has got, and when the form last heard. */
  const run = useRef<{ side: PourSide; by: string; since: number; level: number; told: number; ticked: number } | null>(null);
  const lastPointerAt = useRef(Number.NEGATIVE_INFINITY);
  const hues = pourHues(a.symbol, b.symbol);
  const now = { a, b, gate, linked, sealed, onLevel, hues, pouring, size };
  const live = useRef(now);

  const targets = (): PourTargets => {
    const s = live.current;
    const r = run.current;
    const both = s.linked && r !== null;
    return {
      a: s.a.level,
      b: s.b.level,
      pourA: !s.sealed && (r?.side === 'a' || both),
      pourB: !s.sealed && (r?.side === 'b' || both),
      gate: lift.current,
      hueA: s.hues.a,
      hueB: s.hues.b,
    };
  };

  const paint = useCallback((t: number) => {
    const c = canvas.current;
    if (!c) return;
    let cx: CanvasRenderingContext2D | null;
    try {
      cx = c.getContext('2d');
    } catch {
      cx = null;
    }
    if (!cx) return;
    const { size: at, sealed: shut } = live.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(at.w * dpr);
    const H = Math.round(at.h * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scene.draw(cx, at.w, at.h, targets(), shut, t / 1000);
  }, [scene]);

  const stop = useCallback(() => {
    if (!run.current) return;
    run.current = null;
    setPouring(null);
  }, []);

  const pour = useCallback((t: number, dt: number) => {
    const r = run.current;
    const s = live.current;
    if (!r) return;
    const coin = s[r.side];
    if (!coin.canPour || s.sealed) {
      stop();
      return;
    }
    r.level = Math.min(coin.max, r.level + pourSpeed((t - r.since) / 1000) * dt);
    const tenth = Math.floor(r.level * 10);
    if (tenth > r.ticked) {
      r.ticked = tenth;
      tick();
    }
    const top = r.level >= coin.max;
    if (top || t - r.told >= COMMIT_MS) {
      r.told = t;
      s.onLevel?.(r.side, r.level);
    }
    if (top) {
      tickPattern([14, 40, 26]);
      stop();
    }
  }, [stop]);

  const frame = useCallback(
    function next(t: number) {
      raf.current = 0;
      const dt = Math.min(0.05, Math.max(0, (t - last.current) / 1000));
      last.current = t;
      const s = live.current;
      pour(t, dt);
      const goal = s.gate === 'shut' ? 0 : 1;
      const before = lift.current;
      lift.current = s.gate === 'shut' ? Math.max(0, before - dt * HOLD_DRAIN_PER_S) : s.gate === 'rising' ? Math.min(1, before + (dt * 1000) / HOLD_MS) : Math.min(1, before + dt * 2.5);
      if (before < 1 && lift.current >= 1) scene.splash(1);
      const moving = still() ? (scene.settle(targets()), false) : scene.step(dt, targets());
      paint(t);
      if (onScreen.current && (moving || run.current !== null || lift.current !== goal || s.gate === 'mixing')) raf.current = requestAnimationFrame(next);
    },
    [paint, pour, scene],
  );
  const kick = useCallback(() => {
    if (raf.current !== 0) return;
    last.current = performance.now();
    raf.current = requestAnimationFrame(frame);
  }, [frame]);

  // The newest render, for the loop; and one frame for whatever changed in it.
  useLayoutEffect(() => {
    live.current = now;
    if (first.current) {
      first.current = false;
      scene.settle(targets());
      paint(performance.now());
      return;
    }
    kick();
  });

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize((s) => (Math.abs(s.w - r.width) < 1 && Math.abs(s.h - r.height) < 1 ? s : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      onScreen.current = entries.some((e) => e.isIntersecting);
      if (onScreen.current) kick();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [kick]);

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      run.current = null;
    },
    [],
  );

  const start = (side: PourSide, by: string) => {
    const coin = live.current[side];
    if (sealed || run.current) return;
    if (!coin.canPour) {
      onBlocked?.(side);
      return;
    }
    const t = performance.now();
    // A full chamber pours again from empty: the press is never a dead one.
    const from = coin.level >= coin.max - 0.001 ? 0 : coin.level;
    run.current = { side, by, since: t, level: from, told: 0, ticked: Math.floor(from * 10) };
    setPouring(side);
    tick();
    kick();
  };
  const end = (by: string) => {
    const r = run.current;
    if (!r || r.by !== by) return;
    live.current.onLevel?.(r.side, r.level);
    stop();
  };

  const box = tankBox(size.w, size.h, sealed);
  const at = (side: PourSide) => (side === 'a' ? box.left + (box.right - box.left) / 4 : box.right - (box.right - box.left) / 4);

  const drag = useRef<{ side: PourSide; id: number } | null>(null);
  const toHeight = (side: PourSide, clientY: number) => {
    const top = root.current?.getBoundingClientRect().top ?? 0;
    const h = (box.bottom - (clientY - top)) / box.height;
    onLevel?.(side, Math.max(0, Math.min(live.current[side].max, h)));
  };

  const chamber = (side: PourSide, coin: PourCoin) => {
    const x = at(side);
    const hue = side === 'a' ? hues.a : hues.b;
    const on = pouring === side || (linked && pouring !== null);
    const vars = { left: x, '--hue': hue, '--lv': coin.level } as CSSProperties;
    const y = box.bottom - Math.min(1, coin.level) * box.height;
    return (
      <div key={side} data-side={side}>
        <button
          type="button"
          className="pour-tap"
          style={vars}
          data-on={on ? '' : undefined}
          data-testid={`${testId}-tap-${side}`}
          aria-label={`Hold to pour ${coin.symbol}`}
          aria-disabled={!coin.canPour || undefined}
          onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
            lastPointerAt.current = performance.now();
            if (e.button !== 0) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* a pointer that cannot be captured still pours */
            }
            start(side, `pointer:${e.pointerId}`);
          }}
          onPointerUp={(e) => {
            lastPointerAt.current = performance.now();
            end(`pointer:${e.pointerId}`);
          }}
          onPointerCancel={(e) => end(`pointer:${e.pointerId}`)}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
            if (e.key !== ' ' && e.key !== 'Enter') return;
            e.preventDefault();
            if (!e.repeat) start(side, `key:${e.key}`);
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') end(`key:${e.key}`);
          }}
          onBlur={() => run.current?.by.startsWith('key:') && end(run.current.by)}
          // A press with no finger and no key held (a screen reader, voice control, a switch) pours a tenth.
          onClick={() => {
            if (performance.now() - lastPointerAt.current < HOLD_ASSIST_GAP_MS || sealed) return;
            if (!coin.canPour) onBlocked?.(side);
            else onLevel?.(side, Math.min(coin.max, coin.level + 0.1));
          }}
        >
          <span className="pour-ring" aria-hidden="true" />
          <span className="pour-face" aria-hidden="true">
            {coin.logo ? <img src={coin.logo} alt="" draggable={false} /> : coin.symbol.replace(/^\$/, '').charAt(0).toUpperCase()}
          </span>
        </button>
        {coin.canPour && (
          <div
            className="pour-grip"
            style={{ ...vars, top: y }}
            data-testid={`${testId}-grip-${side}`}
            onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
              if (e.button !== 0) return;
              e.preventDefault();
              drag.current = { side, id: e.pointerId };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* as above */
              }
              tick();
            }}
            onPointerMove={(e) => drag.current?.id === e.pointerId && toHeight(side, e.clientY)}
            onPointerUp={(e) => drag.current?.id === e.pointerId && (drag.current = null)}
            onPointerCancel={(e) => drag.current?.id === e.pointerId && (drag.current = null)}
          >
            {/* The same level for the keyboard and a screen reader: the arrow keys move it. */}
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(Math.min(1, coin.level) * 100)}
              aria-label={`${coin.symbol} level`}
              aria-valuetext={coin.amount}
              onChange={(e) => onLevel?.(side, Math.min(coin.max, Number(e.target.value) / 100))}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={root}
      className="pour"
      data-testid={testId}
      data-gate={gate}
      data-sealed={sealed ? '' : undefined}
      data-tall={tall ? '' : undefined}
      data-level-a={a.level.toFixed(3)}
      data-level-b={b.level.toFixed(3)}
    >
      <canvas ref={canvas} aria-hidden="true" />
      {!sealed && chamber('a', a)}
      {!sealed && chamber('b', b)}
    </div>
  );
}
