import { m } from 'framer-motion';
import { useAccount } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { usePremiumAccess } from '../hooks/usePremiumAccess';
import { useRevenueStats } from '../hooks/useRevenueStats';
import { PREMIUM_ACCESS_ADDRESS, CHAIN_ID, isDeployed } from '../lib/constants';
import { usePageTitle } from '../hooks/usePageTitle';
import { getTxUrl } from '../lib/explorer';
import { ArtImg } from '../components/ArtImg';
import { CardArt } from '../components/ui/CardArt';
import { FeatureNotDeployed } from '../components/ui/FeatureNotDeployed';
import { GOLD_CARD_SUBHEAD, REVENUE_SHARING_SUBHEAD } from '../lib/premiumBenefits';

// Card art on this page: premium:3-5 notices, 6-7 stat tiles, 12 notice, 13 the retired notice,
// 17-20 the rest. Each slot count is the list's length, so idx wraps if it grows.
const STAT_ART_SLOTS = 4;

// The Gold Card's words live in lib/premiumBenefits.ts. It is no longer sold (2026-11-28): it
// carried no share of swap fees, which go to the treasury Safe, and nothing on the site needs it.

/* Shimmer skeleton block */
function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded bg-white/10 ${className}`} />
  );
}

/* Block explorer tx link */
function TxLink({ hash }: { hash: string }) {
  // F390: revenue/claim txs are mainnet — pin the canonical chain so the link
  // never resolves to a wrong-chain explorer when the wallet is elsewhere.
  return (
    <a
      href={getTxUrl(CHAIN_ID, hash)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-[12px] font-mono hover:underline"
      style={{ color: '#d4a017' }}
    >
      Tx: {hash.slice(0, 8)}...{hash.slice(-6)} &#8599;
    </a>
  );
}

export default function PremiumPage() {
  usePageTitle('Gold Card', 'The Gold Card is no longer sold. A holder can end it here and get back the TOWELI for the time left.');
  const { address } = useAccount();
  const premium = usePremiumAccess();
  const revenue = useRevenueStats();
  const isLoading = premium.isDataLoading;
  const hasError = premium.isDataError || revenue.isDataError;
  const errorMsg = premium.dataError?.message || revenue.dataError?.message || 'Failed to load contract data';

  // ⚠ THIS BRANCH IS UNREACHABLE TODAY, and the comment that used to sit here said
  // the opposite. PremiumAccess IS deployed and wired —
  // PREMIUM_ACCESS_ADDRESS is 0x9DC2675B2017687dD9768C63D15f0aD5194Fa3f5
  // (constants.ts), un-gated 2026-07-21 — so isDeployed() is true and the page always
  // renders the live flow below.
  //
  // Kept, not deleted: it is the correct fallback if the address is ever zeroed again,
  // and a page that renders a subscribe button against 0x0 is the failure it prevents.
  // What was wrong was the comment asserting it as the CURRENT state.
  if (!isDeployed(PREMIUM_ACCESS_ADDRESS)) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="premium" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        </div>
        <div className="relative z-10 max-w-[1000px] mx-auto px-4 md:px-6 pt-32 pb-28 md:pb-16">
          <FeatureNotDeployed
            pageId="premium"
            idx={0}
            title="Gold Card isn't live yet"
            subtitle="Premium memberships return once the PremiumAccess contract is deployed for the relaunch."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="-mt-14 relative min-h-screen">
      {/* Art background */}
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="premium" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
      </div>

      <div className="relative z-10 max-w-[1000px] mx-auto px-4 md:px-6 pt-32 pb-28 md:pb-16">
        {/* Hero */}
        <m.div className="text-center mb-12" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
          <div className="inline-block mb-4">
            {/* Gold Card brand glyph. Replaces a stray art-studio photo override
                (premium:1 → IMG_0177) that rendered as a random photo here. */}
            <div className="w-20 h-20 mx-auto rounded-2xl overflow-hidden flex items-center justify-center" style={{
              border: '2px solid #d4a017',
              boxShadow: '0 0 30px rgba(212,160,23,0.3), 0 0 60px rgba(212,160,23,0.1)',
              background: 'linear-gradient(135deg, #1a1206 0%, #2a1d08 100%)',
            }}>
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none" role="img" aria-label="Gold Card" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="goldCardGrad" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#f4d27a" />
                    <stop offset="0.5" stopColor="#d4a017" />
                    <stop offset="1" stopColor="#b8892e" />
                  </linearGradient>
                </defs>
                {/* card body */}
                <rect x="2" y="5" width="20" height="14" rx="2.5" fill="url(#goldCardGrad)" />
                {/* magstripe */}
                <rect x="2" y="8" width="20" height="2.2" fill="#0a0a0f" opacity="0.55" />
                {/* chip */}
                <rect x="5" y="12.2" width="3.4" height="2.6" rx="0.6" fill="#0a0a0f" opacity="0.5" />
                {/* number line */}
                <rect x="10" y="13" width="8.5" height="1.1" rx="0.55" fill="#0a0a0f" opacity="0.35" />
                {/* premium star */}
                <path d="M18 3.2l.55 1.32 1.43.11-1.09.93.34 1.4L18 6.2l-1.23.76.34-1.4-1.09-.93 1.43-.11z" fill="#f4d27a" />
              </svg>
            </div>
          </div>
          <h1 className="heading-luxury text-2xl md:text-4xl lg:text-5xl text-white tracking-tight mb-3">
            Gold <span style={{ color: '#d4a017' }}>Card</span>
          </h1>
          <p className="text-white text-base md:text-lg max-w-lg mx-auto">
            {GOLD_CARD_SUBHEAD}
          </p>
        </m.div>

        {/* Fix #2: Wallet-disconnected prompt */}
        {!address && (
          <m.div className="relative isolate mb-8 rounded-xl p-6 text-center"
            initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
            style={{
              background: 'linear-gradient(135deg, var(--color-purple-12) 0%, var(--color-purple-04) 100%)',
              border: '1px solid var(--color-purple-25)',
            }}>
            <CardArt pageId="premium" idx={3} />
            <div className="text-white text-[14px] font-semibold mb-2">Connect your wallet to get started</div>
            <p className="text-white text-[12px] mb-4">Connect to see your Gold Card, or to end it and get back the TOWELI for the time left.</p>
            <div className="flex justify-center">
              <ConnectButton />
            </div>
          </m.div>
        )}

        {/* Fix #4: Error state */}
        {hasError && address && (
          <m.div className="relative isolate mb-8 rounded-xl p-4 text-center"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            style={{
              background: 'rgba(239,68,68,0.1)',
              border: '1px solid rgba(239,68,68,0.3)',
            }}>
            <CardArt pageId="premium" idx={4} />
            <div className="text-red-400 text-[13px] font-semibold mb-1">Error Loading Data</div>
            <div className="text-white text-[12px]">{errorMsg.split('\n')[0] ?? errorMsg}</div>
            <button onClick={() => { premium.refetch(); revenue.refetch(); }}
              className="mt-2 text-[12px] font-semibold px-3 py-1 rounded-lg"
              style={{ background: 'rgba(239,68,68,0.15)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.3)' }}>
              Retry
            </button>
          </m.div>
        )}

        {/* Status Banner */}
        {premium.hasPremium && (
          <m.div className="relative isolate mb-8 rounded-xl p-4 text-center"
            initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
            style={{
              background: 'linear-gradient(135deg, rgba(212,160,23,0.15) 0%, rgba(212,160,23,0.05) 100%)',
              border: '1px solid rgba(212,160,23,0.3)',
            }}>
            <CardArt pageId="premium" idx={5} />
            <div className="text-[13px] font-semibold" style={{ color: '#d4a017' }}>
              {premium.subscriptionUnread ? '\u{1F451} GOLD CARD ACTIVE' : premium.isLifetime ? '\u{1F451} LIFETIME GOLD CARD ACTIVE' : '\u{1F451} GOLD CARD ACTIVE'}
            </div>
            {/* An unread subscription must not delete the renewal prompt — that
                line is the only thing telling a monthly subscriber to renew
                before their access lapses. Say we could not read it. */}
            {premium.subscriptionUnread && (
              <p className="text-[12px] mt-1" style={{ color: '#FFD37C' }}>
                Term details could not be read &mdash; if you are on a monthly plan, check your renewal date before it lapses.
              </p>
            )}
            {!premium.subscriptionUnread && !premium.isLifetime && premium.daysRemaining > 0 && (
              <>
                <div className="text-white text-[12px] mt-1">
                  {premium.daysRemaining} days remaining
                </div>
                <p className="text-white text-[12px] mt-3 mb-2">
                  End it now and the contract pays back the TOWELI you paid, in proportion to the time left.
                </p>
                <button onClick={premium.cancelSubscription}
                  disabled={premium.isPending || premium.isConfirming}
                  className="px-5 py-2.5 rounded-lg text-[13px] font-semibold"
                  style={{ background: 'linear-gradient(135deg, #d4a017 0%, #b8892e 100%)', color: '#0a0a0f' }}>
                  {premium.isPending ? 'Confirm in your wallet...' : premium.isConfirming ? 'Ending it...' : 'End it and get the TOWELI back'}
                </button>
              </>
            )}
            {premium.isLifetime && (
              <div className="text-white text-[12px] mt-1">JBAC NFT holder — permanent access</div>
            )}
          </m.div>
        )}

        {/* Stats Row */}
        <m.div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-10"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.15 }}>
          {/* Fix #3: Loading skeletons for stats */}
          {isLoading ? (
            <>
              {[1, 2].map((i) => (
                <div key={i} className="glass-card p-3 text-center">
                  <Skeleton className="h-3 w-20 mx-auto mb-2" />
                  <Skeleton className="h-5 w-24 mx-auto" />
                </div>
              ))}
            </>
          ) : (
            [
              // A figure only where the read landed: a visitor with no wallet never asks, and an
              // unasked read is no more a zero than a failed one (usePremiumAccess statsKnown).
              { label: 'Active Subscribers', value: premium.statsKnown ? premium.totalSubscribers.toString() : '—' },
              { label: 'Total Revenue', value: !premium.statsKnown ? '—' : premium.totalRevenueFormatted > 0 ? `${premium.totalRevenueFormatted.toLocaleString()} TOWELI` : '0' },
            ].map((s, i) => (
              <div key={s.label} className="relative isolate glass-card p-3 text-center">
                <CardArt pageId="premium" idx={6 + (i % STAT_ART_SLOTS)} />
                <div className="text-white text-[11px] uppercase tracking-wider label-pill mb-1">{s.label}</div>
                <div className="stat-value text-white text-[14px]">{s.value}</div>
              </div>
            ))
          )}
        </m.div>

        {/* MEMBERSHIP UNREAD — not the same fact as "no membership".
            `hasPremium` collapses to false on a failed read, and one failed
            entry does not set isDataError, so without this the page hid the
            gold-card banner and rendered the whole sales section below to
            someone who may already hold LIFETIME access. */}
        {premium.premiumUnread && (
          <div className="relative isolate mb-8 rounded-xl p-4 text-center" style={{ background: 'rgba(240,178,107,0.08)', border: '1px solid rgba(240,178,107,0.35)' }}>
            <CardArt pageId="premium" idx={12} />
            <p className="text-[13px]" style={{ color: '#f0b26b' }}>
              We could not read your Gold Card just now. This is not a statement that you have none:
              retry in a moment.
            </p>
          </div>
        )}

        {/* Retired 2026-11-28: no paid benefit was left. The contract still holds a holder's
            escrow, which the banner above refunds; it sells nothing from this page. */}
        <m.div className="relative isolate mb-10 rounded-xl p-5" initial={{ opacity: 0, y: 15 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}
          style={{ background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(212,160,23,0.3)' }}>
          <CardArt pageId="premium" idx={13} />
          <h2 className="heading-luxury text-xl text-white tracking-tight mb-1">The Gold Card is no longer sold</h2>
          <p className="text-white text-[12px] leading-relaxed">
            It paid no ETH, and nothing on this site needs it, so the venue stopped selling it on 28 November 2026.
            If you hold a paid term, end it above to get back the TOWELI for the time it has left.
          </p>
        </m.div>

        {/* Revenue Sharing Section */}
        <m.div className="mb-10" initial={{ opacity: 0, y: 15 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
          <h2 className="heading-luxury text-xl text-white tracking-tight mb-1">Revenue Sharing</h2>
          <p className="text-white text-[12px] mb-5">
            {REVENUE_SHARING_SUBHEAD}
          </p>

          {revenue.isDataLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="glass-card p-4">
                  <Skeleton className="h-3 w-24 mb-2" />
                  <Skeleton className="h-6 w-20 mb-1" />
                  <Skeleton className="h-3 w-16" />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="relative isolate glass-card p-4">
                <CardArt pageId="premium" idx={18} />
                <div className="text-white text-[11px] uppercase tracking-wider label-pill mb-1">Paid to Stakers</div>
                <div className="stat-value text-white text-lg">{revenue.globalUnread ? '–' : `${revenue.totalDistributed.toFixed(4)} ETH`}</div>
                <div className="text-white text-[11px] mt-1">{revenue.globalUnread ? '–' : `${revenue.epochCount} epochs`}</div>
              </div>
              <div className="relative isolate glass-card p-4">
                <CardArt pageId="premium" idx={19} />
                <div className="text-white text-[11px] uppercase tracking-wider label-pill mb-1">Your Pending</div>
                <div className="stat-value text-lg" style={{ color: revenue.pendingRevenue > 0 ? '#22c55e' : 'rgba(255,255,255,1)' }}>
                  {(revenue.pendingRevenue ?? 0).toFixed(6)} ETH
                </div>
                {revenue.pendingRevenueBig > 0n ? (
                  <>
                    <button onClick={revenue.claimRevenue}
                      disabled={revenue.isPending || revenue.isConfirming}
                      className="mt-2 text-[12px] font-semibold px-3 py-1 rounded-lg"
                      style={{ background: 'rgba(34,197,94,0.15)', color: '#22c55e', border: '1px solid rgba(34,197,94,0.3)' }}>
                      {revenue.isPending ? 'Confirming...' : 'Claim ETH'}
                    </button>
                    {/* Fix #6: Revenue claim tx hash */}
                    {revenue.hash && revenue.isSuccess && (
                      <div className="mt-2">
                        <TxLink hash={revenue.hash} />
                      </div>
                    )}
                  </>
                ) : (
                  <div className="text-white text-[11px] mt-1">No pending revenue</div>
                )}
              </div>
              <div className="relative isolate glass-card p-4">
                <CardArt pageId="premium" idx={20} />
                <div className="text-white text-[11px] uppercase tracking-wider label-pill mb-1">Referral Earnings</div>
                <div className="stat-value text-lg" style={{ color: revenue.referralPending > 0 ? '#22c55e' : 'rgba(255,255,255,1)' }}>
                  {(revenue.referralPending ?? 0).toFixed(6)} ETH
                </div>
                <div className="text-white text-[11px] mt-1">{revenue.referredCount} referrals</div>
                {revenue.referralPendingBig > 0n && (
                  <>
                    <button onClick={revenue.claimReferralRewards}
                      disabled={revenue.isPending || revenue.isConfirming}
                      className="mt-2 text-[12px] font-semibold px-3 py-1 rounded-lg"
                      style={{ background: 'rgba(34,197,94,0.15)', color: '#22c55e', border: '1px solid rgba(34,197,94,0.3)' }}>
                      {revenue.isPending ? 'Confirming...' : 'Claim Referral ETH'}
                    </button>
                    {revenue.hash && revenue.isSuccess && (
                      <div className="mt-2">
                        <TxLink hash={revenue.hash} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </m.div>

        {/* Contract Link */}
        <div className="text-center">
          <a href={`https://etherscan.io/address/${PREMIUM_ACCESS_ADDRESS}`} target="_blank" rel="noopener noreferrer"
            className="text-white/70 text-[11px] hover:text-white transition-colors font-mono">
            Contract: {PREMIUM_ACCESS_ADDRESS.slice(0, 6)}...{PREMIUM_ACCESS_ADDRESS.slice(-4)} &#8599;
          </a>
        </div>
      </div>
    </div>
  );
}
