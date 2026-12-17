import { useEffect, useState } from 'react';
import { usePageTitle } from '../hooks/usePageTitle';
import { loadCsl, type Csl } from '../lib/cardano/csl';
import { OWN_POOLS } from '../lib/cardano/ownPools/deployment';
import { CardanoPools } from '../components/cardano/CardanoPools';
import { PoolsSheet } from '../components/pools/PoolsSheet';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';

/** /cardano-pools: the venue's own Cardano pools, on the sheet every network's pools are on. */
export default function CardanoPoolsPage() {
  usePageTitle('Cardano Pools', 'The venue’s own Cardano pools on memetics.finance: add ADA and a coin, earn from every trade.');
  const [csl, setCsl] = useState<Csl | null>(null);
  const [cslError, setCslError] = useState<string | null>(null);
  useEffect(() => {
    // Nothing to build or read until the pools exist: the library is not fetched before then.
    if (OWN_POOLS.kind !== 'deployed') return;
    let live = true;
    loadCsl().then(
      (c) => live && setCsl(c),
      (err: unknown) => live && setCslError(err instanceof Error ? err.message : 'The Cardano library did not load.'),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <PoolsSheet chain="cardano" sheetNo="P-04">
      <div data-dwg="slot">
        <CardanoPools csl={csl} cslError={cslError} />
      </div>

      <section className="relative isolate rounded-2xl p-6 mt-6" data-dwg="band" data-fx-rise="" data-fx-surface="" data-fx-pools-under="" data-fx-pools-band="">
        <CardArt pageId="cardano-pools" idx={0} />
        <h2 className="heading-luxury text-lg text-white mb-3">ADA and a coin, in one pool</h2>
        <p className="text-white/80 text-[13px] leading-relaxed">No lock. Take it out when you want.</p>
        <FinePrint summary="Who runs them: two signatures and a 48-hour wait" className="mt-2">
          <p>
            These are the venue’s own pools: a copy of Minswap V2’s audited contracts under the venue’s keys, with a 48-hour wait and two signatures for any change to who runs them. Minswap’s own pools are
            never used here, and Minswap earns nothing from these.
          </p>
        </FinePrint>
        <FinePrint summary="What happens when I add or remove?" className="mt-2">
          <p>
            It places an order at the venue’s order contract, saying which pool, how much, the least you accept, and that only you are paid. The venue’s batcher fills it a few blocks later; if the price has
            moved past your minimum, it must send your coins back instead, keeping its fee.
          </p>
          <p>
            Until then it stays yours, and only your own key can cancel it: Cancel order, under Your pool orders, brings all of it back, less the network fee, and pays no batcher fee. A cancel runs the order
            contract, so it pledges one plain ADA coin of at least 5 ADA in your wallet, whole; the network keeps it only if the contract fails on chain, which it checks before ever sending the cancel.
          </p>
        </FinePrint>
        <FinePrint summary="What does opening a pool take?" className="mt-2">
          <p>
            A new pool starts with the venue’s share off, as the contracts require: its LPs keep the whole 0.3% until the venue switches its share on, which takes the 48-hour wait. Opening runs the pool
            contracts from your own transaction, so your wallet puts up about 3 ADA of plain ADA as a pledge; the network keeps it only if the contracts fail on chain, which it checks before ever sending the
            transaction.
          </p>
        </FinePrint>
        <FinePrint summary="How are my fees counted, and my signature checked?" className="mt-2">
          <p>Fees earned are the growth of your LP tokens’ worth since a deposit this browser saw.</p>
          <p>
            Before your wallet is asked to sign, this page reads the transaction back out of its own bytes and refuses it unless it pays only what the review shows. It never changes your stake or your vote.
          </p>
        </FinePrint>
        <FinePrint summary="On a phone: open this inside your wallet’s browser" className="mt-2">
          <p>On a phone, open this page inside your wallet’s own browser (Eternl or VESPR).</p>
        </FinePrint>
      </section>
    </PoolsSheet>
  );
}
