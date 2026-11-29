// THE GLOW's engine (the island, 11-20): thermoluminescence. The warmth runs out from the ring across the sand as
// far as the wallet's degrees reach; each line crossed flashes, the last one is the moment. jsdom has no canvas, so
// the engine is handed one that records what it draws.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLOW_LINES, startGlowMoment, type GlowMomentOptions } from './glowMoment';

const WALLET = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function play(over: Partial<GlowMomentOptions> = {}, ms = 8000) {
  const colors: string[] = [];
  const texts: string[] = [];
  const gradient = { addColorStop: (_at: number, color: string) => void colors.push(color) };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, prop) =>
      prop === 'createLinearGradient' || prop === 'createRadialGradient'
        ? () => gradient
        : prop === 'fillText'
          ? (s: string) => void texts.push(s)
          : () => undefined,
    set: (_t, prop, value) => {
      if ((prop === 'fillStyle' || prop === 'strokeStyle' || prop === 'shadowColor') && typeof value === 'string') colors.push(value);
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ctx) as unknown as HTMLCanvasElement['getContext']);
  let next: FrameRequestCallback | null = null;
  let frames = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    next = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    next = null;
  });
  const calls = { lines: [] as [string, boolean][], landed: 0, beats: [] as number[], ticks: 0 };
  const ring = document.createElement('div');
  const m = startGlowMoment({
    head: document.createElement('canvas'),
    fx: document.createElement('canvas'),
    ring,
    state: 'playing',
    wallet: WALLET,
    degrees: 823.9,
    days: 949,
    reduced: false,
    onLine: (tier, top) => void calls.lines.push([tier, top]),
    onLanded: () => void calls.landed++,
    onBeat: (n) => void calls.beats.push(n),
    onTick: () => void calls.ticks++,
    ...over,
  });
  for (let now = 0; now <= ms && next; now += 40) {
    const cb: FrameRequestCallback = next;
    next = null;
    frames++;
    cb(now);
  }
  const running = next !== null;
  m.stop();
  return { colors, texts, calls, ring, frames, running };
}
const drew = (colors: string[], rgb: string) => colors.some((c) => c.replace(/\s+/g, '').includes(rgb));

describe('the lines', () => {
  it('are the island’s four, in the venue’s tier colours', () => {
    expect(GLOW_LINES.map((l) => [l.deg, l.tier])).toEqual([[30, 'Observer'], [80, 'Resident'], [300, 'Builder'], [800, 'Elder']]);
  });
});

describe('an Elder’s glow', () => {
  it('crosses every line in order, the last one is the moment; it lands once and beats three times', () => {
    const { calls, ring, colors } = play();
    expect(calls.lines).toEqual([['Observer', false], ['Resident', false], ['Builder', false], ['Elder', true]]);
    expect(calls.landed).toBe(1);
    expect(calls.beats).toEqual([1, 2, 3]);
    expect(calls.ticks).toBeGreaterThan(5);
    expect(ring.dataset.glow).toBe('lit');
    expect(ring.style.getPropertyValue('--glow-hue')).toBe('248,226,170');
    expect(drew(colors, '248,226,170')).toBe(true);
  });
});

describe('a Resident’s glow', () => {
  it('stops at its own line, and the next one waits in the dark with its name', () => {
    const { calls, texts } = play({ degrees: 82.3, days: 120 });
    expect(calls.lines).toEqual([['Observer', false], ['Resident', true]]);
    expect(texts).toContain('300° BUILDER');
  });
  it('the GIF’s last frame (noNext) carries no label of the next line', () => {
    const { texts } = play({ degrees: 82.3, days: 120, noNext: true });
    expect(texts).not.toContain('300° BUILDER');
  });
});

describe('at rest', () => {
  it('a card raised again draws the rest once: no line, no tick, no loop', () => {
    const { calls, frames, running, ring } = play({ state: 'lit' });
    expect(calls.lines).toEqual([]);
    expect(calls.ticks).toBe(0);
    expect(frames).toBe(1);
    expect(running).toBe(false);
    expect(ring.dataset.glow).toBe('lit');
  });
  it('reduced motion plays the lines, then stops and leaves a still', () => {
    const { calls, running } = play({ reduced: true }, 12000);
    expect(calls.lines.at(-1)).toEqual(['Elder', true]);
    expect(running).toBe(false);
  });
});

// ── The venue's review of #1395 (2026-11-29): a resize clears a canvas, so the still is drawn again after one. ──
describe('the reduced-motion still after a resize (review of #1395)', () => {
  it('is drawn again once, and nothing plays again', () => {
    let draws = 0;
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) =>
        prop === 'createLinearGradient' || prop === 'createRadialGradient'
          ? () => ({ addColorStop: () => undefined })
          : prop === 'drawImage'
            ? () => void draws++
            : () => undefined,
      set: () => true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ctx) as unknown as HTMLCanvasElement['getContext']);
    vi.spyOn(performance, 'now').mockReturnValue(1_000_000);
    let next: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      next = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      next = null;
    });
    const calls = { lines: 0, landed: 0, beats: 0, ticks: 0 };
    const m = startGlowMoment({
      head: document.createElement('canvas'),
      fx: document.createElement('canvas'),
      ring: document.createElement('div'),
      state: 'playing',
      wallet: WALLET,
      degrees: 823.9,
      days: 949,
      reduced: true,
      onLine: () => void calls.lines++,
      onLanded: () => void calls.landed++,
      onBeat: () => void calls.beats++,
      onTick: () => void calls.ticks++,
    });
    for (let now = 0; now <= 12_000 && next; now += 40) {
      const cb: FrameRequestCallback = next;
      next = null;
      cb(now);
    }
    expect(next).toBeNull(); // the still: the loop has stopped
    const played = { ...calls };
    draws = 0;
    window.dispatchEvent(new Event('resize'));
    expect(draws).toBeGreaterThan(0);
    expect(calls).toEqual(played);
    expect(next).toBeNull();
    m.stop();
  });
});
