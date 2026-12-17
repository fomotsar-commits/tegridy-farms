/**
 * THE GLOW (the island, the owner's word 11-20): the moment for held time, the third of the family.
 *
 * A buy lights the shore (lib/shoreMoment.ts: bioluminescence). An add lights the floor (lib/floorMoment.ts:
 * sonoluminescence). Nothing on the venue played for the hold itself, which is the one thing the island counts.
 * Thermoluminescence: a grain of sand stores energy for as long as it lies; warm it and the stored time comes out
 * as light, brighter the longer it lay. It is how old things are dated. Here the sand is the shore, the warmth is
 * the wallet's heat, and every grain that lights is a day it held.
 *
 * The card's head is the shore's sand at night, seen low from where the wallet's own light sits (the ring). The
 * warmth runs out from the ring across the sand as far as the wallet's degrees reach. The sand it passes lights,
 * a grain a day, in bands: to 30° (Observer), to 80° (Resident), to 300° (Builder), to 800° (Elder), each in its
 * tier's colour. Each line the warmth crosses flashes once, white, along its whole arc; the last one it crosses is
 * the moment: light leaves the sand and rises past the card, the card's edge takes the line's colour, and the lit
 * sand takes three beats, as the shore and the floor do. The next line ahead waits in the dark as a dotted arc with
 * its name (left off the GIF's last frame: `noNext`). Rest: the sand breathes.
 *
 * Framework free, as its two siblings: two canvases and the ring element in, one stop function out. The island's
 * own page (the-glow v2, the owner's yes 11-20 11:36 PM) is this code with a stand-in card around it.
 */
export type GlowState =
  /** Play the moment once, for this line. */
  | 'playing'
  /** It played already (a card raised again): the rest, at once, nothing moves. */
  | 'lit';
export type GlowTier = 'Observer' | 'Resident' | 'Builder' | 'Elder';
type RGB = [number, number, number];
export interface GlowLine { deg: number; tier: GlowTier; rgb: RGB }
/** The island's four lines (heatOracle.ts TIER_FLOORS), each in its tier's colour as the moment draws it. */
export const GLOW_LINES: readonly GlowLine[] = [
  { deg: 30, tier: 'Observer', rgb: [150, 112, 255] },
  { deg: 80, tier: 'Resident', rgb: [49, 208, 170] },
  { deg: 300, tier: 'Builder', rgb: [124, 232, 118] },
  { deg: 800, tier: 'Elder', rgb: [248, 226, 170] },
];
export interface GlowMomentOptions {
  /** The card's head: a canvas across the card's full width, 214 px tall, inside its top corners. */
  head: HTMLCanvasElement;
  /** A fixed canvas over the whole screen (inset 0, pointer-events none) above the card: the light leaves the card. */
  fx: HTMLCanvasElement;
  /** The 56 px ring on the head's bottom edge. The engine sets ring.dataset.glow = 'lit' and --glow-hue as the warmth starts. */
  ring: HTMLElement;
  state: GlowState;
  /** The wallet: its own sand, the same grains every time. */
  wallet: string;
  /** The wallet's degrees as the island serves them: how far the warmth runs. */
  degrees: number;
  /** Days held as the island reckons them (lib/heat/daysHeld.ts): one grain each, to a cap. Null: a sand of its own. */
  days: number | null;
  /** prefers-reduced-motion: a short run, no light leaving the card, and once the beats settle the loop stops. */
  reduced: boolean;
  /** The GIF's last frame: the next line's dotted arc and its name are left off, so the headline stands alone. */
  noNext?: boolean;
  /** The venue's tick(): the warmth starting, each line crossed (the last one strongest), each beat. A weight, 8 to 22. */
  onTick?: (weight: number) => void;
  /** How far the warmth has run, 0 to 1. */
  onProgress?: (k: number) => void;
  /** Each line crossed, in order; `top` for the last one: the card's edge takes its colour. */
  onLine?: (tier: GlowTier, top: boolean) => void;
  /** The warmth has run its course: the line under the title shows. */
  onLanded?: () => void;
  /** Each of the three beats, 1 to 3: the card's edge flares for 240 ms. */
  onBeat?: (n: number) => void;
}
export interface GlowMoment {
  /** Stop drawing and clear the fx canvas. Call on unmount or close. */
  stop: () => void;
}
interface Grain { d: number; x: number; y: number; s: number; band: number; old: boolean; ph: number; w: number; j: number }
interface Mote { x: number; y: number; vx: number; vy: number; life: number; max: number; s: number; band: number; ph: number; d: number }
interface Sprite { g: HTMLCanvasElement; h: HTMLCanvasElement }

