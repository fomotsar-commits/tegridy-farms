import { lazy, Suspense } from 'react';
import { usePageTitle } from '../hooks/usePageTitle';
import { PoolsSheet } from '../components/pools/PoolsSheet';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';

// Uniswap's SDK comes with the pools section only, never with the swap or the main bundle.
const HyperEvmPoolsSection = lazy(() => import('../components/hyperevm/HyperEvmPoolsSection'));

/** /hyperevm-pools: our HyperEVM pools on the sheet every network's pools are on. Routed only while HyperEVM is live. */
export default function HyperEvmPoolsPage() {
  usePageTitle('HyperEVM Pools', 'The venue’s own Uniswap V3 pools on HyperEVM: add liquidity, earn the pool fee, collect.');
  return (
    <PoolsSheet chain="hyperevm" sheetNo="P-03">
      <div data-dwg="slot">
        <Suspense fallback={<p role="status" className="text-white/70 text-[13px]">Reading our pools…</p>}>
          <HyperEvmPoolsSection onSheet />
        </Suspense>
      </div>

      <section className="relative isolate rounded-2xl p-6 mt-6" data-dwg="band" data-fx-rise="" data-fx-surface="" data-fx-pools-under="" data-fx-pools-band="">
        <CardArt pageId="liquidity" idx={0} />
        <h2 className="heading-luxury text-lg text-white mb-3">Pick a range, pour two coins</h2>
        <p className="text-white/80 text-[13px] leading-relaxed">No lock. Take it out when you want.</p>
        <FinePrint summary="Who earns what" className="mt-2">
          <p>Each pool takes its own fee on every trade. The positions whose range holds the price share it, by how much each put in. The venue keeps a fixed share of that fee, read from each pool.</p>
          <p>The venue also earns its own fee on swaps made through this site.</p>
        </FinePrint>
        <FinePrint summary="What is a range?" className="mt-2">
          <p>The two prices you provide between. A position earns only while the price is inside its range. Outside it, it holds one coin only, and earns nothing until the price comes back.</p>
          <p>A narrow range earns more per trade and leaves the range sooner.</p>
        </FinePrint>
        <FinePrint summary="What if the price moves?" className="mt-2">
          <p>A pool sells the coin that rises for the one that falls, so you can end with less than if you had just held both. The narrower the range, the bigger that difference. Fees are what make up for it.</p>
        </FinePrint>
        <FinePrint summary="What do I hold?" className="mt-2">
          <p>An NFT from our position manager (Uniswap&apos;s NonfungiblePositionManager, unchanged), in your own wallet. Give it back to the pool in part or whole and you get your coins and fees. No one else has to agree.</p>
        </FinePrint>
      </section>
    </PoolsSheet>
  );
}
