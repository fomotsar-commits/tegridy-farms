import { m } from 'framer-motion';
import { pageArt, artStyle } from '../../lib/artConfig';
import { CURRENT_SEASON } from '../../lib/constants';
import type { SeasonStatus } from '../../lib/season';
import { PulseDot } from '../PulseDot';
import { Sparkline } from '../Sparkline';
import { CountUpText } from '../motion';
import { staggerContainer, staggerItem } from '../../lib/motion';
import { artImgProps } from '../../lib/artSrcSet';

interface FarmStatsRowProps {
  stats: { tvl: string; toweliPrice: string };
  pool: { isDeployed: boolean; apr: string; aprDisclaimer?: string; aprUnread?: boolean };
  price: { displayPriceStale: boolean };
  priceData: number[];
  priceError: unknown;
  season: SeasonStatus;
}

export function FarmStatsRow({ stats, pool, price, priceData, priceError, season }: FarmStatsRowProps) {
  const items = [
    { l: 'Total Value Locked', v: stats.tvl, art: pageArt('farm-stats', 0), pos: 'center 30%' },
    { l: 'TOWELI Price', v: stats.toweliPrice + (price.displayPriceStale ? ' (stale)' : ''), art: pageArt('farm-stats', 1), pos: 'center 30%' },
    // `isDeployed` is a STATIC ADDRESS CHECK — it says the contract exists, not
    // that anything was read. So a dark rewardRate rendered "Emissions APR: 0%"
    // as a fact, under a sub-line reading "Bootstrap rate — falls as staking
    // grows", while IncentivesStrip 200px down the SAME page printed '–' for
    // the identical value. That treatment (IncentivesStrip.tsx:105) is the
    // house-correct one; this row now matches it instead of contradicting it.
    { l: 'Emissions APR', v: !pool.isDeployed || pool.aprUnread ? '–' : `${pool.apr}%`, accent: true, art: pageArt('farm-stats', 2), pos: 'center 0%', sub: pool.aprUnread ? undefined : pool.aprDisclaimer },
    // An expired window reads "Ended", never a frozen "0d left" (see lib/season.ts).
    { l: 'Season', v: season.shortLabel, sub: season.phase === 'ended' ? `${CURRENT_SEASON.name}, closed` : CURRENT_SEASON.name, art: pageArt('farm-stats', 3), pos: 'center 30%' },
  ];

  return (
    <m.div
      className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mb-10"
      variants={staggerContainer(0.08, 0.05)}
      initial="hidden"
      animate="show"
    >
      {items.map((s) => (
        // Outer motion wrapper owns the cascade entrance so the tile's CSS
        // `card-hover` transform (translateY/scale on :hover) is never overridden
        // by an inline framer transform.
        <m.div key={s.l} variants={staggerItem}>
          {/* The pointer's light over the tile's art and under its panel (data-fx-surface); the art drifts
              with the scroll inside the tile (styles/fx-earn-farm.css §4). */}
          <div className="relative overflow-hidden rounded-xl glass-card-animated card-hover" style={{ border: '1px solid var(--color-purple-75)' }} data-fx-surface="">
            <div className="absolute inset-0" data-fx-earn-farm-parallax="">
              <img src={s.art.src} {...artImgProps(s.art.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(s.art, s.pos)} />
            </div>
            {/* Semi-transparent content panel — art bleeds through while kyle-green text stays readable. */}
            <div className="relative z-10 m-2 md:m-3 rounded-lg p-3 md:p-4 pt-6 pb-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <p className="text-[11px] uppercase tracking-wider label-pill mb-2 flex items-center gap-1.5" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{s.l}{s.l === 'TOWELI Price' && <PulseDot size={5} />}</p>
            <div className="flex items-center gap-2">
              <p className="stat-value text-2xl" style={{ color: '#22c55e', textShadow: '0 1px 8px rgba(0,0,0,0.95)' }}><CountUpText value={s.v} /></p>
              {s.l === 'TOWELI Price' && priceData.length > 1 && (
                <Sparkline data={priceData} width={48} height={18} />
              )}
              {s.l === 'TOWELI Price' && !!priceError && priceData.length === 0 && (
                <span className="text-[10px]" style={{ color: '#22c55e', textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Price data unavailable</span>
              )}
            </div>
            {s.sub && <p className="text-[11px] mt-1" style={{ color: '#22c55e', textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>{s.sub}</p>}
            </div>
          </div>
        </m.div>
      ))}
    </m.div>
  );
}