const KLOG = Math.log(1 + 800 / 12);
/** How far across the sand a temperature reaches: 30° about a third of the way to the water, 800° the waterline. */
export const glowReach = (deg: number): number => Math.min(1.13, Math.log(1 + Math.max(0, deg) / 12) / KLOG);
const FAN = Math.PI / 2; // the sand in front of the ring, edge to edge
const MAX_GRAINS = 1100, BEATS = 3, REST_BREATH_S = 3.4;
const clamp = (x: number, a: number, b: number): number => Math.max(a, Math.min(b, x));
const easeOut = (x: number): number => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const invEaseOut = (y: number): number => 1 - Math.cbrt(1 - clamp(y, 0, 1));
function hash(s: string): number { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
function seeded(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function sprite(r: number, stops: [number, string][]): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = c.height = r * 2;
  const g = c.getContext('2d'); if (!g) return c;
  const gr = g.createRadialGradient(r, r, 0, r, r, r); for (const [at, col] of stops) gr.addColorStop(at, col);
  g.fillStyle = gr; g.fillRect(0, 0, r * 2, r * 2); return c;
}
const grainSprite = (rgb: RGB) => sprite(24, [[0, 'rgba(255,255,255,1)'], [0.13, `rgba(${rgb},.97)`], [0.34, `rgba(${rgb},.3)`], [1, `rgba(${rgb},0)`]]);
const haloSprite = (rgb: RGB) => sprite(48, [[0, `rgba(${rgb},.5)`], [0.4, `rgba(${rgb},.14)`], [1, `rgba(${rgb},0)`]]);

export function startGlowMoment(o: GlowMomentOptions): GlowMoment {
  const hctx = o.head.getContext('2d'), fctx = o.fx.getContext('2d');
  if (!hctx || !fctx) return { stop: () => undefined }; // jsdom and the like: nothing to draw on
  const DPR = Math.min(2, window.devicePixelRatio || 1);
  const deg = Math.max(0, o.degrees || 0);
  const passed = GLOW_LINES.filter((l) => deg >= l.deg);
  const top = passed.length ? passed[passed.length - 1]! : null;
  const next = GLOW_LINES.find((l) => deg < l.deg) ?? null;
  const rLit = Math.max(0.1, glowReach(deg));
  const days = o.days == null ? null : Math.max(0, Math.round(o.days));
  const SPR: Sprite[] = GLOW_LINES.map((l) => ({ g: grainSprite(l.rgb), h: haloSprite(l.rgb) }));
  const PRE: Sprite = { g: grainSprite([255, 226, 190]), h: haloSprite([255, 200, 150]) };
  const WHITE = sprite(24, [[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(255,250,235,.7)'], [1, 'rgba(255,240,210,0)']]);
  const WARM = sprite(96, [[0, 'rgba(255,214,150,.55)'], [0.35, 'rgba(255,170,90,.16)'], [1, 'rgba(255,140,60,0)']]);
  let W = 0, H = 0, WATER = 0, HORIZON = 0, FW = 0, FH = 0, raf = 0, stopped = false;
  /** The loop has stopped on a still: a resize clears the canvases, so it draws that still again (review of #1395). */
  let still = false;
  let bg: HTMLCanvasElement | null = null, speck: HTMLCanvasElement[] = [];
  const KP = 0.45, far = (Y: number) => (Y * (1 + KP)) / (1 + Y * KP);
  /** A place on the sand (how far from the ring, which way) to a place on the head. */
  const proj = (d: number, th: number) => {
    const X = d * Math.sin(th), Y = Math.max(0, d * Math.cos(th)), ff = far(Y);
    return { x: W / 2 + X * W * 1.22 * (1 - 0.26 * Math.min(1.1, ff)), y: H - ff * (H - WATER), s: 1 - 0.6 * Math.min(1, ff) };
  };
  const bandOf = (d: number) => { for (let i = 0; i < GLOW_LINES.length; i++) if (d <= glowReach(GLOW_LINES[i]!.deg)) return i; return GLOW_LINES.length - 1; };

  // ── the grains: one for every day held, laid across the sand the warmth will reach ──
  let grains: Grain[] = [], motes: Mote[] = [], big = 1;
  function lay(): void {
    const r2 = seeded(hash('lay-' + o.wallet));
    const n = clamp(days == null ? 240 : days, 10, MAX_GRAINS);
    grains = [];
    for (let i = 0; i < n; i++) {
      let d = 0, p = proj(0, 0);
      for (let k = 0; k < 8; k++) { d = rLit * Math.sqrt(0.012 + r2() * 0.988); p = proj(d, (r2() * 2 - 1) * FAN); if (p.x > -4 && p.x < W + 4) break; }
      grains.push({ d, x: p.x, y: p.y, s: p.s * (0.62 + r2() * 0.95), band: bandOf(d), old: r2() < 0.2, ph: r2() * 6.283, w: 1.1 + r2() * 2.7, j: r2() });
    }
    grains.sort((a, b) => b.d - a.d); // far first: the near grains draw over them
    big = clamp(1.38 - n / 520, 1, 1.38); // a few days are a few grains: each one larger
  }

  // ── the night the sand lies in, drawn once ──
  function paintBg(): void {
    bg = document.createElement('canvas'); bg.width = Math.round(W * DPR); bg.height = Math.round(H * DPR);
    const g = bg.getContext('2d'); if (!g) return; g.setTransform(DPR, 0, 0, DPR, 0, 0);
    const r3 = seeded(hash('night-' + o.wallet));
    const sky = g.createLinearGradient(0, 0, 0, HORIZON); sky.addColorStop(0, '#03050d'); sky.addColorStop(1, '#10203a');
    g.fillStyle = sky; g.fillRect(0, 0, W, HORIZON);
    for (let i = 0; i < 46; i++) { const x = r3() * W, y = r3() * (HORIZON - 6), a = 0.18 + r3() * 0.55, s = r3() < 0.12 ? 1.3 : 0.75; g.fillStyle = `rgba(214,226,255,${a})`; g.fillRect(x, y, s, s); }
    // the far shore: a low ridge, its bungalows, a palm, and the lighthouse
    const ridgeY = (x: number) => HORIZON - 3 - Math.sin(x / W * 3.1) * 5 - Math.sin(x / 23 + 1.3) * 1.6 - (x > W * 0.62 ? (x - W * 0.62) / W * 9 : 0);
    g.fillStyle = '#060b14'; g.beginPath(); g.moveTo(0, HORIZON + 1);
    for (let x = 0; x <= W; x += 6) g.lineTo(x, ridgeY(x));
    g.lineTo(W, HORIZON + 1); g.closePath(); g.fill();
    for (const fx of [0.16, 0.27, 0.36, 0.52, 0.6]) { const x = fx * W, y = ridgeY(x); g.fillStyle = '#060b14'; g.beginPath(); g.moveTo(x - 6, y + 1); g.lineTo(x, y - 5); g.lineTo(x + 6, y + 1); g.closePath(); g.fill(); g.fillStyle = 'rgba(255,196,110,.22)'; g.beginPath(); g.arc(x, y - 0.5, 4.2, 0, 7); g.fill(); g.fillStyle = 'rgba(255,214,140,.98)'; g.fillRect(x - 1, y - 1.4, 2, 2); }
    { const x = W * 0.44, y = ridgeY(x); g.strokeStyle = '#060b14'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(x, y + 1); g.quadraticCurveTo(x + 2, y - 7, x + 1, y - 13); g.stroke(); for (const a of [-2.5, -1.9, -1.2, -0.5, 0.2]) { g.beginPath(); g.moveTo(x + 1, y - 13); g.quadraticCurveTo(x + 1 + Math.cos(a) * 5, y - 13 + Math.sin(a) * 5 - 2, x + 1 + Math.cos(a) * 9, y - 13 + Math.sin(a) * 6 + 2); g.stroke(); } }
    { const x = W * 0.86, y = ridgeY(x); g.fillStyle = '#070d18'; g.beginPath(); g.moveTo(x - 2.6, y + 1); g.lineTo(x - 1.5, y - 15); g.lineTo(x + 1.5, y - 15); g.lineTo(x + 2.6, y + 1); g.closePath(); g.fill(); g.fillRect(x - 2.4, y - 18, 4.8, 3); }
    // the water, then the sand
    const sea = g.createLinearGradient(0, HORIZON, 0, WATER); sea.addColorStop(0, '#06111b'); sea.addColorStop(1, '#081a22');
    g.fillStyle = sea; g.fillRect(0, HORIZON + 1, W, WATER - HORIZON);
    for (let i = 0; i < 26; i++) { const y = HORIZON + 3 + r3() * (WATER - HORIZON - 5), x = r3() * W, l = 6 + r3() * 22; g.fillStyle = `rgba(150,200,215,${0.04 + r3() * 0.07})`; g.fillRect(x, y, l, 0.7); }
    const sand = g.createLinearGradient(0, WATER, 0, H); sand.addColorStop(0, '#0b1016'); sand.addColorStop(0.5, '#0a0d13'); sand.addColorStop(1, '#07090e');
    g.fillStyle = sand; g.fillRect(0, WATER, W, H - WATER);
    for (let i = 0; i < 900; i++) { const v = Math.pow(r3(), 1.5), y = WATER + 2 + v * (H - WATER - 2), x = r3() * W, s = 0.45 + v * 1.25; g.fillStyle = `rgba(${(150 + r3() * 60) | 0},${(160 + r3() * 50) | 0},${(190 + r3() * 40) | 0},${0.05 + r3() * 0.11})`; g.fillRect(x, y, s, s * 0.8); }
    const wl = g.createLinearGradient(0, WATER - 3, 0, WATER + 5); wl.addColorStop(0, 'rgba(160,215,225,0)'); wl.addColorStop(0.45, 'rgba(160,215,225,.2)'); wl.addColorStop(1, 'rgba(160,215,225,0)');
    g.fillStyle = wl; g.fillRect(0, WATER - 3, W, 8);
  }
  // The sand's own sparkle where it is lit, one sheet a colour (the warm sand before any line, then each line's): the bright grains over it are the days.
  function paintSpeck(): void {
    const sheets: RGB[] = [[255, 214, 170], ...GLOW_LINES.map((l) => l.rgb)];
    speck = sheets.map((rgb) => {
      const c = document.createElement('canvas'); c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
      const g = c.getContext('2d'); if (!g) return c; g.setTransform(DPR, 0, 0, DPR, 0, 0);
      const r5 = seeded(hash('speck-' + o.wallet));
      for (let i = 0; i < 3400; i++) { const v = Math.pow(r5(), 1.35), y = WATER + v * (H - WATER), x = r5() * W, sz = 0.4 + v * 1.05, a = 0.16 + r5() * 0.5; g.fillStyle = r5() < 0.16 ? `rgba(255,255,255,${a})` : `rgba(${rgb},${a})`; g.fillRect(x, y, sz, sz * 0.8); }
      return c;
    });
  }
  function size(): void {
    const r = o.head.getBoundingClientRect(); W = r.width; H = r.height; HORIZON = H * 0.2; WATER = H * 0.31;
    o.head.width = Math.round(W * DPR); o.head.height = Math.round(H * DPR); hctx!.setTransform(DPR, 0, 0, DPR, 0, 0);
    FW = window.innerWidth; FH = window.innerHeight; o.fx.width = Math.round(FW * DPR); o.fx.height = Math.round(FH * DPR); fctx!.setTransform(DPR, 0, 0, DPR, 0, 0);
    paintBg(); lay(); paintSpeck();
  }

  // ── the times ──
  const T0 = 0.18, DUR = o.reduced ? 0.5 : 1.15 + 1.75 * Math.min(1, rLit);
  const lineAt = passed.map((l) => T0 + DUR * invEaseOut(glowReach(l.deg) / rLit)); // the second the warmth crosses each line
  const LAND = T0 + DUR, BEAT0 = LAND + 0.5, BEAT_GAP = 0.44;
  let t0 = 0, struck = false, landed = false, beats = 0, lastK = -1;
  const lineDone = passed.map(() => false);
  const atRest = o.state === 'lit';
  const WAVE = 2.5; // how fast a line's colour runs out from the ring across the lit sand, sand-widths a second
  /** The colour a place on the lit sand has now: the last line whose colour has reached it (-1: warm, no line yet). */
  const hueAt = (d: number, t: number) => { let c = -1; for (let i = 0; i < passed.length; i++) if (lineDone[i] && (t - lineAt[i]!) * WAVE >= d) c = i; return c; };

  function arc(g: CanvasRenderingContext2D, r: number, fromTh: number, toTh: number): void { g.beginPath(); for (let i = 0; i <= 64; i++) { const th = fromTh + (i / 64) * (toTh - fromTh), p = proj(r, th); if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y); } }
  function bandPath(g: CanvasRenderingContext2D, rin: number, rout: number): void { g.beginPath(); for (let i = 0; i <= 52; i++) { const th = -FAN + (i / 52) * 2 * FAN, p = proj(rout, th); if (i === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y); } for (let i = 52; i >= 0; i--) { const th = -FAN + (i / 52) * 2 * FAN, p = proj(rin, th); g.lineTo(p.x, p.y); } g.closePath(); }

  function spawnMotes(n: number): void {
    const r = o.head.getBoundingClientRect(), r4 = seeded(hash('motes-' + o.wallet + n));
    for (let i = 0; i < n; i++) { const gr = grains[(r4() * grains.length) | 0]; if (!gr) break;
      motes.push({ x: r.left + gr.x, y: r.top + gr.y, vx: (r4() - 0.5) * 14, vy: -(16 + r4() * 44), life: 0, max: 2.1 + r4() * 2.6, s: 0.8 + r4() * 1.7, band: r4() < 0.22 ? gr.band : passed.length - 1, ph: r4() * 6.283, d: r4() * 0.5 }); }
  }

  function frame(now: number): void {
    if (stopped) return;
    const h = hctx!, f = fctx!;
    if (!t0) t0 = now || 1;
    const t = atRest ? LAND + 9 : (now - t0) / 1000;
    const run = clamp((t - T0) / DUR, 0, 1), k = easeOut(run), F = rLit * k; // how far the warmth has run
    if (!struck && t >= T0) { struck = true; o.ring.dataset.glow = 'lit'; if (top) o.ring.style.setProperty('--glow-hue', top.rgb.join(',')); if (!atRest) o.onTick?.(10); }
    if (k !== lastK) { lastK = k; o.onProgress?.(k); }
    passed.forEach((l, i) => { if (!lineDone[i] && t >= lineAt[i]!) { lineDone[i] = true; const isTop = i === passed.length - 1; if (!atRest) { o.onTick?.(isTop ? 22 : 9); o.onLine?.(l.tier, isTop); if (isTop && !o.reduced) spawnMotes(46 + i * 34); } } });
    if (!landed && t >= LAND) { landed = true; if (!atRest) o.onLanded?.(); }
    while (!atRest && beats < BEATS && t >= BEAT0 + beats * BEAT_GAP) { beats++; o.onTick?.(8); o.onBeat?.(beats); }
    const breath = 0.84 + 0.16 * Math.sin((t / REST_BREATH_S) * 6.283);

    h.globalCompositeOperation = 'source-over'; h.globalAlpha = 1; h.clearRect(0, 0, W, H);
    if (bg) h.drawImage(bg, 0, 0, W, H);
    // the lighthouse turns, slowly; an Elder's light reaches it
    { const lx = W * 0.86, ly = HORIZON - 20, a = (t / 9) * 6.283, reach = top && top.tier === 'Elder' ? 0.3 : 0.13; h.save(); h.globalCompositeOperation = 'lighter'; h.translate(lx, ly); h.rotate(Math.sin(a) * 0.9 + 2.6);
      const bm = h.createLinearGradient(0, 0, 150, 0); bm.addColorStop(0, `rgba(255,236,190,${reach * (0.6 + 0.4 * Math.cos(a))})`); bm.addColorStop(1, 'rgba(255,236,190,0)'); h.fillStyle = bm; h.beginPath(); h.moveTo(0, 0); h.lineTo(150, -13); h.lineTo(150, 13); h.closePath(); h.fill(); h.restore();
      h.globalAlpha = 0.9; h.drawImage(WHITE, lx - 3, ly - 3, 6, 6); h.globalAlpha = 1; }

    h.globalCompositeOperation = 'lighter';
    // the warmth itself, from the ring
    if (struck) { const wr = 40 + 150 * k; h.globalAlpha = (0.2 + 0.26 * k) * breath; h.drawImage(WARM, W / 2 - wr, H - wr * 0.62, wr * 2, wr * 1.24); h.globalAlpha = 1; }
    // the lit sand's own body: the colour it had, and the newest line's colour running out over it
    { let cur = -1, prev = -1, w = 0; for (let i = 0; i < passed.length; i++) if (lineDone[i]) { prev = cur; cur = i; w = (t - lineAt[i]!) * WAVE; }
      let beat = 0; for (let b = 0; b < beats; b++) { const bt = t - (BEAT0 + b * BEAT_GAP); beat += Math.exp(-Math.pow(bt / 0.16, 2)) * 0.45; }
      const flash = cur >= 0 ? Math.exp(-(t - lineAt[cur]!) / 0.42) : 0;
      if (F > 0.01) {
        const rgbP: RGB = prev >= 0 ? GLOW_LINES[prev]!.rgb : [255, 206, 150], rgbC: RGB = cur >= 0 ? GLOW_LINES[cur]!.rgb : rgbP;
        if (cur < 0 || w < F) { bandPath(h, cur >= 0 ? Math.min(F, w) : 0, F); h.fillStyle = `rgba(${rgbP},${(cur < 0 ? 0.06 : 0.1) * breath})`; h.fill(); }
        if (cur >= 0) { bandPath(h, 0, Math.min(F, w)); h.fillStyle = `rgba(${rgbC},${(0.11 + flash * 0.2 + beat * 0.16) * breath})`; h.fill(); }
        if (speck.length) { const a = clamp((0.62 + flash * 0.4 + beat * 0.35) * breath, 0, 1);
          const under = speck[prev + 1], over = speck[cur + 1];
          if ((cur < 0 || w < F) && under) { h.save(); bandPath(h, cur >= 0 ? Math.min(F, w) : 0, F); h.clip(); h.globalAlpha = cur < 0 ? a * 0.6 : a; h.drawImage(under, 0, 0, W, H); h.restore(); }
          if (cur >= 0 && over) { h.save(); bandPath(h, 0, Math.min(F, w)); h.clip(); h.globalAlpha = a; h.drawImage(over, 0, 0, W, H); h.restore(); } }
      } }
    // the grains: a day each
    for (const g of grains) {
      if (g.d > F) continue;
      const lit = (F - g.d) / Math.max(0.0001, rLit) * DUR; // seconds since the warmth reached it, about
      const c = hueAt(g.d, t), ci = c < 0 ? -1 : g.old ? Math.min(c, g.band) : c, sp = ci < 0 ? PRE : SPR[ci]!;
      const turned = c >= 0 ? Math.exp(-Math.max(0, (t - lineAt[c]!) - g.d / WAVE) / 0.4) : 0; // it has just taken a line's colour
      let beat = 0; for (let b = 0; b < beats; b++) { const wave = (t - (BEAT0 + b * BEAT_GAP)) * 1.9; beat += Math.exp(-Math.pow((wave - g.d) / 0.1, 2)); }
      const tw = 0.72 + 0.28 * Math.sin(t * g.w + g.ph), born = Math.exp(-lit / 0.35);
      const a = clamp((0.52 + 0.48 * g.j) * tw * breath * (ci < 0 ? 0.55 : 1) + born * 0.8 + turned * 0.75 + beat * 0.8, 0, 1.6);
      const sz = (1.5 + 3.4 * g.s) * big * (1 + born * 0.8 + turned * 0.5 + beat * 0.5);
      h.globalAlpha = Math.min(1, a * 0.3); h.drawImage(sp.h, g.x - sz * 2.4, g.y - sz * 1.5, sz * 4.8, sz * 3.0);
      h.globalAlpha = Math.min(1, a); h.drawImage(sp.g, g.x - sz, g.y - sz * 0.72, sz * 2, sz * 1.44);
    }
    // the lines: each one crossed keeps its arc; the one being crossed is white
    passed.forEach((l, i) => { if (!lineDone[i]) return; const since = t - lineAt[i]!, fl = Math.exp(-since / 0.36), r = glowReach(l.deg);
      h.save(); h.shadowColor = `rgba(${l.rgb},1)`; h.shadowBlur = 6 + 22 * fl; arc(h, r, -FAN, FAN);
      h.strokeStyle = fl > 0.04 ? `rgba(255,255,255,${0.35 + 0.65 * fl})` : `rgba(${l.rgb},${0.66 * breath})`; h.lineWidth = 1.1 + 2.6 * fl; h.stroke(); h.restore(); });
    // the warmth's own edge while it runs
    if (struck && run < 1) { h.save(); h.shadowColor = 'rgba(255,230,180,1)'; h.shadowBlur = 14; arc(h, F, -FAN, FAN); h.strokeStyle = `rgba(255,244,222,${0.75 * (1 - run * 0.5)})`; h.lineWidth = 1.4; h.stroke(); h.restore(); }
    h.globalCompositeOperation = 'source-over';
    // the next line, waiting in the dark (never on the GIF's last frame: the headline stands alone there)
    if (next && !o.noNext && glowReach(next.deg) <= 1.0001) { const r = glowReach(next.deg), a = clamp((t - LAND) / 0.8, 0, 1) * 0.62; if (a > 0.01) { h.save(); h.setLineDash([2, 5]); arc(h, r, -FAN, FAN); h.strokeStyle = `rgba(${next.rgb},${a})`; h.lineWidth = 1; h.stroke(); h.setLineDash([]);
        const p = proj(r, 0); h.font = '600 9.5px "JetBrains Mono",ui-monospace,Menlo,monospace'; h.textAlign = 'center'; h.fillStyle = `rgba(${next.rgb},${a * 1.25})`; h.fillText(next.deg + '° ' + next.tier.toUpperCase(), p.x, p.y - 5); h.restore(); } }
    // an Elder's warmth reaches the water
    if (F > 1) { const a = clamp((F - 1) / 0.13, 0, 1) * breath; const wl = h.createLinearGradient(0, WATER - 9, 0, WATER + 4); wl.addColorStop(0, 'rgba(248,226,170,0)'); wl.addColorStop(0.6, `rgba(250,236,196,${0.62 * a})`); wl.addColorStop(1, 'rgba(248,226,170,0)'); h.globalCompositeOperation = 'lighter'; h.fillStyle = wl; h.fillRect(0, WATER - 9, W, 13); h.globalCompositeOperation = 'source-over'; }

    // past the card: the light that leaves the sand at the line
    f.globalCompositeOperation = 'source-over'; f.clearRect(0, 0, FW, FH);
    if (top && !atRest && !o.reduced) { const since = t - lineAt[passed.length - 1]!;
      if (since >= 0 && since < 1.1) { const r = o.head.getBoundingClientRect(), fl = Math.exp(-since / 0.3), cx = r.left + r.width / 2, cy = r.top + r.height * 0.72;
        f.globalCompositeOperation = 'lighter'; const gr = f.createRadialGradient(cx, cy, 0, cx, cy, Math.max(FW, 420)); gr.addColorStop(0, `rgba(255,255,255,${0.55 * fl})`); gr.addColorStop(0.18, `rgba(${top.rgb},${0.34 * fl})`); gr.addColorStop(1, `rgba(${top.rgb},0)`); f.fillStyle = gr; f.fillRect(0, 0, FW, FH); } }
    if (motes.length) { f.globalCompositeOperation = 'lighter'; const dt = 1 / 60; motes = motes.filter((m) => m.life < m.max);
      for (const m of motes) { if (m.d > 0) { m.d -= dt; continue; } m.life += dt; m.x += (m.vx + Math.sin(m.life * 2.1 + m.ph) * 9) * dt; m.y += m.vy * dt; m.vy *= 0.997;
        const a = Math.sin(Math.min(1, m.life / m.max) * 3.1416) * (0.7 + 0.3 * Math.sin(m.life * 7 + m.ph)), sz = m.s * 3.2, sp = SPR[m.band] ?? SPR[0]!;
        f.globalAlpha = clamp(a * 0.35, 0, 1); f.drawImage(sp.h, m.x - sz * 2.2, m.y - sz * 2.2, sz * 4.4, sz * 4.4); f.globalAlpha = clamp(a, 0, 1); f.drawImage(sp.g, m.x - sz, m.y - sz, sz * 2, sz * 2); }
      f.globalAlpha = 1; }

    if (atRest || (o.reduced && t > LAND + BEATS * BEAT_GAP + 1.2)) { still = true; return; } // a still
    raf = requestAnimationFrame(frame);
  }
  size();
  const onResize = () => { size(); if (atRest || still) frame(performance.now()); };
  window.addEventListener('resize', onResize);
  raf = requestAnimationFrame(frame);
  return {
    stop: () => {
      stopped = true; cancelAnimationFrame(raf); window.removeEventListener('resize', onResize);
      fctx.setTransform(1, 0, 0, 1, 0, 0); fctx.clearRect(0, 0, o.fx.width, o.fx.height);
    },
  };
}
