import { useId, type ReactNode, type Ref } from 'react';
import { CARD, CARD_STYLE, SHADOW } from '../solana/curve/uiFormat';

// The pools sheet's card, row and field on the networks that are not Solana: the same markup as
// components/solana/curve/ui.tsx, so styles/dwg-pools.css draws both alike. Its own file because
// that one brings @solana/web3.js, which an Ethereum page must not download.

export function SheetCard({
  title,
  children,
  testId,
  id,
  art,
  sectionRef,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
  id?: string;
  /** The card's CardArt, written at the call site so the studio's scan finds a literal pageId and idx. */
  art?: ReactNode;
  /** Set when a press elsewhere brings this card into view. */
  sectionRef?: Ref<HTMLElement>;
}) {
  const headingId = useId();
  return (
    <section ref={sectionRef} id={id} className={art ? `${CARD} isolate` : CARD} style={CARD_STYLE} data-testid={testId} data-ui-card="" aria-labelledby={headingId}>
      {art}
      <h2 id={headingId} className="text-white font-semibold text-[13px] mb-2.5" style={SHADOW}>
        {title}
      </h2>
      <div className="text-white/60 text-[11px] leading-relaxed space-y-2">{children}</div>
    </section>
  );
}

/** A name and its value; HoldButton lights it as the ring fills. */
export function SheetRow({ label, value, tone }: { label: string; value: ReactNode; tone?: 'warn' }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-white/75" data-ui-row="">
      <span className="break-words min-w-0">{label}</span>
      <span className={`text-right min-w-0 [overflow-wrap:anywhere] ${tone === 'warn' ? 'text-amber-300/90' : ''}`}>{value}</span>
    </div>
  );
}

export interface SheetFieldA11y {
  'aria-labelledby': string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

/** A labelled box with its hint under it: the label is its whole accessible name. */
export function SheetField({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (a11y: SheetFieldA11y) => ReactNode }) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return (
    <label className="block mb-3" data-ui-field="">
      <span id={`${id}-label`} className="text-white text-[11px] block mb-1.5" style={SHADOW}>
        {label}
      </span>
      {children({
        'aria-labelledby': `${id}-label`,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
      })}
      {error && (
        <span id={`${id}-error`} className="text-rose-300/90 text-[10px] block mt-1">
          {error}
        </span>
      )}
      {hint && (
        <span id={`${id}-hint`} className="text-white/40 text-[10px] block mt-1">
          {hint}
        </span>
      )}
    </label>
  );
}
