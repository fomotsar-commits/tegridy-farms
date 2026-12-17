import { useShieldPositions } from '../../hooks/useShieldPositions';
import { useStepSenders } from '../../hooks/useReceiptOutcome';
import { useClosedLoans } from '../../lib/gondi/leftLoans';
import { useCarriedRows } from '../../hooks/useCarriedRows';
import type { ShieldPosition } from '../../lib/shield/positions';
import { useShieldAlerts } from '../../hooks/useShieldAlerts';
import { SHIELD_COPY } from '../../lib/shield/automation';
import { ShieldAutomationNotice } from './ShieldAutomationNotice';
import { ShieldCoverageNotice } from './ShieldCoverageNotice';
import { ShieldPositionCard } from './ShieldPositionCard';
import { CardArt } from '../ui/CardArt';

// The shield surface.
//
// Order is load-bearing: the "not automated" notice renders before any position,
// so the claim about who executes is read before the row that makes a user want
// to believe otherwise.
//
// The four snapshot states are four different screens, and `unreadable` is not
// allowed to look like `ready` with nothing in it. That collapse — an outage
// rendering as "no positions at risk" — is the bug this whole slice is arranged
// around.

const positionKey = (p: ShieldPosition) => `${p.lendingContract}-${p.loanId}`;

export function ShieldPanel() {
  const snapshot = useShieldPositions();
  const alerts = useShieldAlerts(snapshot);
  // The borrower's loans only: a card whose step is out stays through a switch to another wallet,
  // and who sent a step from which card outlives the cards.
  const { shown, carry } = useCarriedRows(snapshot.status === 'ready' ? snapshot.positions : [], positionKey);
  const senders = useStepSenders();
  // A repayment that confirmed is kept for the page load, for the card that comes back, until a
  // read that came back a minute after it still lists the loan (lib/gondi/leftLoans).
  const closed = useClosedLoans();
  const listed = new Set(snapshot.positions.map(positionKey));

  const gaps = alerts.evaluations.filter((e) => e.verdict === 'cannot-evaluate');
  const fired = alerts.evaluations.filter((e) => e.verdict === 'fired');

  return (
    <section className="space-y-3" data-dwg="shield" aria-label={SHIELD_COPY.title}>
      {/* The subtitle moved into the notice's "How it works" (owner 2026-10-14: fewer words). */}
      <h3 className="dwg-h2">{SHIELD_COPY.title}</h3>

      <ShieldAutomationNotice />

      {snapshot.status !== 'ready' && (
        <p
          data-dwg="line"
          className="text-[12px] leading-snug rounded-xl p-3"
          style={{
            color: snapshot.status === 'unreadable' ? '#FFD37C' : 'rgba(255,255,255,0.7)',
            background: '#000',
            border: '1px solid var(--color-purple-75)',
          }}
          role="status"
        >
          {snapshot.detail}
        </p>
      )}

      {/* Not over a card kept for another wallet's step: that one is being watched. */}
      {snapshot.status === 'ready' && shown.length === 0 && (
        <p
          data-dwg="line"
          className="text-white/70 text-[12px] leading-snug rounded-xl p-3"
          style={{ background: '#000', border: '1px solid var(--color-purple-75)' }}
        >
          {SHIELD_COPY.noPositions}
        </p>
      )}

      {shown.length > 0 && (
        <ul className="space-y-3 m-0 p-0">
          {shown.map((p) => (
            <ShieldPositionCard
              key={positionKey(p)}
              position={p}
              senders={senders}
              carry={carry}
              kept={closed.how(p.lendingContract, String(p.loanId), listed.has(positionKey(p)) ? snapshot.readAt : undefined) === 'repaid'}
              onRepaid={() => closed.note(p.lendingContract, String(p.loanId), 'repaid')}
            />
          ))}
        </ul>
      )}

      {/* Rendered whenever there is a position to alert about. Hiding this block
          when no rule exists would let the absence of an alerts section read as
          alerts being taken care of. */}
      {snapshot.status === 'ready' && snapshot.positions.length > 0 && alerts.rules.length === 0 && (
        <p
          data-dwg="line"
          className="text-[12px] leading-snug rounded-xl p-3"
          style={{ color: '#FFD37C', background: '#000', border: '1px solid var(--color-purple-75)' }}
          role="status"
        >
          {SHIELD_COPY.noRules}
        </p>
      )}

      {alerts.rules.length > 0 && (
        // fx-rise: the plate rises into place as it scrolls in (styles/fx.css); it holds no control.
        <section
          data-dwg="plate"
          className="relative isolate rounded-xl p-4 fx-rise"
          style={{ background: '#000', border: '1px solid var(--color-purple-75)' }}
          aria-label="Deadline alerts"
        >
          <CardArt pageId="shield" idx={3} />
          <p className="text-white text-[12px] font-semibold">
            Deadline alerts — {alerts.rules.length} rule{alerts.rules.length === 1 ? '' : 's'}
          </p>
          <p className="mt-1 text-white/55 text-[11px] leading-snug">{alerts.coverage}</p>
          {/* A rule that could not be evaluated is shown as itself. Folding it into
              the quiet majority is how an outage becomes a reassurance. */}
          {gaps.length > 0 && (
            <ul className="mt-2 space-y-1">
              {gaps.map((g) => (
                <li key={g.ruleId} className="text-[11px] leading-snug list-none" style={{ color: '#FFD37C' }}>
                  {g.detail}
                </li>
              ))}
            </ul>
          )}
          {fired.length > 0 && (
            <ul className="mt-2 space-y-1">
              {fired.map((f) => (
                <li key={f.ruleId} className="text-[11px] leading-snug list-none" style={{ color: 'var(--color-kenny)' }}>
                  {f.detail} {SHIELD_COPY.alertIsNotAnAction}
                </li>
              ))}
            </ul>
          )}
          {gaps.length === 0 && fired.length === 0 && alerts.lastRunAt !== null && (
            <p className="mt-2 text-white/55 text-[11px] leading-snug">
              Every rule was evaluated in the last pass and none matched.
            </p>
          )}
        </section>
      )}

      {alerts.storeProblem && (
        <p className="text-[11px] leading-snug" style={{ color: '#FFD37C' }} role="status">
          {SHIELD_COPY.ruleStoreProblem} {alerts.storeProblem}
        </p>
      )}

      <ShieldCoverageNotice />
    </section>
  );
}

export default ShieldPanel;
