import type { CSSProperties, ReactNode } from 'react';

/** The gap a needle at the end of the scale stands for; a wider one stays at the end, and its number says it. */
const SCALE = 0.2;

/** Where the needle stands, 0 to 1: the middle is the market, and the near half of the scale has the most room. */
function needleAt(gap: number): number {
  if (!Number.isFinite(gap)) return gap > 0 ? 1 : 0;
  const x = Math.max(-1, Math.min(1, gap / SCALE));
  return 0.5 + (Math.sign(x) * Math.sqrt(Math.abs(x))) / 2;
}

/**
 * The pool's first price against the market: a needle on a scale, the safe band in the middle.
 * `gap` is how far the price is from the market (0.12 is 12% above); null draws no needle, and
 * `children` then says why (no market price, or not read): the two are never drawn the same as "at
 * the market". `band` is the gap the form calls close enough.
 */
export function PriceNeedle({
  gap,
  band,
  price,
  onSnap,
  snapOff = false,
  snapTestId,
  children,
  testId,
  state,
}: {
  gap: number | null;
  band: number;
  /** The price being set ("1 SOY = 0.0000142 SOL"), or what to do to see one. */
  price: ReactNode;
  /** Back to the market price; left out, there is no market to go back to. */
  onSnap?: () => void;
  snapOff?: boolean;
  snapTestId?: string;
  children?: ReactNode;
  testId?: string;
  state?: string;
}) {
  const off = gap !== null && Math.abs(gap) > band;
  return (
    <div className="needle" data-testid={testId} data-price={state} data-off={off ? '' : undefined} data-blank={gap === null ? '' : undefined}>
      <div className="needle-top">
        <span className="needle-price">{price}</span>
        {onSnap && (
          <button type="button" className="needle-snap" data-testid={snapTestId} aria-label="Match the market price" onClick={onSnap} disabled={snapOff}>
            Match the market
          </button>
        )}
      </div>
      <div className="needle-scale" aria-hidden="true" style={{ '--lo': needleAt(-band), '--hi': needleAt(band), '--at': gap === null ? 0.5 : Math.max(0.02, Math.min(0.98, needleAt(gap))) } as CSSProperties}>
        <i className="needle-band" />
        <i className="needle-mid" />
        {gap !== null && <i className="needle-hand" />}
      </div>
      {children}
    </div>
  );
}
