// THE HOLD's clock (the island, answer forty §1): one second, judged by the clock, never by the last frame drawn.
// Let go once the ring has closed and it sends; let go early, or have the press taken away, and nothing is sent.
import { describe, expect, it } from 'vitest';
import { HOLD_MS, createHold, holdHue, linesLit } from './hold';

describe('the hold, by the clock', () => {
  it('sends when let go after a whole second, judged from the press, not from any frame', () => {
    const h = createHold();
    expect(h.press(1_000)).toBe(true);
    expect(h.held()).toBe(true);
    expect(h.release(1_000 + HOLD_MS)).toBe('sent');
    expect(h.held()).toBe(false);
    expect(h.progress(1_000 + HOLD_MS)).toBe(0);
  });

  it('a tap sends nothing; neither does a press let go one millisecond short', () => {
    const tap = createHold();
    tap.press(0);
    expect(tap.release(90)).toBe('short');
    const near = createHold();
    near.press(0);
    expect(near.release(HOLD_MS - 1)).toBe('short');
  });

  it('a press taken away never sends, however long it was held', () => {
    const h = createHold();
    h.press(0);
    expect(h.cancel(5_000)).toBe('short');
  });

  it('ending with no press says so, and sends nothing', () => {
    const h = createHold();
    expect(h.release(10)).toBe('none');
    expect(h.cancel(10)).toBe('none');
  });

  it('a second press while one is held is not a new press', () => {
    const h = createHold();
    expect(h.press(0)).toBe(true);
    expect(h.press(400)).toBe(false);
    expect(h.release(HOLD_MS)).toBe('sent');
  });

  it('the ring fills with held time and stops full', () => {
    const h = createHold();
    h.press(0);
    expect(h.progress(250)).toBeCloseTo(0.25);
    expect(h.progress(HOLD_MS * 3)).toBe(1);
  });

  it('a ring let go early drains back, and a press while it drains resumes from where it is', () => {
    const h = createHold(1000, 2);
    h.press(0);
    expect(h.release(600)).toBe('short');
    expect(h.progress(600)).toBeCloseTo(0.6);
    expect(h.progress(700)).toBeCloseTo(0.4); // 2 rings a second: 0.2 in 100 ms
    expect(h.progress(2_000)).toBe(0);
    const g = createHold(1000, 2);
    g.press(0);
    g.release(600);
    g.press(700); // the ring is at 0.4: 600 ms more closes it
    expect(g.release(1_299)).toBe('short');
    g.press(1_300);
    expect(g.progress(1_300)).toBeGreaterThan(0);
  });

  it('reset leaves no press and an empty ring', () => {
    const h = createHold();
    h.press(0);
    h.reset();
    expect(h.held()).toBe(false);
    expect(h.progress(500)).toBe(0);
    expect(h.release(2_000)).toBe('none');
  });
});

describe('the lines and the ring as it fills', () => {
  it('lights the lines one by one across the second, all of them before it closes', () => {
    expect(linesLit(0, 4)).toBe(0);
    expect(linesLit(0.19, 4)).toBe(0);
    expect(linesLit(0.2, 4)).toBe(1);
    expect(linesLit(0.5, 4)).toBe(2);
    expect(linesLit(0.8, 4)).toBe(4);
    expect(linesLit(1, 4)).toBe(4);
    expect(linesLit(1, 0)).toBe(0);
  });
  it('goes violet, then ember, then white-hot', () => {
    expect(holdHue(0.2)).toBe('#8b6cff');
    expect(holdHue(0.6)).toBe('#ff9a3c');
    expect(holdHue(0.95)).toBe('#fff3d6');
  });
});
