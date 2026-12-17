import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { HOLD_ASSIST_GAP_MS } from '../../lib/hold';
import { pourHues } from '../../lib/pour/pourMath';
import { GAUGE_MARKS, cancelMove, gaugeHeight, moveText, pourHeight, pourRate, pouredAmount, type TankEnd, type TankRoute, type TankStage } from '../../lib/swapTank/tankMath';
import { createSwapTankScene, gaugeY, tankLayout, type SwapTankScene, type TankTargets } from '../../lib/swapTank/tankScene';
import { tick, tickPattern } from '../../lib/tick';

interface TankCoin {
  symbol: string;
  mint: string;
  logo?: string | null;
}

/** The trade on the form, as the page already worked it out. The tank reads it and decides nothing. */
export interface TankTrade {
  pool: TankTargets['pool'];
  route: TankRoute;
  stage: Exclude<TankStage, 'landed'>;
  /** How far it moves our pool's price, as a fraction; null when not known. */
  move: number | null;
  slippageBps: number;
  /** What goes into our pool, what goes on to Jupiter, and what comes out, each with its ticker. */
  ownText: string | null;
  seaText: string | null;
  getText: string | null;
  /** No route is decided yet: the water may stand, no figure is said. */
  undecided: boolean;
}

export interface SwapTankProps {
  /** One object for the life of the form: its water outlives the form giving way to the review and back. */
  keep: object;
  pay: TankCoin;
  buy: TankCoin;
  trade: TankTrade;
  /** How the last press ended, counted up each time; null before any. */
  end: { n: number; kind: TankEnd; at: number } | null;
  /** The tap: the most a pour can reach and the amount it stands at, in base units. Null: no tap. */
  pour: { most: bigint; amount: bigint | null; onPour: (raw: bigint) => void } | null;
}

interface Kept {
  scene: SwapTankScene;
  /** The last trade that was more than an empty form: what a landing lands. */
  last: TankTrade | null;
  pair: string;
  /** The last ending already shown. */
  seen: number;
}

const kept = new WeakMap<object, Kept>();
function keptFor(key: object, pair: string, seen: number): Kept {
  let k = kept.get(key);
  if (!k) {
    k = { scene: createSwapTankScene(), last: null, pair, seen };
    kept.set(key, k);
  }
  return k;
}

