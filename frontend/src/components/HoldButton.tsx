import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type KeyboardEvent, type Ref, type RefObject } from 'react';
import { HOLD_ASSIST_GAP_MS, HOLD_SLOP_PX, HOLD_WAIT_SAY_MS, HOLD_WORDS, createHold, holdHue, linesLit } from '../lib/hold';
import { drawHoldSparks } from '../lib/holdSparks';
import { tick, tickPattern } from '../lib/tick';

/** The lines a hold lights, inside `lines`: a sheet's rows marked for it, and a review's rows (curve/ui.tsx Row). */
const LINE_SELECTOR = '[data-hold-line], [data-ui-row]';
const NUDGE_MS = 320;

type Phase = 'idle' | 'holding' | 'full' | 'opening';
type Said = 'hint' | 'short' | 'waiting' | 'assist' | 'stopped';

export interface HoldButtonProps {
  /** What the button says before a press ("Hold to buy BAYLA"). */
  label: string;
  /** The sender's own words while it is busy with something else ("Swapping…"): the button is off and says them. */
  busyLabel?: string | null;
  disabled?: boolean;
  /** The send. Called once, when a press let go after the whole second; a promise is waited on. */
  onHeld: () => unknown;
  /**
   * What a press is for (the review of #1402): the trade on screen, the wallet that signs. Read when the press begins;
   * if it is another before the ring closes, the press is taken away and nothing is sent, as when the button turns off.
   */
  armedFor?: string | null;
  /** Where the lines are that light one by one as the ring fills: the last look at what is about to be signed. */
  lines?: RefObject<HTMLElement | null>;
  /** A page's own words after the hint before a press (THE CALL: " Your buy becomes your own call."); never after any other line. */
  hintTail?: string;
  /**
   * The press as it goes (HOLD THE FLOOR: the pour runs under the thumb): 'begin' when a press starts, 'abort' when it
   * ends with nothing sent (let go early, taken away, stopped), 'sent' when the ring closed and the send runs.
   */
  onPress?: (what: 'begin' | 'abort' | 'sent') => void;
  testId?: string;
  /** The button's own classes and style: its size, colour and corners. */
  className?: string;
  style?: CSSProperties;
  /** Classes for the whole hold (its spacing on the page): a margin on the button itself would part it from its ring. */
  wrapClassName?: string;
  ref?: Ref<HTMLButtonElement>;
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

/**
 * THE HOLD on the venue (the island, answer forty §1; lib/hold.ts): the last money button, held for one second.
 * A tap does nothing and the button says so; the ring fills by the clock while it is held, the lines above light one by
 * one and sparks rise off its top edge; let go once the ring has closed and `onHeld` runs, let go early and nothing was
 * sent, and it says that. Space or Enter holds it from the keyboard. While a send waits on the wallet the button is off
 * and, after a while, says it is still waiting: it is never armed again while a send may still land (a second hold could
 * buy twice), and it is whole again the moment the send answers.
 */
export function HoldButton({ label, busyLabel = null, disabled = false, onHeld, armedFor = null, lines, hintTail = '', onPress, testId, className = '', style, wrapClassName = '', ref }: HoldButtonProps) {
  const hintId = useId();
  // One clock for the button's life, made once.
  const [hold] = useState(createHold);
  const [phase, setPhaseState] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  const [said, setSaid] = useState<Said>('hint');
  const [nudge, setNudge] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);
  const fx = useRef<HTMLCanvasElement | null>(null);
  const raf = useRef(0);
  const timers = useRef<number[]>([]);
  const alive = useRef(true);
  const lineEls = useRef<HTMLElement[]>([]);
  const litCount = useRef(0);
  const pressedAt = useRef<number | null>(null);
  /** The input that began the press (review of #1398): only it ends the press. A pointer by its id, a key by its name. */
  const by = useRef<string | null>(null);
  /** When a finger last pressed or let go here: a click soon after is that finger's tap, never an assisted one. */
  const lastPointerAt = useRef(Number.NEGATIVE_INFINITY);
  /** What the press under way began for (`armedFor` then). */
  const pressedFor = useRef<string | null>(null);
  const off = disabled || busyLabel !== null || phase === 'opening';
  // The send as the newest render has it (the review of #1402). A ring filling for a click closes inside the frame loop
  // made when it began, so it reads the send here, as a finger's release does: a wallet switched mid-ring signs as the
  // wallet now connected, never the one from the render the ring started in.
  const sendRef = useRef(onHeld);
  useLayoutEffect(() => {
    sendRef.current = onHeld;
  }, [onHeld]);
  // The press's watcher, the newest render's, read where the press goes (HOLD THE FLOOR's pour).
  const pressRef = useRef(onPress);
  useLayoutEffect(() => {
    pressRef.current = onPress;
  }, [onPress]);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  const light = useCallback((n: number, holding: boolean) => {
    const els = lineEls.current;
    if (n === litCount.current) return;
    els.forEach((el, i) => {
      if (i < n) el.setAttribute('data-hold-lit', '');
      else el.removeAttribute('data-hold-lit');
    });
    if (holding && n > litCount.current) tick();
    litCount.current = n;
  }, []);

