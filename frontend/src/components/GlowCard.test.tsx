// THE GLOW on the venue (the island, the owner's word 11-20): the first time the venue reads the connected
// wallet past a line (30, 80, 300, 800), the receipt card's shell rises with the glow as its head. The title is
// the line crossed ("800°. Elder."), the wallet's own reading under it; the green button posts the headline word
// for word. It never rises for a pasted wallet, over a receipt, or over the sheet; a line that landed never plays
// again. The engine needs a canvas, which jsdom has not: it is mocked here; its own tests are glowMoment.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { GlowCard } from './GlowCard';
import { setLastReading } from '../lib/heat/heatStore';
import { clearGlowForTests, glowSeen } from '../lib/glow';
import { clearReceipt, raiseReceipt, type Receipt } from '../lib/receipt';
import { clearScreenMoves } from '../lib/screenMove';
import type { HeatReading } from '../lib/heat/heatOracle';
import type { GlowMomentOptions } from '../lib/glowMoment';

vi.mock('../lib/tick', () => ({ tick: vi.fn() }));
const subject = vi.hoisted(() => ({ wallet: null as string | null }));
vi.mock('../hooks/useConnectedHeatSubject', () => ({ useConnectedHeatSubject: () => subject.wallet }));
const engine = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock('../lib/glowMoment', async () => {
  const real = await vi.importActual<typeof import('../lib/glowMoment')>('../lib/glowMoment');
  return { ...real, startGlowMoment: (o: unknown) => (engine.start(o), { stop: engine.stop }) };
});

const SOL = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
const DAY = 86_400;
const AS_OF = 1_795_000_000;
function reading(over: Partial<HeatReading> = {}): HeatReading {
  return {
    address: SOL, degrees: 823.9, tier: 'Elder', isCold: false, heldSinceUnix: AS_OF - 949 * DAY, asOfUnix: AS_OF,
    tokenCount: 7, breakdown: [], observedAt: null, xHandle: null, daysToNextTier: null, daysToPlant: null, ...over,
  };
}
function receipt(): Receipt {
  return {
    signature: 'sig-' + 'x'.repeat(80), explorerUrl: 'https://solscan.io/tx/x', wallet: SOL, action: 'bought',
    coin: { symbol: 'BAYLA', mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump' }, island: true, title: null, under: null,
    fee: { kind: 'reading' }, clock: null, holders: null, lps: null,
  };
}
// The glow's GIF comes from the island's maker (kind "glow", answer forty-one): none, unless a test hands one.
const fetchClip = vi.fn(async (_url: string, _init?: RequestInit) => new Response('none', { status: 404 }));
const card = () => screen.queryByTestId('glow-card');
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const opts = (n = 0) => engine.start.mock.calls[n]![0] as GlowMomentOptions;
const mount = (path = '/') => render(<MemoryRouter initialEntries={[path]}><GlowCard /></MemoryRouter>);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clearGlowForTests();
  clearReceipt();
  clearScreenMoves();
  engine.start.mockClear();
  engine.stop.mockClear();
  subject.wallet = SOL;
  fetchClip.mockClear();
  fetchClip.mockImplementation(async () => new Response('none', { status: 404 }));
  vi.stubGlobal('fetch', fetchClip);
  act(() => setLastReading(null));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the first read past a line', () => {
  it('rises for the connected wallet: the line crossed is the title, the reading under it, the moment plays once', () => {
    mount();
    expect(card()).toBeNull();
    act(() => setLastReading(reading()));
    expect(card()).not.toBeNull();
    expect(screen.getByTestId('glow-title')).toHaveTextContent('800°. Elder.');
    expect(screen.getByTestId('glow-under')).toHaveTextContent('You read 823.9° · 949 days held');
    expect(card()).toHaveAttribute('data-glow', 'playing');
    pass(250);
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(opts()).toMatchObject({ state: 'playing', wallet: SOL, degrees: 823.9, days: 949 });
    expect(opts().ring).toBe(screen.getByTestId('glow-ring'));
  });

  it('the green button posts the headline word for word, with the card as its one link', () => {
    mount();
    act(() => setLastReading(reading()));
    const text = `800°. Elder on Jungle Bay Island.\n949 days held. Nobody can buy a day. https://memetics.wtf/card/${SOL}`;
    expect(screen.getByTestId('glow-share')).toHaveAttribute('href', `https://x.com/intent/post?text=${encodeURIComponent(text)}`);
    expect(screen.getByTestId('glow-share')).toHaveTextContent('Share on X');
  });

  it('says what the line hands at the harbor and the next line ahead', () => {
    mount();
    act(() => setLastReading(reading({ tier: 'Resident', degrees: 82.3, heldSinceUnix: AS_OF - 120 * DAY, tokenCount: 1 })));
    expect(screen.getByTestId('glow-title')).toHaveTextContent('80°. Resident.');
    expect(screen.getByTestId('glow-rows')).toHaveTextContent('Island coins counted1');
    expect(screen.getByTestId('glow-rows')).toHaveTextContent('Next lineBuilder at 300°');
    expect(screen.getByTestId('glow-harbor')).toHaveTextContent('You carry 3 signatures at the harbor now.');
  });

  it('an Observer is told where the harbor opens; an Elder that this is the last line', () => {
    mount();
    act(() => setLastReading(reading({ tier: 'Observer', degrees: 48.6, heldSinceUnix: AS_OF - 51 * DAY, tokenCount: 1 })));
    expect(screen.getByTestId('glow-harbor')).toHaveTextContent('At 80° you carry 3 signatures at the harbor.');
    cleanup();
    clearGlowForTests();
    localStorage.clear();
    act(() => setLastReading(null));
    mount();
    act(() => setLastReading(reading()));
    expect(screen.getByTestId('glow-rows')).toHaveTextContent('Next lineNone. This is the last one.');
    expect(screen.getByTestId('glow-harbor')).toHaveTextContent('You carry 9 signatures at the harbor now.');
  });

  it('the top line lights the card: its edge and the tier word take the line’s colour', () => {
    mount();
    act(() => setLastReading(reading()));
    pass(250);
    act(() => opts().onLine?.('Elder', true));
    expect(card()).toHaveAttribute('data-glow', 'lit');
    expect(card()!.style.getPropertyValue('--glow-hue')).toBe('248,226,170');
  });
});

