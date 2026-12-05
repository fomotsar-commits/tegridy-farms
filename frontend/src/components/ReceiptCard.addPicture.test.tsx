// The island's answer forty-two: an add's Share on X hands over the island's picture of that add, the flash behind it.
// The picture's file is asked once the card rises (the add has landed), always from the network, and carries the band.
// A tap never waits for it: until its ask ends with a GIF, the flash goes, exactly as today.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReceiptCard } from './ReceiptCard';
import { clearReceipt, raiseReceipt, settleReceipt, type Receipt } from '../lib/receipt';
import { clearScreenMoves } from '../lib/screenMove';
import { clearLanded } from '../lib/landed';
import { readGif } from '../lib/gifBand';
import { fakeCanvas } from '../test/fakeCanvas';

vi.mock('../hooks/useConfetti', () => ({ useConfetti: () => ({ fire: () => {} }) }));
vi.mock('../lib/shoreMoment', () => ({ startShoreMoment: vi.fn(() => () => {}) }));

const SIG = '5Kq3' + 'x'.repeat(80) + '9xWz';
const WALLET = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const ADD = `/share/moment/add-${POOL}-${WALLET}.gif`;
const FLASH = '/share/moment/flash-bayla.gif';
const ADD_POST = "Just added liquidity to $BAYLA. I'm part of the floor now. Every trade in the pool pays me. https://memetics.finance/lp/bayla";

// The flash is the island's Pillow-made GIF (lib/__fixtures__/gifBand), 72 x 100, three frames.
const ISLAND = new Uint8Array(readFileSync(join(process.cwd(), 'src/lib/__fixtures__/gifBand/pillow-noise.gif')));
const gif = (bytes: Uint8Array) => new Response(bytes.slice(), { status: 200, headers: { 'content-type': 'image/gif' } });

const fetchClip = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

function added(over: Partial<Receipt> = {}): Receipt {
  return {
    signature: SIG,
    explorerUrl: `https://solscan.io/tx/${SIG}`,
    wallet: WALLET,
    action: 'added',
    coin: { symbol: 'BAYLA', mint: BAYLA },
    island: true,
    pairing: 'SOL',
    pool: POOL,
    title: null,
    under: 'to the SOL + BAYLA pool',
    fee: { kind: 'add', network: '0.000005 SOL' },
    clock: 'double',
    holders: null,
    lps: null,
    ...over,
  };
}

let restore: (() => void) | null = null;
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

/** The island: the flash always a GIF; the add's picture answered by `add`. */
function island(add: (n: number) => Response | Promise<Response>, flash: Uint8Array = ISLAND) {
  let n = 0;
  fetchClip.mockImplementation(async (url) => (url === ADD ? add(++n) : url === FLASH ? gif(flash) : new Response('none', { status: 404 })));
}
const addAsks = () => fetchClip.mock.calls.filter(([u]) => u === ADD);
const flush = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const shareLink = () => screen.getByRole('link', { name: 'Share on X' });
const note = () => screen.queryByTestId('receipt-moment-note');

