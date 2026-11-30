/**
 * THE HOLD (the island, answer forty §1; the owner's words 11-17 and 11-28): the last money button is held for one
 * second, never tapped. While it is held the ring fills and the sheet answers under the thumb; let go once the ring
 * has closed and the wallet opens; let go early and nothing was sent, and the button says so. The owner, 11-28: "the
 * hold to buy needing confirm completely contradicts the impact of the hold button", so there is no Confirm anywhere,
 * reduced motion included: the hold, its sparks and its one second play on every phone.
 *
 * The owner's ruling 11-29: the hold goes on the button that opens the wallet. A buy through Jupiter opens it from the
 * sheet's green button; a buy through the venue's own pool opens it from its review's Sign in wallet. Whichever it is,
 * that press is the held one, and only that one.
 *
 * Framework free, judged by the clock: every answer is from the time the press began, never from the last frame drawn
 * (the island's rule: "One second, judged by the clock").
 */

/** How long the press is held before letting go sends (the island's HOLD_MS). */
export const HOLD_MS = 1000;
/** How far a held pointer may wander outside the button before the hold is let go: the island's page. */
export const HOLD_SLOP_PX = 44;
/** How fast a ring let go early drains back, in rings a second (the page's 0.06 a frame at 60 frames). */
export const HOLD_DRAIN_PER_S = 3.6;
/** How long a send may wait on the wallet before the button says it is still waiting. */
export const HOLD_WAIT_SAY_MS = 20_000;
/**
 * A click that comes this long after a finger's own press is that finger's tap. A click with no finger on the button
 * (a screen reader's, voice control's or a switch's: they send the click alone) starts the ring for them (the owner, 11-29).
 */
export const HOLD_ASSIST_GAP_MS = 1000;

/**
 * The words, the island's pages' own (the call page and HOLD THE FLOOR, approved by the owner 11-28), not reworded.
 * The label keeps the coin's ticker, as the sheet's button names it today.
 */
export const HOLD_WORDS = {
  buy: (coin: string) => `Hold to buy ${coin}`,
  sell: (coin: string) => `Hold to sell ${coin}`,
  /** Before a coin is picked: the button is off, and says what it will be. */
  buyNone: 'Hold to buy',
  /** The add's last press, the deposit: the island's floor page (HOLD THE FLOOR, the owner's go 11-28). */
  floor: 'Hold the floor',
  /** An add with one coin is two signatures: step 1 swaps half of it. Said as what it is (step 2a's ruling 11-29: the press that opens the wallet). */
  swapStep: 'Hold to swap, step 1 of 2',
  keep: 'Keep holding',
  letGo: 'Let go',
  opening: 'Opening your wallet',
  /** Under the button before any press: a tap is refused in words, before it is tried. */
  hint: { lead: 'A tap does nothing. ', strong: 'Hold for one second.', tail: '' },
  /** After a tap or a press let go early. */
  short: { lead: 'Too short. ', strong: 'Keep it down until the ring closes', tail: ', then let go. Nothing was sent.' },
  /** The ring filling by itself for a click with no finger on the button (the owner's word 11-29): on the button, and under it. */
  assistLabel: 'Press again to stop',
  assist: { lead: 'Opening your wallet in a second. ', strong: 'Press again to stop.', tail: '' },
  /** That ring stopped by a second press. */
  stopped: { lead: 'Stopped. ', strong: 'Nothing was sent.', tail: '' },
  /** A send still waiting on the wallet: said, and nothing more is sent from here until it answers. */
  waiting: { lead: 'Still waiting for your wallet. ', strong: 'Nothing is sent until you approve it there.', tail: '' },
} as const;

export type HoldEnd =
  /** The ring had closed: send. */
  | 'sent'
  /** Let go early, or the press was taken away (a cancel, a pointer that wandered off): nothing was sent. */
  | 'short'
  /** There was no press to end. */
  | 'none';

export interface Hold {
  /** A press begins at `now` (ms, performance.now()). False when one is already held. A ring draining back resumes from where it is. */
  press(now: number): boolean;
  /** The press ends. 'sent' only when it was held a whole HOLD_MS by the clock. */
  release(now: number): HoldEnd;
  /** The press is taken away: never 'sent', however long it was held. */
  cancel(now: number): HoldEnd;
  /** How full the ring is at `now`, 0 to 1: held time while held, draining after an early release. */
  progress(now: number): number;
  held(): boolean;
  /** Back to an empty ring, no press. */
  reset(): void;
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export function createHold(ms: number = HOLD_MS, drainPerS: number = HOLD_DRAIN_PER_S): Hold {
  let downAt: number | null = null;
  let drain: { p: number; at: number } | null = null;
  const progress = (now: number): number => {
    if (downAt !== null) return clamp01((now - downAt) / ms);
    if (drain !== null) return Math.max(0, drain.p - ((now - drain.at) / 1000) * drainPerS);
    return 0;
  };
  const end = (now: number, canSend: boolean): HoldEnd => {
    if (downAt === null) return 'none';
    const p = clamp01((now - downAt) / ms);
    downAt = null;
    if (canSend && p >= 1) {
      drain = null;
      return 'sent';
    }
    drain = { p, at: now };
    return 'short';
  };
  return {
    press(now) {
      if (downAt !== null) return false;
      downAt = now - progress(now) * ms;
      drain = null;
      return true;
    },
    release: (now) => end(now, true),
    cancel: (now) => end(now, false),
    progress,
    held: () => downAt !== null,
    reset() {
      downAt = null;
      drain = null;
    },
  };
}

/** How many of `n` lines are lit at ring `p`: one by one across the second, all of them just before it closes. */
export function linesLit(p: number, n: number): number {
  if (n <= 0 || !(p > 0)) return 0;
  return Math.min(n, Math.floor(clamp01(p) * (n + 1)));
}

/** The ring's colour as it fills: violet, then ember, then white-hot (the island's page). */
export function holdHue(p: number): string {
  return p < 0.5 ? '#8b6cff' : p < 0.85 ? '#ff9a3c' : '#fff3d6';
}
