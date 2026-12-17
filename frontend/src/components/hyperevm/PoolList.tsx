import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { hyperEvmAddressUrl, type HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { amountText } from '../../lib/hyperevm/format';
import { feeTierText, pairName, poolSplitText, type V3Pool } from '../../lib/hyperevm/pools';
import { poolPriceText } from '../../lib/hyperevm/positions';
import { publishFieldPools, setFieldHot, setFieldView, useFieldHot } from '../../lib/solana/lp/fieldStore';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { SheetCard } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { PoolCoin } from './parts';
import type { PoolsState } from './useHyperEvm';

const ROW = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg px-3 py-2.5';
const ROW_STYLE = { background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.12)' } as const;

/**
 * Every pool of ours on HyperEVM, in the rows every network's list has (components/pools/EvmPools.tsx). `onSheet`: the
 * page's tank farm draws the same list. No dollars: nothing here reads a price for these coins, and a pool of a new coin
 * could name its own.
 */
export function PoolList({ venue, state, onSheet, onAdd }: { venue: HyperEvmVenue; state: PoolsState; onSheet: boolean; onAdd: (pool: V3Pool) => void }) {
  const pools = state.status === 'ready' ? state.pools : null;
  useEffect(() => {
    if (!onSheet || !pools) return;
    publishFieldPools(
      pools.map((p) => ({ address: p.address, tokenMint: p.address, name: `${p.token0.symbol}/${p.token1.symbol}`, usd: null, stocked: p.reserve0 > 0n && p.reserve1 > 0n })),
    );
  }, [onSheet, pools]);
  useEffect(() => (onSheet ? () => publishFieldPools(null) : undefined), [onSheet]);
  // A press on a tank opens the form on its pool, as its row's Add does.
  useEffect(
    () =>
      onSheet
        ? setFieldView((address) => {
            const p = pools?.find((x) => x.address.toLowerCase() === address.toLowerCase());
            if (p) onAdd(p);
          })
        : undefined,
    [onSheet, pools, onAdd],
  );
  return (
    <SheetCard title="All pools" testId="lp-all-pools" art={<CardArt pageId="liquidity" idx={1} />}>
      {state.status === 'loading' && <p role="status" className="text-white/70 text-[13px]">Reading HyperEVM pools…</p>}
      {state.status === 'unread' && (
        <div role="alert">
          <Tell tone="warn" short="HyperEVM pools not read. Trying again">
            <p>Our pools could not be read just now. That does not mean there are none. This page asks again every 30 seconds.</p>
          </Tell>
        </div>
      )}
      {pools?.length === 0 && <p role="status" data-testid="lp-all-pools-none">No pools yet.</p>}
      {pools && pools.length > 0 && (
        <ul className="space-y-2" aria-label="All pools">
          {pools.map((p) => <PoolRow key={p.address} pool={p} onAdd={onAdd} />)}
        </ul>
      )}
      {!venue.poolOpener && (
        <Tell short="Only the venue opens pools on HyperEVM" testId="hyperevm-venue-opens">
          <p>Opening a Uniswap V3 pool costs about 4.6 million gas. HyperEVM&apos;s fast blocks hold 3 million, so an opening only fits in a big block, which an account gets only after a Hyperliquid setting is switched on. The venue opens each pool from such an account and switches its cut on in the same run.</p>
        </Tell>
      )}
      <FinePrint summary="How this list works">
        <p>Read live from the venue&apos;s own pool factory on HyperEVM.</p>
        {venue.poolOpener ? (
          <p>Every pool of two coins on the site&apos;s list, and every pool someone opened here and paid the opening fee for, newest first. A coin off the list shows the ticker it gives itself and its whole address; a ticker copying HYPE, USDC or USD₮0 reads &ldquo;fake USDC&rdquo;.</p>
        ) : (
          <p>A pool shows here only when both its coins are on the site&apos;s list, so a pool of a copy-coin never does.</p>
        )}
      </FinePrint>
    </SheetCard>
  );
}

function PoolRow({ pool, onAdd }: { pool: V3Pool; onAdd: (pool: V3Pool) => void }) {
  const { token0: t0, token1: t1 } = pool;
  const hot = useFieldHot() === pool.address;
  const split = poolSplitText(pool);
  const label = `${pairName(pool)} ${feeTierText(pool.fee)}`;
  return (
    <li data-testid="lp-all-pools-row" data-pool={pool.address} data-hot={hot ? '' : undefined} onPointerEnter={() => setFieldHot(pool.address)} onPointerLeave={() => setFieldHot(null)} className={ROW} style={ROW_STYLE}>
      <div className="min-w-0 grow basis-[280px] space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-white font-semibold text-[14px]">{label}</p>
        </div>
        <div className="flex flex-wrap gap-x-4">
          <PoolCoin token={t0} />
          <PoolCoin token={t1} />
        </div>
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">Holds {amountText(pool.reserve0, t0.decimals)} {t0.symbol} and {amountText(pool.reserve1, t1.decimals)} {t1.symbol}</p>
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">1 {t0.symbol} = {poolPriceText(pool)} {t1.symbol}</p>
        <Tell testId="lp-pool-cut" short={split.venue ? `Providers earn ${split.lps}, venue ${split.venue}` : `Providers earn all ${split.lps} for now`}>
          <p>
            {split.venue
              ? "Of each trade, to the positions whose range holds the price. The venue's part is a fixed share of the pool's fee, read from the pool itself."
              : "Of each trade, to the positions whose range holds the price. The venue's cut is not on yet for this pool."}
          </p>
          <p>
            Pool:{' '}
            <a className="font-mono break-all underline underline-offset-2" href={hyperEvmAddressUrl(pool.address)} target="_blank" rel="noopener noreferrer">{pool.address}</a>
          </p>
        </Tell>
      </div>
      <div className="relative flex gap-2">
        <button type="button" className="btn-primary min-h-[44px] px-4 text-[13px]" aria-label={`Add to ${label}`} onClick={() => onAdd(pool)} data-testid="hyperevm-pool-add">Add</button>
        {pool.liquidity > 0n && <Link to="/hyperevm" className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" data-testid="lp-all-pools-swap" aria-label={`Swap ${label}`}>Swap</Link>}
        <a href={hyperEvmAddressUrl(pool.address)} target="_blank" rel="noopener noreferrer" className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" aria-label={`View ${label} on the block explorer`}>View</a>
      </div>
    </li>
  );
}