// The add's picture stands apart from the flash by a frame: three frames for the flash, the add's own with one dropped.
const PICTURE = (() => {
  const g = readGif(ISLAND)!;
  return Uint8Array.from([...ISLAND.subarray(0, g.frames[g.frames.length - 2]!.end), 0x3b]);
})();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fetchClip.mockReset();
  vi.stubGlobal('fetch', fetchClip);
  clearReceipt();
  clearScreenMoves();
  clearLanded();
  render(<ReceiptCard />);
});
afterEach(() => {
  restore?.();
  restore = null;
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const frames = async (share: ReturnType<typeof phone>, call = 0) => readGif(new Uint8Array(await share.mock.calls[call]![0].files![0]!.arrayBuffer()))!.frames.length;
const FLASH_FRAMES = readGif(ISLAND)!.frames.length;
const PICTURE_FRAMES = readGif(PICTURE)!.frames.length;

describe('an add shares the island’s picture of it', () => {
  it('the picture is the test’s own: a frame short of the flash', () => {
    expect(PICTURE_FRAMES).toBe(FLASH_FRAMES - 1);
  });

  it('the island has it: once its ask has ended, a tap hands over the add’s picture, with the flash’s words, under its own name', async () => {
    const share = phone();
    island(() => gif(PICTURE));
    act(() => raiseReceipt(added()));
    await flush();
    expect(addAsks()).toEqual([[ADD, { cache: 'reload' }]]);
    fireEvent.click(shareLink());
    await flush();
    expect(share).toHaveBeenCalledTimes(1);
    const data = share.mock.calls[0]![0];
    expect(data.text).toBe(ADD_POST);
    expect(data.files?.[0]?.name).toBe('memetics-finance-add-bayla.gif');
    expect(await frames(share)).toBe(PICTURE_FRAMES);
  });

  it('the island is still making it (202 for ever): a tap hands the flash at once, as today', async () => {
    const share = phone();
    island(() => new Response('making it', { status: 202, headers: { 'retry-after': '5' } }));
    act(() => raiseReceipt(added()));
    await flush();
    fireEvent.click(shareLink());
    await flush();
    expect(note()).toBeNull();
    expect(share).toHaveBeenCalledTimes(1);
    expect(await frames(share)).toBe(FLASH_FRAMES);
    expect(share.mock.calls[0]![0].files?.[0]?.name).toBe('memetics-finance-flash-bayla.gif');
    await flush(11_000);
    expect(addAsks().length).toBeGreaterThan(1);
    expect(addAsks().every(([, init]) => init?.cache === 'reload')).toBe(true);
  });

  it('the island answers 503: asked again after 3 s, twice at most; the flash goes, as today', async () => {
    const share = phone();
    island(() => new Response('the floor could not be read', { status: 503 }));
    act(() => raiseReceipt(added()));
    await flush();
    fireEvent.click(shareLink());
    await flush();
    expect(await frames(share)).toBe(FLASH_FRAMES);
    expect(addAsks()).toHaveLength(1);
    await flush(3_000);
    expect(addAsks()).toHaveLength(2);
    await flush(3_100);
    expect(addAsks()).toHaveLength(3);
    await flush(3_100);
    expect(addAsks()).toHaveLength(3);
    fireEvent.click(shareLink());
    await flush();
    expect(await frames(share, 1)).toBe(FLASH_FRAMES);
  });

  it('a picture that comes after a tap is the file for the next tap', async () => {
    const share = phone();
    island((n) => (n === 1 ? new Response('no brick lit here for this wallet', { status: 404 }) : gif(PICTURE)));
    act(() => raiseReceipt(added()));
    await flush();
    fireEvent.click(shareLink());
    await flush();
    expect(await frames(share)).toBe(FLASH_FRAMES);
    await flush(3_100);
    expect(addAsks()).toHaveLength(2);
    fireEvent.click(shareLink());
    await flush();
    expect(await frames(share, 1)).toBe(PICTURE_FRAMES);
  });

  it('no flash on the island: a tap waits as today, and the add’s picture makes the button ready', async () => {
    const share = phone();
    let answer: (r: Response) => void = () => {};
    fetchClip.mockImplementation((url) => (url === ADD ? new Promise<Response>((r) => { answer = r; }) : Promise.resolve(new Response('none', { status: 404 }))));
    act(() => raiseReceipt(added()));
    await flush();
    fireEvent.click(shareLink());
    expect(note()).toHaveTextContent('Getting your GIF…');
    await act(async () => {
      answer(gif(PICTURE));
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(note()).toHaveTextContent('Your GIF is ready. Tap Share on X.');
    fireEvent.click(shareLink());
    await flush();
    expect(await frames(share)).toBe(PICTURE_FRAMES);
  });

  it('a receipt that carries no pool asks for no picture: the flash, as today', async () => {
    phone();
    island(() => gif(PICTURE));
    act(() => raiseReceipt(added({ pool: undefined })));
    await flush();
    expect(addAsks()).toHaveLength(0);
    expect(fetchClip).toHaveBeenCalledWith(FLASH);
  });

  it('a buy asks for no picture', async () => {
    phone();
    island(() => gif(PICTURE));
    act(() => raiseReceipt(added({ action: 'bought', clock: 'day1' })));
    await flush();
    expect(addAsks()).toHaveLength(0);
  });

  describe('what went in stays on whichever file goes', () => {
    let canvas: ReturnType<typeof fakeCanvas>;
    beforeEach(() => {
      canvas = fakeCanvas({ only: (c) => c.height === Math.round(c.width / 10) });
    });
    afterEach(() => canvas.restore());
    const DEPOSIT = { quote: 500_000_000n, quoteDecimals: 9, token: 1_234_567_890_000n, tokenDecimals: 6 };
    const settle = () =>
      act(async () => {
        settleReceipt(SIG, { fee: { kind: 'add', network: '0.000005 SOL' }, deposit: DEPOSIT });
        await vi.advanceTimersByTimeAsync(50);
      });
    const banded = async (share: ReturnType<typeof phone>, base: Uint8Array) => {
      const out = readGif(new Uint8Array(await share.mock.calls[0]![0].files![0]!.arrayBuffer()))!;
      const before = readGif(base)!;
      expect([out.width, out.height, out.frames.length]).toEqual([before.width, before.height + Math.round(before.width / 10), before.frames.length]);
    };

    it('on the add’s picture', async () => {
      const share = phone();
      island(() => gif(PICTURE));
      act(() => raiseReceipt(added({ fee: { kind: 'reading' } })));
      await flush();
      await settle();
      fireEvent.click(shareLink());
      await flush();
      await banded(share, PICTURE);
      expect(canvas.drawn.map((d) => d.text)).toEqual(['0.5 SOL', '  +  ', '1.23M $BAYLA']);
    });

    it('on the flash, when the picture is still being made', async () => {
      const share = phone();
      island(() => new Response('making it', { status: 202, headers: { 'retry-after': '5' } }));
      act(() => raiseReceipt(added({ fee: { kind: 'reading' } })));
      await flush();
      await settle();
      fireEvent.click(shareLink());
      await flush();
      await banded(share, ISLAND);
    });
  });
});