describe('once, and only where it belongs', () => {
  it('a line that landed never plays again for that wallet in this browser', () => {
    mount();
    act(() => setLastReading(reading()));
    pass(250);
    act(() => opts().onLanded?.());
    expect(glowSeen(SOL)).toBe(800);
    fireEvent.click(screen.getByTestId('glow-back'));
    expect(card()).toBeNull();
    cleanup();
    clearGlowForTests({ keepSeen: true });
    mount();
    act(() => setLastReading({ ...reading(), degrees: 824 }));
    expect(card()).toBeNull();
  });

  it('closed before it landed: not again on this page, again on the next', () => {
    mount();
    act(() => setLastReading(reading()));
    fireEvent.click(screen.getByTestId('glow-back'));
    expect(card()).toBeNull();
    act(() => setLastReading({ ...reading(), degrees: 824 }));
    expect(card()).toBeNull();
    expect(glowSeen(SOL)).toBe(0);
    cleanup();
    clearGlowForTests({ keepSeen: true });
    mount();
    act(() => setLastReading(reading()));
    expect(card()).not.toBeNull();
  });

  it('never for a wallet that is not the connected one', () => {
    subject.wallet = null;
    mount();
    act(() => setLastReading(reading()));
    expect(card()).toBeNull();
    subject.wallet = 'AnotherWa11etAnotherWa11etAnotherWa11etAno';
    cleanup();
    mount();
    act(() => setLastReading(reading()));
    expect(card()).toBeNull();
  });

  it('never over a receipt card: it waits for the receipt to close', () => {
    mount();
    act(() => raiseReceipt(receipt()));
    act(() => setLastReading(reading()));
    expect(card()).toBeNull();
    act(() => clearReceipt());
    expect(card()).not.toBeNull();
  });

  it('never over the sheet', () => {
    mount('/bayla?sheet=add');
    act(() => setLastReading(reading()));
    expect(card()).toBeNull();
  });

  it('Escape closes it', () => {
    mount();
    act(() => setLastReading(reading()));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(engine.stop).toHaveBeenCalledTimes(0); // never started: closed before the card was up
  });
});

describe('its place', () => {
  it('is mounted once, beside the receipt card, in the layout every venue page shares', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, 'layout', 'AppLayout.tsx'), 'utf8');
    expect(src.split('<GlowCard />').length - 1).toBe(1);
    expect(src.indexOf('<GlowCard />')).toBeGreaterThan(src.indexOf('<ReceiptCard />'));
  });
});

// ── The venue's review of #1395 (2026-11-29). The card belongs to the wallet that is connected; it waits for the
// sheet the way it waits for a receipt; a moment that landed comes back at rest, never playing again; and the moment
// crosses the line the card names, which is the tier word's, whatever the degrees say. ──
function Go({ to }: { to: string }) {
  const nav = useNavigate();
  useEffect(() => {
    nav(to);
  }, [nav, to]);
  return null;
}
const routed = (to: string) => (
  <MemoryRouter initialEntries={['/']}>
    <GlowCard />
    <Go to={to} />
  </MemoryRouter>
);

