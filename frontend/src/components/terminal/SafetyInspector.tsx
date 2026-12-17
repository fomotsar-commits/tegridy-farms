import { useId } from 'react';
import type { GeckoNetwork } from '../../lib/geckoTerminal/pools';
import { DEPLOYER_NOT_ON_THIS_CHAIN } from '../../hooks/useTerminalSafety';
import { safetyBadge, type RowSafety } from '../../lib/terminal/rowSafety';
import { SafetyBadge } from './SafetyBadge';
import { FinePrint } from '../ui/FinePrint';
import { printedTier } from '../../lib/heat/heatOracle';

// The selected row's safety, component by component.
//
// Each of the three reads is shown with its own state, because "this row is not
// scored" is not actionable and "the deployer address was never resolved on this
// build, paste it to score the row" is. The inspector is where an unread state
// stops being a shrug and becomes a next step.
//
// THE DEPLOYER FIELD IS LABELLED FOR WHAT IT ACTUALLY IS. Nothing in this build
// verifies that a pasted address deployed this token — there is no
// contract-creator lookup — so the field takes a CLAIM. Labelling it "Deployer
// address" alone would let a scored row look like it had been checked against
// the chain, when what was checked is whatever the visitor typed. Off Ethereum
// the field is disabled outright rather than left to look usable, because the
// reputation core reads Ethereum mainnet and would answer about the wrong chain.

export interface SafetyInspectorProps {
  token: string;
  safety: RowSafety;
  loading: boolean;
  deployer: string;
  onDeployerChange: (value: string) => void;
  /** Chain of the selected row. Decides whether a deployer can be read at all. */
  network?: GeckoNetwork;
}

export function SafetyInspector({
  token,
  safety,
  loading,
  deployer,
  onDeployerChange,
  network,
}: SafetyInspectorProps) {
  const helpId = useId();
  const offEthereum = network !== undefined && network !== 'eth';
  // FX (styles/fx-terminal-copy.css): while the row is read a scanline runs down this card; when
  // the read lands, one last pass in the verdict's colour (the badge's own tone, from the same
  // safetyBadge, so the light can never say more than the mark does).
  const fxRead = loading ? 'loading' : token ? 'ready' : 'idle';
  const fxTone = token ? safetyBadge(safety).tone : 'unknown';

  return (
    <section
      className="rounded-xl border border-white/15 bg-white/[0.03] p-4 relative isolate"
      aria-label="Safety read"
      data-fx-terminal-copy-read={fxRead}
      data-fx-terminal-copy-tone={fxTone}
    >
      {/* The scanline's layer: under every word and the field (z -10 in this isolated card),
          keyed so each new read or verdict scans afresh. */}
      <span
        key={`${fxRead}:${fxTone}`}
        aria-hidden="true"
        className="fx-terminal-copy-inspect pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">Safety read</h2>
        {loading ? <span className="text-[11px] text-white/60">reading…</span> : null}
      </div>

      {!token ? (
        <p className="mt-2 text-xs text-white/70">Select a row to read it.</p>
      ) : (
        <>
          <div className="mt-2">
            <SafetyBadge safety={safety} withDetail />
          </div>

          {safety.kind === 'scored' && safety.flags.length > 0 ? (
            <ul className="mt-3 space-y-1 text-[11px] leading-snug text-white/80">
              {safety.flags.map((flag) => (
                <li key={flag.id}>· {flag.note}</li>
              ))}
            </ul>
          ) : null}

          {safety.kind === 'scored' && safety.gaps.length > 0 ? (
            <ul className="mt-3 space-y-1 text-[11px] leading-snug text-white/70">
              {safety.gaps.map((gap) => (
                <li key={gap}>· {gap}</li>
              ))}
            </ul>
          ) : null}

          {safety.kind === 'unscored' ? (
            <ul className="mt-3 space-y-1 text-[11px] leading-snug text-white/70">
              {safety.reasons.map((reason) => (
                <li key={reason}>· {reason}</li>
              ))}
            </ul>
          ) : null}

          <div className="mt-3 border-t border-white/10 pt-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-white/60">
              Heat standing
            </h3>
            {safety.heat.state === 'read' ? (
              <p className="mt-1 text-xs text-white/80">
                {printedTier(safety.heat.value.tier) ? `${printedTier(safety.heat.value.tier)} · ` : ''}
                {safety.heat.value.degrees} degrees
                {safety.heat.value.isCold ? ' · no island tokens held' : ''}
              </p>
            ) : (
              <p className="mt-1 text-xs text-white/70">{safety.heat.reason}</p>
            )}
            <FinePrint summary="What Heat is">
              <p>
                Heat measures how long a wallet has held island tokens. It is shown here and is
                deliberately excluded from the safety result: a new wallet is not a hazard and a
                tenured one is not a guarantee.
              </p>
            </FinePrint>
          </div>

          <label className="mt-3 block text-[11px] font-medium uppercase tracking-wide text-white/60">
            Deployer address (claimed — not verified against this token)
            <input
              type="text"
              value={offEthereum ? '' : deployer}
              onChange={(e) => onDeployerChange(e.target.value)}
              disabled={offEthereum}
              aria-describedby={helpId}
              spellCheck={false}
              className="mt-1 min-h-11 w-full rounded-md border border-white/20 bg-black/30 px-2 py-1.5 font-mono text-xs text-white disabled:opacity-40"
              placeholder={offEthereum ? 'not read on this chain' : '0x…'}
            />
          </label>
          <p id={helpId} className="mt-1 text-[10px] leading-snug text-white/55">
            {offEthereum
              ? DEPLOYER_NOT_ON_THIS_CHAIN[network as Exclude<GeckoNetwork, 'eth'>]
              : 'This build has no contract-creator lookup, so the deploying address is never resolved automatically.'}
          </p>
          {offEthereum ? null : (
            <FinePrint summary="Why">
              <p>
                No row on this feed is fully read for that reason: a row can reach a finding, but it can never reach a
                pass unless you paste a deployer — and what you paste is taken as a claim, not checked against this token.
              </p>
            </FinePrint>
          )}
        </>
      )}
    </section>
  );
}
