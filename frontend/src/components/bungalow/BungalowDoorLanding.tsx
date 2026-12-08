import { Link } from 'react-router-dom';
import type { Bungalow } from '../../lib/bungalows';
import {
  OPEN_BUNGALOWS_EVENT,
  OPEN_LOT_HERO,
  bungalowExplorerUrl,
  bungalowScanRoute,
  bungalowTradeRoute,
} from '../../lib/bungalows';
import { isSolanaSwapLive } from '../../lib/solana';
import { usePageTitle } from '../../hooks/usePageTitle';
import { CopyButton } from '../ui/CopyButton';
import { shortenAddress } from '../../lib/formatting';
import { artImgProps } from '../../lib/artSrcSet';
import { ArtImg } from '../ArtImg';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { FxLight } from '../fx';
import { HeatCard } from './HeatCard';
import { BungalowMarket } from './BungalowMarket';

const CHAIN_LABEL: Record<Bungalow['chain'], string> = {
  ethereum: 'Ethereum',
  base: 'Base',
  solana: 'Solana',
  tbd: 'TBD',
};

/**
 * A settled bungalow's front-door landing — what memetics.finance/<slug>
 * renders while the slot is not yet `live` (no community art drop).
 *
 * Before this page existed, a settled door rendered the venue homepage under
 * whatever skin was active: a PEPE holder arriving at /pepe met TOWELI (or
 * BAYLA) branding and not one string about their token. This page is the
 * registry made visible: plaque, contract, trade route, scanner, heat — all
 * from rails that already exist. It fabricates nothing: the skin itself
 * stays closed until the community brings its art, and the page says so.
 *
 * Honesty rules:
 *  - Registry facts only — no market numbers, no partnership claims, no
 *    yield anything. The island's own status word and plaque line ARE the
 *    copy.
 *  - A Dexscreener link is labeled "Chart", never "Trade" (it is an info
 *    page, and two residents had no indexed pair at all on 2026-08-25).
 *  - The scanner reads all three island chains (Base via the erc20scan
 *    route's Blockscout leg, since 2026-08-28) — the Scan link carries the
 *    explicit chain so a Base token is never wrong-chain-scanned.
 *  - Nothing here asks for a wallet signature.
 */
