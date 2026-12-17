import { act, fireEvent, within } from '@testing-library/react';
import { HOLD_MS } from '../lib/hold';

// A finger on a held button (components/HoldButton.tsx), by the real clock. fireEvent.click alone is
// not a tap there: it is a screen reader's press, which fills the ring by itself and sends.

/**
 * Away from the corner: a fireEvent.click carries no place, so it lands at 0, 0, and a tap near the
 * last press is dropped for half a second after the page moves itself (lib/bringIntoView.ts).
 */
const at = { button: 0, pointerId: 1, clientX: 300, clientY: 300 };

/** Held for the whole second, then let go: the press that sends. */
export async function holdPress(el: HTMLElement): Promise<void> {
  act(() => void fireEvent.pointerDown(el, at));
  await act(async () => void (await new Promise((r) => setTimeout(r, HOLD_MS + 60))));
  await act(async () => void fireEvent.pointerUp(el, at));
}

/** A tap: down, up, and the click the browser sends after them. Waits past the second, so a tap that sends late is seen. */
export async function tapPress(el: HTMLElement): Promise<void> {
  act(() => void fireEvent.pointerDown(el, at));
  act(() => void fireEvent.pointerUp(el, at));
  act(() => void fireEvent.click(el));
  await act(async () => void (await new Promise((r) => setTimeout(r, HOLD_MS + 60))));
}

/** The review's last press where it is held (curve/TxFlowView.tsx `hold`): opening a pool, adding to one. */
export async function holdToSign(scope: HTMLElement): Promise<void> {
  await holdPress(await within(scope).findByTestId('tx-sign-hold'));
}