describe('held to the connected wallet and to what is over the page (review of #1395)', () => {
  it('a wallet switched while the card is up takes the card down', () => {
    const r = render(routed('/'));
    act(() => setLastReading(reading()));
    expect(card()).not.toBeNull();
    subject.wallet = 'AnotherWa11etAnotherWa11etAnotherWa11etAno';
    r.rerender(routed('/'));
    expect(card()).toBeNull();
    // Dropped, not hidden: as a card closed before it landed, not again on this page.
    subject.wallet = SOL;
    r.rerender(routed('/'));
    expect(card()).toBeNull();
  });

  it('a wallet disconnected while the card is up takes the card off the screen', () => {
    const r = render(routed('/'));
    act(() => setLastReading(reading()));
    expect(card()).not.toBeNull();
    subject.wallet = null;
    r.rerender(routed('/'));
    expect(card()).toBeNull();
  });

  // No wallet known is also the moment a second wallet connects and the pair is still being weighed
  // (useConnectedHeatSubject answers null until warmestConnected does): the card waits, it is not dropped.
  it('while no wallet is known the card waits hidden, and comes back when the same wallet is', () => {
    const r = render(routed('/'));
    act(() => setLastReading(reading()));
    expect(card()).toHaveAttribute('data-glow', 'playing');
    subject.wallet = null;
    r.rerender(routed('/'));
    expect(card()).toBeNull();
    subject.wallet = SOL;
    r.rerender(routed('/'));
    expect(card()).toHaveAttribute('data-glow', 'playing');
  });

  it('a card that landed and waited while no wallet was known comes back at rest', () => {
    const r = render(routed('/'));
    act(() => setLastReading(reading()));
    pass(250);
    act(() => opts().onLanded?.());
    subject.wallet = null;
    r.rerender(routed('/'));
    expect(card()).toBeNull();
    subject.wallet = SOL;
    r.rerender(routed('/'));
    expect(card()).toHaveAttribute('data-glow', 'lit');
  });

  it('a sheet opened over a card that landed hides it; closing the sheet brings it back at rest', () => {
    const r = render(routed('/'));
    act(() => setLastReading(reading()));
    pass(250);
    act(() => opts().onLine?.('Elder', true));
    act(() => opts().onLanded?.());
    r.rerender(routed('/?sheet=add'));
    expect(card()).toBeNull();
    r.rerender(routed('/'));
    expect(card()).toHaveAttribute('data-glow', 'lit');
    pass(250);
    expect(engine.start).toHaveBeenCalledTimes(2);
    expect(opts(1).state).toBe('lit');
  });

  it('a receipt that rises over a card that landed brings it back at rest, not playing again', () => {
    mount();
    act(() => setLastReading(reading()));
    pass(250);
    act(() => opts().onLine?.('Elder', true));
    act(() => opts().onLanded?.());
    act(() => raiseReceipt(receipt()));
    expect(card()).toBeNull();
    act(() => clearReceipt());
    expect(card()).toHaveAttribute('data-glow', 'lit');
    pass(250);
    expect(engine.start).toHaveBeenCalledTimes(2);
    expect(opts(1).state).toBe('lit');
  });

  it('a receipt that rises before the card landed brings it back playing, from the start', () => {
    mount();
    act(() => setLastReading(reading()));
    pass(250);
    act(() => raiseReceipt(receipt()));
    expect(card()).toBeNull();
    act(() => clearReceipt());
    expect(card()).toHaveAttribute('data-glow', 'playing');
    pass(250);
    expect(opts(1).state).toBe('playing');
  });

  it('the moment crosses the line the card names, whatever the degrees say', () => {
    mount();
    act(() => setLastReading(reading({ tier: 'Resident', degrees: 61.2, heldSinceUnix: AS_OF - 120 * DAY, tokenCount: 1 })));
    expect(screen.getByTestId('glow-title')).toHaveTextContent('80°. Resident.');
    expect(screen.getByTestId('glow-under')).toHaveTextContent('You read 61.2°');
    pass(250);
    expect(opts().degrees).toBeGreaterThanOrEqual(80);
    expect(opts().degrees).toBeLessThan(300);
  });
});

