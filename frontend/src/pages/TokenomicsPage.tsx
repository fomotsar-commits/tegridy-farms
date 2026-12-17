import { m } from 'framer-motion';
import { usePoolData } from '../hooks/usePoolData';
import { useTOWELIPrice } from '../contexts/PriceContext';
import { pageArt, artStyle } from '../lib/artConfig';
import {
  TOWELI_ADDRESS, TEGRIDY_STAKING_ADDRESS, SWAP_FEE_ROUTER_ADDRESS,
  REVENUE_DISTRIBUTOR_ADDRESS,
  REFERRAL_SPLITTER_ADDRESS, PREMIUM_ACCESS_ADDRESS, POL_ACCUMULATOR_ADDRESS,
  TREASURY_ADDRESS, ETHERSCAN_TOKEN, UNISWAP_BUY_URL, GECKOTERMINAL_URL,
  TOWELI_TOTAL_SUPPLY, isDeployed,
} from '../lib/constants';
import { formatNumber, shortenAddress } from '../lib/formatting';
import { CopyButton } from '../components/ui/CopyButton';
import { AnimatedCounter } from '../components/AnimatedCounter';
import { Sparkline } from '../components/Sparkline';
import { usePriceHistory } from '../hooks/usePriceHistory';
import { usePageTitle } from '../hooks/usePageTitle';
import { ArtImg } from '../components/ArtImg';
import { Tell } from '../components/ui/Tell';
import { artImgProps } from '../lib/artSrcSet';
import { FxLight } from '../components/fx';

// AUDIT R035: Split mirrors TOKENOMICS.md (source of truth) — 45 / LP Seed 30 /
// Treasury 10 / Community Emissions 10 / Team 5.
// Investors 0% omitted from the pie. Distinct fills so the legend reads.
// HONESTY PASS 2026-06-11: there is no on-chain vesting contract for the team
// allocation — the label must say so instead of implying enforced vesting.
//
// Every figure here is the ALLOCATION POLICY fixed at launch. Nothing on this
// chart is read from chain, and the 45% slice in particular was labelled
// "Circulating", which is the one word on the chart a reader takes for a live
// measurement — a share of a policy pie cannot tell you how many tokens are
// actually in public hands right now. Renamed to the thing the policy sets, and
// the caption below states the limit rather than leaving it to be inferred.
export const SUPPLY_DATA = [
  { name: 'Public allocation at launch', value: 45, color: '#ffb237' },
  { name: 'LP Seed', value: 30, color: '#ff4ea3' },
  { name: 'Treasury', value: 10, color: '#8b5cf6' },
  { name: 'Community', value: 10, color: '#22c55e' },
  { name: 'Team (locked by policy — on-chain vesting pending)', value: 5, color: '#3b82f6' },
];

/** Stated wherever the pie is stated. Kept beside the data so an edit to one is
 *  visibly an edit to the other. */
export const SUPPLY_BASIS_NOTE =
  'Allocation policy fixed at launch (TOKENOMICS.md). These shares are not read from chain and are not a live circulating-supply measurement.';

// Precomputed conic-gradient stops for a CSS donut. Replaces a Recharts
// ResponsiveContainer that collapsed to 0 width on the keyed route remount
// (the height fix in F50 wasn't enough — width="100%" still measured 0, so the
// pie rendered blank on prod / a slivered stub in dev). A CSS donut has zero
// measurement dependency, renders identically in dev+prod, and drops the chart
// lib from this view. Legend below carries the exact percentages.
const SUPPLY_CONIC = (() => {
  let acc = 0;
  return SUPPLY_DATA.map((d) => {
    const start = acc * 3.6;
    acc += d.value;
    return `${d.color} ${start}deg ${acc * 3.6}deg`;
  }).join(', ');
})();

