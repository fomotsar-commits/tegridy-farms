import { Card, Notice } from '../curve/ui';
import { CardArt } from '../../ui/CardArt';
import type { LpWrites } from './useLpWrites';

/**
 * Says, at the top of the LP section, why adding and removing are not offered, when
 * they are not. Nothing while the write code loads (the section still reads), and
 * nothing once the gate is open. Every "no" names what was read; a failed read says the
 * read failed, never that the program is missing.
 */
export function LpGateBanner({ writes }: { writes: LpWrites }) {
  const said = bannerText(writes);
  if (!said) return null;
  const [short, text] = said;
  const unreadable = writes.gate?.kind === 'blocked' && writes.gate.reason === 'unreadable';
  return (
    // fx-rise: it rises into place on scroll; fx-solana-lp-a-band: the pointer's light and the plotter's
    // pass on the sheet (styles/fx-solana-lp-a.css). Read again is no money action: a blade of light on hover.
    <Card title="Adding and removing liquidity" testId="lp-gate-banner" art={<CardArt pageId="solana-lp" idx={4} />} className="fx-rise fx-solana-lp-a-band">
      <Notice tone="warn" short={short}>
        {text}
      </Notice>
      {writes.gate?.kind === 'blocked' && writes.gate.detail && <p className="text-white/40 text-[10px] break-all">{writes.gate.detail}</p>}
      {unreadable && (
        <button type="button" data-fx-sheen="" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={writes.refreshGate}>
          Read again
        </button>
      )}
    </Card>
  );
}

/** [the fact in a few words, the whole of it]. */
function bannerText(w: LpWrites): [string, string] | null {
  if (w.status === 'load-failed') {
    return ['Forms did not load: reload', `The add and remove forms did not load (${w.detail ?? 'no detail'}). This section still reads; reload the page to try again.`];
  }
  if (w.status !== 'ready' || !w.gate) return null;
  if (w.mismatch) {
    return ['Program mismatch: nothing can be sent', 'This page reads pools from a different program than the one it would send to, so nothing can be sent from here.'];
  }
  switch (w.gate.kind) {
    case 'open':
      return null;
    case 'off':
      return ['Read only: adding and removing not set up', 'Adding and removing liquidity are not set up on this site, so this section only reads.'];
    case 'blocked':
      switch (w.gate.reason) {
        case 'wrong-cluster':
          return ['Wrong Solana network: nothing can be sent', 'Your connection is on a different Solana network from this site, so nothing can be sent from here.'];
        case 'cpswap-program-missing':
          return ['Pool program not found: nothing can be sent', 'The pool program could not be found on the network, so nothing can be sent from here.'];
        case 'unreadable':
          return ['Network not checked: adding and removing off', 'We could not check the network just now, so adding and removing are off until we can. This does not change anything about your shares.'];
        default:
          return ['Adding and removing are off here', 'Adding and removing liquidity are off here right now, so nothing can be sent from this section.'];
      }
  }
}
