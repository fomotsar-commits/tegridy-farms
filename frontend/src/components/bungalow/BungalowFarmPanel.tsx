import { lazy, Suspense, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { Bungalow } from '../../lib/bungalows';
import { bungalowExplorerUrl, bungalowScanRoute, bungalowTradeRoute, stakePoolMembersOnly } from '../../lib/bungalows';
import { isSolanaSwapLive, isSolanaFeeConfigured } from '../../lib/solana';
// From ./registry, not the chains barrel (it drags a viem transport in; see ChainSwapAvailability).
import { getChainConfig } from '../../lib/chains/registry';
import { HeatCard } from './HeatCard';
import { usePageTitle } from '../../hooks/usePageTitle';

// The live pool section carries the @solana wallet stack + the Streamflow
// SDK — lazy so those bytes load ONLY when a pool address is configured.
const LighthousePoolLive = lazy(() =>
  import('./LighthousePoolLive').then((m) => ({ default: m.LighthousePoolLive })),
);
// The EVM leg (vendored Synthetix StakingRewards; provenance D8). Split the
// same way — wagmi write plumbing has no business in a Solana bungalow's chunk.
const EvmLighthousePoolLive = lazy(() =>
  import('./EvmLighthousePoolLive').then((m) => ({ default: m.EvmLighthousePoolLive })),
);
// The LOCKED build (LighthouseLadder). Which card renders is decided by the
// registry's poolKind, i.e. by what the deployed contract actually IS.
const EvmLadderPoolLive = lazy(() =>
  import('./EvmLadderPoolLive').then((m) => ({ default: m.EvmLadderPoolLive })),
);
// The venue's OWN Solana staking program (bayla-ladder), which is a different rail
// from Streamflow rather than a different shape of it. Lazy for the same reason as
// its siblings: check-dist-graph.mjs fails the build if the @solana chunk becomes
// statically reachable from the entry, and it has caught that regression twice.
const SolanaLadderPoolLive = lazy(() =>
  import('./SolanaLadderPoolLive').then((m) => ({ default: m.SolanaLadderPoolLive })),
);
// The ladder with a members-only Streamflow pool's claim strip under it, one wallet context.
const SolanaPoolStack = lazy(() =>
  import('./SolanaPoolStack').then((m) => ({ default: m.SolanaPoolStack })),
);
import { BackToEarn } from '../farm/BackToEarn';
import { HarvestCard } from '../farm/HarvestCard';
import { CopyButton } from '../ui/CopyButton';
import { shortenAddress } from '../../lib/formatting';
import { ArtImg } from '../ArtImg';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { FxLight } from '../fx';
import { EDITORIAL_GREEN, pad2 } from '../../lib/editorial';
import { rowTerms, venuePoolRows } from '../../lib/venuePools';
import { SheetRuler } from '../dwg/SheetRuler';
import { LadderHouse } from '../dwg/LadderHouse';
import { FillWord } from '../ui/FillWord';
import { useRewardLevel } from '../../lib/rewardLevel';

/**
 * The Farm while a room with its own token is active. The room's pool cards lead, picked
 * from the registry (stakePool, ladderPool, poolKind); then how the pool gets funded, the
 * live surfaces and the heat card. With no pool yet it says so and asks for nothing.
 */
export function BungalowFarmPanel({ bungalow }: { bungalow: Bungalow }) {
  // Copy branches on the same registry facts as the pool slot below, so the hero never
  // says "being built" beside a live pool. A members-only Streamflow pool is shown only
  // to its stakers (owner, 2026-09-21), so the page names the ladder instead, as it does
  // when the ladder is the only pool.
  const poolIsLive = Boolean(bungalow.stakePool || bungalow.ladderPool);
  const membersOnly = stakePoolMembersOnly(bungalow);
  const namesLadder = membersOnly || (bungalow.chain === 'solana' && !bungalow.stakePool && Boolean(bungalow.ladderPool));
  const liveName = namesLadder ? 'The lock ladder' : 'The lighthouse pool';
  usePageTitle(
    `Farm: ${bungalow.symbol}`,
    poolIsLive
      ? `Stake ${bungalow.symbol} on ${bungalow.chain === 'solana' ? 'Solana' : bungalow.chain}. ${liveName} is live at Jungle Bay Island.`
      : `Stake ${bungalow.symbol} on ${bungalow.chain === 'solana' ? 'Solana' : bungalow.chain} — arriving at Jungle Bay Island.`,
  );
  const explorer = bungalowExplorerUrl(bungalow);
  const chainLabel = bungalow.chain === 'solana' ? 'Solana' : bungalow.chain === 'base' ? 'Base' : 'Ethereum';
  // Each chain's own swap fee. Solana: the fee account. An EVM chain the swap runs on
  // (chains/registry.ts `ammSwap`; Ethereum, and Base since 2026-10-17): SwapFeeRouter charges
  // only on a fill in the venue's own pools, and its fee never reaches a room's pool (it goes
  // to that chain's treasury Safe, owner ruling 2026-11-15).
  const evmSwapRuns = bungalow.chain !== 'solana'
    && getChainConfig(bungalow.chain === 'base' ? 8453 : 1)?.capabilities.ammSwap === true;
  const swapFeeLine =
    bungalow.chain === 'solana'
      ? isSolanaFeeConfigured()
        ? 'the Solana swap surface captures a platform fee, and a share of it can route here.'
        : 'the Solana swap surface is live but takes no platform fee today.'
      : evmSwapRuns
        ? `the ${chainLabel} swap surface takes a fee only on fills in the venue's own pools; none of it routes here today.`
        : `the venue runs no swap on ${chainLabel}, so there is no swap fee to share.`;
  // Row 2 holds the lighthouse pool and the funding card side by side. With a ladder and
  // no lighthouse card (none, or members-only in the ladder's row), funding spans it.
  const fundingAlone = bungalow.chain === 'solana' && Boolean(bungalow.ladderPool) && (!bungalow.stakePool || membersOnly);
  // Every pool's rewards in one press, placed inside the leading pool card below. Quiet: drawn
  // only while there is something to claim. Level 3: it sits under that card's own heading.
  const harvest = <HarvestCard quiet headingLevel={3} className="mt-4" />;
  // Sheet S-01 (styles/dwg-staking.css): this pool's place in Earn's schedule, drawn from data, never text.
  const rows = venuePoolRows();
  const rowAt = rows.findIndex((r) => r.id === bungalow.id);
  const poolOf = rowAt < 0 ? null : `${pad2(rowAt + 1)} / ${pad2(rows.length)}`;
  // One string, so the heading holds one text node and its echo repeats it exactly.
  const word = `Stake ${bungalow.symbol}.`;
  const rewards = useRewardLevel(bungalow.id);

  return (
    <div className="relative min-h-screen dwg" data-sheet="S">
      {/* Art-first: fullscreen bungalow art behind the panel, same pattern as
          every established page (fixed, scrimmed, content above). */}
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="bungalow-farm" idx={2} alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* A light scrim (0.38), so the resident's art reads through. */}
        <div className="absolute inset-0" style={{ background: 'rgba(6,12,26,0.38)' }} />
        {/* Live light over the resident's art and its scrim, as Earn's own sheet has it (PageArtBackdrop):
            it only adds light (components/fx/FxLight.tsx). The page's one; the pool cards draw none. */}
        <FxLight variant="fill" strength={0.45} />
      </div>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-8 pb-16">
      <BackToEarn />
      <div className="dwg-sheet s01-sheet" style={{ '--s01-accent': bungalow.accent ?? EDITORIAL_GREEN } as CSSProperties}>
      <SheetRuler />
      {/* Header */}
      {/* FEWER WORDS (owner, 2026-10-14): one heading and one line. The island eyebrow
          ("Jungle Bay Island · status") moved into About, word for word. */}
      <div className="mb-8 s01-hero dwg-grain" data-door="">
        {/* The doorway cut in the hero's film and the sheet's number: drawn, and before the h1
            (the h1's next sibling stays the one line). */}
        <span className="s01-door" aria-hidden="true"><i /><b data-t="Fig. 02" /></span>
        <p className="dwg-cap s01-kicker" aria-hidden="true"><span className="dwg-t" data-t={poolOf ? `Sheet S-01 · Pool ${poolOf}` : 'Sheet S-01'} /></p>
        <h1 className="dwg-word s01-word" data-break style={{ '--sym': bungalow.symbol.length } as CSSProperties}>
          <FillWord text={word} level={rewards?.left ?? null} />
        </h1>
        <p className="dwg-lede">
          {poolIsLive
            ? <>{liveName} is live for {bungalow.symbol} on {chainLabel}.</>
            : <>The lighthouse pool is being built for {bungalow.symbol} on {chainLabel}.</>}
          {/* What the word's water is: the share of the pool's rewards still to be paid, once its card has read it. */}
          {rewards && <span className="s01-left" data-testid="reward-level">{rewards.text}</span>}
        </p>
        <FinePrint summary="About" className="max-w-lg">
          <p className="text-[11px] uppercase tracking-[0.2em]">
            Jungle Bay Island · {bungalow.status}
          </p>
          <p>
            {bungalow.tagline}{' '}
            {poolIsLive
              ? 'It was created on-chain and is readable by anyone. The numbers below are read straight from the pool.'
              : 'Until it is deployed and verified, this page makes no promises and asks for nothing.'}
          </p>
        </FinePrint>
        {/* The instrument: this pool's own bungalow and its lock ladder (aria-hidden, no words). */}
        <LadderHouse room={bungalow} place="hero" />
      </div>

      {/* THE LIVE POOL LEADS (2026-09-20): the ladder comes first in the DOM and spans
          the row. An open lighthouse pool shares row 2 with the funding card; a
          members-only one stacks under the ladder in its cell. DOM order IS visual
          order (no CSS `order`), so tab and screen-reader order match the screen. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5" data-s01="pools">
        {/* Pool slot: the dark card until a pool address is configured, the live card
            after. An empty reward vault reads as a labeled real zero. */}
        {(bungalow.stakePool || bungalow.ladderPool) ? (
          <Suspense fallback={
            <div className={`relative overflow-hidden rounded-2xl glass-card-animated ${bungalow.chain === 'solana' && bungalow.ladderPool ? 'lg:col-span-2' : ''}`} style={{ border: '1px solid var(--color-purple-75)' }}>
              <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.85)' }} />
              <div className="relative z-10 p-6"><p className="text-white/70 text-[13px]">{namesLadder ? 'Loading the lock ladder…' : 'Loading the lighthouse…'}</p></div>
            </div>
          }>
            {/* Harvest goes INSIDE the room's first pool card, beside what that card says you
                earned (owner, 2026-10-30, on the ladder card: "harvest all needs to be here
                too"): one Harvest per page, in whichever card leads. */}
            {membersOnly ? (
              // The ladder, with the closed pool's members-only claim strip under it,
              // in ONE full-row cell.
              <div className="lg:col-span-2 min-w-0">
                <SolanaPoolStack bungalow={bungalow} harvest={harvest} />
              </div>
            ) : bungalow.chain === 'solana' ? (
              // BOTH full cards while the Streamflow pool is open, or its full card alone
              // with no ladder. Each reads its OWN program, never the other's account.
              <>
                {bungalow.ladderPool && (
                  <div className="lg:col-span-2 min-w-0">
                    <SolanaLadderPoolLive bungalow={bungalow as Bungalow & { ladderPool: string }} harvest={harvest} />
                  </div>
                )}
                {bungalow.stakePool && (
                  <div className="min-w-0">
                    <LighthousePoolLive bungalow={bungalow as Bungalow & { stakePool: string }} harvest={bungalow.ladderPool ? undefined : harvest} />
                  </div>
                )}
              </>
            ) : bungalow.poolKind === 'ladder' ? (
              <EvmLadderPoolLive bungalow={bungalow as Bungalow & { stakePool: string }} harvest={harvest} />
            ) : (
              <EvmLighthousePoolLive bungalow={bungalow as Bungalow & { stakePool: string }} harvest={harvest} />
            )}
          </Suspense>
        ) : (
        // data-fx-surface: this card paints its own art and veil, so the pointer's light lands over them.
        <div className="relative overflow-hidden rounded-2xl glass-card-animated" data-fx-surface="" style={{ border: '1px solid var(--color-purple-75)' }}>
          <div className="absolute inset-0">
            <ArtImg pageId="bungalow-farm" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
          </div>
          <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.78)' }} />
          <div className="relative z-10 p-6">
            <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: 'var(--color-kyle)' }}>Pool status</p>
            <h2 className="heading-luxury text-xl text-white mb-3">Not deployed yet</h2>
            <p className="text-white/85 text-[13px] leading-relaxed">
              No {bungalow.symbol} staking program exists on-chain today.
            </p>
            <FinePrint summary="Details">
              <p>
                There is no pool address, so nothing on this page can take a deposit. That is the
                point. When the pool ships it appears here with its address, its verified
                program, and the funded reward balance, in that order.
              </p>
              <p>
                The shape it takes: stake {bungalow.symbol}, earn from a reward pool
                whose vault balance is always shown as it is. An unfunded pool reads
                as a real, labeled zero, never as a promise.
              </p>
            </FinePrint>
          </div>
        </div>
        )}

        {/* Funding routes card: where incentives come from. Secondary to the
            live pool, so no glow loop. It spans the row when a ladder has no
            open lighthouse card beside it: none, or a members-only one stacked
            in the ladder's cell. */}
        <div
          className={`relative overflow-hidden rounded-2xl min-w-0 ${fundingAlone ? 'lg:col-span-2' : ''}`}
          data-s01="funding"
          data-fx-surface=""
          style={{ border: '1px solid var(--color-purple-25)' }}
        >
          <div className="absolute inset-0">
            <ArtImg pageId="bungalow-farm" idx={1} alt="" loading="lazy" className="w-full h-full object-cover" />
          </div>
          <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.78)' }} />
          <div className="relative z-10 p-6">
            {/* One heading, one line; the two routes are spelled out in Details, word for word. */}
            <h2 className="heading-luxury text-xl text-white mb-2">How the pool gets funded</h2>
            <p className="text-white/85 text-[13px] leading-relaxed m-0">
              Two routes under evaluation: venue swap fees and community top-ups.
            </p>
            <FinePrint summary="Details">
              <ul className="space-y-2 list-disc pl-4 m-0">
                {/* No creator-fee route: the venue does not control a pump.fun coin's creator
                    fee, and BAYLA's goes whole to the island. */}
                <li>
                  <strong>Venue swap fees</strong>: {swapFeeLine}
                </li>
                {/* Names the mechanism, never another resident. */}
                <li><strong>Community top-ups</strong>: visible transfers into the reward pool, as every pool here is seeded.</li>
              </ul>
            </FinePrint>
          </div>
        </div>
      </div>

      {/* While-you-wait: the live surfaces. It rises into place on scroll (styles/fx.css). */}
      <div className="fx-rise relative isolate mt-6 rounded-2xl p-6" data-s01="live" style={{ background: 'rgba(4,9,18,0.72)', border: '1px solid var(--color-purple-25)' }}>
        <CardArt pageId="bungalow-farm" idx={3} />
        <p className="text-[10px] uppercase tracking-wider mb-3" style={{ color: 'var(--color-kyle)' }}>Live today</p>
        <div className="flex flex-wrap items-center gap-3">
          {(() => {
            const trade = bungalowTradeRoute(bungalow, isSolanaSwapLive());
            if (!trade) return null;
            if ('to' in trade) {
              return (
                <Link to={trade.to} className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center">
                  Trade {bungalow.symbol}
                </Link>
              );
            }
            const label = trade.kind === 'chart' ? `${bungalow.symbol} chart` : `Trade ${bungalow.symbol}`;
            return (
              <a href={trade.href} target="_blank" rel="noopener noreferrer"
                aria-label={`${label} (opens in new tab)`}
                className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center">
                {label} ↗
              </a>
            );
          })()}
          {bungalowScanRoute(bungalow) && (
            <Link to={bungalowScanRoute(bungalow)!} className="btn-secondary px-6 py-2.5 text-[13px]">
              Scan {bungalow.symbol}
            </Link>
          )}
          {(bungalow.pools ?? []).map((p) => (
            <a key={p.url} href={p.url} target="_blank" rel="noopener noreferrer"
              aria-label={`${p.label} (opens in new tab)`}
              className="btn-secondary px-6 py-2.5 text-[13px]">
              {p.label} ↗
            </a>
          ))}
        </div>
        {bungalow.address && (
          <div className="mt-4 inline-flex items-center gap-3 flex-wrap rounded-lg p-3" style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid var(--color-kyle-40)' }}>
            <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--color-kyle)' }}>Contract</span>
            <CopyButton text={bungalow.address} display={shortenAddress(bungalow.address, 6)} className="font-mono text-[12px]" style={{ color: 'var(--color-kyle)' }} />
            {explorer && (
              <a href={explorer} target="_blank" rel="noopener noreferrer" aria-label="View token on block explorer (opens in new tab)" className="text-[11px] underline underline-offset-2 text-white/70 hover:text-white">
                explorer ↗
              </a>
            )}
          </div>
        )}
      </div>

      {/* The island's held-time oracle — heat is the island's whole thesis. */}
      <HeatCard />
      {/* The title block, the sheet's foot: every cell drawn from data, no words. */}
      <div className="dwg-title s01-title" aria-hidden="true">
        <div><div className="dwg-tcap" data-cap="Sheet" /><div className="dwg-sheetno" data-no="S-01" /></div>
        <div><div className="dwg-tcap" data-cap="Room" /><div className="dwg-tval" data-ink="room" data-val={bungalow.symbol} /></div>
        <div><div className="dwg-tcap" data-cap="Chain" /><div className="dwg-tval" data-val={chainLabel} /></div>
        {poolOf && <div><div className="dwg-tcap" data-cap="Pool" /><div className="dwg-tval" data-val={poolOf} /></div>}
        {rowAt >= 0 && <div><div className="dwg-tcap" data-cap="Terms" /><div className="dwg-tval" data-val={rowTerms(rows[rowAt]!.terms)} /></div>}
      </div>
      </div>
      </div>
    </div>
  );
}