  const paint = useCallback(
    (now: number) => {
      // While the wallet opens the ring stays closed and the lines stay lit, as the island's page leaves them; the sparks stop.
      const opening = phaseRef.current === 'opening';
      const p = opening ? 1 : hold.progress(now);
      const w = wrap.current;
      if (w) {
        w.style.setProperty('--p', String(p));
        w.style.setProperty('--hot', holdHue(p));
      }
      light(linesLit(p, lineEls.current.length), hold.held());
      const c = fx.current;
      const b = btn.current;
      if (c && b) {
        let cx: CanvasRenderingContext2D | null;
        try {
          cx = c.getContext('2d');
        } catch {
          cx = null;
        }
        if (cx) {
          const cr = c.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const W = Math.round(cr.width * dpr);
          const H = Math.round(cr.height * dpr);
          if (c.width !== W || c.height !== H) {
            c.width = W;
            c.height = H;
          }
          cx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawHoldSparks(cx, { w: cr.width, h: cr.height, ox: br.left - cr.left + br.width / 2, oy: br.top - cr.top, bw: br.width, p: opening ? 0 : p, t: now });
        }
      }
      return p;
    },
    [hold, light],
  );

  const settle = useCallback(() => {
    if (!alive.current) return;
    hold.reset();
    // Out of 'opening' first: a ring painted while opening is drawn closed, with its lines lit.
    setPhase('idle');
    paint(performance.now());
    setSaid('hint');
  }, [hold, paint, setPhase]);

