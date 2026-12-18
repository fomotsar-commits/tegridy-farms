import { EDITORIAL_BG, EDITORIAL_INK, mixHex } from '../../lib/editorial';
import { groundMatrix, iso, pts, type Pt } from '../../lib/iso';
import { HOUSE_D, HOUSE_W, RAIL_TOP, U } from '../../lib/isoBungalow';

// Call to Arms' figure (owner, 2026-12-17): "btrumpet doesnt have a house as the visual instead give
// it a chicken pen with its art on the grass ... i just dont want to confuse bungalows with call to
// arms". A venue pool is no island bungalow, so its sheet draws a fenced pen where the rooms' sheets
// draw a house: the coin's picture laid on the grass, a roost for the lock ladder to lean on, a post
// for the meter, chickens. The ladder, its rungs and the pick stay LadderHouse's own and stand where
// they stand on a room's sheet, so the roost's top bar is where the house's front wall was.

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The pen's fence on the plan: inside ladderScene's PLOT, round the house's footprint and the ladder's foot. */
const PEN = { x0: -0.3, x1: HOUSE_W + 0.3, y0: -0.3, y1: HOUSE_D + 0.85 } as const;
/** The grass's plain margin inside the fence, round the picture. */
const MARGIN = 0.16;
/** The fence's two rails and its posts' height, in world units. */
const RAILS = [0.28, 0.56] as const;
const POST_TOP = 0.66;
/** The roost: two posts on the house's old front wall line, a perch the ladder's top rests on. */
const ROOST = { x0: 0.08, x1: 0.98, y: HOUSE_D, top: RAIL_TOP + 0.34, perches: [RAIL_TOP + 0.02, 1.3] } as const;
/** The gate, on the front fence: from x to x + w. */
const GATE = { x: 1.95, w: 0.7 } as const;

const WOOD = '#8a6a45';
const WOOD_LIGHT = '#b08a5a';
const GRASS = mixHex(EDITORIAL_BG, '#4f8a3a', 0.72);
const GRASS_EDGE = mixHex(EDITORIAL_BG, '#6aa84f', 0.8);

const at = (x: number, y: number, z = 0): Pt => iso([x, y, z], U);
const seg = (a: Pt, b: Pt) => ({ x1: r2(a[0]), y1: r2(a[1]), x2: r2(b[0]), y2: r2(b[1]) });

/** Posts every ~0.6 along a fence run, both ends included. */
function postsAlong(a: readonly [number, number], b: readonly [number, number]): [number, number][] {
  const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.6));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}

/** One run of fence: its posts, and its two rails between the run's ends (or between `from` and `to` of it). */
function FenceRun({ a, b, gap }: { a: readonly [number, number]; b: readonly [number, number]; gap?: { x0: number; x1: number } }) {
  const posts = postsAlong(a, b);
  // A gap in a run along x (the gate's opening): the rails stop at its posts.
  const spans: [readonly [number, number], readonly [number, number]][] = gap
    ? [[a, [gap.x0, a[1]]], [[gap.x1, a[1]], b]]
    : [[a, b]];
  const all = gap ? [...posts.filter(([x]) => x < gap.x0 - 0.05 || x > gap.x1 + 0.05), [gap.x0, a[1]] as [number, number], [gap.x1, a[1]] as [number, number]] : posts;
  return (
    <g data-pen-fence="">
      {spans.map(([p, q], k) =>
        RAILS.map((z) => <line key={`${k}-${z}`} {...seg(at(p[0], p[1], z), at(q[0], q[1], z))} stroke={WOOD} strokeWidth="1.3" strokeLinecap="round" />),
      )}
      {all.map(([x, y], k) => (
        <line key={k} {...seg(at(x, y, 0), at(x, y, POST_TOP))} stroke={WOOD_LIGHT} strokeWidth="1.9" strokeLinecap="round" />
      ))}
    </g>
  );
}

/** A chicken standing at a point of the plan, drawn upright on the sheet; `face` -1 looks left. */
function Chicken({ x, y, z = 0, face = -1, scale = 1 }: { x: number; y: number; z?: number; face?: -1 | 1; scale?: number }) {
  const [px, py] = at(x, y, z);
  const ink = { stroke: EDITORIAL_INK, strokeOpacity: 0.75, strokeWidth: 0.55 };
  return (
    <g data-chicken="" transform={`translate(${r2(px)} ${r2(py)}) scale(${-face * scale} ${scale})`}>
      <ellipse cx="0" cy="-0.4" rx="3.6" ry="1" fill="#000" fillOpacity="0.22" />
      <line x1="-0.9" y1="-2.6" x2="-1.2" y2="0" stroke="#e3a33a" strokeWidth="0.6" />
      <line x1="0.8" y1="-2.6" x2="0.6" y2="0" stroke="#e3a33a" strokeWidth="0.6" />
      <path d="M3.1 -6.6 L6.2 -9.6 L6.4 -6.8 L5.6 -4.6 Z" fill="#efe3c6" {...ink} />
      <ellipse cx="0.2" cy="-5.2" rx="4.3" ry="3.1" fill="#f6eedb" {...ink} />
      <path d="M-1.2 -5.6 Q1.2 -7.4 3.2 -5.2" fill="none" {...ink} />
      <circle cx="-3.5" cy="-8.4" r="2.1" fill="#f6eedb" {...ink} />
      <path d="M-4.6 -10.2 Q-4.4 -11.6 -3.6 -10.6 Q-3.2 -11.9 -2.5 -10.5 Q-2 -11.3 -1.6 -9.9 Z" fill="#d94a3a" />
      <path d="M-5.5 -8.9 L-7.1 -8.4 L-5.5 -7.8 Z" fill="#e3a33a" />
      <ellipse cx="-5" cy="-7.1" rx="0.55" ry="0.85" fill="#d94a3a" />
      <circle cx="-4" cy="-8.8" r="0.38" fill={EDITORIAL_INK} />
    </g>
  );
}

