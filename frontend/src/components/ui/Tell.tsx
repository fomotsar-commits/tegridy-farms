import type { CSSProperties, ReactNode } from 'react';
import { DisclosureArrow } from './FinePrint';

// The site's two short forms (owner, 2026-12-15: "text is absolutely minimized, or a drop down with
// minimized necessary info, or just numbers with their respective metric with a drop down explaining").
// Both are a native <details>, as FinePrint is: no state, keyboard- and screen-reader-native, and the
// whole sentence stays in the DOM, so find-in-page opens it and a review still compares it.
// Their look is styles/play.css.

export type TellTone = 'info' | 'warn' | 'bad' | 'good';

/**
 * A line said in a few words, the whole of it one press away. `short` carries the fact itself
 * ("Circle can freeze this coin"), never only that there is one ("Read this"): a warning is still
 * a warning with the drop-down closed. Without `children` it is the short line alone.
 */
export function Tell({
  short,
  tone = 'info',
  children,
  testId,
  className = '',
  id,
  line,
}: {
  short: ReactNode;
  tone?: TellTone;
  children?: ReactNode;
  testId?: string;
  className?: string;
  id?: string;
  /** On a review: what moves this line without the transaction changing (curve/reviewLines.ts). */
  line?: 'market' | 'warning' | 'fee' | 'clock';
}) {
  if (children === undefined || children === null || children === false) {
    return (
      <p id={id} className={`tell ${className}`} data-tone={tone} data-testid={testId} data-review-line={line}>
        <span className="tell-mark" aria-hidden="true" />
        <span className="tell-short">{short}</span>
      </p>
    );
  }
  return (
    <details id={id} className={`tell ${className}`} data-tone={tone} data-testid={testId} data-review-line={line}>
      <summary>
        <span className="tell-mark" aria-hidden="true" />
        <span className="tell-short">{short}</span>
        <DisclosureArrow />
      </summary>
      <div className="tell-full">{children}</div>
    </details>
  );
}

/** Numbers side by side. An open one takes the whole row, so its words have room. */
export function StatGrid({ children, className = '', testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={`fig-grid ${className}`} data-testid={testId}>
      {children}
    </div>
  );
}

/**
 * One number with its name, and what it means one press away. An amount that was not read is
 * passed as that ("not read"), never as 0. `meter` (0 to 1) draws how much of a need is met.
 */
export function Stat({
  label,
  value,
  unit,
  tone,
  meter,
  children,
  action,
  testId,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  tone?: TellTone;
  meter?: number | null;
  children?: ReactNode;
  /** A press that goes with the number (Get, Copy): outside the drop-down's own press. */
  action?: ReactNode;
  testId?: string;
}) {
  const face = (
    <>
      <span className="fig-label">{label}</span>
      <span className="fig-value">
        {value}
        {unit !== undefined && <span className="fig-unit"> {unit}</span>}
      </span>
    </>
  );
  const bar = typeof meter === 'number' && (
    <span className="fig-meter" aria-hidden="true" style={{ '--m': Math.max(0, Math.min(1, meter)) } as CSSProperties} />
  );
  return (
    <div className="fig" data-tone={tone} data-testid={testId}>
      {children ? (
        <details>
          <summary>
            {face}
            <DisclosureArrow />
          </summary>
          <div className="fig-full">{children}</div>
        </details>
      ) : (
        <div className="fig-face">{face}</div>
      )}
      {bar}
      {action && <div className="fig-action">{action}</div>}
    </div>
  );
}
