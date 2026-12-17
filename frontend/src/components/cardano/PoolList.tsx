import { useEffect } from 'react';
import type { Read } from '../../lib/cardano/chain';
import { cardanoscanToken, formatAda, formatAmount } from '../../lib/cardano/format';
import type { CardanoAsset } from '../../lib/cardano/minswapV2';
import type { ListedPool, PoolListRead } from '../../lib/cardano/ownPools/poolList';
import { publishFieldPools, setFieldHot, setFieldView, useFieldHot } from '../../lib/solana/lp/fieldStore';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { SheetCard } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { CoinId, PoolRates } from './parts';
import { adaPrice } from './lpText';

const ROW = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg px-3 py-2.5';
const ROW_STYLE = { background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.12)' } as const;

const infoOf = (p: ListedPool) => (p.info?.status === 'ok' ? p.info.data : null);
const nameOf = (p: ListedPool) => infoOf(p)?.ticker ?? infoOf(p)?.name ?? null;

/**
 * Every pool in the venue's own factory on Cardano, in the rows every network's list has (components/pools/EvmPools.tsx),
 * and the same list for the page's tank farm. No dollars: nothing here reads a price for these coins.
 */
export function PoolList({ open, read, onReadAgain, onAdd }: { open: boolean; read: Read<PoolListRead> | null; onReadAgain: () => void; onAdd: (coin: CardanoAsset) => void }) {
  const pools = read?.status === 'ok' ? read.data.pools : null;
  useEffect(() => {
    if (!pools) return;
    publishFieldPools(
      pools.flatMap((p) => (p.pool ? [{ address: p.lpName, tokenMint: p.lpName, name: `ADA/${nameOf(p) ?? 'Coin'}`, usd: null, stocked: p.pool.reserveA > 0n && p.pool.reserveB > 0n }] : [])),
    );
  }, [pools]);
  useEffect(() => () => publishFieldPools(null), []);
  // A press on a tank opens the form on its pool, as its row's Add does.
  useEffect(
    () =>
      setFieldView((lpName) => {
        const p = pools?.find((x) => x.lpName === lpName)?.pool;
        if (p) onAdd(p.assetB);
      }),
    [pools, onAdd],
  );
  return (
    <SheetCard title="All pools" testId="lp-all-pools" art={<CardArt pageId="cardano-pools" idx={4} />}>
      {!open && <p role="status" data-testid="lp-all-pools-none">None yet: the pools are not open.</p>}
      {open && read === null && <p role="status" className="text-white/70 text-[13px]">Reading Cardano pools…</p>}
      {read?.status === 'unread' && (
        <div role="alert">
          <Tell tone="warn" short="Cardano pools not read">
            <p>The list could not be read just now ({read.reason}). That does not mean there are none: paste a coin’s id above to find its pool.</p>
          </Tell>
        </div>
      )}
      {pools?.length === 0 && read?.status === 'ok' && read.data.withoutAda === 0 && <p role="status" data-testid="lp-all-pools-none">No pools yet. Open the first one.</p>}
      {pools && pools.length > 0 && (
        <ul className="space-y-2" aria-label="All pools">
          {pools.map((p) => <PoolRow key={p.lpName} listed={p} onAdd={onAdd} />)}
        </ul>
      )}
      {read?.status === 'ok' && read.data.more > 0 && <Tell tone="warn" short={`${read.data.more} more than this list holds`}><p>Paste a coin’s id above to find its pool.</p></Tell>}
      {read?.status === 'ok' && read.data.withoutAda > 0 && <Tell short={`${read.data.withoutAda} without ADA, not shown`}><p>This page only adds to pools with ADA on one side.</p></Tell>}
      {read && <button type="button" className="min-h-[44px] px-2 text-[12px] underline text-white/80" onClick={onReadAgain}>Read again</button>}
      <FinePrint summary="How this list works">
        <p>Read live from the venue’s own pool factory on Cardano. It keeps one pool per pair.</p>
        <p>Anyone can open a pool, at any price, and give a coin any name. The whole id beside it is what says which coin it is.</p>
      </FinePrint>
    </SheetCard>
  );
}

function PoolRow({ listed, onAdd }: { listed: ListedPool; onAdd: (coin: CardanoAsset) => void }) {
  const { lpName, pool } = listed;
  const hot = useFieldHot() === lpName;
  if (!pool) {
    return (
      <li data-testid="lp-all-pools-row" className={ROW} style={ROW_STYLE}>
        <div className="min-w-0 grow basis-[280px] space-y-0.5">
          <div>
            <p className="text-white font-semibold text-[14px]">ADA pool</p>
          </div>
          <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">Could not be read just now. LP name {lpName}</p>
        </div>
      </li>
    );
  }
  const info = infoOf(listed);
  const name = nameOf(listed) ?? 'Coin';
  const label = `ADA/${name}`;
  const decimals = info?.decimals ?? 0;
  return (
    <li data-testid="lp-all-pools-row" data-pool={lpName} data-hot={hot ? '' : undefined} onPointerEnter={() => setFieldHot(lpName)} onPointerLeave={() => setFieldHot(null)} className={ROW} style={ROW_STYLE}>
      <div className="min-w-0 grow basis-[280px] space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-white font-semibold text-[14px]">{label}</p>
        </div>
        <CoinId coin={pool.assetB} ticker={nameOf(listed)} />
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">
          Holds {formatAda(pool.reserveA)} and {info ? `${formatAmount(pool.reserveB, decimals)} ${name}` : 'an amount of its coin that was not read'}
        </p>
        {info && <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">1 {name} = {adaPrice(pool.reserveA, pool.reserveB, decimals)} ADA</p>}
        <PoolRates pool={pool} />
      </div>
      <div className="relative flex gap-2">
        <button type="button" className="btn-primary min-h-[44px] px-4 text-[13px]" aria-label={`Add to ${label}`} onClick={() => onAdd(pool.assetB)}>Add</button>
        <a href={cardanoscanToken(pool.assetB.policyId, pool.assetB.assetName)} target="_blank" rel="noopener noreferrer nofollow" className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" aria-label={`View ${name} on Cardanoscan`}>View</a>
      </div>
    </li>
  );
}
