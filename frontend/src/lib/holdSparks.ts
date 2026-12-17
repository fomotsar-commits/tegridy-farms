/**
 * THE HOLD's sparks (the island, answer forty §1; its call page, the owner's yes 11-28): while the button is held, an
 * ember glows under it and sparks rise off its top edge, higher and brighter as the ring closes. The owner, 11-28:
 * "What happened to the memetic sparks while holding?" So they play on every phone, reduced motion included.
 *
 * The island's drawing, unchanged but for its frame: here the canvas is the button's own, over the space above it,
 * and `ox`/`oy` are the middle of the button's top edge on that canvas.
 */
export interface SparkFrame {
  /** The canvas's size in CSS pixels. */
  w: number;
  h: number;
  /** The middle of the button's top edge, and its width. */
  ox: number;
  oy: number;
  bw: number;
  /** The ring, 0 to 1. */
  p: number;
  /** The clock, ms. */
  t: number;
}

export function drawHoldSparks(cx: CanvasRenderingContext2D, f: SparkFrame): void {
  const { w, h, ox, oy, bw, p, t } = f;
  cx.clearRect(0, 0, w, h);
  if (!(p > 0) || !w) return;
  const g = cx.createRadialGradient(ox, oy + 30, 4, ox, oy + 30, 70 + p * 170);
  g.addColorStop(0, `rgba(255,${(150 + p * 90) | 0},${(60 + p * 140) | 0},${0.18 + p * 0.42})`);
  g.addColorStop(1, 'rgba(255,154,60,0)');
  cx.fillStyle = g;
  cx.fillRect(0, 0, w, h);
  cx.save();
  cx.globalCompositeOperation = 'lighter';
  // the hold's sparks: off the button's top edge, higher and brighter as the ring closes
  for (let i = 0; i < 30; i++) {
    const hh = Math.sin(i * 12.9898) * 43758.5453;
    const u = hh - Math.floor(hh);
    const span = 34 + p * 130;
    const rise = (t / (6 + u * 6) + i * 53) % span;
    const fade = 1 - rise / span;
    const r = 1 + u * 1.8 + p * 1.6;
    const x = ox + (u - 0.5) * bw * 0.94 + Math.sin(t / 240 + i) * 6;
    const y = oy - 3 - rise;
    const a = (0.22 + p * 0.7) * fade;
    const sg = cx.createRadialGradient(x, y, 0, x, y, r * 3);
    sg.addColorStop(0, `rgba(255,${(205 + u * 50) | 0},${(120 + u * 70) | 0},${a})`);
    sg.addColorStop(0.45, `rgba(255,150,60,${a * 0.4})`);
    sg.addColorStop(1, 'rgba(255,140,40,0)');
    cx.fillStyle = sg;
    cx.beginPath();
    cx.arc(x, y, r * 3, 0, 7);
    cx.fill();
  }
  cx.restore();
}
