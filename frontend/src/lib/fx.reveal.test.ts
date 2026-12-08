import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// installReveal: an entrance plays once, on the clock, when an element comes into view. What is
// already on screen when it mounts never moves (a page that just opened must not fade in from
// nothing), and nothing is stamped under reduced motion.

type Entry = { target: Element; isIntersecting: boolean };

class FakeIO {
  static last: FakeIO | null = null;
  watched = new Set<Element>();
  private cb: (entries: Entry[]) => void;
  constructor(cb: (entries: Entry[]) => void) {
    this.cb = cb;
    FakeIO.last = this;
  }
  observe(el: Element) {
    this.watched.add(el);
  }
  unobserve(el: Element) {
    this.watched.delete(el);
  }
  disconnect() {
    this.watched.clear();
  }
  fire(target: Element, isIntersecting: boolean) {
    this.cb([{ target, isIntersecting }]);
  }
}

async function boot(reducedMotion: boolean) {
  vi.resetModules();
  vi.stubGlobal('IntersectionObserver', FakeIO);
  vi.stubGlobal(
    'matchMedia',
    (q: string) =>
      ({
        matches: reducedMotion && q.includes('reduce'),
        addEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  const fx = await import('./fx');
  fx.installFx();
  return { fx, io: FakeIO.last as FakeIO };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = '';
  FakeIO.last = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('installReveal: entrances play once, as a section comes into view', () => {
  it('a section already on screen when the page opens never animates', async () => {
    const section = document.createElement('section');
    section.className = 'fx-rise';
    document.body.append(section);
    const { io } = await boot(false);
    expect(io.watched.has(section)).toBe(true);
    io.fire(section, true);
    expect(section.hasAttribute('data-fx-in')).toBe(false);
    expect(io.watched.has(section)).toBe(false);
  });

  it('a section below the fold plays its entrance when it scrolls into view', async () => {
    const { fx, io } = await boot(false);
    expect(fx.fxTier()).toBe('full');
    const grid = document.createElement('div');
    grid.setAttribute('data-fx-stagger', '');
    const card = document.createElement('article');
    grid.append(card);
    document.body.append(grid);
    await settle();
    expect(io.watched.has(card)).toBe(true);
    io.fire(card, false);
    expect(card.hasAttribute('data-fx-in')).toBe(false);
    io.fire(card, true);
    expect(card.hasAttribute('data-fx-in')).toBe(true);
    expect(io.watched.has(card)).toBe(false);
  });

  it('under reduced motion nothing is ever stamped', async () => {
    const { fx, io } = await boot(true);
    expect(fx.fxTier()).toBe('off');
    const h = document.createElement('h2');
    h.className = 'heading-luxury';
    document.body.append(h);
    await settle();
    io.fire(h, false);
    io.fire(h, true);
    expect(h.hasAttribute('data-fx-in')).toBe(false);
  });

  it('a section that leaves the page stops being watched', async () => {
    const { io } = await boot(false);
    const section = document.createElement('div');
    section.setAttribute('data-fx-reveal', '');
    document.body.append(section);
    await settle();
    expect(io.watched.has(section)).toBe(true);
    section.remove();
    await settle();
    expect(io.watched.has(section)).toBe(false);
  });
});
