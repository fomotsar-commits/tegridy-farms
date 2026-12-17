import type { HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { collectTx, removeTx, type V3PositionView } from '../../lib/hyperevm/positions';
import type { SendStep } from './useHyperEvm';
import { deadlineIn } from './styles';

/** How far the price may move before an add or a take-out is refused. */
export const SLIPPAGE_BPS = 50;

export type PositionAction = { kind: 'collect' } | { kind: 'remove'; pct: number };

/** The one transaction that collects a position's fees, or takes part of it out with them. Built when its turn comes. */
export function positionStep({ venue, position, action, recipient, hype }: {
  venue: HyperEvmVenue; position: V3PositionView; action: PositionAction; recipient: `0x${string}`; hype: boolean;
}): SendStep {
  return {
    label: action.kind === 'collect' ? 'Collect fees' : `Take out ${action.pct}%`,
    tx: async () => (action.kind === 'collect'
      ? collectTx({ venue, position, recipient, hype })
      : removeTx({ venue, position, pct: action.pct, recipient, slippageBps: SLIPPAGE_BPS, deadline: deadlineIn(20), hype })),
  };
}
