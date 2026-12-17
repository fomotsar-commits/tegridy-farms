/**
 * The swap, drawn: our pool as a glass tank, your coin poured on top of it, and beside it the sea,
 * which is Jupiter. Canvas 2D, framework free, in the drawing set's inks (styles/dwg.css), the same
 * hand as the pour on the Add screen (lib/pour/pourScene.ts).
 *
 * Three rules, and they are the whole language: water is money, dashed is planned, hatched is not
 * read. Nothing here turns solid until `landed` is called, which only the chain's answer does.
 * `step` moves it by the clock, `draw` paints it, the component decides when to run either.
 */

import { GAUGE_MARKS, gaugeHeight, type TankRoute, type TankStage } from './tankMath';

type Rgb = [number, number, number];
type Pt = readonly [number, number];

const INK = '245, 228, 184';
const SPOT: Rgb = [90, 209, 230];
const NIGHT: Rgb = [5, 8, 15];
const WHITE: Rgb = [255, 255, 255];
const COLUMNS = 34;
/** How much of the tank our pool's own water fills: the gauge is measured up from here. */
export const POOL_LEVEL = 0.24;
const GAUGE_SPAN = 1 - POOL_LEVEL;
const SEA_SHARE = 0.36;

/** The beats after a landing, in seconds: poured in, paid out underneath, then the two waters mix. */
const POUR_IN = 0.9;
const PAY_OUT = 2;
const MIXED = 4.6;

export interface TankTargets {
  /** Our pool for this pair: read and quoting, not answered (hatched), or none. */
  pool: 'live' | 'unread' | 'none';
  route: TankRoute;
  stage: TankStage;
  /** Your layer's height on the gauge, 0 to 1; null when its move is not known. */
  plan: number | null;
  /** The scratch's height on the gauge; null for none. */
  scratch: number | null;
  /** The tap is held. */
  pouring: boolean;
  huePay: number;
  hueBuy: number;
}

export interface TankLayout {
  left: number;
  right: number;
  top: number;
  bottom: number;
  depth: number;
  height: number;
  /** The sea's box; null when the trade goes nowhere near it. */
  sea: { left: number; right: number; top: number; bottom: number } | null;
  /** The tank is drawn: false when the whole trade is the sea's and we have no pool. */
  tank: boolean;
  tapX: number;
  tapY: number;
}

export const DRAIN = 16;

/** Where everything stands in a canvas of this size. The component places the tap and the labels by it. */
export function tankLayout(w: number, h: number, to: Pick<TankTargets, 'pool' | 'route'>): TankLayout {
  const depth = Math.min(16, w * 0.04);
  const pad = 8;
  const tank = to.pool !== 'none' || to.route === 'own' || to.route === 'split' || to.route === 'none';
  const sea = to.route === 'split' || to.route === 'sea';
  const top = Math.min(58, h * 0.36);
  const bottom = h - DRAIN;
  const gap = Math.max(18, w * 0.055);
  const right = tank && sea ? pad + (w - pad * 2) * (1 - SEA_SHARE) - depth - gap / 2 : w - pad - depth;
  const left = pad;
  const seaBox = sea ? { left: tank ? right + depth + gap : pad, right: w - pad, top: top + (bottom - top) * 0.52, bottom } : null;
  // Off centre, so the words on the glass have the other side to themselves.
  const tapX = tank ? left + (right - left) * 0.7 : w / 2;
  return { left, right, top, bottom, depth, height: bottom - top, sea: seaBox, tank, tapX, tapY: 48 };
}

/** The y of a gauge height in a layout. */
export const gaugeY = (l: TankLayout, height: number): number => l.bottom - (POOL_LEVEL + height * GAUGE_SPAN) * l.height;

