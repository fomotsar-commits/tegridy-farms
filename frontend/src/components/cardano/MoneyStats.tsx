import { formatAda } from '../../lib/cardano/format';
import type { OwnPools } from '../../lib/cardano/ownPools/deployment';
import { Stat, StatGrid } from '../ui/Tell';
import { PLANNED_OPENING_FEE } from './lpText';

/** How money moves here: always on screen, what each number rests on one press away. */
export function MoneyStats({ dep }: { dep: OwnPools | null }) {
  return (
    <StatGrid testId="cardano-pools-money">
      <Stat label="You earn" value="about 0.26%" unit="of each trade">
        <p>The 0.3% trade fee less the venue’s share, split by share of the pool. Until that share is switched on for a pool, its LPs keep all of the fee. It stays in the pool and comes out with your coins.</p>
      </Stat>
      <Stat label="Venue earns" value="about 0.04%" unit="of each trade">
        <p>1,333 of each 10,000 of the 0.3% fee, paid only to the venue’s treasury, once switched on for a pool.</p>
      </Stat>
      <Stat label="Opening a pool" value={formatAda(dep?.openingFee ?? PLANNED_OPENING_FEE)} unit="once, to the venue">
        <p>Paid to the venue’s treasury by whoever opens the pool.</p>
      </Stat>
      <Stat label="Each add or remove" value={dep ? `up to ${formatAda(dep.batcherFee)}` : 'a batcher fee'} unit="to the venue">
        <p>It goes to the venue’s own batcher, which fills the order. 2 ADA more is locked with it and comes back.</p>
      </Stat>
    </StatGrid>
  );
}
