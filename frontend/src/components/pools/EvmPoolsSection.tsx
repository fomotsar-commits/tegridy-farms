import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccount } from 'wagmi';
import { LiquidityTab, type LiquidityPick } from '../swap/LiquidityTab';
import { useVenuePairs } from '../../hooks/useVenuePairs';
import { useVenuePositions } from '../../hooks/useVenuePositions';
import { useLpPosition } from '../../hooks/useLpPosition';
import { useTOWELIPriceOptional } from '../../contexts/PriceContext';
import { CHAIN_ID } from '../../lib/constants';
import { liquidityVenueOn } from '../../lib/chains/liquidityVenue';
import { byWorthUsd, pairViewOf, pairWorthUsd } from '../../lib/evm/pairView';
import { formatTokenAmount } from '../../lib/formatting';
import { venueChain, venueChainOfEvm } from '../../lib/sectionChains';
import { bringIntoView } from '../../lib/bringIntoView';
import { CardArt } from '../ui/CardArt';
import { SheetCard } from '../ui/SheetCard';
import { WrongChainBanner } from '../ui/WrongChainGuard';
import { EvmPoolList, EvmPositions, type EvmPool } from './EvmPools';

const NO_POOLS: readonly EvmPool[] = [];

/**
 * The venue's pools on Ethereum, Base or Robinhood Chain: what you can do, your positions, then every pool in that
 * network's own factories. One section for /liquidity and for a module that switches network in place (the home's pools
 * card, the sheet), as Solana's and HyperEVM's are: a network's pools show wherever its form does.
 *
 * `LiquidityTab` owns every write: the factory, the router, the approve then add order and the slippage. This only says
 * which pool it opens on, so a pick remounts it on that pair.
 *
 * Every figure is a live chain read with its own unread state: a pool whose reserves did not answer says so, never a zero.
 *
 * `formChainId`: the chain the form is for, when the page could not settle on one of ours; the form refuses it itself.
 * `onSheet`: /liquidity draws the sheet and its tanks round it. In a module the same cards stand on their own.
 */
export default function EvmPoolsSection({ chainId, formChainId = chainId, onSheet = false }: { chainId: number; formChainId?: number; onSheet?: boolean }) {
  const { address, isConnected } = useAccount();
  const name = venueChain(venueChainOfEvm(chainId) ?? 'ethereum').name;
  const weth = liquidityVenueOn(chainId)?.weth ?? '';

  const read = useVenuePairs(chainId);
  // Display only, and 0 while Chainlink's price is not fresh: the rows then carry no dollars.
  const ethUsd = useTOWELIPriceOptional()?.ethUsdForDisplay ?? 0;
  const pairs = read.status === 'listed' ? read.pairs : null;
  const pools = useMemo<readonly EvmPool[]>(() => {
    if (!pairs) return NO_POOLS;
    return byWorthUsd(
      pairs.map((p) => {
        const view = pairViewOf(chainId, weth, p);
        return { ...view, worth: pairWorthUsd(view, ethUsd) };
      }),
    );
  }, [pairs, chainId, weth, ethUsd]);
  const addresses = useMemo(() => (pairs ?? []).flatMap((p) => (p.address ? [p.address] : [])), [pairs]);
  const positions = useVenuePositions(chainId, addresses);
  // Shares of TOWELI / ETH staked in the farm left the wallet: Ethereum only.
  const farm = useLpPosition(chainId === CHAIN_ID ? address : undefined);
  const staked = chainId === CHAIN_ID && farm.stakedLp > 0n ? formatTokenAmount(farm.stakedLpFormatted) : null;

  const stakedUnread = chainId === CHAIN_ID && farm.lpUnread;

  // A pool picked from the list or a position, and a count that remounts the form on every pick.
  const [pick, setPick] = useState<{ pool: LiquidityPick; n: number } | null>(null);
  const form = useRef<HTMLElement>(null);
  const onPick = useCallback((pool: LiquidityPick) => setPick((prev) => ({ pool, n: (prev?.n ?? 0) + 1 })), []);
  const picks = pick?.n ?? 0;
  useEffect(() => {
    if (picks > 0) bringIntoView(form.current, { block: 'start' });
  }, [picks]);

  return (
    <div className="flex flex-col gap-4" data-testid="lp-section">
      {/* How a provider earns and what the venue takes, in view. The venue's sixth of the 0.3% is switched on pool by
          pool (kLast), so the two figures are the least a provider keeps and the most the venue does. */}
      <p data-testid="lp-earn-line" className="px-1 text-white/85 text-[13px] leading-snug">
        You earn at least 0.25% of every trade. Venue: up to 0.05%, plus its own fee on swaps made here.
      </p>
      <SheetCard title="Start here" id={onSheet ? 'provide' : undefined} sectionRef={form} art={<CardArt pageId="liquidity-tab" idx={0} />}>
        {/* The page follows the network picked; a wallet left on another one is told here. */}
        <WrongChainBanner requiredChainId={formChainId} message="Your wallet is on another network." className="mb-3" />
        <LiquidityTab
          key={`${formChainId}:${picks}`}
          chainId={formChainId}
          pick={pick?.pool}
          onSheet
          onDone={positions.refetch}
        />
      </SheetCard>
      <EvmPositions chainId={chainId} name={name} pools={pools} read={read} positions={positions} connected={isConnected} staked={staked} stakedUnread={stakedUnread} onPick={onPick} />
      <EvmPoolList chainId={chainId} name={name} read={read} pools={pools} onPick={onPick} drawn={onSheet} />
    </div>
  );
}
