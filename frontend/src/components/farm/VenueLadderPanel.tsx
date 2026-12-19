import { lazy, Suspense, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { VENUE_LADDERS, bungalowExplorerUrl, bungalowTradeRoute, type VenueLadder } from '../../lib/bungalows';
import { isSolanaSwapLive } from '../../lib/solana';
import { usePageTitle } from '../../hooks/usePageTitle';
import { EDITORIAL_GREEN, pad2 } from '../../lib/editorial';
import { rowTerms, venuePoolRows } from '../../lib/venuePools';
import { ArtImg } from '../ArtImg';
import { CopyButton } from '../ui/CopyButton';
import { FinePrint } from '../ui/FinePrint';
import { SheetRuler } from '../dwg/SheetRuler';
import { LadderHouse } from '../dwg/LadderHouse';
import { FillWord } from '../ui/FillWord';
import { useRewardLevel } from '../../lib/rewardLevel';
import { BackToEarn } from './BackToEarn';
import { HarvestCard } from './HarvestCard';

// Lazy for the reason BungalowFarmPanel gives: the @solana wallet stack must never be reachable
// from the entry chunk (scripts/check-dist-graph.mjs fails the build if it is).
const SolanaLadderPoolLive = lazy(() =>
  import('../bungalow/SolanaLadderPoolLive').then((m) => ({ default: m.SolanaLadderPoolLive })),
);

/**
 * A pool of the venue's own (VENUE_LADDERS), at /earn/<id>: Call to Arms, btrumpet's lock ladder
 * (owner, 2026-12-17) and BIG BRAIN's (2026-12-18). The rooms' pool page (BungalowFarmPanel) without its island parts: no island
 * status, no heat card, no funding routes under evaluation. Its heading is the page's name and its
 * lede names the coin; the coin's whole address is on the page, because a copy of a ticker is the
 * oldest trick there is.
 */
export function VenueLadderPanel({ pool }: { pool: VenueLadder }) {
  usePageTitle(`${pool.title}: stake ${pool.symbol}`, `Stake ${pool.symbol} on Solana. The lock ladder is live.`);
  // Its terms, from Earn's rows. No "Pool 12 / 12" as a room's sheet has: that number is the
  // island's schedule, and this pool is not in it: its sheet says it is no bungalow (owner, 2026-12-18).
  const row = venuePoolRows().find((r) => r.id === pool.id);
  // Its sheet in the venue's own set (S-01 btrumpet, S-02 BIG BRAIN): two pages are never one sheet.
  const sheet = `S-${pad2(VENUE_LADDERS.findIndex((v) => v.id === pool.id) + 1)}`;
  const word = `${pool.title}.`;
  // The rooms' pages fill their word with the rewards still to be paid (BungalowFarmPanel); so does this one.
  const rewards = useRewardLevel(pool.id);
  const trade = bungalowTradeRoute(pool, isSolanaSwapLive());
  const explorer = bungalowExplorerUrl(pool);
  const harvest = <HarvestCard quiet headingLevel={3} className="mt-4" />;

  return (
    <div className="relative min-h-screen dwg" data-sheet="S" data-venue-pool={pool.id}>
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="bungalow-farm" idx={2} alt="" loading="lazy" className="w-full h-full object-cover" />
        <div className="absolute inset-0" style={{ background: 'rgba(6,12,26,0.38)' }} />
      </div>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-8 pb-16">
        <BackToEarn />
        <div className="dwg-sheet s01-sheet" style={{ '--s01-accent': pool.accent ?? EDITORIAL_GREEN } as CSSProperties}>
          <SheetRuler />
          {/* No doorway (Fig. 02) and no house: a bungalow's marks; this page draws a chicken pen (LadderHouse, IsoPen). */}
          <div className="mb-8 s01-hero dwg-grain">
            <p className="dwg-cap s01-kicker" aria-hidden="true"><span className="dwg-t" data-t={`Sheet ${sheet} · Not a bungalow`} /></p>
            <h1 className="dwg-word s01-word" data-break style={{ '--sym': pool.title.length } as CSSProperties}>
              <FillWord text={word} level={rewards?.left ?? null} />
            </h1>
            <p className="dwg-lede">
              The lock ladder is live for {pool.symbol} on Solana.
              {/* What the word's water is: the share of the pool's rewards still to be paid, once its card has read it. */}
              {rewards && <span className="s01-left" data-testid="reward-level">{rewards.text}</span>}
            </p>
            <FinePrint summary="About" className="max-w-lg">
              <p>
                A pool of the venue, not an island bungalow: the same program and terms as BAYLA&rsquo;s.
                It was created on-chain and is readable by anyone. The numbers below are read straight from the pool.
              </p>
            </FinePrint>
            <LadderHouse room={pool} place="hero" />
          </div>

          <div className="grid grid-cols-1 gap-5" data-s01="pools">
            <Suspense fallback={
              <div className="relative overflow-hidden rounded-2xl glass-card-animated" style={{ border: '1px solid var(--color-purple-75)' }}>
                <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.85)' }} />
                <div className="relative z-10 p-6"><p className="text-white/70 text-[13px]">Loading the lock ladder…</p></div>
              </div>
            }>
              <div className="min-w-0">
                <SolanaLadderPoolLive bungalow={pool} harvest={harvest} />
              </div>
            </Suspense>
          </div>

          {/* The coin: its ticker and its WHOLE address, and the way to trade it. */}
          <div className="relative isolate mt-6 rounded-2xl p-6" data-s01="live" style={{ background: 'rgba(4,9,18,0.72)', border: '1px solid var(--color-purple-25)' }}>
            <p className="text-[10px] uppercase tracking-wider mb-3" style={{ color: 'var(--color-kyle)' }}>The coin</p>
            {trade && (
              'to' in trade ? (
                <Link to={trade.to} className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center">Trade {pool.symbol}</Link>
              ) : (
                <a href={trade.href} target="_blank" rel="noopener noreferrer" aria-label={`Trade ${pool.symbol} (opens in new tab)`}
                  className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center">Trade {pool.symbol} ↗</a>
              )
            )}
            <div className="mt-4 flex items-start gap-3 flex-wrap rounded-lg p-3 min-w-0" style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid var(--color-kyle-40)' }}>
              <span className="text-[10px] uppercase tracking-wider pt-0.5" style={{ color: 'var(--color-kyle)' }}>{pool.symbol}</span>
              <CopyButton text={pool.address} display={pool.address} className="font-mono text-[12px] break-all text-left min-w-0" style={{ color: 'var(--color-kyle)' }} />
              {explorer && (
                <a href={explorer} target="_blank" rel="noopener noreferrer" aria-label="View token on block explorer (opens in new tab)" className="text-[11px] underline underline-offset-2 text-white/70 hover:text-white">
                  explorer ↗
                </a>
              )}
            </div>
          </div>

          <div className="dwg-title s01-title" aria-hidden="true">
            <div><div className="dwg-tcap" data-cap="Sheet" /><div className="dwg-sheetno" data-no={sheet} /></div>
            <div><div className="dwg-tcap" data-cap="Coin" /><div className="dwg-tval" data-ink="room" data-val={pool.symbol} /></div>
            <div><div className="dwg-tcap" data-cap="Chain" /><div className="dwg-tval" data-val="Solana" /></div>
            {row && <div><div className="dwg-tcap" data-cap="Terms" /><div className="dwg-tval" data-val={rowTerms(row.terms)} /></div>}
          </div>
        </div>
      </div>
    </div>
  );
}
