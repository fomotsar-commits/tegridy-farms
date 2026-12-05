import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { RECEIPT_WORDS } from '../lib/arrival';
import { useReceipt } from '../lib/receipt';
import { readSheet } from '../lib/sheet';
import { useScreenMove } from '../lib/screenMove';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useConnectedHeatSubject } from '../hooks/useConnectedHeatSubject';
import { useMomentShare } from '../hooks/useMomentShare';
import { useLastReading } from '../lib/heat/heatStore';
import { reducedMotion } from '../lib/heat/ticks';
import { tick } from '../lib/tick';
import { GLOW_LINES, startGlowMoment, type GlowMomentOptions, type GlowState, type GlowTier } from '../lib/glowMoment';
import { glowClip, glowFor, glowHarborLine, glowIsFor, glowPost, glowRaisedHere, glowWarmth, markGlowRaised, markGlowSeen, type Glow } from '../lib/glow';

/** The veil first, then the card rises (its 300 ms transition), as the receipt card does. */
const RISE_AFTER_MS = 250;
const BEAT_MS = 240;
const FLASH_EDGE_MS = 120;
const rgbOf = (tier: GlowTier) => (GLOW_LINES.find((l) => l.tier === tier) ?? GLOW_LINES[0]!).rgb.join(',');

/**
 * THE GLOW on the venue (the island, the owner's word 11-20): the moment for held time. A buy lights the shore,
 * an add lights the floor; the hold had no moment, and it is the one thing the island counts. The first time the
 * venue reads the connected wallet's heat past a line (lib/glow.ts), the receipt card's shell rises over the page
 * with the shore's sand at night as its head (lib/glowMoment.ts). Its title is the line crossed ("800°. Elder."),
 * the wallet's own reading under it; its green button posts the headline word for word with the wallet's card.
 * It never rises over a receipt card or the sheet (it waits), never for a wallet the hand did not connect, and a
 * line that landed never plays again for that wallet in this browser. Mounted beside the receipt card (AppLayout).
 */
export function GlowCard() {
  const reading = useLastReading();
  const connected = useConnectedHeatSubject();
  const { open: receiptUp } = useReceipt();
  const { search } = useLocation();
  const sheetUp = readSheet(search) !== null;
  // The glow on the page is held from the moment it rises: its landing marks the line seen, and the card stays.
  const [glow, setGlow] = useState<Glow | null>(null);
  // The card whose moment has landed: hidden by a receipt or the sheet, it comes back at rest (review of #1395).
  const [playedKey, setPlayedKey] = useState<string | null>(null);
  // The card is the connected wallet's own (review of #1395). It shows only while that wallet is the one connected.
  // Another wallet connected drops it. No wallet known (a disconnect, or a second wallet just connected and the
  // pair still being weighed: useConnectedHeatSubject answers null for both) only hides it, so it comes back
  // if the same wallet is the one connected again.
  const own = glow !== null && glowIsFor(glow, connected) ? glow : null;
  if (glow !== null && connected !== null && own === null) setGlow(null);
  const candidate = own || receiptUp || sheetUp ? null : glowFor(reading, connected);
  if (candidate && !glowRaisedHere(candidate)) setGlow(candidate);
  useEffect(() => {
    if (glow) markGlowRaised(glow);
  }, [glow]);
  // It waits behind a receipt and behind the sheet alike, raised or not (review of #1395).
  if (!own || receiptUp || sheetUp) return null;
  const key = `${own.wallet}:${own.line.deg}`;
  return <OpenGlow key={key} glow={own} played={playedKey === key} onPlayed={() => setPlayedKey(key)} onClose={() => setGlow(null)} />;
}

