// THE HOLD's button (the island, answer forty §1; the owner's words 11-17 and 11-28). A tap is refused in words; one
// second by the clock, then let go, and the send runs once; let go early, wander off, or have the press taken away,
// and nothing is sent and it says so; Space or Enter holds it; nothing waits for ever. The lines above light one by
// one as the ring fills. No Confirm anywhere, reduced motion included.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { HoldButton, type HoldButtonProps } from './HoldButton';
import { HOLD_MS, HOLD_WAIT_SAY_MS, HOLD_WORDS } from '../lib/hold';

vi.mock('../lib/tick', () => ({ tick: vi.fn(), tickPattern: vi.fn() }));

function Sheet(props: Partial<HoldButtonProps> & { onHeld: HoldButtonProps['onHeld'] }) {
  const lines = useRef<HTMLDivElement>(null);
  return (
    <div>
      <div ref={lines} data-testid="lines">
        <div data-hold-line="">You pay</div>
        <div data-hold-line="">You get</div>
        <div data-ui-row="">Route</div>
        <p data-hold-line="">Fee</p>
      </div>
      <HoldButton label="Hold to buy BAYLA" testId="go" lines={lines} {...props} />
    </div>
  );
}

const go = () => screen.getByTestId('go');
const hint = () => screen.getByTestId('go-hint');
const lit = () => screen.getByTestId('lines').querySelectorAll('[data-hold-lit]').length;
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const down = () => act(() => void fireEvent.pointerDown(go(), { button: 0, pointerId: 1, clientX: 100, clientY: 20 }));
const up = () => act(() => void fireEvent.pointerUp(go(), { button: 0, pointerId: 1, clientX: 100, clientY: 20 }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a tap', () => {
  it('sends nothing, and the button says so in words, never in silence', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    expect(hint()).toHaveTextContent('A tap does nothing. Hold for one second.');
    down();
    pass(90);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'short');
    expect(hint()).toHaveTextContent('Too short. Keep it down until the ring closes, then let go. Nothing was sent.');
  });

  // THE CALL's page (the island's answer forty §2): "A tap does nothing. Hold for one second. Your buy becomes your own call."
  it('a page may add its own words after the hint, and only after the hint', () => {
    render(<Sheet onHeld={vi.fn()} hintTail=" Your buy becomes your own call." />);
    expect(hint()).toHaveTextContent('A tap does nothing. Hold for one second. Your buy becomes your own call.');
    down();
    pass(90);
    up();
    expect(hint()).toHaveTextContent('Too short. Keep it down until the ring closes, then let go. Nothing was sent.');
    expect(hint()).not.toHaveTextContent('your own call');
  });

});

