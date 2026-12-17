// The door's receipt: the audit ring read back, local to this device and sent nowhere
// (gateAudit.ts keeps it outside analytics). Every row renders the floor it was taken
// against, never today's; `as_of` (the island reckoned) and `decided_at` (the door
// decided) stay separate; unavailable storage is not an empty list; and a decision with
// no reading prints "not read", never 0°.

import { useId, useMemo, useState } from 'react';
import {
  readGateAuditState,
  isSameAuditAddress,
  type GateAuditRead,
  type GateAuditRow,
} from '../../lib/heat/gateAudit';
import { heatLaunchFloor } from '../../lib/heat/heatGateConfig';
import { shortenAddress, formatTimeAgo } from '../../lib/formatting';
import { CardArt } from '../ui/CardArt';
import { Tell } from '../ui/Tell';

/** Enough to cover a session's worth of doors without turning the panel into a log file. */
const DEFAULT_LIMIT = 12;

const VERDICT_COLOR: Record<GateAuditRow['verdict'], string> = {
  WARM: 'var(--color-kyle)',
  COLD: 'rgba(255,255,255,0.55)',
  STALE: '#fbbf24',
};

/** One level finer than the verdict, in the door's own terms. Audit-only vocabulary. */
const REASON_WORDS: Record<GateAuditRow['reason'], string> = {
  qualified: 'at or above the floor',
  'below-floor': 'below the floor',
  'stale-reading': 'the reading was too old to decide on',
  unreadable: 'the island could not be read at all',
};

/** An absolute instant in UTC, to the minute: support threads quote it beside a
 *  gate_decision_id, and a local stamp would show two people two numbers. */