function OpenGlow({ glow, played, onPlayed, onClose }: { glow: Glow; played: boolean; onPlayed: () => void; onClose: () => void }) {
  const titleId = useId();
  useScreenMove('receipt', true);
  // A card that comes back after its moment landed is drawn at rest, lit, its line shown (review of #1395).
  // Fixed when this card mounts, so the landing itself never restarts the beats that follow it.
  const [headState] = useState<GlowState>(played ? 'lit' : 'playing');
  const [risen, setRisen] = useState(false);
  const [lit, setLit] = useState(played);
  const [landed, setLanded] = useState(played);
  const [edge, setEdge] = useState('');
  const edgeTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(edgeTimer.current), []);
  const flare = (cls: string, ms: number) => {
    window.clearTimeout(edgeTimer.current);
    setEdge(cls);
    edgeTimer.current = window.setTimeout(() => setEdge(''), ms);
  };
  useEffect(() => {
    const t = window.setTimeout(() => setRisen(true), RISE_AFTER_MS);
    return () => window.clearTimeout(t);
  }, []);
  const layerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (risen && layerRef.current) layerRef.current.scrollTop = 0;
  }, [risen]);
  const close = () => {
    tick();
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const cardRef = useFocusTrap<HTMLDivElement>(true, { focusContainer: true });
  const post = glowPost(glow);
  // The post carries the moment (answer forty-one): the island's GIF of this glow, asked as the card rises and handed to X
  // with the words, as the receipt's is. With no GIF to be had, the link's own default: X's composer with the words.
  const moment = useMomentShare(glowClip(glow));
  const hue = rgbOf(glow.line.tier);
  const since = glow.heldSinceUnix === null ? null : new Date(glow.heldSinceUnix * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const under = `You read ${glow.degrees.toFixed(1)}°${glow.days === null ? '' : ` · ${glow.days.toLocaleString('en-US')} ${glow.days === 1 ? 'day' : 'days'} held`}`;

  return createPortal(
    <div ref={layerRef} className="fixed inset-0 z-[85] flex items-start justify-center overflow-y-auto px-4" data-testid="glow-layer">
      <div aria-hidden="true" className="fixed inset-0" style={{ background: 'rgba(6,12,26,0.72)' }} onClick={close} />
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="glow-card"
        data-glow={lit ? 'lit' : 'playing'}
        className={`receipt-card relative w-full max-w-[358px] my-4 outline-none motion-safe:transition-[opacity,transform] motion-safe:duration-300${edge ? ` ${edge}` : ''}`}
        style={{
          // THE FIT (answer forty-one): the whole card and its Back inside a short screen, an iPhone 15 in Safari (659 px)
          // with the line under Share on X too. 8 px above it there; every gap below gives a little (short:, index.css).
          marginTop: 'clamp(8px, calc((100dvh - 700px) / 2), 172px)',
          background: 'var(--color-bg-surface)',
          borderRadius: 20,
          padding: '24px 20px 12px',
          opacity: risen ? 1 : 0,
          transform: risen ? 'none' : 'translateY(16px)',
          ['--glow-hue' as string]: hue,
        }}
      >
        {risen ? (
          <GlowHead
            state={headState}
            glow={glow}
            onLine={(_tier, top) => {
              if (!top) return;
              setLit(true);
              flare('receipt-flash', FLASH_EDGE_MS);
            }}
            onLanded={() => {
              markGlowSeen(glow.wallet, glow.line.deg);
              setLanded(true);
              onPlayed();
            }}
            onBeat={() => flare('receipt-beat', BEAT_MS)}
          />
        ) : (
          <div className="receipt-glow" aria-hidden="true" />
        )}
        <h2 id={titleId} className="mt-10 short:mt-9 text-center text-white text-[24px] leading-[30px]" style={{ fontFamily: 'var(--font-family-heading)', fontWeight: 800 }} data-testid="glow-title">
          {glow.line.deg}°.{' '}
          <span className="glow-tier-word" data-on={lit ? '1' : '0'}>
            {glow.line.tier}.
          </span>
        </h2>
        <p className="mt-1 text-center text-[14px]" style={{ color: 'var(--color-text-secondary)', fontVariantNumeric: 'tabular-nums' }} data-testid="glow-under">
          {under}
        </p>
        <div className="mt-1 min-h-[40px]">
          <p className="receipt-glow-line text-center text-[14px] leading-[20px]" data-on={landed ? '1' : '0'} style={{ color: 'var(--color-text-secondary)' }}>
            Every day you held is in <strong>this light.</strong> Nobody can buy one.
          </p>
        </div>
        <div className="mt-4 pt-2 pb-2 short:mt-3 short:pt-1 short:pb-1" style={{ borderTop: '1px solid rgba(139,92,246,0.25)', borderBottom: '1px solid rgba(139,92,246,0.25)' }} data-testid="glow-rows">
          {since && <Row label="Since">{since}</Row>}
          <Row label="Island coins counted">{String(glow.coins)}</Row>
          <Row label="Next line">{glow.next ? `${glow.next.tier} at ${glow.next.deg}°` : 'None. This is the last one.'}</Row>
        </div>
        <p
          data-testid="glow-harbor"
          className="mt-4 short:mt-3 flex items-center gap-3 min-h-[48px] px-4 py-2 short:py-1.5 rounded-xl text-[14px] font-semibold"
          style={{ background: 'rgba(76,175,80,0.12)', border: '1px solid rgba(76,175,80,0.25)', color: 'var(--color-text-primary)' }}
        >
          <span aria-hidden="true" className="shrink-0 rounded-full" style={{ width: 6, height: 6, background: 'var(--color-kyle)' }} />
          {glowHarborLine(glow.line.tier)}
        </p>
        <a
          href={post.intent}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            tick();
            moment.onClick(e);
          }}
          className="btn-primary mt-5 short:mt-3.5 w-full inline-flex items-center justify-center"
          style={{ height: 52, fontSize: 15, fontWeight: 700 }}
          data-testid="glow-share"
        >
          {RECEIPT_WORDS.shareX}
        </a>
        {moment.note && (
          <p aria-live="polite" className="mt-2 short:mt-1 text-center text-[13px]" style={{ color: 'var(--color-text-secondary)' }} data-testid="glow-moment-note">
            {moment.note}
          </p>
        )}
        <button type="button" onClick={close} className="mt-1 w-full min-h-[44px] text-[13px] font-semibold" style={{ color: '#c4b5fd' }} data-testid="glow-back">
          {RECEIPT_WORDS.back}
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** The glow's head: the sand, the ring on its bottom edge, and the screen-wide canvas portaled above the layer (as FloorHead.tsx). */
function GlowHead({ state, glow, onLine, onLanded, onBeat }: { state: GlowState; glow: Glow } & Pick<GlowMomentOptions, 'onLine' | 'onLanded' | 'onBeat'>) {
  const head = useRef<HTMLCanvasElement>(null);
  const fx = useRef<HTMLCanvasElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const latest = useRef({ onLine, onLanded, onBeat });
  useEffect(() => {
    latest.current = { onLine, onLanded, onBeat };
  });
  // The engine takes its lines from the degrees; the card from the tier word. Held to the card's line (review of #1395).
  const warmth = glowWarmth(glow);
  useEffect(() => {
    if (!head.current || !fx.current || !ring.current) return;
    const m = startGlowMoment({
      head: head.current,
      fx: fx.current,
      ring: ring.current,
      state,
      wallet: glow.wallet,
      degrees: warmth,
      days: glow.days,
      reduced: reducedMotion(),
      onTick: () => tick(),
      onLine: (tier, top) => latest.current.onLine?.(tier, top),
      onLanded: () => latest.current.onLanded?.(),
      onBeat: (n) => latest.current.onBeat?.(n),
    });
    return () => m.stop();
  }, [state, glow.wallet, warmth, glow.days]);
  return (
    <>
      <div className="receipt-glow" data-testid="glow-head">
        <canvas ref={head} aria-hidden="true" />
        <div ref={ring} aria-hidden="true" className="glow-ring" data-testid="glow-ring">
          <span className="glow-grain" />
          <span className="glow-orb" />
        </div>
      </div>
      {createPortal(<canvas ref={fx} aria-hidden="true" className="receipt-glow-fx" />, document.body)}
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-[28px] short:min-h-6 text-[13px]">
      <span style={{ color: 'var(--color-text-secondary)' }}>{label}</span>
      <span className="text-right" style={{ color: 'var(--color-text-primary)' }}>
        {children}
      </span>
    </div>
  );
}