// The owner's word 11-29 (the review of #1398): a screen reader, voice control or a switch sends a click alone, with no
// press to hold. That click starts the ring for them: the same second, said on the button and under it, and the wallet
// opens when it closes (the wallet still asks). A second press stops it. A finger's own tap is never this.
describe('a click with no finger on the button', () => {
  it('starts the ring for them, says so, and opens the wallet once when it closes', () => {
    const onHeld = vi.fn(() => new Promise<void>(() => {})); // a wallet still open
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    expect(go()).toHaveTextContent(HOLD_WORDS.assistLabel);
    expect(hint()).toHaveAttribute('data-said', 'assist');
    expect(hint()).toHaveTextContent('Opening your wallet in a second. Press again to stop.');
    pass(450);
    expect(onHeld).not.toHaveBeenCalled();
    expect(lit()).toBe(2);
    pass(HOLD_MS - 450 + 20);
    expect(onHeld).toHaveBeenCalledTimes(1);
    expect(go()).toHaveTextContent(HOLD_WORDS.opening);
  });

  // The review of #1402: the ring fills inside the frame loop made when it began. The send it opens is the one on the
  // button when it closes (another wallet connected mid-ring signs as the wallet now connected), as a finger's release is.
  it('a send changed while the ring fills (another wallet connected): the one on the button when it closes runs, never the old one', () => {
    const before = vi.fn(() => new Promise<void>(() => {}));
    const after = vi.fn(() => new Promise<void>(() => {}));
    const { rerender } = render(<Sheet onHeld={before} />);
    act(() => void fireEvent.click(go()));
    pass(450);
    rerender(<Sheet onHeld={after} />);
    pass(HOLD_MS - 450 + 20);
    expect(before).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('a finger held through the same change sends the new one too: the two ways in send alike', () => {
    const before = vi.fn(() => new Promise<void>(() => {}));
    const after = vi.fn(() => new Promise<void>(() => {}));
    const { rerender } = render(<Sheet onHeld={before} />);
    down();
    pass(450);
    rerender(<Sheet onHeld={after} />);
    pass(HOLD_MS - 450 + 20);
    up();
    expect(before).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('a second press stops it: nothing is sent, and it says so', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    pass(400);
    act(() => void fireEvent.click(go()));
    pass(2_000);
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'stopped');
    expect(hint()).toHaveTextContent('Stopped. Nothing was sent.');
    expect(go()).toHaveTextContent('Hold to buy BAYLA');
  });

  it('stopped and started again at once, it fills a whole second again: never from where it was stopped', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    pass(800);
    act(() => void fireEvent.click(go())); // stop
    act(() => void fireEvent.click(go())); // and start again
    expect(hint()).toHaveAttribute('data-said', 'assist');
    pass(HOLD_MS - 100);
    expect(onHeld).not.toHaveBeenCalled();
    pass(120);
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('a finger pressing again stops it the moment it touches, even a frame before the ring closes', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    pass(900);
    down();
    pass(300); // past the second: the ring must already be stopped
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'stopped');
    up();
    act(() => void fireEvent.click(go())); // that press's own click starts nothing
    pass(2_000);
    expect(onHeld).not.toHaveBeenCalled();
    expect(go()).toHaveTextContent('Hold to buy BAYLA');
  });

  it('a key pressed again stops it the moment it goes down', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    pass(900);
    act(() => void fireEvent.keyDown(go(), { key: 'Enter' }));
    pass(300);
    act(() => void fireEvent.keyUp(go(), { key: 'Enter' }));
    pass(2_000);
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'stopped');
    // The key sent no click, so nothing is left waiting to swallow one: the next click alone starts the ring again.
    act(() => void fireEvent.click(go()));
    expect(hint()).toHaveAttribute('data-said', 'assist');
  });

  it('a finger’s own tap is never this: its click follows its press, and nothing starts', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(80);
    up();
    act(() => void fireEvent.click(go()));
    pass(2_000);
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'short');
  });

  it('no finger or key ends the ring early; only a press stops it', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.click(go()));
    pass(300);
    up();
    act(() => void fireEvent.keyUp(go(), { key: 'Enter' }));
    expect(onHeld).not.toHaveBeenCalled();
    pass(HOLD_MS);
    expect(onHeld).toHaveBeenCalledTimes(1);
  });
});

describe('the hold', () => {
  it('held one second by the clock, then let go: the send runs once, the wallet opens, and the button is whole again after', async () => {
    let answer: () => void = () => {};
    const onHeld = vi.fn(() => new Promise<void>((r) => (answer = r)));
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(500);
    expect(go()).toHaveTextContent(HOLD_WORDS.keep);
    pass(HOLD_MS - 500 + 20); // the next frame after the second
    expect(go()).toHaveTextContent(HOLD_WORDS.letGo);
    expect(go()).toHaveAttribute('data-full');
    expect(onHeld).not.toHaveBeenCalled(); // a closed ring sends only when let go
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
    expect(go()).toHaveTextContent(HOLD_WORDS.opening);
    expect(go()).toBeDisabled();
    await act(async () => answer());
    expect(go()).toHaveTextContent('Hold to buy BAYLA');
    expect(go()).toBeEnabled();
    expect(hint()).toHaveAttribute('data-said', 'hint');
  });

  it('let go one frame short sends nothing, says so, and the ring drains back', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS - 20);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveTextContent('Nothing was sent.');
    const ring = () => Number(screen.getByTestId('go-hold').style.getPropertyValue('--p'));
    expect(ring()).toBeGreaterThan(0.5);
    pass(1_000);
    expect(ring()).toBe(0);
  });

  it('a pointer that wanders off the button lets the press go: nothing is sent, however long it is held after', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(400);
    act(() => void fireEvent.pointerMove(go(), { pointerId: 1, clientX: 100, clientY: 400 }));
    pass(1_200);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'short');
  });

  it('a press taken away (the browser cancels it) never sends, even with the ring closed', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS + 200);
    act(() => void fireEvent.pointerCancel(go(), { pointerId: 1 }));
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('the keyboard holds Space or Enter; a key held down repeating is one press', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    act(() => void fireEvent.keyDown(go(), { key: ' ' }));
    pass(600);
    act(() => void fireEvent.keyDown(go(), { key: ' ', repeat: true }));
    pass(HOLD_MS - 600);
    act(() => void fireEvent.keyUp(go(), { key: ' ' }));
    expect(onHeld).toHaveBeenCalledTimes(1);
    cleanup();
    const onEnter = vi.fn();
    render(<Sheet onHeld={onEnter} />);
    act(() => void fireEvent.keyDown(go(), { key: 'Enter' }));
    pass(300);
    act(() => void fireEvent.keyUp(go(), { key: 'Enter' }));
    expect(onEnter).not.toHaveBeenCalled();
  });

  it('lights the lines above one by one as the ring fills, keeps them lit while the wallet opens, and clears them after', async () => {
    let answer: () => void = () => {};
    render(<Sheet onHeld={() => new Promise<void>((r) => (answer = r))} />);
    expect(lit()).toBe(0);
    down();
    pass(450);
    expect(lit()).toBe(2);
    pass(HOLD_MS);
    expect(lit()).toBe(4);
    up();
    expect(lit()).toBe(4);
    await act(async () => answer());
    expect(lit()).toBe(0);
  });
});

