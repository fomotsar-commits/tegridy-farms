/**
 * A short tick on a press, where the browser allows it (the LP door, island answer twenty:
 * "a short tick on each press"). Android Chrome vibrates; iPhone Safari has no vibration
 * API, so there the press's own motion carries it. Never throws, never blocks the press.
 */
export function tick(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(8);
  } catch {
    /* a blocked vibration changes nothing */
  }
}

/**
 * A pattern of ticks (THE HOLD's closing ring: [14, 40, 26]; its release: 30). Its own function: `tick` is handed to
 * click handlers as it is, so it must never read its first argument.
 */
export function tickPattern(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
  } catch {
    /* a blocked vibration changes nothing */
  }
}