describe('the post carries the moment: the glow’s GIF from the island’s maker (answer forty-one)', () => {
  const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x3b]);
  const gifAnswer = () => new Response(GIF, { status: 200, headers: { 'content-type': 'image/gif' } });
  const POST = `800°. Elder on Jungle Bay Island.\n949 days held. Nobody can buy a day. https://memetics.wtf/card/${SOL}`;
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(20); });
  let restore: (() => void) | null = null;
  // A phone: a touch screen whose share sheet takes a GIF (as ReceiptCard.test.tsx's).
  function phone() {
    const share = vi.fn(async (_data: ShareData) => undefined);
    const had = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === '(pointer: coarse)', media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    restore = () => {
      window.matchMedia = had;
      delete (navigator as { share?: unknown }).share;
      delete (navigator as { canShare?: unknown }).canShare;
    };
    return share;
  }
  afterEach(() => {
    restore?.();
    restore = null;
  });
  // A phone's share sheet as a browser keeps it: one at a time, and an ask while it is open is refused, not queued.
  function oneSheet(share: ReturnType<typeof phone>) {
    let close: (() => void) | null = null;
    share.mockImplementation(() => {
      if (close) return Promise.reject(new DOMException('An earlier share has not yet completed.', 'InvalidStateError'));
      return new Promise<undefined>((done) => {
        close = () => {
          close = null;
          done(undefined);
        };
      });
    });
    return () => close?.();
  }

  it('asks the island for the glow by the wallet and the line crossed, as it rises', async () => {
    mount();
    act(() => setLastReading(reading()));
    await flush();
    expect(fetchClip).toHaveBeenCalledWith(`/share/moment/glow-${SOL}-800.gif`);
  });

  it('a phone: one tap hands X the glow’s GIF and the post', async () => {
    const share = phone();
    fetchClip.mockImplementation(async () => gifAnswer());
    mount();
    act(() => setLastReading(reading()));
    await flush();
    fireEvent.click(screen.getByTestId('glow-share'));
    await flush();
    expect(share).toHaveBeenCalledTimes(1);
    const data = share.mock.calls[0]![0];
    expect(data.text).toBe(POST);
    expect(data.files?.[0]?.name).toBe('memetics-finance-glow-elder.gif');
    expect(data.files?.[0]?.type).toBe('image/gif');
    expect(screen.queryByTestId('glow-moment-note')).toBeNull();
  });

  it('a phone tapped before the GIF is in hand: it says so, and the next tap shares it', async () => {
    const share = phone();
    let answer: (r: Response) => void = () => {};
    fetchClip.mockImplementation(() => new Promise<Response>((r) => { answer = r; }));
    mount();
    act(() => setLastReading(reading()));
    await flush();
    fireEvent.click(screen.getByTestId('glow-share'));
    expect(screen.getByTestId('glow-moment-note')).toHaveTextContent('Getting your GIF…');
    expect(share).not.toHaveBeenCalled();
    await act(async () => {
      answer(gifAnswer());
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(screen.getByTestId('glow-moment-note')).toHaveTextContent('Your GIF is ready. Tap Share on X.');
    fireEvent.click(screen.getByTestId('glow-share'));
    await flush();
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0]![0].files?.[0]?.name).toBe('memetics-finance-glow-elder.gif');
  });

  it('a phone tapped twice: one share sheet, never X’s composer over it, and the GIF shares again once it closes', async () => {
    const share = phone();
    const close = oneSheet(share);
    const composer = vi.fn();
    vi.stubGlobal('open', composer);
    fetchClip.mockImplementation(async () => gifAnswer());
    mount();
    act(() => setLastReading(reading()));
    await flush();
    fireEvent.click(screen.getByTestId('glow-share'));
    fireEvent.click(screen.getByTestId('glow-share'));
    await flush();
    expect(composer).not.toHaveBeenCalled();
    expect(share).toHaveBeenCalledTimes(1);
    await act(async () => {
      close();
      await vi.advanceTimersByTimeAsync(20);
    });
    fireEvent.click(screen.getByTestId('glow-share'));
    await flush();
    expect(share).toHaveBeenCalledTimes(2);
    expect(share.mock.calls[1]![0].files?.[0]?.name).toBe('memetics-finance-glow-elder.gif');
    expect(composer).not.toHaveBeenCalled();
  });

  it('no GIF on the island: the composer with the words, as before, and nothing else', async () => {
    phone();
    mount();
    act(() => setLastReading(reading()));
    await flush();
    expect(fetchClip.mock.calls).toEqual([[`/share/moment/glow-${SOL}-800.gif`], [`/share/moment/glow-${SOL}-800.gif`, { cache: 'reload' }]]);
    fireEvent.click(screen.getByTestId('glow-share'));
    expect(screen.queryByTestId('glow-moment-note')).toBeNull();
    expect(screen.getByTestId('glow-share')).toHaveAttribute('href', `https://x.com/intent/post?text=${encodeURIComponent(POST)}`);
  });

  it('an Ethereum account is asked in lower case, as the island names its file', async () => {
    const EVM = '0x2c0000000000000000000000000000000000620E';
    subject.wallet = EVM;
    mount();
    act(() => setLastReading(reading({ address: EVM })));
    await flush();
    expect(fetchClip).toHaveBeenCalledWith('/share/moment/glow-0x2c0000000000000000000000000000000000620e-800.gif');
  });
});