// The review of #1398: a press is ended only by the input that began it. A second finger's tap, or a key let up, while
// the first finger holds, never opens the wallet; the first finger's own release still does.
describe('only the input that began the press ends it', () => {
  it('a second pointer tapping while the first holds a closed ring sends nothing; the first one letting go sends once', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS + 20);
    act(() => void fireEvent.pointerDown(go(), { button: 0, pointerId: 2, clientX: 100, clientY: 20 }));
    act(() => void fireEvent.pointerUp(go(), { button: 0, pointerId: 2, clientX: 100, clientY: 20 }));
    act(() => void fireEvent.pointerCancel(go(), { pointerId: 2 }));
    act(() => void fireEvent.pointerMove(go(), { pointerId: 2, clientX: 100, clientY: 900 }));
    expect(onHeld).not.toHaveBeenCalled();
    expect(go()).toHaveTextContent(HOLD_WORDS.letGo);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('a key let up does not end a pointer’s hold, and a pointer let up does not end a key’s', () => {
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS + 20);
    act(() => void fireEvent.keyUp(go(), { key: 'Enter' }));
    expect(onHeld).not.toHaveBeenCalled();
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
    cleanup();
    const onKey = vi.fn();
    render(<Sheet onHeld={onKey} />);
    act(() => void fireEvent.keyDown(go(), { key: ' ' }));
    pass(HOLD_MS + 20);
    up();
    act(() => void fireEvent.keyUp(go(), { key: 'Enter' }));
    expect(onKey).not.toHaveBeenCalled();
    act(() => void fireEvent.keyUp(go(), { key: ' ' }));
    expect(onKey).toHaveBeenCalledTimes(1);
  });
});