function hsl(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return [f(0), f(8), f(4)];
}
const mix = (p: Rgb, q: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(p[i]! + (q[i]! - p[i]!) * t)) as Rgb;
const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${r}, ${g}, ${b}, ${a})`;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (t: number) => t * t * (3 - 2 * t);
/** One steep wall of the scratch after another, the same every frame: a scratch does not shimmer. */
const jag = (i: number) => (((i * 7919) % 13) / 13 - 0.5) * 3.4;

interface Drop { x: number; y: number; vx: number; vy: number; r: number; color: Rgb; life: number }

export interface SwapTankScene {
  /** Moves the water; true while there is still something to see move. */
  step: (dt: number, to: TankTargets) => boolean;
  draw: (cx: CanvasRenderingContext2D, w: number, h: number, to: TankTargets, t: number) => void;
  /** At once, with nothing moving: the first frame, and every frame with reduced motion. */
  settle: (to: TankTargets) => void;
  /** The pair was turned round: the tank goes over with it. */
  turnOver: () => void;
  /** Seconds since the landing began, or null when there is none. */
  landedFor: () => number | null;
}

export function createSwapTankScene(): SwapTankScene {
  const y = new Float32Array(COLUMNS);
  const v = new Float32Array(COLUMNS);
  // Every level glides to its target; none of them jumps but on `settle`.
  let pool = 0;
  let plan = 0;
  let solid = 0;
  let tap = 0;
  let flow = 0;
  let turn = 0;
  let clock: number | null = null;
  let sea = 0;
  let drops: Drop[] = [];
  let layout = tankLayout(340, 200, { pool: 'none', route: 'none' });

  const landing = () => (clock === null ? 0 : smooth(clamp01(clock / POUR_IN)));
  const mixing = () => (clock === null ? 0 : smooth(clamp01((clock - PAY_OUT) / (MIXED - PAY_OUT))));
  const paying = () => clock !== null && clock > POUR_IN * 0.8 && clock < PAY_OUT;

  const want = (to: TankTargets) => ({
    pool: to.pool === 'live' ? 1 : 0,
    plan: to.stage === 'empty' || to.plan === null || to.route === 'sea' || to.route === 'none' ? 0 : to.plan,
    tap: to.pouring || (clock !== null && clock < POUR_IN) ? 1 : 0,
    flow: to.route === 'sea' || to.route === 'split' ? 1 : 0,
  });

  const wave = (dt: number): number => {
    let energy = 0;
    for (let i = 0; i < COLUMNS; i++) {
      const left = y[i - 1] ?? y[i]!;
      const right = y[i + 1] ?? y[i]!;
      v[i]! += (-46 * y[i]! + 640 * (left + right - 2 * y[i]!) - 2.6 * v[i]!) * dt;
    }
    for (let i = 0; i < COLUMNS; i++) {
      y[i]! += v[i]! * dt;
      energy += Math.abs(v[i]!) + Math.abs(y[i]!) * 4;
    }
    return energy / COLUMNS;
  };

  return {
    landedFor: () => clock,
    turnOver() {
      turn = 1;
      for (let i = 0; i < COLUMNS; i++) v[i]! += Math.sin((i / COLUMNS) * Math.PI * 2) * 60;
    },
    settle(to) {
      clock = to.stage === 'landed' ? MIXED - 0.01 : null;
      const w = want(to);
      pool = w.pool;
      plan = w.plan;
      solid = to.stage === 'landed' ? plan : 0;
      tap = 0;
      flow = w.flow;
      turn = 0;
      y.fill(0);
      v.fill(0);
      drops = [];
    },
    step(elapsed, to) {
      // Small even steps: one long frame (a tab coming back) never throws the water out of the tank.
      const dt = Math.min(0.05, Math.max(0, elapsed));
      const parts = Math.max(1, Math.ceil(dt / 0.008));
      const part = dt / parts;
      // The landing and the levels keep real time, so a slow phone never shows LANDED over water still dashed.
      const real = Math.max(0, elapsed);
      const pace = real / parts;
      // The landing begins with the first step that sees one. Told of it apart, a frame drawn before the page had
      // caught up forgot it, and LANDED stood over water still dashed (seen on a slowed phone, 2026-12-16).
      if (to.stage !== 'landed') clock = null;
      else if (clock === null) {
        clock = 0;
        solid = 0;
      }
      const before = clock;
      if (clock !== null) clock += real;
      if (before !== null && before < POUR_IN * 0.5 && clock! >= POUR_IN * 0.5) for (let i = 0; i < COLUMNS; i++) v[i]! += Math.sin((i / COLUMNS) * Math.PI * 3) * 70;
      let energy = 0;
      const w = want(to);
      for (let k = 0; k < parts; k++) {
        const near = (from: number, goal: number, rate: number) => from + (goal - from) * Math.min(1, pace * rate);
        const was = plan;
        pool = near(pool, w.pool, 5);
        plan = near(plan, w.plan, 9);
        tap = near(tap, w.tap, 14);
        flow = near(flow, w.flow, 7);
        solid = to.stage === 'landed' ? plan * landing() : near(solid, 0, 8);
        if (turn > 0) turn = Math.max(0, turn - part / 0.8);
        // The stream lands under the tap; a level that moves knocks the edges.
        const mid = Math.round(COLUMNS * 0.7);
        if (tap > 0.1 && layout.tank && to.route !== 'sea') {
          v[mid]! += (60 + Math.random() * 90) * part * 8 * tap;
          v[mid + 1]! -= 55 * part * 8 * tap;
        }
        const moved = plan - was;
        if (Math.abs(moved) > 0.00008) {
          v[2]! += moved * 700;
          v[COLUMNS - 3]! -= moved * 700;
        }
        energy = wave(part);
      }
      sea += dt;
      const pay = hsl(to.huePay, 0.8, 0.72);
      const buy = hsl(to.hueBuy, 0.8, 0.72);
      if (tap > 0.3 && drops.length < 60 && Math.random() < dt * 55) {
        const overboard = to.route === 'sea' && layout.sea !== null;
        const at = overboard ? (layout.sea!.left + layout.sea!.right) / 2 : layout.tapX;
        const from = overboard ? layout.sea!.top : gaugeY(layout, plan * (to.route === 'none' ? 0 : 1));
        drops.push({ x: at + (Math.random() - 0.5) * 8, y: from, vx: (Math.random() - 0.5) * 110, vy: -60 - Math.random() * 90, r: 1 + Math.random() * 1.6, color: pay, life: 0.6 });
      }
      if (paying() && drops.length < 60 && Math.random() < dt * 40) {
        drops.push({ x: layout.tapX + (Math.random() - 0.5) * 8, y: layout.bottom + DRAIN - 3, vx: (Math.random() - 0.5) * 90, vy: -30 - Math.random() * 40, r: 1 + Math.random() * 1.4, color: buy, life: 0.45 });
      }
      drops = drops.filter((d) => {
        d.vy += 520 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.life -= dt;
        return d.life > 0;
      });
      const settling = Math.abs(pool - w.pool) + Math.abs(plan - w.plan) + Math.abs(tap - w.tap) + Math.abs(flow - w.flow) + solid * (to.stage === 'landed' ? 0 : 1);
      const busy = to.pouring || to.stage === 'asking' || to.stage === 'sent' || (clock !== null && clock < MIXED);
      return busy || turn > 0 || drops.length > 0 || settling > 0.004 || energy > 0.35;
    },
    draw(cx, w, h, to, t) {
      layout = tankLayout(w, h, to);
      const { left, right, top, bottom, depth, height, tapX, tapY } = layout;
      const up = -depth * 0.62;
      const midX = (left + right) / 2;
      const pay = hsl(to.huePay, 0.74, 0.62);
      const buy = hsl(to.hueBuy, 0.72, 0.56);
      const moving = to.stage === 'asking' || to.stage === 'sent' || to.pouring;
      const march = moving ? -t * (to.stage === 'sent' ? 46 : 26) : 0;
      const landed = to.stage === 'landed';
      const poured = landing();
      const mixed = mixing();

      cx.clearRect(0, 0, w, h);
      cx.lineJoin = 'round';
      cx.lineCap = 'butt';
      const line = (pts: readonly Pt[], close = false) => {
        cx.beginPath();
        pts.forEach(([x, yy], i) => (i === 0 ? cx.moveTo(x, yy) : cx.lineTo(x, yy)));
        if (close) cx.closePath();
      };
      const dashed = (on: boolean) => {
        cx.setLineDash(on ? [5, 5] : []);
        cx.lineDashOffset = on ? march : 0;
      };

      // ── The sea: Jupiter, off to the right and lower than our rim. ──
      if (layout.sea && flow > 0.02) {
        const s = layout.sea;
        cx.save();
        cx.globalAlpha = flow;
        cx.beginPath();
        cx.rect(s.left, 0, s.right - s.left, bottom);
        cx.clip();
        const alive = moving || (landed && clock !== null && clock < MIXED);
        const swell = alive ? sea : 0;
        for (let k = 0; k < 4; k++) {
          const base = s.top + k * ((s.bottom - s.top) / 4.4);
          cx.beginPath();
          cx.moveTo(s.left, bottom);
          for (let x = s.left; x <= s.right + 4; x += 4) {
            cx.lineTo(x, base + Math.sin(x * (0.055 + k * 0.006) + k * 1.9 + swell * (1.5 - k * 0.2)) * (4.2 - k * 0.6));
          }
          cx.lineTo(s.right, bottom);
          cx.closePath();
          cx.fillStyle = rgba(mix(SPOT, NIGHT, 0.5 + k * 0.12), 0.5);
          cx.fill();
          cx.strokeStyle = rgba(mix(SPOT, WHITE, 0.35), 0.5 - k * 0.1);
          cx.lineWidth = 1.2;
          cx.stroke();
        }
        cx.restore();
      }

      // ── The stream that does not stay in our tank: over the lip on a split, straight from the tap otherwise. ──
      const overboard = (): Pt[] => {
        const s = layout.sea!;
        const end: Pt = [(s.left + s.right) / 2, s.top + 2];
        const start: Pt = to.route === 'split' ? [right + depth, gaugeY(layout, plan) + up] : [tapX, tapY];
        const peak: Pt = to.route === 'split' ? [start[0] + (end[0] - start[0]) * 0.6, start[1] - 10] : [end[0], tapY + 4];
        const pts: Pt[] = [];
        for (let i = 0; i <= 22; i++) {
          const u = i / 22;
          const a = (1 - u) ** 2;
          const b = 2 * u * (1 - u);
          pts.push([start[0] * a + peak[0] * b + end[0] * u * u, start[1] * a + peak[1] * b + end[1] * u * u]);
        }
        return pts;
      };
      const stream = (pts: readonly Pt[], color: Rgb, live: number) => {
        // Planned: the dashes alone. Poured by hand or landed: water, with its light down the middle.
        if (!landed) {
          line(pts);
          cx.strokeStyle = rgba(mix(color, WHITE, 0.35), 0.85);
          cx.lineWidth = 1.6;
          dashed(true);
          cx.stroke();
          dashed(false);
        }
        if (live < 0.03) return;
        cx.save();
        cx.lineCap = 'round';
        line(pts);
        cx.strokeStyle = rgba(color, 0.8 * live);
        cx.lineWidth = 6.4 * live;
        cx.stroke();
        line(pts);
        cx.strokeStyle = rgba(mix(color, WHITE, 0.65), 0.9 * live);
        cx.lineWidth = 2 * live;
        cx.stroke();
        cx.restore();
      };
      const planned = to.stage !== 'empty';

      if (!layout.tank) {
        if (layout.sea && (planned || to.pouring)) stream([[tapX, tapY], [tapX, layout.sea.top + 3]], pay, tap);
        for (const d of drops) {
          cx.fillStyle = rgba(d.color, Math.min(1, d.life * 2));
          cx.beginPath();
          cx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
          cx.fill();
        }
        return;
      }

      // ── The tank, turned over with the pair. ──
      cx.save();
      if (turn > 0) {
        const angle = Math.PI * smooth(turn);
        const cxMid = midX + depth / 2;
        const cyMid = (top + bottom) / 2 + up / 2;
        const lift = cyMid + (h / 2 - cyMid) * Math.sin(angle);
        // Drawn smaller while it is on its side, so the long way round stays inside the sheet.
        const wide = right + depth - left;
        const squeeze = Math.min(1, (h - 8) / (Math.abs(Math.sin(angle)) * wide + Math.abs(Math.cos(angle)) * (height - up)));
        cx.translate(cxMid, lift);
        cx.rotate(angle);
        cx.scale(squeeze, squeeze);
        cx.translate(-cxMid, -cyMid);
      }
      const back: Pt[] = [[left + depth, top + up], [right + depth, top + up], [right + depth, bottom + up], [left + depth, bottom + up]];
      line(back, true);
      cx.fillStyle = 'rgba(10, 22, 34, 0.82)';
      cx.fill();
      line([[left, bottom], [right, bottom], [right + depth, bottom + up], [left + depth, bottom + up]], true);
      cx.fillStyle = 'rgba(18, 36, 50, 0.9)';
      cx.fill();

      const poolTop = gaugeY(layout, 0);
      // The gauge on the back wall: its marks, the tens, measured up from our pool's own water.
      if (to.pool === 'live') {
        cx.lineWidth = 1;
        for (const mark of GAUGE_MARKS) {
          const gy = gaugeY(layout, gaugeHeight(mark)!) + up;
          cx.strokeStyle = `rgba(${INK}, 0.2)`;
          line([[left + depth, gy], [right + depth, gy]]);
          cx.stroke();
        }
      }

      const surface = (flat: number, i: number, room: number) => Math.max(top + 2, Math.min(bottom, flat - y[i]! * room));
      const body = (from: number, flat: number, color: Rgb, room: number, alpha: number) => {
        const pts: Pt[] = [];
        for (let i = 0; i < COLUMNS; i++) pts.push([left + ((right - left) * i) / (COLUMNS - 1), surface(flat, i, room)]);
        cx.save();
        cx.globalAlpha *= alpha;
        cx.beginPath();
        pts.forEach(([x, yy], i) => (i === 0 ? cx.moveTo(x, yy) : cx.lineTo(x, yy)));
        for (let i = pts.length - 1; i >= 0; i--) cx.lineTo(pts[i]![0] + depth, Math.max(top + up, flat * 0.35 + pts[i]![1] * 0.65 + up));
        cx.closePath();
        cx.fillStyle = rgba(mix(color, WHITE, 0.28), 0.86);
        cx.fill();
        const shade = cx.createLinearGradient(0, flat, 0, from);
        shade.addColorStop(0, rgba(color, 0.92));
        shade.addColorStop(1, rgba(mix(color, NIGHT, 0.5), 0.94));
        cx.beginPath();
        cx.moveTo(left, from);
        pts.forEach(([x, yy]) => cx.lineTo(x, Math.min(yy, from)));
        cx.lineTo(right, from);
        cx.closePath();
        cx.fillStyle = shade;
        cx.fill();
        line(pts);
        cx.strokeStyle = rgba(mix(color, WHITE, 0.7), 0.9);
        cx.lineWidth = 1.5;
        cx.stroke();
        cx.restore();
      };

      // Our pool's own water, in the colour of the coin you buy.
      if (pool > 0.01) body(bottom, bottom - (bottom - poolTop) * pool, buy, solid > 0.01 ? 0.25 : 1, 1);
      else {
        // Dry, or not read: the line the water will stand at, hatched only when a read failed.
        if (to.pool === 'unread') {
          cx.save();
          line([[left, poolTop], [right, poolTop], [right, bottom], [left, bottom]], true);
          cx.clip();
          cx.strokeStyle = `rgba(${INK}, 0.3)`;
          cx.lineWidth = 1;
          for (let x = left - height; x < right + height; x += 8) {
            line([[x, bottom], [x + height, bottom - height]]);
            cx.stroke();
          }
          cx.restore();
        }
        cx.strokeStyle = `rgba(${INK}, 0.4)`;
        cx.lineWidth = 1;
        cx.setLineDash([3, 6]);
        line([[left, poolTop], [right, poolTop]]);
        cx.stroke();
        cx.setLineDash([]);
      }

      // ── Your coin, on top: dashed while it is planned, water once it landed. ──
      if (plan > 0.004) {
        const planTop = gaugeY(layout, plan);
        if (solid > 0.004) body(poolTop, gaugeY(layout, solid), mix(pay, buy, mixed * 0.85), 1, 1);
        if (poured < 1) {
          const fade = 1 - poured;
          cx.save();
          cx.globalAlpha = fade;
          line([[left, planTop], [right, planTop], [right, poolTop], [left, poolTop]], true);
          cx.fillStyle = rgba(pay, to.pouring ? 0.3 : 0.16);
          cx.fill();
          line([[left, planTop], [right, planTop], [right + depth, planTop + up], [left + depth, planTop + up]], true);
          cx.fillStyle = rgba(mix(pay, WHITE, 0.2), to.pouring ? 0.26 : 0.14);
          cx.fill();
          cx.strokeStyle = rgba(mix(pay, WHITE, 0.45), 0.95);
          cx.lineWidth = 1.7;
          dashed(true);
          line([[left, poolTop], [left, planTop], [right, planTop], [right, poolTop]]);
          cx.stroke();
          line([[left, planTop], [left + depth, planTop + up], [right + depth, planTop + up], [right, planTop]]);
          cx.stroke();
          dashed(false);
          cx.restore();
        }
      }

      // The stream from the tap into our tank.
      if (to.route !== 'sea' && (planned || to.pouring) && turn === 0) {
        const down = plan > 0.004 ? gaugeY(layout, landed ? Math.max(solid, 0.01) : plan) : pool > 0.01 ? poolTop : bottom;
        const live = tap * (landed ? 1 - clamp01((poured - 0.75) * 4) : 1);
        if (!landed || live > 0.03) stream([[tapX, tapY], [tapX, Math.max(tapY + 6, down + 3)]], pay, live);
      }

      // The spout on a split: a notch in the glass where your water leaves our tank.
      if (to.route === 'split' && layout.sea && plan > 0.004) {
        const lip = gaugeY(layout, plan) + up;
        cx.strokeStyle = `rgba(${INK}, 0.9)`;
        cx.lineWidth = 2;
        line([[right + depth - 7, lip], [right + depth + 5, lip + 2]]);
        cx.stroke();
      }

      // Paid out underneath: the coin you bought, leaving.
      if (paying()) {
        const k = clamp01((clock! - POUR_IN * 0.8) / 0.25) * (1 - clamp01((clock! - PAY_OUT + 0.3) / 0.3));
        cx.strokeStyle = rgba(buy, 0.9);
        cx.lineWidth = 7 * k;
        line([[tapX, bottom], [tapX, h]]);
        cx.stroke();
        cx.strokeStyle = rgba(mix(buy, WHITE, 0.65), 0.9);
        cx.lineWidth = 2.2 * k;
        line([[tapX, bottom], [tapX, h]]);
        cx.stroke();
      }

      for (const d of drops) {
        cx.fillStyle = rgba(d.color, Math.min(1, d.life * 2));
        cx.beginPath();
        cx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        cx.fill();
      }

      // The glass, over the water.
      cx.strokeStyle = `rgba(${INK}, 0.62)`;
      cx.lineWidth = 1.3;
      line([[left, top], [right, top], [right, bottom], [left, bottom]], true);
      cx.stroke();
      cx.strokeStyle = `rgba(${INK}, 0.38)`;
      cx.lineWidth = 1;
      line([[left, top], [left + depth, top + up], [right + depth, top + up], [right + depth, bottom + up], [right, bottom]]);
      cx.stroke();
      line([[right, top], [right + depth, top + up]]);
      cx.stroke();
      // The valve underneath.
      cx.fillStyle = 'rgba(28, 34, 44, 0.95)';
      cx.strokeStyle = `rgba(${INK}, 0.62)`;
      line([[tapX - 9, bottom], [tapX + 9, bottom], [tapX + 6, bottom + 5], [tapX - 6, bottom + 5]], true);
      cx.fill();
      cx.stroke();

      // Jupiter pays more: our tank is lidded, and the stream goes over it.
      if (to.route === 'sea') {
        line([[left, top], [right, top], [right + depth, top + up], [left + depth, top + up]], true);
        cx.fillStyle = 'rgba(28, 34, 44, 0.94)';
        cx.fill();
        cx.strokeStyle = `rgba(${INK}, 0.75)`;
        cx.lineWidth = 1.2;
        cx.stroke();
      }

      // The scratch on the glass: past this the swap cancels itself.
      if (to.scratch !== null && !landed && turn === 0 && plan > 0.004) {
        const sy = gaugeY(layout, to.scratch);
        const pts: Pt[] = [];
        for (let i = 0; i <= 26; i++) pts.push([left + 4 + ((right - left - 8) * i) / 26, sy + jag(i)]);
        line(pts);
        cx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        cx.lineWidth = 3.4;
        cx.stroke();
        line(pts);
        cx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
        cx.lineWidth = 1.1;
        cx.stroke();
      }
      cx.restore();

      if (layout.sea && (planned || to.pouring) && (to.route === 'sea' || plan > 0.004) && turn === 0) {
        stream(overboard(), pay, landed ? (clock !== null && clock < PAY_OUT ? 1 - clamp01((clock - POUR_IN) / 0.5) : 0) : tap);
      }
    },
  };
}
