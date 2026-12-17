import type { Read } from '../../lib/cardano/chain';
import { formatAda, formatAmount } from '../../lib/cardano/format';
import type { CardanoAsset } from '../../lib/cardano/minswapV2';
import type { PositionView } from '../../lib/cardano/ownPools/positions';
import { isAdaPool } from '../../lib/cardano/ownPools/pour';
import { CardArt } from '../ui/CardArt';
import { SheetCard } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';
import { CoinId, LpId, PoolRates } from './parts';
import { lpText, pct } from './lpText';
import { useCoin } from './useCoin';

const PRESS = 'min-h-[44px] px-4 text-[13px]';

/** The venue-pool LP tokens the wallet holds: what each would take out now, what it has earned, Add more and Take out. */
export function Positions({ open, connected, read, onConnect, onReadAgain, onAdd, onOut }: {
  /** The pools are on chain. */
  open: boolean;
  connected: boolean;
  read: Read<PositionView[]> | 'loading' | null;
  onConnect: () => void;
  onReadAgain: () => void;
  onAdd: (coin: CardanoAsset) => void;
  onOut: (coin: CardanoAsset) => void;
}) {
  const done = read === null || read === 'loading' ? null : read;
  const all = done?.status === 'ok' ? done.data : [];
  const shown = all.filter((p) => isAdaPool(p.pool));
  return (
    <SheetCard title="Your positions" testId="lp-positions" art={<CardArt pageId="cardano-pools" idx={3} />}>
      {!open && (
        <div data-testid="lp-positions-none">
          <Tell short="None yet: the pools are not open"><p>No one can hold a venue Cardano pool token until they are.</p></Tell>
        </div>
      )}
      {open && !connected && <button type="button" className={`btn-secondary ${PRESS}`} onClick={onConnect}>Connect a Cardano wallet</button>}
      {read === 'loading' && <p role="status">Reading your positions…</p>}
      {done?.status === 'unread' && (
        <div role="status">
          <Tell tone="warn" short="Your positions were not read"><p>They could not be read just now ({done.reason}). That does not mean you have none.</p></Tell>
        </div>
      )}
      {done?.status === 'ok' && all.length === 0 && <p role="status" data-testid="lp-positions-none">No venue pool tokens in this wallet.</p>}
      {shown.length > 0 && (
        <ul className="space-y-4">
          {shown.map((p) => <PositionRow key={p.holding.lp.assetName} p={p} onAdd={() => onAdd(p.pool.assetB)} onOut={() => onOut(p.pool.assetB)} />)}
        </ul>
      )}
      {all.length > shown.length && <Tell tone="warn" short={`${all.length - shown.length} more in pools without ADA, not shown`}><p>They are still yours, in your wallet. This page only handles pools with ADA on one side.</p></Tell>}
      {done && <button type="button" className="min-h-[44px] px-2 text-[12px] underline text-white/80" onClick={onReadAgain}>Read again</button>}
    </SheetCard>
  );
}

function PositionRow({ p, onAdd, onOut }: { p: PositionView; onAdd: () => void; onOut: () => void }) {
  const coin = p.pool.assetB;
  const { known, info, label } = useCoin(coin.policyId + coin.assetName);
  const name = label.ticker ?? 'Coin';
  // A coin amount is shown only in its own decimals: until they are read, it is not shown at all.
  const amount = (n: bigint) => (known ? formatAmount(n, label.decimals) : info === 'loading' ? '…' : 'not read');
  const why = known || info === null || info === 'loading' ? null : info.status === 'unread' ? `The coin could not be read just now: ${info.reason}. Its amount is not shown in the wrong units.` : 'The chain has no record of this coin, so its amount is not shown.';
  const fees = p.fees;
  const on = fees && fees.coveredLp < p.holding.quantity ? `On the ${lpText(fees.coveredLp)} added from this browser.` : 'Since you added, from this browser.';
  const feeWords = fees ? <p>About this much. {on} Price moves are not counted here.</p> : <p>This browser saw no deposit of yours into this pool, so it cannot tell.</p>;
  return (
    <li data-testid="lp-position" className="space-y-2">
      <p className="text-white font-semibold text-[15px]">ADA/{name}</p>
      <CoinId coin={coin} ticker={label.ticker} />
      <StatGrid>
        <Stat label="ADA now" value={formatAmount(p.a, 6)}><p>What taking it all out would pay, at the pool’s price now.</p></Stat>
        <Stat label={`${name} now`} value={amount(p.b)} tone={why ? 'warn' : undefined}><p>{why ?? 'What taking it all out would pay, at the pool’s price now.'}</p></Stat>
        <Stat label="Fees earned" value={fees ? formatAda(fees.a) : 'not known'} unit={fees ? `and ${amount(fees.b)} ${name}` : 'on this browser'} tone={fees ? 'good' : undefined}>{feeWords}</Stat>
        <Stat label="Share of pool" value={pct(p.sharePpm)} />
      </StatGrid>
      <PoolRates pool={p.pool} />
      <LpId lp={p.holding.lp} short={lpText(p.holding.quantity)} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`btn-primary ${PRESS}`} aria-label={`Add more to ADA/${name}`} onClick={onAdd}>Add more</button>
        <button type="button" className={`btn-secondary ${PRESS}`} aria-label={`Take out of ADA/${name}`} onClick={onOut}>Take out</button>
      </div>
    </li>
  );
}