// F388: dropped the per-row `live` flag — it had drifted (POLAccumulator was
// flagged live:false although it deployed in the relaunch). Live/Pending now
// derives solely from isDeployed(), which is the single source of truth.
const CONTRACTS = [
  { label: 'TOWELI Token', address: TOWELI_ADDRESS },
  { label: 'TegridyStaking', address: TEGRIDY_STAKING_ADDRESS },
  { label: 'SwapFeeRouter', address: SWAP_FEE_ROUTER_ADDRESS },
  { label: 'RevenueDistributor', address: REVENUE_DISTRIBUTOR_ADDRESS },
  { label: 'ReferralSplitter', address: REFERRAL_SPLITTER_ADDRESS },
  { label: 'PremiumAccess', address: PREMIUM_ACCESS_ADDRESS },
  { label: 'POLAccumulator', address: POL_ACCUMULATOR_ADDRESS },
];

export default function TokenomicsPage() {
  usePageTitle('Tokenomics', 'TOWELI token distribution, supply mechanics, and emission schedule.');
  const price = useTOWELIPrice();
  const pool = usePoolData();
  const priceHistory = usePriceHistory();
  const { history: priceData, error: priceError } = priceHistory;

  const rewardPerDay = Number.isFinite(parseFloat(pool.rewardRate)) ? parseFloat(pool.rewardRate) * 86400 : 0;
  const totalFunded = Number.isFinite(parseFloat(pool.totalRewardsFunded)) ? parseFloat(pool.totalRewardsFunded) : 0;
  // HONESTY PASS 2026-06-11: totalRewardsFunded is cumulative (never goes down),
  // so the old "funded ÷ rate" runway never counted down. The honest figures come
  // from the contract's own periodFinish clock (read in usePoolData).
  const rewardsRemaining = Number.isFinite(parseFloat(pool.rewardsRemaining)) ? parseFloat(pool.rewardsRemaining) : 0;
  const daysLeft = pool.secondsRemaining > 0 ? pool.secondsRemaining / 86400 : 0;

  return (
    <div className="-mt-14 relative min-h-screen">
      <div className="fixed inset-0 z-0">
        <ArtImg pageId="tokenomics" idx={0} fallbackPosition="center 25%" alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* Live light over the page's art: it only adds light (components/fx/FxLight.tsx). The
            layer is already fixed to the viewport, so the light fills it. The page's one. */}
        <FxLight variant="fill" strength={0.5} />
      </div>

      <div className="relative z-10 max-w-[1000px] mx-auto px-4 md:px-6 pt-32 pb-28 md:pb-12">
        <m.div className="mb-8" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="heading-luxury text-2xl md:text-3xl lg:text-4xl text-white tracking-tight mb-1" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }} data-fx-read-pages-title="">Tokenomics</h1>
          <p className="text-white text-[14px]" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>TOWELI token economics and protocol transparency</p>
        </m.div>

        {/* Token info */}
        {/* FX: the tiles arrive one after another on scroll (fx-stagger), each takes the pointer's
            light over its art (data-fx-surface), its art opens as it arrives, and a live figure
            glows each time it changes (styles/fx-read-pages.css). */}
        <m.div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-3 mb-10 fx-stagger" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
          {[
            { l: 'Token', v: 'TOWELI', art: pageArt('tokenomics', 1), pos: 'center 40%' },
            { l: 'Total Supply', v: `${TOWELI_TOTAL_SUPPLY / 1e9}B`, art: pageArt('tokenomics', 2), pos: 'center 30%' },
            { l: 'Price', v: price.priceInUsd > 0 ? undefined : '–', numVal: price.priceInUsd, decimals: price.priceInUsd < 0.01 ? 8 : 6, prefix: '$', showSparkline: true, art: pageArt('tokenomics', 3), pos: 'center 30%' },
            { l: 'FDV', v: price.priceInUsd > 0 ? undefined : '–', numVal: TOWELI_TOTAL_SUPPLY * price.priceInUsd, decimals: 2, prefix: '$', art: pageArt('tokenomics', 4), pos: 'center 20%' },
          ].map((i) => (
            <div key={i.l} className="relative overflow-hidden rounded-xl glass-card-animated" style={{ border: '1px solid var(--color-purple-75)' }} data-fx-surface="" data-fx-read-pages-iris="" data-fx-reveal="">
              <div className="absolute inset-0">
                <img src={i.art.src} {...artImgProps(i.art.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(i.art, i.pos)} />
              </div>
              {/* Keyed on the figure: a new price mounts a new layer, and the tile's edge glows once. */}
              {i.numVal !== undefined && (
                <span key={`fx-${i.numVal}`} aria-hidden="true" className="fx-read-pages-pulse absolute inset-0 pointer-events-none" />
              )}
              <div className="relative z-10 p-3 md:p-5 pt-8 pb-6">
              <p className="text-white text-[11px] uppercase tracking-wider label-pill mb-2">{i.l}</p>
              <div className="flex items-center gap-2">
                {i.v !== undefined ? (
                  <p className="stat-value text-2xl text-white">{i.v}</p>
                ) : (
                  <AnimatedCounter value={i.numVal!} prefix={i.prefix} decimals={i.decimals} nearest className="stat-value text-2xl text-white" />
                )}
                {i.showSparkline && priceData.length > 1 && (
                  <Sparkline data={priceData} width={48} height={18} />
                )}
                {i.showSparkline && priceError && priceData.length === 0 && (
                  <span className="text-white text-[10px]">Price data unavailable</span>
                )}
              </div>
              </div>
            </div>
          ))}
        </m.div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
          {/* Chart */}
          <m.div className="relative overflow-hidden rounded-xl glass-card-animated" style={{ border: '1px solid var(--color-purple-75)' }}
            initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} data-fx-surface="" data-fx-read-pages-iris="" data-fx-reveal="">
            <div className="absolute inset-0">
              <ArtImg pageId="tokenomics" idx={5} fallbackPosition="center 15%" alt="" loading="lazy" className="w-full h-full object-cover" />
            </div>
            <div className="relative z-10 m-2 md:m-3 rounded-lg p-4 md:p-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <h2 className="heading-luxury text-[15px] text-white mb-3">Supply Distribution</h2>
            <div className="w-full h-48 min-h-[192px] flex items-center justify-center">
              <m.div
                role="img"
                aria-label="TOWELI launch allocation policy — public allocation 45 percent, LP Seed 30 percent, Treasury 10 percent, Community 10 percent, Team 5 percent. Not a live circulating-supply measurement."
                className="rounded-full"
                initial={{ opacity: 0, rotate: -90, scale: 0.9 }}
                animate={{ opacity: 1, rotate: 0, scale: 1 }}
                transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
                // FX: a beam of light turns round the ring as it lands; the ring's own mask cuts it
                // to the ring (styles/fx-read-pages.css).
                data-fx-read-pages-donut=""
                style={{
                  width: 172,
                  height: 172,
                  background: `conic-gradient(${SUPPLY_CONIC})`,
                  WebkitMask: 'radial-gradient(circle 86px at center, transparent 0 56px, #000 57px)',
                  mask: 'radial-gradient(circle 86px at center, transparent 0 56px, #000 57px)',
                  boxShadow: '0 8px 28px rgba(0,0,0,0.45)',
                }}
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5 mt-2" data-fx-read-pages-legend="">
              {SUPPLY_DATA.map((d) => (
                <div key={d.name} className="flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full" style={{ backgroundColor: d.color }} />
                  <span className="text-white text-[11px]">{d.name} · {d.value}%</span>
                </div>
              ))}
            </div>
            <p className="text-white/70 text-[10px] leading-relaxed mt-3">{SUPPLY_BASIS_NOTE}</p>
            </div>
          </m.div>

          {/* Emissions */}
          <m.div className="relative overflow-hidden rounded-xl glass-card-animated" style={{ border: '1px solid var(--color-purple-75)' }}
            initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} data-fx-surface="" data-fx-read-pages-iris="" data-fx-reveal="">
            <div className="absolute inset-0">
              <ArtImg pageId="tokenomics" idx={6} alt="" loading="lazy" className="w-full h-full object-cover" />
            </div>
            <div className="relative z-10 m-2 md:m-3 rounded-lg p-4 md:p-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <h2 className="heading-luxury text-[15px] text-white mb-3">Emission Schedule</h2>
            <div className="space-y-3">
              {[
                // T18: `isDeployed` says the ADDRESS is real, not that the read
                // landed. Every row below used to print a confident "0 TOWELI"
                // for an RPC outage. Gate each on its own unread signal.
                { l: 'Rewards / Day', v: pool.isDeployed && !pool.rewardRateUnread ? `${formatNumber(rewardPerDay, 0)} TOWELI` : '–' },
                { l: 'Rewards / Second', v: pool.isDeployed && !pool.rewardRateUnread ? `${(parseFloat(pool.rewardRate) || 0).toFixed(4)} TOWELI` : '–' },
                { l: 'Funded (lifetime)', v: pool.isDeployed && !pool.rewardsFundedUnread ? `${formatNumber(totalFunded, 1)} TOWELI` : '–' },
                // "Period ended" is a CLAIM. It may only be made off a reserve
                // that was actually read and found empty (isDry), never off a
                // runway that is 0 because nothing could be read.
                { l: 'Emissions End In', v: !pool.isDeployed ? '–' : pool.isLoading ? '…' : daysLeft > 0 ? `~${Math.floor(daysLeft)} days` : pool.isDry ? 'Period ended' : '–' },
              ].map((r) => (
                <div key={r.l} className="flex items-center justify-between">
                  <span className="text-white text-[13px]">{r.l}</span>
                  <span className="stat-value text-[13px] text-white">{r.v}</span>
                </div>
              ))}
              <div className="pt-3 accent-divider" />
              <Tell className="pt-2" short="Rewards came from the reward pool. Swap fees go to the treasury, after referrals.">
                Staking rewards came from TOWELI put into the reward pool, never from new tokens. After a referral
                share, the venue&apos;s swap fee goes on chain to the venue&apos;s treasury, not to stakers.
              </Tell>
            </div>
            </div>
          </m.div>
        </div>

        {/* Community Treasury */}
        <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-8" style={{ border: '1px solid var(--color-purple-75)' }}
          initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} data-fx-surface="" data-fx-read-pages-iris="" data-fx-reveal="">
          <div className="absolute inset-0">
            <ArtImg pageId="tokenomics" idx={7} alt="" loading="lazy" className="w-full h-full object-cover" />
          </div>
          <div className="relative z-10 m-2 md:m-3 rounded-lg p-4 md:p-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <div className="flex items-center justify-between mb-3">
              <h2 className="heading-luxury text-[15px] text-white">The venue&apos;s treasury</h2>
              {/* HONESTY PASS 2026-06-11: link points at the actual treasury Safe,
                  not the staking contract. */}
              <a href={`https://etherscan.io/address/${TREASURY_ADDRESS}`} target="_blank" rel="noopener noreferrer"
                data-fx-magnet="" data-fx-sheen=""
                className="text-[11px] text-white/70 hover:text-white transition-colors">
                View on Etherscan &#8599;
              </a>
            </div>
            <Tell className="mb-3" short="A 2-of-2 Safe. Swap fees (after referrals), pool cut and opening fees go to it.">
              The treasury is a 2-of-2 Safe, rebuilt at the June 2026 relaunch. After a referral share, the venue&apos;s swap fee goes to it on-chain, and so do its pool cut and pool-opening fees. The staking emission stats below are held and paid by the staking contract, transparently on-chain.
            </Tell>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {/* HONESTY PASS 2026-06-11: "Rewards Remaining" now shows the true
                  remaining pool (rewardRate × time to periodFinish) instead of the
                  cumulative totalRewardsFunded, and the runway counts down off the
                  contract's own periodFinish clock. */}
              <div className="rounded-lg p-3" style={{ background: 'var(--color-purple-75)', border: '1px solid var(--color-purple-75)' }}>
                <p className="text-[10px] uppercase tracking-wider label-pill mb-0.5" style={{ color: '#22c55e', textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Rewards Remaining</p>
                {/* STAKING_LOOK §2.2: an EMPTY reserve is a real 0; '–' means unread. */}
                <p className="stat-value text-[13px]" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{rewardsRemaining > 0 ? `${formatNumber(rewardsRemaining, 1)} TOWELI` : pool.isDry ? '0 TOWELI' : '–'}</p>
              </div>
              <div className="rounded-lg p-3" style={{ background: 'var(--color-purple-75)', border: '1px solid var(--color-purple-75)' }}>
                <p className="text-[10px] uppercase tracking-wider label-pill mb-0.5" style={{ color: '#22c55e', textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Emission Rate</p>
                {/* §2.2: the configured rate emits NOTHING while the reserve is empty.
                    T18: and an unread rate is not "0.00 / day" — it is unknown. */}
                <p className="stat-value text-[13px]" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{pool.isDry ? '0.00 / day — reserve empty' : pool.rewardRateUnread ? '–' : `${((parseFloat(pool.rewardRate) || 0) * 86400).toFixed(2)} / day`}</p>
              </div>
              <div className="rounded-lg p-3" style={{ background: 'var(--color-purple-75)', border: '1px solid var(--color-purple-75)' }}>
                <p className="text-[10px] uppercase tracking-wider label-pill mb-0.5" style={{ color: '#22c55e', textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Ends In</p>
                <p className="stat-value text-[13px]" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{daysLeft > 0 ? `${daysLeft.toFixed(0)} days` : pool.isDry ? '0 days — reserve empty' : '–'}</p>
              </div>
            </div>
          </div>
        </m.div>

        {/* Contracts */}
        <m.div className="relative overflow-hidden rounded-xl glass-card-animated mb-8" style={{ border: '1px solid var(--color-purple-75)' }}
          initial={{ opacity: 0, y: 10 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} data-fx-surface="" data-fx-read-pages-iris="" data-fx-reveal="">
          <div className="absolute inset-0">
            <ArtImg pageId="tokenomics" idx={8} alt="" loading="lazy" className="w-full h-full object-cover" />
          </div>
          <div className="relative z-10 m-2 md:m-3 rounded-lg p-4 md:p-5" style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)', border: '1px solid rgba(255,255,255,0.08)' }}>
            <h2 className="heading-luxury text-[15px] text-white mb-3">Contracts</h2>
            <div className="space-y-1.5">
              {CONTRACTS.map((c) => {
                const deployed = isDeployed(c.address);
                return (
                  <div key={c.label} className="rounded-lg p-3 flex items-center justify-between flex-wrap gap-2"
                    style={{ background: 'var(--color-purple-75)', border: '1px solid var(--color-purple-75)', opacity: deployed ? 1 : 0.6 }}>
                    <div className="flex items-center gap-2">
                      <span className="text-white text-[13px]">{c.label}</span>
                      {deployed ? (
                        <span className="badge badge-success text-[9px]">Live</span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold" style={{ background: 'var(--color-purple-75)', color: '#000000' }}>Pending</span>
                      )}
                    </div>
                    {deployed ? (
                      <CopyButton text={c.address} display={shortenAddress(c.address, 6)}
                        className="font-mono text-[11px] text-white" />
                    ) : (
                      <span className="text-white text-[11px]">Not yet deployed</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </m.div>

        {/* Links */}
        {/* FX: the doors arrive one after another (fx-stagger), lean toward the pointer and take a
            blade of light on hover. Each leaves the site; none is a money action here. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 fx-stagger">
          {[
            { href: UNISWAP_BUY_URL, label: 'Trade on Uniswap' },
            { href: ETHERSCAN_TOKEN, label: 'Etherscan' },
            { href: GECKOTERMINAL_URL, label: 'GeckoTerminal' },
          ].map((l) => (
            <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer"
              data-fx-magnet="" data-fx-sheen=""
              className="rounded-xl p-3.5 flex items-center justify-between group"
              style={{ background: 'rgba(6,12,26,0.82)', border: '1px solid var(--color-purple-75)', backdropFilter: 'blur(8px)' }}>
              <span className="text-white/80 text-[13px] group-hover:text-white transition-colors">{l.label}</span>
              <span className="text-white/80 text-[12px] group-hover:text-white transition-colors">→</span>
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
