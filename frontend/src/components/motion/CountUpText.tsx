import { m, useSpring, useTransform, useReducedMotion, useVelocity, useMotionValueEvent } from 'framer-motion';
import { useEffect, useMemo, useRef } from 'react';
import { fxTier } from '../../lib/fx';

// FX (styles/fx-transitions-loading.css): while the figure rolls it glows, as bright as it is fast, and the
// glow is gone as it lands. Computers only (html[data-fx='full']); a number at rest carries nothing.
const FX_HOT = 'data-fx-transitions-loading-hot';
const FX_HEAT = '--fx-transitions-loading-heat';

// Parse a pre-formatted stat string into [prefix, number, suffix]. The number
// keeps a leading sign and thousands commas; the prefix deliberately excludes
// '-' so negatives attach to the number, not the prefix.
const NUM_RE = /^([^\d-]*?)(-?\d[\d,]*(?:\.\d+)?)(.*)$/s;

/**
 * Rolls the numeric part of an already-formatted stat string up from 0 on mount
 * and springs to new values on change — so `$16.41`, `3,555.21%`,
 * `350,084,488 TOWELI` all count up while keeping their exact prefix/suffix,
 * decimal count, and thousands grouping. Non-numeric values (e.g. `–`, "Price
 * data unavailable") render unchanged. Honors prefers-reduced-motion.
 *
 * Drop-in: replace `{value}` with `<CountUpText value={value} />` at any stat
 * site — no change to the underlying hooks/formatting.
 */
export function CountUpText({ value, className }: { value: string; className?: string }) {
  const reduce = useReducedMotion();

  const parsed = useMemo(() => {
    if (typeof value !== 'string') return null;
    const match = value.match(NUM_RE);
    if (!match) return null;
    const [, prefix, numStr, suffix] = match;
    if (numStr === undefined) return null;
    const grouped = numStr.includes(',');
    const clean = numStr.replace(/,/g, '');
    const dot = clean.indexOf('.');
    const decimals = dot === -1 ? 0 : clean.length - dot - 1;
    const target = parseFloat(clean);
    if (!Number.isFinite(target)) return null;
    return { prefix, suffix, grouped, decimals, target };
  }, [value]);

  const spring = useSpring(0, { stiffness: 80, damping: 22, mass: 1 });

  // FX: how far this roll travels, read before the spring is sent on its way (the effect below), so the glow
  // is measured against this change, a small tick and a first count-up alike.
  const fxSpan = useRef<HTMLSpanElement>(null);
  const fxDistance = useRef(0);
  useEffect(() => {
    if (parsed) fxDistance.current = Math.abs(parsed.target - spring.get());
  }, [parsed, spring]);
  const fxVelocity = useVelocity(spring);
  useMotionValueEvent(fxVelocity, 'change', (v) => {
    const el = fxSpan.current;
    if (!el) return;
    const heat = fxTier() === 'full' ? Math.min(1, (Math.abs(v) / Math.max(fxDistance.current, 1e-9)) * 0.45) : 0;
    if (heat < 0.03) {
      el.removeAttribute(FX_HOT);
      el.style.removeProperty(FX_HEAT);
      return;
    }
    el.style.setProperty(FX_HEAT, heat.toFixed(3));
    el.setAttribute(FX_HOT, '');
  });

  useEffect(() => {
    if (!parsed) return;
    if (reduce) spring.jump(parsed.target);
    else spring.set(parsed.target);
  }, [parsed, reduce, spring]);

  const text = useTransform(spring, (v) =>
    parsed
      ? `${parsed.prefix}${v.toLocaleString(undefined, {
          minimumFractionDigits: parsed.decimals,
          maximumFractionDigits: parsed.decimals,
          useGrouping: parsed.grouped,
        })}${parsed.suffix}`
      : '',
  );

  if (!parsed) return <span className={className}>{value}</span>;
  return (
    <m.span ref={fxSpan} data-fx-transitions-loading-count="" className={className}>
      {text}
    </m.span>
  );
}
