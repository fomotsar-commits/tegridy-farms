import { amountsAtHeight, pourLevels, type PourSide, type PourState } from '../../lib/pour/pourMath';
import { PourTank, type PourGate } from './PourTank';

export interface PourFace {
  symbol: string;
  logo?: string | null;
  /** The amount in its box, as it reads. */
  amount: string;
}

/**
 * The tank over a form's two amount boxes, the same on every chain: the boxes' amounts are its water,
 * and a pour or a drag hands the boxes their new amounts (`onAmounts`). It holds no amount of its own.
 * `kept`: the levels to stand at while a review, the wallet or the network has the form (its boxes may
 * be emptied under it); left out, the boxes are live.
 */
export function Pour({
  state,
  a,
  b,
  gate = 'shut',
  kept = null,
  onAmounts,
  onBlocked,
  tall,
  testId,
}: {
  state: PourState;
  a: PourFace;
  b: PourFace;
  gate?: PourGate;
  kept?: { a: number; b: number } | null;
  /** The boxes after a pour: a side left out is not changed. */
  onAmounts: (side: PourSide, next: { a?: bigint; b?: bigint }) => void;
  onBlocked?: (side: PourSide) => void;
  /** Keeps its height when it is sealed, so nothing under it moves. */
  tall?: boolean;
  testId?: string;
}) {
  const level = kept ?? pourLevels(state);
  const side = (s: PourSide, face: PourFace) => {
    const available = s === 'a' ? state.availableA : state.availableB;
    const some = available !== null && available > 0n;
    const most = !some ? 1 : state.linked ? 1 : pourLevels({ ...state, [s]: available })[s];
    return { ...face, level: level[s], max: most > 0 ? most : 1, canPour: some };
  };
  return (
    <PourTank
      a={side('a', a)}
      b={side('b', b)}
      gate={gate}
      linked={state.linked}
      sealed={kept !== null}
      tall={tall}
      testId={testId}
      onBlocked={onBlocked}
      onLevel={(s, height) => {
        const next = amountsAtHeight(state, s, height);
        if (next) onAmounts(s, next);
      }}
    />
  );
}
