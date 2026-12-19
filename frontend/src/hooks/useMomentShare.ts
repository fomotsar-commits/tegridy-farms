import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { RECEIPT_WORDS } from '../lib/arrival';
import { canShareGif, fetchAddMoment, saveMoment, shareMoment, takeMoment, type MomentClip } from '../lib/momentShare';
import { withAmounts, type AmountsLine } from '../lib/momentAmounts';

type Step = 'idle' | 'getting' | 'ready' | 'saved' | 'none';

/**
 * What the GIF says went in (an add's: lib/momentAmounts.ts): the figures, 'reading' while the transaction is read,
 * or null for none (a buy, or an add whose figures could not be read: the island's GIF as it came).
 */
export type MomentAmounts = AmountsLine | 'reading' | null;

/** How long a GIF in hand waits for its add's figures before it goes as the island made it. */
export const AMOUNTS_WAIT_MS = 20_000;

/**
 * How long a tap after the one that asked for the phone's share sheet is that tap again. A phone keeps one sheet and
 * refuses an ask made while it is open. Short, because some phones never say a share ended.
 */
export const SHARE_RISING_MS = 3_000;

/** A touch screen: its share sheet lists X. A computer's sheet does not, so a computer gets X's composer and the file. */
function touchScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

/** This screen can use the moment's GIF: a computer saves it, a phone hands it to its share sheet. Asked before any fetch. */
export function momentWanted(): boolean {
  return !touchScreen() || canShareGif();
}

/**
 * The receipt's Share on X with the moment's GIF (island answer thirty-six). A phone that can hand a GIF on gets
 * the share sheet, the file fetched while the moment plays; tapped before it arrives, the next tap shares. A
 * computer opens X's composer (the link's own default) and saves the GIF. Any other phone, or no GIF to be had:
 * the composer with the words, as before. `note` is the line under the button.
 *
 * An add's GIF says what went in (the owner's word, 11-28): with `amounts`, the file is ready once the figures are
 * read and written across its top. Figures that cannot be read, or written, leave the island's GIF as it came.
 *
 * `add` is the add's own picture (lib/momentShare.ts addClip), asked as the card rises: a tap never waits for it. It
 * is the file once its ask has ended with a GIF, the flash until then, and the flash when it ends with none.
 */
export function useMomentShare(clip: MomentClip | null, amounts: MomentAmounts = null, add: MomentClip | null = null): { onClick: (e: MouseEvent<HTMLAnchorElement>) => void; note: string | null } {
  const url = clip?.url ?? null;
  const addUrl = add?.url ?? null;
  const file = useRef<File | null>(null);
  const pending = useRef<'share' | 'save' | null>(null);
  // When the phone's share sheet was asked for and has not answered yet; null with none open.
  const rising = useRef<number | null>(null);
  // The step belongs to one clip: a card raised for another clip starts idle.
  const [state, setState] = useState<{ url: string | null; step: Step }>({ url, step: 'idle' });
  const step: Step = state.url === url ? state.step : 'idle';
  const setStep = (s: Step) => setState({ url, step: s });
  // The island's GIF as fetched for this clip (null: none to be had), before any figures are written on it.
  const [got, setGot] = useState<{ url: string; file: File | null } | null>(null);
  // The clip whose wait for its figures ran out.
  const [waited, setWaited] = useState<string | null>(null);
  const line = amounts === 'reading' ? null : amounts;
  const reading = amounts === 'reading';
  const lineKey = line ? `${line.quote}|${line.coin}` : reading ? 'reading' : '';

  useEffect(() => {
    file.current = null;
    pending.current = null;
    if (!clip || !momentWanted()) return; // a phone with no share sheet for files: nothing to fetch
    let live = true;
    // The ask made as the wallet signed, when there was one (the moment for every coin); else one made now.
    void takeMoment(clip).then((f) => {
      if (live) setGot({ url: clip.url, file: f });
    });
    return () => {
      live = false;
    };
    // One fetch a clip, and the clip is its url: the card re-renders as the fee is read, the file stays in hand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // The add's own picture, asked once the card rises (the add has landed); undefined while it is asked.
  const [gotAdd, setGotAdd] = useState<{ url: string; file: File | null } | null>(null);
  useEffect(() => {
    if (!add || !clip || !momentWanted()) return;
    let live = true;
    void fetchAddMoment(add).then((f) => {
      if (live) setGotAdd({ url: add.url, file: f });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, addUrl]);
  const addFile = add && gotAdd?.url === addUrl ? gotAdd.file : undefined;
  const flashFile = got && got.url === url ? got.file : undefined;
  // The add's picture when its ask ended with a GIF, else the flash; nothing yet while neither has come.
  const islandFile = addFile ?? flashFile;
  const addAsked = !!add && addFile === undefined;

  const lastIsland = useRef<File | null | undefined>(undefined);
  useEffect(() => {
    if (islandFile === undefined || url === null) return;
    // A file in hand stays until the next is ready, when the add's picture takes the flash's place.
    if (lastIsland.current === islandFile || lastIsland.current === undefined) file.current = null;
    lastIsland.current = islandFile;
    let live = true;
    const ready = (f: File | null) => {
      if (!live) return;
      file.current = f;
      const was = pending.current;
      pending.current = null;
      if (!f) setState({ url, step: 'none' });
      else if (was === 'share') setState({ url, step: 'ready' });
      else if (was === 'save') {
        saveMoment(f);
        setState({ url, step: 'saved' });
      }
    };
    const island = islandFile;
    if (!island) {
      // No flash: the add's picture is waited for while it is asked.
      if (!addAsked) ready(null);
    } else if (line) void withAmounts(island, line).then((f) => ready(f ?? island));
    else if (reading && waited !== url) {
      const t = window.setTimeout(() => setWaited(url), AMOUNTS_WAIT_MS);
      return () => {
        live = false;
        window.clearTimeout(t);
      };
    } else ready(island);
    return () => {
      live = false;
    };
    // The figures are their words: a re-render with the same words keeps the file in hand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, islandFile, addAsked, lineKey, waited]);

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!clip || step === 'none') return; // X's composer with the words: the link's own default
    const f = file.current;
    if (touchScreen() && canShareGif()) {
      e.preventDefault();
      if (!f) {
        pending.current = 'share';
        setStep('getting');
        return;
      }
      // A second ask while the sheet is open is refused, and a refusal reads as no sheet: the composer, no GIF after.
      if (rising.current !== null && Date.now() - rising.current < SHARE_RISING_MS) return;
      rising.current = Date.now();
      setStep('idle');
      void shareMoment(f, clip).then((r) => {
        rising.current = null;
        if (r !== 'failed') return;
        setState({ url: clip.url, step: 'none' });
        window.open(clip.intent, '_blank', 'noopener,noreferrer');
      });
      return;
    }
    if (touchScreen()) return; // a phone with no share sheet for files: the composer, as before
    if (f) {
      saveMoment(f);
      setStep('saved');
    } else pending.current = 'save';
  };

  const note = step === 'getting' ? RECEIPT_WORDS.momentGetting : step === 'ready' ? RECEIPT_WORDS.momentReady : step === 'saved' ? RECEIPT_WORDS.momentSaved : null;
  return { onClick, note };
}