/**
 * The pen's ground: grass inside the fence, the coin's picture laid flat on it (dimmed at rest as
 * a bright mural is), a plain margin of grass round it. `art` only once the picture has been read.
 */
export function PenGround({ id, art, dim, lit }: { id: string; art?: string; dim: number; lit: boolean }) {
  const grass = [at(PEN.x0, PEN.y0), at(PEN.x1, PEN.y0), at(PEN.x1, PEN.y1), at(PEN.x0, PEN.y1)];
  const ax0 = PEN.x0 + MARGIN;
  const ay0 = PEN.y0 + MARGIN;
  const w = (PEN.x1 - PEN.x0 - 2 * MARGIN) * U;
  const h = (PEN.y1 - PEN.y0 - 2 * MARGIN) * U;
  return (
    <g data-pen-ground="">
      <polygon points={pts(grass)} fill={GRASS} stroke={GRASS_EDGE} strokeOpacity="0.8" strokeWidth="1" />
      {art && (
        <g transform={groundMatrix([ax0, ay0, 0], U)} data-pen-art="">
          <clipPath id={`${id}-grass`}>
            <rect x="0" y="0" width={r2(w)} height={r2(h)} rx="3" />
          </clipPath>
          <image href={art} x="0" y="0" width={r2(w)} height={r2(h)} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${id}-grass)`} />
          {dim > 0 && <rect x="0" y="0" width={r2(w)} height={r2(h)} rx="3" fill={EDITORIAL_BG} fillOpacity={lit ? 0 : dim} />}
          <rect x="0" y="0" width={r2(w)} height={r2(h)} rx="3" fill="none" stroke={GRASS_EDGE} strokeOpacity="0.9" strokeWidth="1.4" />
        </g>
      )}
    </g>
  );
}

/** What stands behind the ladder: the back fence, the roost, the chickens on the grass. */
export function PenBehind({ lit }: { lit: boolean }) {
  const { x0, x1, y0, y1 } = PEN;
  const bar = (z: number) => seg(at(ROOST.x0, ROOST.y, z), at(ROOST.x1, ROOST.y, z));
  return (
    <g data-pen="">
      <FenceRun a={[x0, y0]} b={[x1, y0]} />
      <FenceRun a={[x0, y0]} b={[x0, y1]} />
      <Chicken x={1.75} y={0.85} face={-1} />
      <Chicken x={2.45} y={1.7} face={1} scale={0.92} />
      <g data-pen-roost="">
        {[ROOST.x0, ROOST.x1].map((x) => (
          <line key={x} {...seg(at(x, ROOST.y, 0), at(x, ROOST.y, ROOST.top))} stroke={WOOD_LIGHT} strokeWidth="2.2" strokeLinecap="round" />
        ))}
        {ROOST.perches.map((z) => (
          <line key={z} {...bar(z)} stroke={WOOD} strokeWidth="1.8" strokeLinecap="round" />
        ))}
        <line {...bar(ROOST.top - 0.04)} stroke={WOOD} strokeWidth="1.6" strokeLinecap="round" />
        {/* The lantern on the roost: lit while the wallet holds a position here. */}
        <rect x={r2(at(ROOST.x1, ROOST.y, ROOST.top - 0.12)[0] + 1.2)} y={r2(at(ROOST.x1, ROOST.y, ROOST.top - 0.12)[1])} width="3" height="4" rx="0.8"
          fill={lit ? '#f5c451' : mixHex(EDITORIAL_BG, EDITORIAL_INK, 0.3)} stroke={EDITORIAL_INK} strokeOpacity="0.6" strokeWidth="0.5" data-pen-lantern={lit ? 'lit' : 'dark'} />
      </g>
      <Chicken x={0.84} y={ROOST.y} z={ROOST.top - 0.04} face={-1} scale={0.85} />
    </g>
  );
}

/** What stands in front of the ladder: the front and right fences with the gate, a chicken by the gate. */
export function PenFront() {
  const { x0, x1, y0, y1 } = PEN;
  const g0 = at(GATE.x, y1, 0.08);
  const g1 = at(GATE.x + GATE.w, y1, 0.08);
  const g2 = at(GATE.x + GATE.w, y1, POST_TOP - 0.06);
  const g3 = at(GATE.x, y1, POST_TOP - 0.06);
  return (
    <g data-pen-front="">
      <Chicken x={1.25} y={2.55} face={1} scale={0.95} />
      <FenceRun a={[x1, y0]} b={[x1, y1]} />
      <FenceRun a={[x0, y1]} b={[x1, y1]} gap={{ x0: GATE.x, x1: GATE.x + GATE.w }} />
      <g data-pen-gate="" stroke={WOOD_LIGHT} strokeWidth="1.2" strokeLinecap="round" fill="none">
        <polygon points={pts([g0, g1, g2, g3])} />
        <line {...seg(g0, g2)} />
        <line {...seg(at(GATE.x, y1, 0.37), at(GATE.x + GATE.w, y1, 0.37))} />
      </g>
    </g>
  );
}