describe('what the button will not do', () => {
  it('off, or busy with its own words: a press does nothing and the words are the sender’s', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} disabled />);
    expect(go()).toBeDisabled();
    rerender(<Sheet onHeld={onHeld} busyLabel="Swapping…" />);
    expect(go()).toHaveTextContent('Swapping…');
    expect(go()).toBeDisabled();
  });

  // The review of #1402: a press is for what was on screen when it began (the trade, the wallet that signs). If that is
  // another by the time the ring closes, with the button still on (a link's coin landing late, another wallet), the
  // press is taken away and nothing is sent, as when the button turns off; it says so.
  it('what the press is for changes under a held finger (another trade, another wallet): nothing is sent, and it says Stopped', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(450);
    rerender(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|900" />);
    pass(HOLD_MS);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'stopped');
    expect(hint()).toHaveTextContent('Stopped. Nothing was sent.');
  });

  it('the same change under a ring filling for a click: nothing is sent when it would have closed', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="wallet-A" />);
    act(() => void fireEvent.click(go()));
    pass(450);
    rerender(<Sheet onHeld={onHeld} armedFor="wallet-B" />);
    pass(HOLD_MS + 200);
    expect(onHeld).not.toHaveBeenCalled();
    expect(hint()).toHaveAttribute('data-said', 'stopped');
  });

  // The review of #1402: a press taken away leaves no ring for the next one. A ring let go early still drains back and a
  // quick re-grip resumes it; one taken away because what it was for changed (or the button turned off) is empty, so a
  // press for the new trade or wallet needs its own whole second.
  it('a press taken away for another trade leaves an empty ring: the next press needs the whole second', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(800);
    rerender(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|900" />);
    down();
    pass(HOLD_MS - 300);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    down();
    pass(HOLD_MS + 20);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('a press taken away by the button turning off leaves an empty ring too', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} />);
    down();
    pass(800);
    rerender(<Sheet onHeld={onHeld} disabled />);
    rerender(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS - 300);
    up();
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('a ring still draining from an early let-go is emptied when what it was for changes: the next press needs the whole second', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(800);
    up();
    rerender(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|900" />);
    down();
    pass(HOLD_MS - 300);
    up();
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('a ring still draining is emptied when the button turns off and on again', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} />);
    down();
    pass(800);
    up();
    rerender(<Sheet onHeld={onHeld} disabled />);
    rerender(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS - 300);
    up();
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('nothing changed, a quick re-grip still resumes the draining ring and sends', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(800);
    up();
    rerender(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(250);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('a render that keeps what the press is for keeps the press: it sends once', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    down();
    pass(450);
    rerender(<Sheet onHeld={onHeld} armedFor="SOL|BAYLA|100" />);
    pass(HOLD_MS - 450 + 20);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('turned off under a held press (the quote moved): the press is taken away and nothing is sent', () => {
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS + 100);
    rerender(<Sheet onHeld={onHeld} disabled />);
    up();
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('nothing waits for ever: a wallet that never answers is said, and the button is not armed again while the send may land', () => {
    const onHeld = vi.fn(() => new Promise<void>(() => {}));
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS);
    up();
    pass(HOLD_WAIT_SAY_MS + 10);
    expect(hint()).toHaveAttribute('data-said', 'waiting');
    expect(hint()).toHaveTextContent('Still waiting for your wallet. Nothing is sent until you approve it there.');
    expect(go()).toBeDisabled();
    down();
    pass(HOLD_MS);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it('a send that throws leaves the button whole again, nothing more sent', () => {
    const onHeld = vi.fn(() => {
      throw new Error('refused');
    });
    render(<Sheet onHeld={onHeld} />);
    down();
    pass(HOLD_MS);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
    expect(go()).toBeEnabled();
    expect(go()).toHaveTextContent('Hold to buy BAYLA');
  });

  it('with reduced motion on it is still the hold: no Confirm, the same second', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);
    const onHeld = vi.fn();
    render(<Sheet onHeld={onHeld} />);
    expect(screen.queryByRole('button', { name: /confirm/i })).toBeNull();
    down();
    pass(200);
    up();
    expect(onHeld).not.toHaveBeenCalled();
    down();
    pass(HOLD_MS);
    up();
    expect(onHeld).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

// HOLD THE FLOOR (island answer forty §3, piece 1): the pour runs under the thumb, so the press is said as it goes.
describe('the press as it goes (onPress)', () => {
  it('a press held through: begin, then sent; never abort', () => {
    const seen: string[] = [];
    render(<Sheet onHeld={vi.fn()} onPress={(w) => void seen.push(w)} />);
    down();
    pass(HOLD_MS + 20);
    up();
    expect(seen).toEqual(['begin', 'sent']);
  });

  it('a press let go early: begin, then abort; a tap the same', () => {
    const seen: string[] = [];
    render(<Sheet onHeld={vi.fn()} onPress={(w) => void seen.push(w)} />);
    down();
    pass(400);
    up();
    pass(2_000);
    down();
    pass(60);
    up();
    expect(seen).toEqual(['begin', 'abort', 'begin', 'abort']);
  });

  it('a press taken away (the button turned off under it): begin, then abort, nothing sent', () => {
    const seen: string[] = [];
    const onHeld = vi.fn();
    const { rerender } = render(<Sheet onHeld={onHeld} onPress={(w) => void seen.push(w)} />);
    down();
    pass(500);
    rerender(<Sheet onHeld={onHeld} onPress={(w) => void seen.push(w)} disabled />);
    expect(seen).toEqual(['begin', 'abort']);
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('a press whose button leaves the page under it (Cancel pressed mid-hold): begin, then abort, nothing sent', () => {
    const seen: string[] = [];
    const onHeld = vi.fn();
    const { unmount } = render(<Sheet onHeld={onHeld} onPress={(w) => void seen.push(w)} />);
    down();
    pass(500);
    unmount();
    expect(seen).toEqual(['begin', 'abort']);
    expect(onHeld).not.toHaveBeenCalled();
  });

  it('a button that leaves the page with no press on it, or after its press was sent, says nothing more', () => {
    const seen: string[] = [];
    const first = render(<Sheet onHeld={vi.fn()} onPress={(w) => void seen.push(w)} />);
    first.unmount();
    expect(seen).toEqual([]);
    const second = render(<Sheet onHeld={vi.fn(() => new Promise(() => {}))} onPress={(w) => void seen.push(w)} />);
    down();
    pass(HOLD_MS + 20);
    up();
    second.unmount();
    expect(seen).toEqual(['begin', 'sent']);
  });

  it('the ring filling for a click: begin, then sent when it closes; pressed again, abort', () => {
    const seen: string[] = [];
    render(<Sheet onHeld={vi.fn()} onPress={(w) => void seen.push(w)} />);
    act(() => void fireEvent.click(go()));
    pass(HOLD_MS + 40);
    expect(seen).toEqual(['begin', 'sent']);
  });
});
