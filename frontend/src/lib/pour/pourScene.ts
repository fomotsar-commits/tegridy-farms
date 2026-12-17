/**
 * The pour, drawn: one open tank cut through the middle, a coin's water in each chamber, a gate
 * between them, a stream from each tap. Canvas 2D, framework free. `step` moves it by the clock and
 * `draw` paints it; the component decides when to run either (components/pour/PourTank.tsx).
 * In the drawing set's own inks (styles/dwg.css), so it reads as the Pools page's tank farm, close up.
 */

const INK = '245, 228, 184';
const SPOT: Rgb = [90, 209, 230];
const COLUMNS = 26;

type Rgb = [number, number, number];

export interface PourTargets {
  /** Where each chamber's water is going, 0 to 1. */
  a: number;
  b: number;
  /** Which taps run. */
  pourA: boolean;
  pourB: boolean;
  /** 0 the gate is shut, 1 it is up and the two waters are one. */
  gate: number;
  hueA: number;
  hueB: number;
}

interface Chamber {
  level: number;
  speed: number;
  y: Float32Array;
  v: Float32Array;
}
interface Drop { x: number; y: number; vx: number; vy: number; r: number; hue: number; life: number }

const chamber = (): Chamber => ({ level: 0, speed: 0, y: new Float32Array(COLUMNS), v: new Float32Array(COLUMNS) });

