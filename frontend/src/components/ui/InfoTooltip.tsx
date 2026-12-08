import { useCallback, useId, useRef, useState } from 'react';
import { pageArt, artStyle } from '../../lib/artConfig';
import { useTheme } from '../../contexts/ThemeContext';
import { artImgProps } from '../../lib/artSrcSet';

/**
 * Lightweight hover tooltip with a "?" icon for explaining DeFi terms.
 * Pure CSS positioning — no external dependencies.
 *
 * Audit H-F14: keyboard + SR accessible. The "?" icon is a real button with
 * aria-describedby → tooltip id, and focus/blur toggle the popup so keyboard
 * users can reveal it without a pointing device. The tooltip itself has
 * role="tooltip" so AT can announce it rather than silently reading the
 * containing span.
 */
export function InfoTooltip({
  text,
  className = '',
  position = 'top',
}: {
  text: string;
  className?: string;
  position?: 'top' | 'bottom';
}) {
  const [show, setShow] = useState(false);
  const tipId = useId();
  const { isDark } = useTheme();
  // Whether the bubble was already open when the pointer went down — see the
  // comment on onPointerDown below.
  const shownBeforePress = useRef(false);
  // A11Y-R14: horizontal clamp. The bubble is 224px wide and centred on its
  // trigger, so any tooltip within ~112px of a 390px viewport edge rendered
  // half off-screen — and `body { overflow-x: hidden }` then CLIPPED it rather
  // than letting the page scroll to it, so the explanation was simply
  // unreadable.
  //
  // Measured in a callback ref rather than an effect (R007: no setState in an
  // effect body). The ref identity is stable, so this runs exactly twice per
  // open/close — once with the node, once with null — and the null pass resets
  // the offset so the next open always measures from a true centred baseline
  // instead of compounding the last nudge.
  const [shift, setShift] = useState(0);
  const measureBubble = useCallback((node: HTMLSpanElement | null) => {
    if (!node) {
      setShift(0);
      return;
    }
    const rect = node.getBoundingClientRect();
    // jsdom (and a display:none ancestor) report a zero box — there is nothing
    // to clamp against, and guessing would be worse than leaving it centred.
    if (rect.width === 0) return;
    const margin = 8;
    const vw = window.innerWidth;
    if (rect.left < margin) setShift(margin - rect.left);
    else if (rect.right > vw - margin) setShift(vw - margin - rect.right);
  }, []);
  // AUDIT THEME: background was hardcoded rgba(10,16,40,0.95) in both
  // the bubble and the arrow; light-mode users got a near-black tooltip
  // on a cream page. Branching on isDark keeps the brand contrast in
  // dark mode and gives light mode a soft ink-on-paper feel.
  const bubbleBg = isDark ? 'rgba(10, 16, 40, 0.95)' : 'rgba(26, 26, 26, 0.95)';
  const textColor = isDark ? 'text-white' : 'text-white';
  // Note: in both themes the tooltip body stays dark so the contrast
  // against the light page is loud enough to read at a glance — a light
  // tooltip on a light page disappears.

  return (
    <span
      className={`relative inline-flex items-center ${className}`}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
      // WCAG 1.4.13 (dismissible): a keyboard user can close the bubble without
      // moving focus. Only swallowed while it is open, so Escape still reaches
      // an enclosing dialog when there is nothing to dismiss here.
      onKeyDown={(e) => {
        if (e.key === 'Escape' && show) {
          e.stopPropagation();
          setShow(false);
        }
      }}
    >
      <button
        type="button"
        aria-label="More info"
        aria-describedby={tipId}
        aria-expanded={show}
        onFocus={() => setShow(true)}
        onBlur={() => setShow(false)}
        /* A11Y-R03 (found while verifying the hit area on a real touch device):
           the FIRST tap on a phone did nothing. A tap fires the compatibility
           mouseenter and focus BEFORE click, both of which set `show` true, and
           the click then toggled it straight back off — measured on Pixel 5,
           aria-expanded false after tap 1 and true only after tap 2. Snapshotting
           the state at pointerdown, before any of that runs, makes one tap open
           it and the next close it, and leaves the mouse path (hover has already
           opened it, so a click closes it) exactly as it was. */
        onPointerDown={() => { shownBeforePress.current = show; }}
        onClick={(e) => {
          e.preventDefault();
          setShow(!shownBeforePress.current);
        }}
        /* A11Y-R03: the PAINTED circle stays 15px so no layout moves at any of
           the 33 call sites, and only the HIT AREA grows — a transparent
           ::before overlay taking the target to 24x24 (WCAG 2.5.8 Minimum) and
           32x32 on phones. Deliberately not the repo's 44px button floor: this
           glyph sits inline inside sentences and inside tap-to-select rows
           (VoteIncentivesSection's gauge rows), where a 44px invisible box
           would start eating taps meant for the row it lives in. */
        className="relative w-[15px] h-[15px] rounded-full border border-white/25 bg-white/5 flex items-center justify-center cursor-help text-[9px] font-semibold text-white/70 hover:text-white hover:border-white/40 focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:outline-none transition-all duration-200 select-none before:absolute before:content-[''] before:-inset-[4.5px] max-md:before:-inset-[8.5px] before:rounded-full"
      >
        ?
      </button>
      {show && (
        <span
          ref={measureBubble}
          id={tipId}
          role="tooltip"
          // It grows out of its "?" instead of appearing (styles/fx-ui-kit.css §4), by `scale` and
          // `translate`, which compose with the inline transform below and never replace it.
          data-fx-ui-kit-tip={position}
          /* `pointer-events-none` is gone: with it, moving the pointer onto the
             bubble hit-tested through to whatever was underneath, which fired
             mouseleave on the wrapper and yanked the tooltip away mid-read
             (WCAG 1.4.13 hoverable). The bubble is a child of the wrapper, so
             keeping events on it keeps the hover alive. */
          className={`absolute z-50 w-56 max-w-[calc(100vw-2rem)] px-3 py-2.5 rounded-lg text-[11px] leading-relaxed ${textColor} font-normal normal-case tracking-normal left-1/2 ${
            position === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'
          }`}
          style={{
            // Centred on the trigger, then nudged by the viewport clamp above.
            transform: `translateX(calc(-50% + ${shift}px))`,
            background: bubbleBg,
            border: '1px solid var(--color-purple-25)',
            backdropFilter: 'blur(12px)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          }}
        >
          {text}
          <span
            /* The 45deg rotation moved from the `rotate-45` utility into the
               inline transform below — the two must not both apply. */
            className={`absolute left-1/2 w-2 h-2 ${
              position === 'top' ? '-bottom-1' : '-top-1'
            }`}
            style={{
              // Counter-shift so the arrow keeps pointing at the "?" after a clamp.
              transform: `translateX(calc(-50% - ${shift}px)) rotate(45deg)`,
              background: bubbleBg,
              borderRight: position === 'top' ? '1px solid var(--color-purple-25)' : 'none',
              borderBottom: position === 'top' ? '1px solid var(--color-purple-25)' : 'none',
              borderLeft: position === 'bottom' ? '1px solid var(--color-purple-25)' : 'none',
              borderTop: position === 'bottom' ? '1px solid var(--color-purple-25)' : 'none',
            }}
          />
        </span>
      )}
    </span>
  );
}

/**
 * Collapsible "How It Works" section used across all NFT Finance tabs.
 * State persisted to localStorage.
 */
export function HowItWorks({
  storageKey,
  title,
  steps,
}: {
  storageKey: string;
  title: string;
  steps: { label: string; description: string }[];
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== 'closed';
    } catch {
      return true;
    }
  });

  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(storageKey, next ? 'open' : 'closed');
    } catch { /* noop */ }
  };

  // Each HowItWorks panel uses its storageKey as a unique pageId so the
  // header art and step-card arts are pulled from the global pool with
  // no collisions against the parent page (which uses a different pageId).
  const headerArt = pageArt(`how-it-works:${storageKey}`, 0);

  return (
    <div
      className="relative rounded-xl overflow-hidden transition-all duration-300"
      style={{
        border: '1px solid rgba(255, 255, 255, 0.14)',
      }}
    >
      <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
        <img src={headerArt.src} {...artImgProps(headerArt.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(headerArt)} />
      </div>
      <button
        onClick={toggle}
        className="relative w-full flex items-center justify-between px-4 py-3 text-left group"
      >
        <span className="flex items-center gap-2">
          <svg
            className="w-4 h-4 text-purple-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9 5.25h.008v.008H12v-.008z"
            />
          </svg>
          <span className="text-[13px] font-medium text-white/80 group-hover:text-white transition-colors">
            {title}
          </span>
        </span>
        <svg
          className={`w-4 h-4 text-white/70 transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="relative px-4 pb-4">
          <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            {steps.map((step, i) => {
              // Each step gets the next pieces from the same storageKey-derived
              // pool. idx 0 is the panel header art (above), so steps start at 1.
              const stepArt = pageArt(`how-it-works:${storageKey}`, i + 1);
              return (
                <div
                  key={i}
                  // Its own art layer: the kit's pointer light and tap ring over the art, under the
                  // z-10 words (styles/fx.css [data-fx-surface]).
                  data-fx-surface=""
                  className="relative overflow-hidden flex gap-3 p-3 rounded-lg"
                  style={{ border: '1px solid rgba(255,255,255,0.10)' }}
                >
                  <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
                    <img src={stepArt.src} {...artImgProps(stepArt.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(stepArt)} />
                  </div>
                  <span className="relative z-10 flex-shrink-0 w-6 h-6 rounded-full bg-purple-500/40 border border-purple-500/60 flex items-center justify-center text-[11px] font-bold text-white" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.95)' }}>
                    {i + 1}
                  </span>
                  <div className="relative z-10">
                    <p className="text-[12px] font-semibold text-white mb-0.5" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.9)' }}>{step.label}</p>
                    <p className="text-[11px] text-white leading-relaxed" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.9)' }}>{step.description}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Two-step or three-step visual progress indicator for multi-transaction flows.
 */
export function StepIndicator({
  steps,
  currentStep,
}: {
  steps: string[];
  currentStep: number; // 0-indexed
}) {
  return (
    <div className="flex items-center gap-1 mb-3" data-ui="steps">
      {steps.map((label, i) => {
        const isComplete = i < currentStep;
        const isActive = i === currentStep;
        return (
          // min-w-0 on the step and its pill: a row too narrow for its labels cuts them short
          // (the label truncates) and never pushes the page wider than the screen.
          <div key={i} className="flex items-center gap-1 flex-1 min-w-0">
            <div
              data-step={isComplete ? 'done' : isActive ? 'now' : 'next'}
              className={`flex items-center gap-1.5 flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-[10px] font-semibold uppercase tracking-wider transition-all duration-300 ${
                isComplete
                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                  : isActive
                  ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                  : 'bg-white/3 text-white/30 border border-white/8'
              }`}
            >
              {isComplete ? (
                <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              ) : (
                <span className="w-3 flex-shrink-0 text-center">{i + 1}</span>
              )}
              <span className="truncate">{label}</span>
            </div>
            {i < steps.length - 1 && (
              <svg className={`w-3 h-3 flex-shrink-0 ${isComplete ? 'text-emerald-500/50' : 'text-white/15'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Warning / info banner for risk disclosures and transaction context.
 */
export function RiskBanner({
  variant = 'warning',
  children,
  art,
}: {
  variant?: 'warning' | 'info' | 'danger';
  children: React.ReactNode;
  /** A `<CardArt>` for a banner that stands alone; one nested in an art card passes none. */
  art?: React.ReactNode;
}) {
  const colors = {
    warning: {
      bg: 'rgba(234, 179, 8, 0.06)',
      border: 'rgba(234, 179, 8, 0.2)',
      icon: 'text-yellow-400',
    },
    info: {
      bg: 'rgba(96, 165, 250, 0.06)',
      border: 'rgba(96, 165, 250, 0.2)',
      icon: 'text-blue-400',
    },
    danger: {
      bg: 'rgba(239, 68, 68, 0.06)',
      border: 'rgba(239, 68, 68, 0.2)',
      icon: 'text-red-400',
    },
  };
  const c = colors[variant];

  return (
    <div
      data-ui="risk"
      className={`${art ? 'relative isolate ' : ''}flex items-start gap-2.5 px-3.5 py-3 rounded-xl text-[12px] text-white/80 leading-relaxed`}
      style={{ background: c.bg, border: `1px solid ${c.border}` }}
    >
      {art}
      <svg
        className={`w-4 h-4 flex-shrink-0 mt-0.5 ${c.icon}`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
      >
        {variant === 'info' ? (
          <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
        ) : (
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
        )}
      </svg>
      <span>{children}</span>
    </div>
  );
}

/**
 * Inline transaction summary card shown above action buttons.
 */
export function TxSummary({ children, art }: { children: React.ReactNode; art?: React.ReactNode }) {
  return (
    <div
      data-ui="tx-summary"
      className={`${art ? 'relative isolate ' : ''}rounded-xl px-3.5 py-3 text-[12px] text-white/70 leading-relaxed`}
      style={{
        background: 'rgba(16, 185, 129, 0.06)',
        border: '1px solid rgba(16, 185, 129, 0.15)',
      }}
    >
      {art}
      {children}
    </div>
  );
}