function stamp(unix: number): string {
  return `${new Date(unix * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

/** The decision re-derived from the row's own stored degrees and floor, so the arithmetic
 *  on screen is the arithmetic the door did, not what today's dials would do. */
export function replayLine(row: GateAuditRow): string {
  if (row.degrees === null) {
    return `No degrees were read, so nothing was measured against the ${row.floor}° floor. That is an unread instrument, not a zero.`;
  }
  const d = row.degrees.toFixed(2);
  if (row.verdict === 'WARM') {
    return `${d}° measured against the ${row.floor}° floor, clear by ${(row.degrees - row.floor).toFixed(2)}°.`;
  }
  if (row.verdict === 'COLD') {
    return `${d}° measured against the ${row.floor}° floor, short by ${(row.floor - row.degrees).toFixed(2)}°.`;
  }
  return `${d}° was read, but the ${row.floor}° floor was never applied: a reading that old may not pass or fail anyone.`;
}

export interface GateAuditPanelProps {
  /**
   * The wallet whose decisions are shown. PINNED, never a lookup field — the door
   * answers the wallet standing in front of it and is not an instrument for reading
   * other people's history.
   */
  address: string;
  /**
   * Read the island again. Wired to the door's own read, so a wallet that was turned
   * away can replay the question rather than reload the page.
   */
  onReRead?: () => void;
  limit?: number;
}

/** What the panel renders once the ring is read and narrowed to one wallet. `total` stays
 *  beside `mine`: "nothing is recorded" and "none of it is about you" are different answers. */
type View =
  | { kind: 'unavailable' }
  | { kind: 'unreadable' }
  | { kind: 'ok'; mine: GateAuditRow[]; total: number; dropped: number };

export function GateAuditPanel({ address, onReRead, limit = DEFAULT_LIMIT }: GateAuditPanelProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  // Read on EXPAND rather than on mount, and read DURING render rather than through an
  // effect. The panel sits under a door that writes a row on every read, so deferring
  // means the list is taken after the current decision has landed; a collapsed panel
  // touches storage not at all; and re-reading is a pure `getItem`, so there is no
  // second state to fall out of step with the wallet on screen.
  const view = useMemo<View | null>(() => {
    if (!open) return null;
    const read: GateAuditRead = readGateAuditState();
    if (read.kind !== 'ok') return read;
    return {
      kind: 'ok',
      mine: read.rows.filter((r) => isSameAuditAddress(r.address, address)),
      total: read.rows.length,
      dropped: read.dropped,
    };
  }, [open, address]);

  const shown = view?.kind === 'ok' ? view.mine.slice(0, limit) : [];
  const floorNow = heatLaunchFloor();

  return (
    <div className="mt-3">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className="text-[12px] underline underline-offset-2 transition-colors"
        style={{ color: 'var(--color-kyle)' }}
      >
        {open ? 'Hide what the door has read' : 'Why did the door answer this way?'}
      </button>

      {open && (
        <div
          id={panelId}
          className="relative isolate mt-2 rounded-xl p-4"
          style={{ background: 'rgba(0,0,0,0.45)', border: '1px solid var(--color-purple-25)' }}
        >
          <CardArt pageId="gate-audit-panel" idx={0} />
          <Tell className="mb-3" short="Kept on this device only. Never sent.">
            Every decision this door takes is written down on this device, with the reading it used.
            It is kept here and nowhere else: it is never sent anywhere, and it is not analytics.
            Each row shows the floor <strong className="text-white/80">that decision</strong> was taken
            against, so a floor that moves later never rewrites what you were measured against.
          </Tell>

          {view?.kind === 'unavailable' && (
            <Notice tone="warn" short="Storage blocked: no local record. The door still decided.">
              This browser is not letting the page keep a record: private mode, or site storage
              blocked. So there is nothing here to show. That is <strong>not</strong> the same as
              &ldquo;no decision was taken&rdquo;: the door still read you and still decided, the
              local copy simply has nowhere to live.
            </Notice>
          )}

          {view?.kind === 'unreadable' && (
            <Notice tone="warn" short="Stored record unreadable: ignored">
              The stored record is not in the shape this page writes, so this page does not read it
              back. Nothing is being guessed from it, and it is being ignored.
            </Notice>
          )}

          {/* `dropped` qualifies this one: if every stored row failed the shape check the
              record is damaged, not empty, and the notice below would be a false negative. */}
          {view?.kind === 'ok' && view.total === 0 && view.dropped === 0 && (
            <Notice short="Nothing recorded in this browser yet">
              No gate decision has been recorded in this browser yet. An empty record is not a clean
              record: a decision taken on another device, or before this browser&apos;s storage was
              cleared, would not appear here.
            </Notice>
          )}

          {view?.kind === 'ok' && view.total > 0 && view.mine.length === 0 && (
            <Notice>
              {view.total} decision{view.total === 1 ? ' is' : 's are'} stored in this browser, but
              none of them were taken against {shortenAddress(address, 6)}.
            </Notice>
          )}

          {view?.kind === 'ok' && view.dropped > 0 && (
            <Notice tone="warn">
              {view.dropped} stored row{view.dropped === 1 ? ' was' : 's were'} unreadable and
              skipped, so this list is incomplete.
            </Notice>
          )}

          {shown.length > 0 && (
            <>
              <ul className="space-y-2">
                {shown.map((row) => (
                  <DecisionRow key={row.id} row={row} floorNow={floorNow} />
                ))}
              </ul>
              {view?.kind === 'ok' && view.mine.length > shown.length && (
                <p className="text-[11px] text-white/40 mt-2">
                  Showing the {shown.length} most recent of {view.mine.length} decisions for this wallet.
                </p>
              )}
            </>
          )}

          {onReRead && (
            <div className="mt-3">
              <button onClick={onReRead} data-fx-sheen="" className="btn-secondary px-4 py-1.5 text-[12.5px]">
                Read the island again
              </button>
              <p className="text-[11px] text-white/40 mt-1.5 leading-relaxed">
                Reads live, decides fresh. It moves no funds and costs no gas.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DecisionRow({ row, floorNow }: { row: GateAuditRow; floorNow: number }) {
  const color = VERDICT_COLOR[row.verdict];
  return (
    <li className="rounded-lg px-3 py-2.5" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-purple-25)' }}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-1.5">
        <span className="text-[10px] uppercase tracking-[0.16em]" style={{ color }}>
          {row.verdict} · {REASON_WORDS[row.reason]}
        </span>
        <span className="text-[10.5px] text-white/35 font-mono" title={row.id}>
          {row.id.slice(0, 8)}
        </span>
      </div>

      {row.degrees === null ? (
        <Tell tone="warn" className="mb-2" short="Not read: nothing measured, not a zero">{replayLine(row)}</Tell>
      ) : row.verdict === 'STALE' ? (
        <Tell tone="warn" className="mb-2" short={`${row.degrees.toFixed(2)}° read, too old: floor not applied`}>{replayLine(row)}</Tell>
      ) : (
        <p className="text-[12px] text-white/75 leading-relaxed mb-2">{replayLine(row)}</p>
      )}

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <Field label="Degrees">
          {/* null is an unread instrument. Printing 0 here would be the exact
              outage-as-a-score inversion the heat surface exists to prevent. */}
          {row.degrees === null ? <span className="text-white/45">not read</span> : `${row.degrees.toFixed(2)}°`}
        </Field>
        <Field label="Tier">
          {row.tier ?? <span className="text-white/45">not read</span>}
        </Field>
        <Field label="Floor at the time">{row.floor}°</Field>
        <Field label="Island reckoned">
          {row.as_of === null ? (
            <span className="text-white/45">never: nothing measured</span>
          ) : (
            <span title={stamp(row.as_of)}>{stamp(row.as_of)}</span>
          )}
        </Field>
        <Field label="Door decided">
          <span title={stamp(row.decided_at)}>
            {stamp(row.decided_at)} · {formatTimeAgo(row.decided_at)}
          </span>
        </Field>
        <Field label="Wallet">
          <span className="font-mono" title={row.address}>{shortenAddress(row.address, 6)}</span>
        </Field>
      </dl>

      {row.floor !== floorNow && (
        <Tell tone="warn" className="mt-1.5" short={`Floor today ${floorNow}°, taken against ${row.floor}°`}>
          The floor is {floorNow}° today. This decision was taken against {row.floor}° and is shown as
          it was taken.
        </Tell>
      )}
    </li>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-white/40">{label}</dt>
      <dd className="text-white/80">{children}</dd>
    </div>
  );
}

function Notice({ children, tone = 'plain', short }: { children: React.ReactNode; tone?: 'plain' | 'warn'; short?: string }) {
  const warn = tone === 'warn';
  if (short) return <Tell tone={warn ? 'warn' : 'info'} short={short}>{children}</Tell>;
  return (
    <p
      className="rounded-lg px-3 py-2 text-[12px] leading-relaxed"
      style={{
        background: warn ? 'rgba(234,179,8,0.10)' : 'rgba(255,255,255,0.04)',
        border: `1px solid ${warn ? 'rgba(234,179,8,0.35)' : 'var(--color-purple-25)'}`,
        color: warn ? '#fbbf24' : 'rgba(255,255,255,0.65)',
      }}
    >
      {children}
    </p>
  );
}