function hsl(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return [f(0), f(8), f(4)];
}
const mix = (p: Rgb, q: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(p[i]! + (q[i]! - p[i]!) * t)) as Rgb;
const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${r}, ${g}, ${b}, ${a})`;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** The tank's box inside a canvas of this size, in CSS px. The component places the taps and grips by it. */
export function tankBox(w: number, h: number, sealed: boolean) {
  const depth = Math.min(18, w * 0.045);
  const top = sealed ? 22 : 74;
  const left = 10;
  const right = w - 10 - depth;
  const bottom = h - 8;
  return { left, right, top, bottom, depth, mid: (left + right) / 2, height: bottom - top };
}

export interface PourScene {
  /** Moves the water; true while there is still something to see move. */
  step: (dt: number, to: PourTargets) => boolean;
  draw: (cx: CanvasRenderingContext2D, w: number, h: number, to: PourTargets, sealed: boolean, t: number) => void;
  /** At once, with nothing moving: the first frame, and every frame with reduced motion. */
  settle: (to: PourTargets) => void;
  /** A knock on the water (the gate let go, the pool open). */
  splash: (strength: number) => void;
}

export function createPourScene(): PourScene {
  const a = chamber();
  const b = chamber();
  let drops: Drop[] = [];
  let run = { a: 0, b: 0 };
  let box = tankBox(320, 240, false);

  const wave = (c: Chamber, dt: number): number => {
    let energy = 0;
    const n = COLUMNS;
    for (let i = 0; i < n; i++) {
      const left = c.y[i - 1] ?? c.y[i]!;
      const right = c.y[i + 1] ?? c.y[i]!;
      const pull = -46 * c.y[i]! + 620 * (left + right - 2 * c.y[i]!) - 2.6 * c.v[i]!;
      c.v[i]! += pull * dt;
    }
    for (let i = 0; i < n; i++) {
      c.y[i]! += c.v[i]! * dt;
      energy += Math.abs(c.v[i]!) + Math.abs(c.y[i]!) * 4;
    }
    return energy / n;
  };

  return {
    settle(to) {
      a.level = to.a;
      b.level = to.b;
      for (const c of [a, b]) {
        c.speed = 0;
        c.y.fill(0);
        c.v.fill(0);
      }
      drops = [];
      run = { a: 0, b: 0 };
    },
    splash(strength) {
      for (const c of [a, b]) for (let i = 0; i < COLUMNS; i++) c.v[i]! += Math.sin((i / COLUMNS) * Math.PI * 2) * 90 * strength;
    },
    step(elapsed, to) {
      // Small even steps: one long frame (a tab coming back) never throws the water out of the tank.
      const dt = Math.min(0.05, Math.max(0, elapsed));
      const parts = Math.max(1, Math.ceil(dt / 0.008));
      const part = dt / parts;
      let energy = 0;
      for (let k = 0; k < parts; k++) {
        energy = 0;
        for (const [c, goal, pouring, at] of [[a, to.a, to.pourA, 0.5], [b, to.b, to.pourB, 0.5]] as const) {
          const before = c.level;
          c.speed += ((goal - c.level) * 90 - c.speed * 17) * part;
          c.level += c.speed * part;
          const i = Math.round(at * (COLUMNS - 1));
          if (pouring && c.level > 0.01) {
            c.v[i]! += (70 + Math.random() * 90) * part * 9;
            c.v[i + 1]! -= 60 * part * 9;
          } else if (Math.abs(c.level - before) > 0.0002) {
            c.v[2]! += (c.level - before) * 900;
            c.v[COLUMNS - 3]! -= (c.level - before) * 900;
          }
          energy += wave(c, part) + Math.abs(goal - c.level) * 60;
        }
        run.a += ((to.pourA ? 1 : 0) - run.a) * Math.min(1, part * 14);
        run.b += ((to.pourB ? 1 : 0) - run.b) * Math.min(1, part * 14);
      }
      const quarter = (box.right - box.left) / 4;
      for (const [on, c, x, hue] of [[to.pourA, a, box.left + quarter, to.hueA], [to.pourB, b, box.right - quarter, to.hueB]] as const) {
        if (on && drops.length < 70 && Math.random() < dt * 60) {
          drops.push({ x: x + (Math.random() - 0.5) * 8, y: box.bottom - c.level * box.height, vx: (Math.random() - 0.5) * 120, vy: -70 - Math.random() * 110, r: 1 + Math.random() * 1.8, hue, life: 0.7 });
        }
      }
      drops = drops.filter((d) => {
        d.vy += 520 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.life -= dt;
        const c = d.x < box.mid ? a : b;
        return d.life > 0 && d.x > box.left && d.x < box.right && !(d.vy > 0 && d.y > box.bottom - c.level * box.height);
      });
      return energy > 0.35 || drops.length > 0 || to.pourA || to.pourB || run.a > 0.02 || run.b > 0.02;
    },
    draw(cx, w, h, to, sealed, t) {
      box = tankBox(w, h, sealed);
      const { left, right, top, bottom, depth, mid, height } = box;
      const g = smooth(Math.max(0, Math.min(1, to.gate)));
      cx.clearRect(0, 0, w, h);
      cx.lineJoin = 'round';

      // The tank behind the water: the back wall and the floor, in the sheet's ink.
      const up = -depth * 0.62;
      const path = (pts: readonly (readonly [number, number])[]) => {
        cx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? cx.moveTo(x, y) : cx.lineTo(x, y)));
        cx.closePath();
      };
      path([[left + depth, top + up], [right + depth, top + up], [right + depth, bottom + up], [left + depth, bottom + up]]);
      cx.fillStyle = 'rgba(10, 22, 34, 0.82)';
      cx.fill();
      path([[left, bottom], [right, bottom], [right + depth, bottom + up], [left + depth, bottom + up]]);
      cx.fillStyle = 'rgba(18, 36, 50, 0.9)';
      cx.fill();
      // The staff gauge on the back wall: quarters, the half longer.
      cx.lineWidth = 1;
      for (let i = 1; i < 8; i++) {
        const y = top + up + (height * i) / 8;
        cx.strokeStyle = `rgba(${INK}, ${i === 4 ? 0.2 : 0.09})`;
        cx.beginPath();
        cx.moveTo(left + depth, y);
        cx.lineTo(right + depth, y);
        cx.stroke();
      }

      const even = (a.level + b.level) / 2;
      const surface = (c: Chamber, i: number) => {
        const level = c.level + (even - c.level) * g;
        return level <= 0.002 ? bottom : Math.min(bottom, Math.max(top + 2, bottom - level * height - c.y[i]! * Math.min(1, level * 8)));
      };
      const water = (c: Chamber, x0: number, x1: number, hue: number) => {
        const level = c.level + (even - c.level) * g;
        if (level <= 0.002) return;
        const body = mix(hsl(hue, 0.72, 0.6), SPOT, g);
        const flat = bottom - level * height;
        const pts: [number, number][] = [];
        for (let i = 0; i < COLUMNS; i++) pts.push([x0 + ((x1 - x0) * i) / (COLUMNS - 1), surface(c, i)]);
        // The top of the water, seen from above: the front edge to the back wall.
        cx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? cx.moveTo(x, y) : cx.lineTo(x, y)));
        for (let i = pts.length - 1; i >= 0; i--) cx.lineTo(pts[i]![0] + depth, Math.max(top + up, flat * 0.35 + pts[i]![1] * 0.65 + up));
        cx.closePath();
        cx.fillStyle = rgba(mix(body, [255, 255, 255], 0.28), 0.86);
        cx.fill();
        // The front: deeper is darker.
        const shade = cx.createLinearGradient(0, bottom - level * height, 0, bottom);
        shade.addColorStop(0, rgba(body, 0.9));
        shade.addColorStop(1, rgba(mix(body, [5, 8, 15], 0.62), 0.94));
        cx.beginPath();
        cx.moveTo(x0, bottom);
        pts.forEach(([x, y]) => cx.lineTo(x, y));
        cx.lineTo(x1, bottom);
        cx.closePath();
        cx.fillStyle = shade;
        cx.fill();
        cx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? cx.moveTo(x, y) : cx.lineTo(x, y)));
        cx.strokeStyle = rgba(mix(body, [255, 255, 255], 0.7), 0.9);
        cx.lineWidth = 1.6;
        cx.stroke();
      };
      water(a, left, mid, to.hueA);
      water(b, mid, right, to.hueB);

      // Swirls where the two waters meet, once the gate is off the floor.
      if (g > 0.02 && even > 0.04) {
        cx.save();
        cx.globalAlpha = g * 0.55;
        cx.lineWidth = 1.4;
        for (let k = 0; k < 5; k++) {
          const y = bottom - even * height * (0.16 + k * 0.17);
          const reach = (right - left) * 0.42 * g;
          cx.strokeStyle = rgba(hsl(k % 2 ? to.hueA : to.hueB, 0.8, 0.78), 0.9);
          cx.beginPath();
          for (let i = 0; i <= 24; i++) {
            const u = i / 24;
            const x = mid + (u - 0.5) * 2 * reach;
            const yy = y + Math.sin(u * 9 + t * 2.4 + k * 1.7) * 5 * g;
            if (i === 0) cx.moveTo(x, yy);
            else cx.lineTo(x, yy);
          }
          cx.stroke();
        }
        cx.restore();
      }

      // The streams, from the tap to the water.
      if (!sealed) {
        const quarter = (right - left) / 4;
        for (const [on, x, c, hue] of [[run.a, left + quarter, a, to.hueA], [run.b, right - quarter, b, to.hueB]] as const) {
          if (on < 0.02) continue;
          const y0 = top - 16;
          const y1 = surface(c, Math.round(COLUMNS / 2)) + 4;
          const wide = 3.4 * on;
          const body = hsl(hue, 0.78, 0.68);
          const flow = cx.createLinearGradient(x - wide, 0, x + wide, 0);
          flow.addColorStop(0, rgba(body, 0.55));
          flow.addColorStop(0.4, rgba(mix(body, [255, 255, 255], 0.6), 0.95));
          flow.addColorStop(1, rgba(body, 0.6));
          cx.fillStyle = flow;
          cx.beginPath();
          cx.moveTo(x - wide, y0);
          for (let i = 0; i <= 10; i++) cx.lineTo(x - wide * (1 - i * 0.03) + Math.sin(i * 1.3 + t * 16) * 0.7, y0 + ((y1 - y0) * i) / 10);
          for (let i = 10; i >= 0; i--) cx.lineTo(x + wide * (1 - i * 0.03) + Math.sin(i * 1.1 + t * 14) * 0.7, y0 + ((y1 - y0) * i) / 10);
          cx.closePath();
          cx.fill();
        }
      }
      for (const d of drops) {
        cx.fillStyle = rgba(hsl(d.hue, 0.8, 0.75), Math.min(1, d.life * 2));
        cx.beginPath();
        cx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        cx.fill();
      }

      // The gate: a hatched plate in the sheet's ink, up out of the tank as the ring fills.
      const lift = g * (height + 26);
      cx.save();
      cx.beginPath();
      cx.rect(0, sealed ? 0 : top - 34, w, bottom - (sealed ? 0 : top - 34) + 2);
      cx.clip();
      const gt = top - 5 - lift;
      const gb = bottom - lift;
      path([[mid, gt], [mid + depth, gt + up], [mid + depth, gb + up], [mid, gb]]);
      cx.fillStyle = 'rgba(28, 34, 44, 0.92)';
      cx.fill();
      cx.save();
      cx.clip();
      cx.strokeStyle = `rgba(${INK}, 0.22)`;
      cx.lineWidth = 1;
      for (let y = gt - 30; y < gb + 30; y += 7) {
        cx.beginPath();
        cx.moveTo(mid, y);
        cx.lineTo(mid + depth, y - 12);
        cx.stroke();
      }
      cx.restore();
      cx.strokeStyle = `rgba(${INK}, 0.75)`;
      cx.lineWidth = 1.2;
      path([[mid, gt], [mid + depth, gt + up], [mid + depth, gb + up], [mid, gb]]);
      cx.stroke();
      cx.restore();

      // The tank's edges, over the water.
      cx.strokeStyle = `rgba(${INK}, 0.62)`;
      cx.lineWidth = 1.3;
      path([[left, top], [right, top], [right, bottom], [left, bottom]]);
      cx.stroke();
      cx.strokeStyle = `rgba(${INK}, 0.38)`;
      cx.lineWidth = 1;
      cx.beginPath();
      cx.moveTo(left, top);
      cx.lineTo(left + depth, top + up);
      cx.lineTo(right + depth, top + up);
      cx.lineTo(right + depth, bottom + up);
      cx.lineTo(right, bottom);
      cx.moveTo(right, top);
      cx.lineTo(right + depth, top + up);
      cx.stroke();
    },
  };
}