export function BungalowDoorLanding({ bungalow }: { bungalow: Bungalow }) {
  const hasToken = Boolean(bungalow.address);
  // The island's own lot label; it numbers its lots after its bungalows.
  const lot = OPEN_LOT_HERO.heroLine;
  usePageTitle(
    hasToken ? `${bungalow.symbol} on Jungle Bay Island` : 'Jungle Bay Island',
    hasToken
      ? `${bungalow.name} has a bungalow on Jungle Bay Island — ${bungalow.tagline} Contract, trade route and held-time heat, on ${CHAIN_LABEL[bungalow.chain]}.`
      : lot,
  );
  const explorer = bungalowExplorerUrl(bungalow);
  const trade = bungalowTradeRoute(bungalow, isSolanaSwapLive());
  const scanRoute = bungalowScanRoute(bungalow);
  const accent = bungalow.accent ?? 'var(--color-kyle)';

  return (
    <div className="relative min-h-screen">
      {/* Classic art backdrop — the bungalow's OWN art arrives with its drop;
          until then the island's classic pieces hold the wall. */}
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        {hasToken ? (
          <ArtImg pageId="bungalow-door" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        ) : (
          // The open lot's own picture, whatever skin is stored, fetched first: its static
          // frame and its fallback (LotFrame) paint the same one, so the swap changes nothing.
          <img
            src={OPEN_LOT_HERO.heroArt}
            {...artImgProps(OPEN_LOT_HERO.heroArt, 'eager')}
            alt=""
            width={1200}
            height={800}
            fetchPriority="high"
            decoding="async"
            className="w-full h-full object-cover"
            style={{ objectPosition: OPEN_LOT_HERO.heroPosition }}
          />
        )}
        <div className="absolute inset-0" style={{ background: 'rgba(6,12,26,0.62)' }} />
        {/* Live light over the wall's art and its scrim: it only adds light (components/fx/FxLight.tsx).
            The landing's one; nothing else on it draws one. */}
        <FxLight variant="fill" strength={0.5} />
      </div>
      {/* The plaque's place (6rem down, the whole column, the eyebrow above the heading)
          is what the lot's frame holds: LOT_FRAME in scripts/render-bungalow-doors.mjs. */}
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-10 pb-16">
        {/* The plaque */}
        <div className="mb-8">
          <p className="text-white/70 text-[11px] uppercase tracking-[0.2em] mb-2">
            Jungle Bay Island · {bungalow.status}
          </p>
          <h1 className="heading-luxury text-[clamp(1.25rem,7.4vw,1.875rem)] md:text-6xl text-white leading-[1.1] tracking-tight mb-3">
            {hasToken ? `${bungalow.symbol}.` : OPEN_LOT_HERO.heroTitle}{' '}
            <br />
            <span className="text-white">{hasToken ? 'This bungalow is settled.' : lot}</span>
          </h1>
          <p className="text-white/85 text-[15px] max-w-lg leading-relaxed">
            {hasToken ? (
              <>
                {bungalow.tagline}{' '}
                Contract, trade route and heat below.
              </>
            ) : (
              // The island's harbor heading, linked to the harbor itself.
              <a
                href="https://memetics.wtf/#p-harbor"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="How a community gets a bungalow here. (opens in new tab)"
                className="underline underline-offset-2 text-white hover:text-white/80"
              >
                How a community gets a bungalow here.
              </a>
            )}
          </p>
        </div>

        {hasToken && (
          <div className="fx-stagger grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Contract + live surfaces. data-fx-surface: the pointer's light lands over its own veil. */}
            <div className="relative isolate overflow-hidden rounded-2xl glass-card-animated" data-fx-surface="" style={{ border: '1px solid var(--color-purple-75)' }}>
              <CardArt pageId="bungalow-door" idx={2} scrim="transparent" />
              <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.82)' }} />
              <div className="relative z-10 p-6">
                <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: accent }}>Live today</p>
                <div className="flex flex-wrap items-center gap-3 mb-4">
                  {trade && ('to' in trade ? (
                    <Link to={trade.to} className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center">
                      Trade {bungalow.symbol}
                    </Link>
                  ) : (
                    <a
                      href={trade.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${trade.kind === 'chart' ? 'Chart for' : 'Trade'} ${bungalow.symbol} (opens in new tab)`}
                      className="btn-primary px-6 py-2.5 text-[13px] inline-block text-center"
                    >
                      {trade.kind === 'chart' ? `${bungalow.symbol} chart ↗` : `Trade ${bungalow.symbol} ↗`}
                    </a>
                  ))}
                  {scanRoute && (
                    <Link to={scanRoute} data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-6 py-2.5 text-[13px]">
                      Scan {bungalow.symbol}
                    </Link>
                  )}
                  {(bungalow.pools ?? []).map((p) => (
                    <a key={p.url} href={p.url} target="_blank" rel="noopener noreferrer"
                      aria-label={`${p.label} (opens in new tab)`}
                      data-fx-magnet="" data-fx-sheen=""
                      className="btn-secondary px-6 py-2.5 text-[13px]">
                      {p.label} ↗
                    </a>
                  ))}
                  {bungalow.community && (
                    <a href={bungalow.community.url} target="_blank" rel="noopener noreferrer"
                      aria-label={`${bungalow.name}'s community home (opens in new tab)`}
                      data-fx-magnet="" data-fx-sheen=""
                      className="btn-secondary px-6 py-2.5 text-[13px]">
                      {bungalow.community.label} ↗
                    </a>
                  )}
                </div>
                <div className="inline-flex items-center gap-3 flex-wrap rounded-lg p-3" style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid var(--color-kyle-40)' }}>
                  <span className="text-[10px] uppercase tracking-wider" style={{ color: accent }}>
                    {bungalow.symbol} · {CHAIN_LABEL[bungalow.chain]}
                  </span>
                  <CopyButton text={bungalow.address!} display={shortenAddress(bungalow.address!, 6)} className="font-mono text-[12px]" style={{ color: 'var(--color-kyle)' }} />
                  {explorer && (
                    <a href={explorer} target="_blank" rel="noopener noreferrer" aria-label="View token on block explorer (opens in new tab)" className="text-[11px] underline underline-offset-2 text-white/70 hover:text-white">
                      explorer ↗
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* The art-drop invitation: decorative, so it tilts with the pointer, and its own art layer
                takes the pointer's light over its veil (styles/fx.css). */}
            <div className="relative overflow-hidden rounded-2xl glass-card-animated" data-fx-surface="" data-fx-tilt="" style={{ border: '1px solid var(--color-purple-75)' }}>
              <div className="absolute inset-0">
                <ArtImg pageId="bungalow-door" idx={1} alt="" loading="lazy" className="w-full h-full object-cover" />
              </div>
              <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.8)' }} />
              <div className="relative z-10 p-6">
                <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: accent }}>The skin</p>
                <h2 className="heading-luxury text-xl text-white mb-3">Opens with the art drop</h2>
                <p className="text-white/85 text-[13px] leading-relaxed">
                  Every live bungalow dresses this whole venue in its community&apos;s art.
                </p>
                <FinePrint className="mt-1">
                  <p>
                    15–30 pieces and a blessing is all it takes. Until {bungalow.name}&apos;s
                    people bring theirs, the classic island art holds the wall and this address
                    keeps working exactly as it does today.
                  </p>
                  <p>
                    See the living demo: the{' '}
                    <Link to="/bayla" className="underline underline-offset-2 text-white hover:text-white/80">
                      BAYLA bungalow
                    </Link>{' '}
                    is a full token-first home — hero, farm, gallery wing, the works.
                  </p>
                </FinePrint>
              </div>
            </div>
          </div>
        )}

        {/* Live market facts — chart, stat strip and trade tape read straight
            off the token's primary pool (registry `market`; the tape rides
            inside BungalowMarket). Self-hides when no indexed pool exists,
            which is the honest state. */}
        {hasToken && (
          <div className="mt-6">
            <BungalowMarket bungalow={bungalow} />
          </div>
        )}

        {/* Held-time heat — the island's whole thesis, works for any wallet. */}
        {hasToken && <HeatCard />}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(OPEN_BUNGALOWS_EVENT))}
            data-fx-magnet=""
            data-fx-sheen=""
            className="btn-secondary px-6 py-2.5 text-[13px]"
          >
            🏝️ Browse the island
          </button>
          <Link to="/" data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-6 py-2.5 text-[13px] inline-block text-center">
            Enter the venue
          </Link>
        </div>
      </div>
    </div>
  );
}
