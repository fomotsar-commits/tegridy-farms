import { describe, expect, it, vi } from 'vitest';
import { createSwapTankScene, gaugeY, tankLayout, type TankTargets } from './tankScene';

const to = (over: Partial<TankTargets> = {}): TankTargets => ({ pool: 'live', route: 'own', stage: 'planned', plan: 0.5, scratch: 0.6, pouring: false, huePay: 262, hueBuy: 132, ...over });

/** A canvas that counts what is stroked dashed and what is filled solid. */
function paper() {
  let dash: number[] = [];
  const dashes: number[] = [];
  const grad = { addColorStop: vi.fn() };
  const cx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k === 'setLineDash') return (d: number[]) => { dash = d; };
      if (k === 'stroke') return () => { if (dash[0] === 5) dashes.push(1); };
      if (k === 'createLinearGradient') return () => { water.n += 1; return grad; };
      return () => {};
    },
    set(t, k: string, v) { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  // The front of a body of water is the only thing here with a gradient.
  const water = { n: 0 };
  return { cx, dashes, water };
}
const run = (s: ReturnType<typeof createSwapTankScene>, t: TankTargets, seconds: number) => {
  let moving = true;
  for (let i = 0; i < seconds * 60; i++) moving = s.step(1 / 60, t);
  return moving;
};

describe('the swap tank', () => {
  it('stands inside its canvas at every width, with the sea beside it and not over it', () => {
    for (const w of [280, 318, 390, 520]) {
      const l = tankLayout(w, 148, { pool: 'live', route: 'split' });
      expect(l.right + l.depth).toBeLessThan(l.sea!.left);
      expect(l.sea!.right).toBeLessThanOrEqual(w);
      expect(gaugeY(l, 0.97)).toBeGreaterThan(l.top);
    }
  });
  it('draws a planned trade dashed, and its water only once it landed', () => {
    const s = createSwapTankScene();
    s.settle(to());
    const before = paper();
    s.draw(before.cx, 340, 200, to(), 0);
    expect(before.dashes.length).toBeGreaterThan(0);
    expect(before.water.n, 'our pool alone').toBe(1);
    // Signed and waiting on the chain is still planned.
    run(s, to({ stage: 'sent' }), 2);
    const sent = paper();
    s.draw(sent.cx, 340, 200, to({ stage: 'sent' }), 0);
    expect(sent.dashes.length).toBeGreaterThan(0);
    expect(sent.water.n).toBe(1);
    run(s, to({ stage: 'landed' }), 1.5);
    const after = paper();
    s.draw(after.cx, 340, 200, to({ stage: 'landed' }), 0);
    expect(after.dashes.length).toBe(0);
    expect(after.water.n, 'our pool, and the trade on top of it').toBe(2);
  });
  it('lands in real time on a slow phone: one frame a second later, the water is in and nothing is dashed', () => {
    const s = createSwapTankScene();
    s.settle(to({ stage: 'sent' }));
    s.step(1.2, to({ stage: 'landed' }));
    const p = paper();
    s.draw(p.cx, 340, 148, to({ stage: 'landed' }), 0);
    expect(p.dashes.length).toBe(0);
    expect(p.water.n).toBe(2);
  });
  it('does not lose a landing to a frame drawn just before the page caught up with it', () => {
    const s = createSwapTankScene();
    s.settle(to({ stage: 'sent' }));
    s.step(1 / 60, to({ stage: 'empty' }));
    run(s, to({ stage: 'landed' }), 1.2);
    const p = paper();
    s.draw(p.cx, 340, 148, to({ stage: 'landed' }), 0);
    expect(p.dashes.length).toBe(0);
    expect(p.water.n).toBe(2);
  });
  it('comes to rest: a planned trade nobody touches stops asking for frames', () => {
    const s = createSwapTankScene();
    s.settle(to({ stage: 'empty', plan: null, route: 'none' }));
    expect(run(s, to(), 8)).toBe(false);
  });
  it('comes to rest after a landing, and after the pair is turned over', () => {
    const s = createSwapTankScene();
    s.settle(to());
    expect(run(s, to({ stage: 'landed' }), 12)).toBe(false);
    s.turnOver();
    expect(s.step(1 / 60, to())).toBe(true);
    expect(run(s, to(), 8)).toBe(false);
  });
  it('keeps the water in the tank when a tab comes back after an hour', () => {
    const s = createSwapTankScene();
    s.settle(to());
    expect(() => s.step(3600, to({ pouring: true }))).not.toThrow();
    const p = paper();
    expect(() => s.draw(p.cx, 340, 200, to(), 3600)).not.toThrow();
  });
});