const COMMIT_MS = 80;
/** How long an ending stands on the tank before it goes back to the form. */
const END_MS = 7_500;
const STAMP: Record<TankEnd, string> = { landed: 'LANDED', refused: 'REFUSED', expired: 'DID NOT LAND', 'not-sent': 'NOT SENT', unknown: 'NOT CONFIRMED' };
const still = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clockText = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * THE SWAP AS WATER (owner's picks 13 to 17, 2026-12-16). Our pool is a tank. Your coin is poured on
 * top of it, and how high it stands is how far the trade moves our price. What our pool is not the
 * best price for runs over the lip into the sea, which is Jupiter. It is dashed until the chain says
 * it landed. The scratch on the glass is where the swap cancels itself. Turn the pair round and the
 * tank goes over with it.
 *
 * A drawing of what the form below already says in words (hidden from a screen reader), except the
 * tap: held, it pours an amount into the pay box. It sends nothing.
 */
export default function SwapTank({ keep, pay, buy, trade, end, pour }: SwapTankProps): ReactElement | null {
  const pair = `${pay.mint}|${buy.mint}`;
  const [hold] = useState(() => keptFor(keep, pair, end?.n ?? 0));
  const root = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 340, h: 148 });
  const [pouring, setPouring] = useState(false);
  const [shown, setShown] = useState<{ n: number; kind: TankEnd; at: number; trade: TankTrade } | null>(null);
  const raf = useRef(0);
  const last = useRef(0);
  const first = useRef(true);
  const onScreen = useRef(true);
  const run = useRef<{ by: string; since: number; level: number; told: number; ticked: number } | null>(null);
  const lastPointerAt = useRef(Number.NEGATIVE_INFINITY);
  const hues = pourHues(pay.symbol, buy.symbol);

  // A landing is shown on the trade that landed: the form under it is already empty again.
  const landed = shown?.kind === 'landed' && trade.stage === 'empty' ? shown : null;
  const on = landed ? landed.trade : trade;
  const plan = gaugeHeight(on.move);
  const scratch = gaugeHeight(!on.undecided && (on.route === 'own' || on.route === 'split') ? cancelMove(on.move, on.slippageBps) : null);
  const to: TankTargets = {
    pool: on.pool,
    route: on.route,
    stage: landed ? 'landed' : trade.stage,
    plan,
    scratch,
    pouring,
    huePay: hues.a,
    hueBuy: hues.b,
  };
  const live = useRef({ to, size, pour });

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
    const at = live.current.size;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(at.w * dpr);
    const H = Math.round(at.h * dpr);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hold.scene.draw(cx, at.w, at.h, live.current.to, t / 1000);
  }, [hold]);

  const stop = useCallback(() => {
    if (!run.current) return;
    run.current = null;
    setPouring(false);
  }, []);

  const flow = useCallback((t: number, dt: number) => {
    const r = run.current;
    const p = live.current.pour;
    if (!r) return;
    if (!p) {
      stop();
      return;
    }
    r.level = Math.min(1, r.level + pourRate((t - r.since) / 1000) * dt);
    const tenth = Math.floor(r.level * 10);
    if (tenth > r.ticked) {
      r.ticked = tenth;
      tick();
    }
    const full = r.level >= 1;
    if (full || t - r.told >= COMMIT_MS) {
      r.told = t;
      p.onPour(pouredAmount(p.most, r.level));
    }
    if (full) {
      tickPattern([14, 40, 26]);
      stop();
    }
  }, [stop]);

  const frame = useCallback(
    function next(t: number) {
      raf.current = 0;
      const elapsed = Math.max(0, (t - last.current) / 1000);
      last.current = t;
      flow(t, Math.min(0.05, elapsed));
      const moving = still() ? (hold.scene.settle(live.current.to), false) : hold.scene.step(elapsed, live.current.to);
      paint(t);
      if (onScreen.current && (moving || run.current !== null)) raf.current = requestAnimationFrame(next);
    },
    [paint, flow, hold],
  );
  const kick = useCallback(() => {
    if (raf.current !== 0) return;
    // A landing goes on while the tank is off the screen: it is not begun again when it comes back.
    if (hold.scene.landedFor() === null || last.current === 0) last.current = performance.now();
    raf.current = requestAnimationFrame(frame);
  }, [frame, hold]);

  // The pair was turned round: the tank goes over with it. Any other new pair is just another tank.
  useLayoutEffect(() => {
    if (hold.pair === pair) return;
    const [was, now] = [hold.pair.split('|'), pair.split('|')];
    if (was[0] === now[1] && was[1] === now[0] && !still()) hold.scene.turnOver();
    hold.pair = pair;
  }, [hold, pair]);

  // The newest render, for the loop; and one frame for whatever changed in it.
  useLayoutEffect(() => {
    live.current = { to, size, pour };
    if (trade.stage !== 'empty') hold.last = trade;
    if (first.current) {
      first.current = false;
      if (hold.last === null || still()) hold.scene.settle(to);
      paint(performance.now());
    }
    kick();
  });

  // An ending, once each: a landing lands, and any other leaves the water dashed, with its word.
  useEffect(() => {
    if (!end || end.n === hold.seen) return;
    hold.seen = end.n;
    if (!hold.last) return;
    setShown({ ...end, trade: hold.last });
  }, [end, hold]);
  useEffect(() => {
    if (!shown) return;
    const id = setTimeout(() => setShown(null), END_MS);
    return () => clearTimeout(id);
  }, [shown]);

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

  const start = (by: string) => {
    if (!pour || run.current) return;
    const at = pourHeight(pour.most, pour.amount);
    // A full pour starts again from empty: the press is never a dead one.
    const from = at >= 0.999 ? 0 : at;
    run.current = { by, since: performance.now(), level: from, told: 0, ticked: Math.floor(from * 10) };
    setPouring(true);
    tick();
    kick();
  };
  const finish = (by: string) => {
    const r = run.current;
    if (!r || r.by !== by) return;
    const p = live.current.pour;
    p?.onPour(pouredAmount(p.most, r.level));
    stop();
  };

  const box = tankLayout(size.w, size.h, to);
  const ink = (key: string, text: string, style: CSSProperties, more?: Record<string, string | undefined>) => (
    <span key={key} className="stank-t" data-t={text} style={style} {...more} />
  );
  const planned = to.stage !== 'empty' && !on.undecided && plan !== null && (on.route === 'own' || on.route === 'split');
  const planTop = plan === null ? 0 : gaugeY(box, plan);
  // A mark a line of the trade runs through steps aside: the line's own words say more than it does.
  const clear = (m: number) => {
    const y = gaugeY(box, gaugeHeight(m)!) - box.depth * 0.62 - 6;
    return !planned || [plan, scratch].every((l) => l === null || Math.min(Math.abs(y - gaugeY(box, l)), Math.abs(y - (gaugeY(box, l) - box.depth * 0.62))) > 8);
  };
  // Over the trade's own words, or under them when the water stands too high for that.
  const stampTop = plan !== null && planTop - 40 < box.top ? planTop + 20 : Math.max(box.top + 6, (plan === null ? gaugeY(box, 0) : planTop) - 40);
  const stamp = shown && (shown.kind !== 'landed' || landed) ? shown : null;

  return (
    <div
      ref={root}
      className="stank"
      data-testid="swap-tank"
      data-route={on.route}
      data-pool={on.pool}
      data-stage={to.stage}
      data-pouring={pouring ? '' : undefined}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <div aria-hidden="true">
        {box.tank && on.pool !== 'none' && ink('name', 'OUR POOL', { left: box.left, top: box.top - 38 })}
        {box.tank && on.pool === 'unread' && ink('unread', 'NOT READ', { left: box.left, top: box.top - 25 })}
        {box.tank && on.pool === 'live' && on.ownText && ink('own', on.ownText, { left: box.left, top: box.top - 25 }, { 'data-lit': '' })}
        {box.tank && on.pool === 'live' && on.route !== 'sea' &&
          GAUGE_MARKS.filter(clear).map((m) => ink(`m${m}`, moveText(m), { right: size.w - box.right + 5, top: gaugeY(box, gaugeHeight(m)!) - box.depth * 0.62 - 13 }, { 'data-dim': '' }))}
        {planned && ink('move', `${landed ? 'MOVED' : 'MOVES'} PRICE ${moveText(on.move!)}`, { left: box.left + 7, top: Math.min(planTop + 3, box.bottom - 16) }, { 'data-lit': '' })}
        {planned && !landed && scratch !== null && ink('cancel', `CANCELS AT ${moveText(cancelMove(on.move, on.slippageBps)!)}`, { left: box.left + 7, top: Math.max(gaugeY(box, scratch) - 17, 0) }, { 'data-lit': '' })}
        {box.sea && ink('sea', 'JUPITER', { left: box.sea.left + 8, top: box.sea.bottom - 34 })}
        {box.sea && on.seaText && ink('seaAmount', on.seaText, { left: box.sea.left + 8, top: box.sea.bottom - 20 }, { 'data-lit': '' })}
        {landed && on.getText && ink('got', `≈ ${on.getText}`, { right: size.w - box.tapX + 14, top: box.bottom + 2 }, { 'data-lit': '', 'data-got': '' })}
        {stamp && <span key={`s${stamp.n}`} className="stank-stamp" data-kind={stamp.kind} style={{ top: stampTop }} data-t={stamp.kind === 'landed' ? `${STAMP.landed} ${clockText(stamp.at)}` : STAMP[stamp.kind]} />}
      </div>
      {pour ? (
        <button
          type="button"
          className="pour-tap stank-tap"
          style={{ left: box.tapX, '--hue': hues.a, '--lv': pourHeight(pour.most, pour.amount) } as CSSProperties}
          data-on={pouring ? '' : undefined}
          data-testid="swap-tank-tap"
          aria-label={`Hold to pour ${pay.symbol}`}
          onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
            lastPointerAt.current = performance.now();
            if (e.button !== 0) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* a pointer that cannot be captured still pours */
            }
            start(`pointer:${e.pointerId}`);
          }}
          onPointerUp={(e) => {
            lastPointerAt.current = performance.now();
            finish(`pointer:${e.pointerId}`);
          }}
          onPointerCancel={(e) => finish(`pointer:${e.pointerId}`)}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
            if (e.key !== ' ' && e.key !== 'Enter') return;
            e.preventDefault();
            if (!e.repeat) start(`key:${e.key}`);
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') finish(`key:${e.key}`);
          }}
          onBlur={() => run.current?.by.startsWith('key:') && finish(run.current.by)}
          // A press with no finger and no key held (a screen reader, voice control, a switch) pours a tenth.
          onClick={() => {
            if (performance.now() - lastPointerAt.current < HOLD_ASSIST_GAP_MS) return;
            pour.onPour(pouredAmount(pour.most, Math.min(1, pourHeight(pour.most, pour.amount) + 0.1)));
          }}
        >
          <span className="pour-ring" aria-hidden="true" />
          <span className="pour-face" aria-hidden="true">
            {pay.logo ? <img src={pay.logo} alt="" draggable={false} /> : pay.symbol.replace(/^\$/, '').charAt(0).toUpperCase()}
          </span>
        </button>
      ) : (
        <span className="stank-spout" style={{ left: box.tapX }} aria-hidden="true" />
      )}
    </div>
  );
}
