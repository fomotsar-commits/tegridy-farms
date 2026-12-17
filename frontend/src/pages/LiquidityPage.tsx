import { usePageTitle } from '../hooks/usePageTitle';
import { useLiquidityChainId } from '../hooks/useLiquidityChainId';
import { CHAIN_ID } from '../lib/constants';
import { liquidityVenueOn, OPENING_FEE_TEXT, openingVenueOn } from '../lib/chains/liquidityVenue';
import { venueChainOfEvm } from '../lib/sectionChains';
import { ILCalculator } from '../components/farm/ILCalculator';
import { LiquidityPrimer } from '../components/liquidity/LiquidityPrimer';
import { PoolsSheet } from '../components/pools/PoolsSheet';
import EvmPoolsSection from '../components/pools/EvmPoolsSection';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';

/**
 * /liquidity: the venue's pools on Ethereum, Base and Robinhood Chain, laid out as Solana's page
 * is (owner, 2026-12-15: "homogenous ui across chains … use solana side as reference"): what you
 * can do, your positions, then every pool in this network's own factories.
 * The section is components/pools/EvmPoolsSection.tsx.
 */
export default function LiquidityPage() {
  usePageTitle('Liquidity', 'Provide liquidity on memetics.finance native pools and earn a share of every swap that routes through them.');
  // The network drop-down's pick (`?c=`), else the wallet's chain.
  const liquidityChainId = useLiquidityChainId();
  // The page speaks for a chain we run a venue on. A wallet on any other chain keeps Ethereum's
  // pools; the form below refuses that chain itself.
  const chainId = liquidityVenueOn(liquidityChainId) ? liquidityChainId : CHAIN_ID;
  const chain = venueChainOfEvm(chainId) ?? 'ethereum';
  const opensForFee = openingVenueOn(chainId) !== null;

  return (
    <PoolsSheet chain={chain} sheetNo="P-02">
      <div data-dwg="slot">
        <EvmPoolsSection chainId={chainId} formChainId={liquidityChainId} onSheet />
      </div>

      <section className="relative isolate rounded-2xl p-6 mt-6" data-dwg="band" data-fx-rise="" data-fx-surface="" data-fx-pools-under="" data-fx-pools-band="">
        {/* The primer's own art slot, as before this page was rebuilt: what the owner placed there stays there. */}
        <CardArt pageId="liquidity" idx={2} />
        <h2 className="heading-luxury text-lg text-white mb-3">No lock. Take it out when you want.</h2>
        <FinePrint summary="Who earns what" className="mt-2">
          <p>
            Every pool takes 0.3% of each trade, split among its providers by their share. Once the venue switches a pool on, one sixth of that (0.05%)
            goes to the venue&apos;s treasury as new pool shares, and providers keep 0.25%. Until then they keep all of it.
          </p>
          <p>
            The venue also earns its own fee on swaps made through this site.
            {opensForFee && ` Opening a new pool pays ${OPENING_FEE_TEXT} to the venue's treasury, on top of the deposit and not part of it. Adding to an open pool costs nothing extra.`}
          </p>
          <p>Your share is a token in your own wallet. Give it back to the pool and you get your part of both coins. No one else has to agree.</p>
        </FinePrint>
        <div className="mt-2">
          <LiquidityPrimer />
        </div>
        <FinePrint summary="What if the price moves?" className="mt-2">
          <p>
            A pool sells the coin that rises for the one that falls, so you can end with less than if you had just held both. Fees are what make up for
            it. Move the slider to see how much.
          </p>
          <ILCalculator />
        </FinePrint>
      </section>
    </PoolsSheet>
  );
}