  const fire = useCallback(() => {
    setPhase('opening');
    cancelAnimationFrame(raf.current);
    paint(performance.now());
    tickPattern(30);
    pressRef.current?.('sent');
    let result: unknown;
    try {
      result = sendRef.current();
    } catch {
      settle();
      return;
    }
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      const waitSay = window.setTimeout(() => {
        if (alive.current && phaseRef.current === 'opening') setSaid('waiting');
      }, HOLD_WAIT_SAY_MS);
      timers.current.push(waitSay);
      void (result as Promise<unknown>).then(
        () => {
          window.clearTimeout(waitSay);
          settle();
        },
        () => {
          window.clearTimeout(waitSay);
          settle();
        },
      );
    } else settle();
  }, [paint, settle, setPhase]);

  const loop = useCallback(
    function step() {
      // A frame already asked for when the button left the page sends nothing (the review of #1402).
      if (!alive.current) return;
      const now = performance.now();
      const p = paint(now);
      // The ring filling for a click with no finger on the button sends by itself once it closes (the owner, 11-29).
      if (by.current === 'assist' && hold.held() && p >= 1) {
        hold.release(now);
        by.current = null;
        pressedAt.current = null;
        fire();
        return;
      }
      if (hold.held() && p >= 1 && phaseRef.current === 'holding') {
        setPhase('full');
        tickPattern([14, 40, 26]);
      }
      if (hold.held() || (p > 0 && phaseRef.current !== 'opening')) raf.current = requestAnimationFrame(step);
    },
    [fire, hold, paint, setPhase],
  );

  const start = useCallback((input: string) => {
    if (off) return;
    const b = btn.current;
    const root = lines?.current ?? null;
    lineEls.current = root ? Array.from(root.querySelectorAll<HTMLElement>(LINE_SELECTOR)).filter((el) => (!b || !el.contains(b)) && el.closest('details:not([open])') === null) : [];
    litCount.current = 0;
    if (!hold.press(performance.now())) return;
    by.current = input;
    pressedFor.current = armedFor;
    pressedAt.current = performance.now();
    setPhase('holding');
    setSaid('hint');
    pressRef.current?.('begin');
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  }, [armedFor, hold, lines, loop, off, setPhase]);

  const finish = useCallback(
    (how: 'release' | 'cancel') => {
      const now = performance.now();
      const end = how === 'release' ? hold.release(now) : hold.cancel(now);
      pressedAt.current = null;
      by.current = null;
      if (end === 'none') return;
      if (end === 'sent') {
        fire();
        return;
      }
      pressRef.current?.('abort');
      setPhase('idle');
      setSaid('short');
      setNudge(true);
      later(() => alive.current && setNudge(false), NUDGE_MS);
      cancelAnimationFrame(raf.current);
      raf.current = requestAnimationFrame(loop);
    },
    [fire, hold, loop, setPhase],
  );

  // A press taken away leaves an empty ring, never one draining back that a new press would resume: the next press, for
  // the new trade or wallet or once the button is on again, holds its own whole second (the review of #1402).
  // The same for a ring still draining from an early let-go: a quick re-grip resumes it only while nothing changed.
  const emptyRing = useCallback(() => {
    hold.reset();
    paint(performance.now());
  }, [hold, paint]);
  const takeAway = useCallback(() => {
    finish('cancel');
    emptyRing();
  }, [finish, emptyRing]);

  // Both take the press away in the commit that changed it (layout effects, the review of #1402): a passive effect runs
  // after the paint, and a ring filling for a click can close and send in a frame before that.
  // A button turned off under a held press (the quote moved, the sender got busy): the press is taken away, nothing sent.
  useLayoutEffect(() => {
    if (!off || phaseRef.current === 'opening') return;
    if (hold.held()) takeAway();
    else emptyRing();
  }, [off, hold, takeAway, emptyRing]);

  // What the press is for became another under it, the button still on (a link's coin landing late, another wallet
  // connected): the press is taken away, nothing sent, and it says Stopped (the review of #1402).
  useLayoutEffect(() => {
    if (phaseRef.current === 'opening' || pressedFor.current === armedFor) return;
    if (!hold.held()) {
      emptyRing();
      return;
    }
    takeAway();
    setSaid('stopped');
  }, [armedFor, hold, takeAway, emptyRing]);

  // Off the page in the commit that removes it (a layout effect, the review of #1402): no frame asked for before a
  // passive cleanup would run can still close the ring and open the wallet after the review is gone.
  useLayoutEffect(() => {
    alive.current = true;
    const ts = timers.current;
    return () => {
      alive.current = false;
      // A press still held when the button leaves (Cancel pressed mid-hold) ended with nothing sent: said so, as a
      // press let go early is, so what it started on screen settles (the second review of #1412).
      if (hold.held() && phaseRef.current !== 'opening') pressRef.current?.('abort');
      cancelAnimationFrame(raf.current);
      ts.forEach((t) => window.clearTimeout(t));
      lineEls.current.forEach((el) => el.removeAttribute('data-hold-lit'));
    };
    // `hold` is made once (useState), so this runs only as the button comes and goes.
  }, [hold]);

  // A press beginning while the ring fills for a click (the review of #1398): "Press again to stop" stops it the moment
  // the press begins, never at its release, which could come after the ring had closed and opened the wallet. That
  // press's own click starts nothing: a finger's click lands within a second of its press (the tap rule in onClick),
  // and a key's press sends no click at all.
  const stopAssist = (): boolean => {
    if (by.current !== 'assist') return false;
    finish('cancel');
    setSaid('stopped');
    return true;
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    lastPointerAt.current = performance.now();
    if (e.button !== 0) return;
    e.preventDefault();
    if (stopAssist()) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* a pointer that cannot be captured still holds */
    }
    start(`pointer:${e.pointerId}`);
  };
  /** This event is from the input that began the press. */
  const own = (input: string) => hold.held() && by.current === input;
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!own(`pointer:${e.pointerId}`) || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    if (e.clientX < r.left - HOLD_SLOP_PX || e.clientX > r.right + HOLD_SLOP_PX || e.clientY < r.top - HOLD_SLOP_PX || e.clientY > r.bottom + HOLD_SLOP_PX) finish('cancel');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.repeat || stopAssist()) return;
    start(`key:${e.key}`);
  };
  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (own(`key:${e.key}`)) finish('release');
  };
  // A click alone (a screen reader's, voice control's or a switch's: they send no press to hold) starts the ring for them:
  // it fills for the same second, says so, and opens the wallet when it closes, which still asks; a second press stops it
  // (the owner's word 11-29). A finger's own tap is never this: its click follows its press, already refused in words.
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (stopAssist()) return;
    if (off || phaseRef.current !== 'idle' || hold.held()) return;
    if (performance.now() - lastPointerAt.current < HOLD_ASSIST_GAP_MS) return;
    // A whole second every time (the review of #1398): never resumed from a ring still draining from a stop.
    hold.reset();
    start('assist');
    if (by.current === 'assist') setSaid('assist');
  };

  const text =
    phase === 'opening'
      ? HOLD_WORDS.opening
      : busyLabel !== null
        ? busyLabel
        : phase === 'holding' && said === 'assist'
          ? HOLD_WORDS.assistLabel
          : phase === 'full'
            ? HOLD_WORDS.letGo
            : phase === 'holding'
              ? HOLD_WORDS.keep
              : label;
  const words = HOLD_WORDS[said];
  // The ring follows the button's own corners.
  const radius = typeof style?.borderRadius === 'number' ? `${style.borderRadius}px` : undefined;

  return (
    <div
      ref={wrap}
      className={`hold-wrap ${wrapClassName}`}
      data-hold={phase}
      data-testid={testId ? `${testId}-hold` : undefined}
      style={radius ? ({ '--hold-r': radius } as CSSProperties) : undefined}
    >
      <canvas ref={fx} className="hold-fx" aria-hidden="true" />
      <div className="hold-btnwrap">
      <div className="hold-ring" aria-hidden="true" />
      <button
        ref={(el) => {
          btn.current = el;
          setRef(ref, el);
        }}
        type="button"
        data-testid={testId}
        data-full={phase === 'full' ? '' : undefined}
        data-nudge={nudge ? '' : undefined}
        aria-describedby={hintId}
        disabled={off}
        className={`${className} hold-btn`}
        style={style}
        onPointerDown={onPointerDown}
        onPointerUp={(e) => {
          lastPointerAt.current = performance.now();
          if (own(`pointer:${e.pointerId}`)) finish('release');
        }}
        onPointerCancel={(e) => own(`pointer:${e.pointerId}`) && finish('cancel')}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={() => hold.held() && finish('cancel')}
        onContextMenu={(e) => e.preventDefault()}
        onClick={onClick}
      >
        <span className="hold-fill" aria-hidden="true" />
        <span className="hold-lab">{text}</span>
      </button>
      </div>
      <p id={hintId} className="hold-hint" aria-live="polite" data-testid={testId ? `${testId}-hint` : undefined} data-said={said}>
        {words.lead}
        <b>{words.strong}</b>
        {words.tail}
        {said === 'hint' ? hintTail : null}
      </p>
    </div>
  );
}
