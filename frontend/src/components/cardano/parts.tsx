import type { ReactNode } from 'react';
import type { CardanoAsset, PoolState } from '../../lib/cardano/minswapV2';
import { Tell } from '../ui/Tell';
import { poolRates } from './lpText';

const ID = 'font-mono text-[11px] text-white/70 break-all';

/** A coin's whole id, as the chain knows it: every coin on this page shows it beside its ticker. */
export function CoinId({ coin, ticker }: { coin: CardanoAsset; ticker: string | null }) {
  return (
    <p className={ID}>
      {ticker ?? 'Coin'}: {coin.policyId}.{coin.assetName || '(no name)'}
    </p>
  );
}

/** An LP token's whole id, one press away: the venue's policy and the pool's LP name. */
export function LpId({ lp, short = 'LP token id' }: { lp: CardanoAsset; short?: string }) {
  return (
    <Tell short={short}>
      <p className={ID}>LP token: {lp.policyId}.{lp.assetName}</p>
    </Tell>
  );
}

export function PoolRates({ pool }: { pool: PoolState }) {
  const { short, full } = poolRates(pool);
  return (
    <>
      <Tell short={short} testId="lp-pool-cut">
        <p>{full}</p>
      </Tell>
      {pool.allowDynamicFee && <Tell tone="warn" short="Its batcher may add a fee to each trade" />}
    </>
  );
}

/** Why a press stopped, in the step's own words, with each thing its check found. */
export function Stopped({ message, problems }: { message: string; problems?: string[] }) {
  return (
    <div role="alert">
      <Tell tone="bad" short={message} />
      {problems && (
        <ul className="list-disc pl-8 text-[12.5px] text-white/80">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The wallet's whole address in a line of its own: a review pays only this. */
export function AddressLine({ children }: { children: ReactNode }) {
  return <p className={ID}>{children}</p>;
}
