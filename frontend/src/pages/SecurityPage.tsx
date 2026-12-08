import { useMemo } from 'react';
import { m } from 'framer-motion';
import { Link } from 'react-router-dom';
import { heatLaunchFloor } from '../lib/heat/heatGateConfig';
import { pageArt, artStyle, type ArtPiece } from '../lib/artConfig';
import { usePageTitle } from '../hooks/usePageTitle';
import { useSourceVerification } from '../hooks/useSourceVerification';
import { VerifiedBadge } from '../components/ui/VerifiedBadge';
import { ArtImg } from '../components/ArtImg';
import { CardArt } from '../components/ui/CardArt';
import { CopyButton } from '../components/ui/CopyButton';
import {
  TEGRIDY_STAKING_ADDRESS,
  TEGRIDY_FACTORY_ADDRESS,
  TEGRIDY_ROUTER_ADDRESS,
  TEGRIDY_NFT_POOL_FACTORY_ADDRESS,
  TREASURY_ADDRESS,
  SOURCE_URL,
  isDeployed,
} from '../lib/constants';
import { GONDI_LOAN_ADDRESS } from '../lib/gondi/loanOffer.js';
import { artImgProps } from '../lib/artSrcSet';
import { FxLight } from '../components/fx';

const fade = { hidden: { opacity: 0, y: 24 }, visible: { opacity: 1, y: 0 } };

// AUDIT R035: Addresses now flow from constants.ts (single source of truth).
// Previously hardcoded the paused v1 staking (0x65D8…0421) and pre-Wave-0
// NFT lending (0x63baD…68aD); both drifted from canonical. Importing keeps
// this card list in lockstep with any future Wave 0 redeploy.
const CONTRACTS = [
  { name: 'TegridyStaking', address: TEGRIDY_STAKING_ADDRESS },
  { name: 'TegridyFactory', address: TEGRIDY_FACTORY_ADDRESS },
  { name: 'TegridyRouter', address: TEGRIDY_ROUTER_ADDRESS },
  // NFT lending is Gondi's v3.2 loan contract, unchanged (zero until it is deployed).
  { name: 'MultiSourceLoan (Gondi v3.2)', address: GONDI_LOAN_ADDRESS },
  { name: 'TegridyNFTPoolFactory', address: TEGRIDY_NFT_POOL_FACTORY_ADDRESS },
];

const PROTECTIONS = [
  { title: 'Reentrancy Guards', desc: 'All high-risk functions protected with nonReentrant modifiers', icon: 'shield' },
  { title: 'Timelock Admin', desc: 'Sensitive changes (treasury, fee recipients, fees, emission budget, oracle floors) run behind a 24-48h on-chain timelock; emergency pause and some operational setters (e.g. stake caps) are immediate', icon: 'clock' },
  { title: 'On-Chain TWAP Pricing', desc: 'A TWAP of our own pools with no external feed like Chainlink — depth-gated behind a minimum reserve floor and currently inactive until the native pool is deep enough, so no live valuation depends on it yet', icon: 'eye-off' },
  { title: 'No Flash Loans', desc: 'Flash swaps explicitly disabled at the pool level — a non-empty swap callback reverts', icon: 'zap-off' },
  { title: 'Ownership Protection', desc: '2-step ownership transfer, renouncement disabled', icon: 'lock' },
  // Gondi's MultiSourceLoan (listed above) has no pause function at all.
  { title: 'Pausable', desc: "Emergency pause on the venue's own core contracts. Gondi's loan contract has no pause.", icon: 'pause' },
];

const BOUNTY_TIERS = [
  { severity: 'Critical', reward: 'Top priority', color: '#ef4444' },
  { severity: 'High', reward: 'High priority', color: '#f97316' },
  { severity: 'Medium', reward: 'Considered', color: '#eab308' },
  { severity: 'Low', reward: 'Recognition', color: '#22c55e' },
];


// Card-art helper: per-card background image framed by a translucent black
// content panel so text stays legible without hiding the art.
function ArtCard({
  art,
  children,
  className = '',
  padding = 'p-5 md:p-6',
  tilt = false,
}: {
  art: ArtPiece;
  children: React.ReactNode;
  className?: string;
  padding?: string;
  /** A purely decorative card (no link, no control) leans with the pointer (styles/fx.css). */
  tilt?: boolean;
}) {
  return (
    // data-fx-surface: the pointer's light over the art frame, under the panel (styles/fx.css).
    // data-fx-trust-read + data-fx-reveal: the card whose arrival runs the reading front over its
    // art, on the clock (styles/fx-trust.css); its tick lists and icons are hosts of their own.
    <div
      className={`rounded-2xl relative overflow-hidden ${className}`}
      style={{ border: '1px solid var(--color-purple-12)' }}
      data-fx-surface=""
      data-fx-trust-read=""
      data-fx-reveal=""
      data-fx-tilt={tilt ? '' : undefined}
    >
      <div className="absolute inset-0">
        <img src={art.src} {...artImgProps(art.src)} alt="" loading="lazy" className="w-full h-full object-cover" style={artStyle(art)} />
        <span aria-hidden="true" data-fx-trust-scan={tilt ? undefined : 'long'} className="fx-trust-scan pointer-events-none absolute inset-0" />
      </div>
      <div
        className={`relative z-10 m-2 md:m-3 rounded-lg ${padding}`}
        style={{ background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(4px)', border: '1px solid rgba(255,255,255,0.08)' }}
      >
        {children}
      </div>
    </div>
  );
}

function ShieldIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><path d="M12 2l7 4v5c0 5.25-3.5 9.74-7 11-3.5-1.26-7-5.75-7-11V6l7-4z"/></svg>);
}
function LockIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>);
}
function ClockIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>);
}
function EyeOffIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>);
}
function ZapOffIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><polyline points="12.41 6.75 13 2 10.57 4.92"/><polyline points="18.57 12.91 21 10 15.66 10"/><polyline points="8 8 3 14 12 14 11 22 16 16"/><line x1="1" y1="1" x2="23" y2="23"/></svg>);
}
function PauseIcon() {
  return (<svg className="fx-trust-sketch" data-fx-reveal="" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><line x1="10" y1="15" x2="10" y2="9"/><line x1="14" y1="15" x2="14" y2="9"/></svg>);
}
function CheckIcon() {
  return (<svg className="fx-trust-tick" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>);
}

const iconMap: Record<string, () => React.ReactNode> = {
  shield: ShieldIcon, lock: LockIcon, clock: ClockIcon,
  'eye-off': EyeOffIcon, 'zap-off': ZapOffIcon, pause: PauseIcon,
};

export default function SecurityPage() {
  // 2026-08-28: the meta description claimed "audits" and a "bug bounty
  // program" — this page's own banner says no paid third-party audit and no
  // platform bounty exist. Crawlers read the meta; keep it as honest as the page.
  usePageTitle('Security', 'Internal security reviews, responsible disclosure, and security practices.');

  // Live source-verification for the deployed contracts listed below. This page
  // claims "Source code available for independent review" — the badge is the
  // checkable proof of that claim, on the page that makes it. Undeployed
  // (zero-address) entries are filtered out and never queried; they keep their
  // existing "Soon" pill. Shares a localStorage cache with the Contracts page,
  // so this usually costs zero extra requests.
  const verifiableAddresses = useMemo(
    () => CONTRACTS.filter((c) => isDeployed(c.address)).map((c) => c.address),
    [],
  );
  const verification = useSourceVerification(verifiableAddresses);
  const floor = heatLaunchFloor();

  return (
    <div className="-mt-14 relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="security" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* Live light over the page's art, under every word (components/fx/FxLight.tsx): this page's one. */}
        <FxLight variant="fill" strength={0.4} />
      </div>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-32 pb-20">

        {/* Hero */}
        <m.div initial="hidden" animate="visible" variants={fade} transition={{ duration: 0.6 }} className="text-center mb-16">
          <h1 data-fx-trust-title="" className="text-4xl md:text-5xl font-bold mb-4 text-white" style={{ fontFamily: 'var(--font-family-heading)', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Security &amp; Transparency</h1>
          <p className="text-white/85 max-w-2xl mx-auto text-lg" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Every claim on this page is one you can verify yourself: source-verified contracts on Etherscan, a public audit trail, and code that stays immutable after deployment. Here is the full record, including what we haven't done yet.</p>
        </m.div>

        {/* WAVE SEVEN, ruling 2 (row Q): THE VENUE FIRST. This page used to open
            straight onto the TegridyStaking audit list, which is one resident's
            protocol. It opens now on what the venue runs and what the island
            judges; the classic protocol follows, whole, under its own name.
            The launch line says ADVISORY on purpose: lib/heat/launchGate.ts
            forbids calling the gate enforced anywhere a launcher can read. */}
        <m.section initial="hidden" animate="visible" variants={fade} transition={{ duration: 0.6, delay: 0.05 }} className="mb-14" aria-labelledby="venue-runs">
          <h2 id="venue-runs" className="text-2xl font-bold mb-6" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>What the venue runs, and what the island judges</h2>
          <ArtCard art={pageArt('security', 17)}>
            <ul className="space-y-3 text-white/90 text-sm md:text-base" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>
              <li>The venue runs the doors, the launch rail, and the swap and pool pages you use here. Every contract it points at is on <Link to="/contracts" className="underline underline-offset-4 hover:text-white">the venue&apos;s record</Link>, with its status.</li>
              <li>The island judges held time. It measures Heat; the venue reads the island&apos;s number live and never computes its own.</li>
              <li>The launch door opens for a wallet at or above {floor}&deg;. It is advisory: it holds the door the venue controls, and a launcher can still call the contracts directly.</li>
              <li>A Fact Sheet or a gate tier is a disclosure, not a warranty (<Link to="/terms" className="underline underline-offset-4 hover:text-white">Terms</Link>, section 10).</li>
              <li>Certification is the island&apos;s to give. The venue never declares its own.</li>
            </ul>
          </ArtCard>
        </m.section>

        {/* Honest audit-status banner: leads the page. No paid outside-firm
            audit has been commissioned; this states that plainly and points to
            what we actually do instead. Additive copy — every claim is already
            true elsewhere on this page. */}
        <m.div initial="hidden" animate="visible" variants={fade} transition={{ duration: 0.6, delay: 0.1 }} className="mb-14">
          <div className="relative isolate rounded-2xl p-5 md:p-6" style={{ background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(4px)', border: '1px solid rgba(234,179,8,0.35)' }}>
            <CardArt pageId="security" idx={22} />
            <h2 className="text-lg md:text-xl font-bold text-amber-300 mb-2" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>No paid third-party audit yet. Here is exactly what we do instead</h2>
            <p className="text-white/85 text-sm md:text-base" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>We have not commissioned a paid audit from an outside security firm. In its place we run repeated internal multi-agent security reviews backed by an extensive Foundry test suite, track every finding and fix in public audit files, and keep the code immutable and non-upgradeable after deployment. The methodology, artifacts, and still-open items are all linked below: read the source of truth directly.</p>
            {/* This notice's seal: a ring of light at its edge (styles/fx-trust.css). Out of flow, no words. */}
            <span aria-hidden="true" data-fx-trust-seal="amber" className="fx-trust-seal pointer-events-none absolute inset-0 rounded-[inherit]" />
          </div>
        </m.div>

        {/* WAVE SEVEN, row Q: TOWELI'S PROTOCOL, UNDER ITS OWN NAME. Everything
            in this section, word for word, is the classic protocol TOWELI runs
            on Ethereum: its contracts (their on-chain names keep "Tegridy"), its
            review waves, its bounty and its keys. The data-voice marker tells the
            voice census and element I that this subtree is TOWELI's, by
            structure; src/pages/recordSurfaces.test.ts pins which files may
            declare one. */}
        <section data-voice="toweli" aria-labelledby="toweli-protocol">
          <h2 id="toweli-protocol" className="text-3xl font-bold mb-2" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>TOWELI&apos;s protocol: contracts, audits, governance</h2>
          <p className="text-white/80 mb-10" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>The classic protocol TOWELI runs on Ethereum, and the review behind it.</p>

        {/* Audit Methodology */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6 flex items-center gap-3"><ShieldIcon /> Audit Methodology</h3>
          <ArtCard art={pageArt('security', 1)}>
            <p className="text-[#22c55e] mb-5" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Our internal security audit employed red team testing across the full protocol surface. The final audit round included comprehensive re-testing of every previously identified finding.</p>
            <div data-fx-trust-ticks="" data-fx-reveal="" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                '90+ Foundry test files, 1,500+ tests across the suite',
                'Reentrancy attack simulations',
                'Sandwich attack simulations',
                'Fuzz testing & invariant testing',
                'Cross-contract integration tests',
                'Final audit round with comprehensive re-testing',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2 text-[#22c55e] text-sm" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}><span className="mt-0.5"><CheckIcon /></span>{item}</div>
              ))}
            </div>
            {/* Audit C-03: the prior "/audit-report.pdf" link was a 404; audit artifacts
                live in the repo as markdown so they version with the code. */}
            <div className="flex flex-wrap gap-3 mt-5">
              <a href={`${SOURCE_URL}/docs/archive/SECURITY_AUDIT_300_AGENT.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-purple-600 hover:bg-purple-500 transition-colors">
                View Full Audit
              </a>
              <a href={`${SOURCE_URL}/docs/AUDITS.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white/90 border border-white/15 hover:border-white/30 transition-colors">
                All Audit Artifacts
              </a>
            </div>
          </ArtCard>
        </m.section>

        {/* Security Fixes Tracked */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.05 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6">Audit Artifacts</h3>
          <ArtCard art={pageArt('security', 2)}>
            <p className="mb-4" style={{ color: '#22c55e', textShadow: '0 1px 6px rgba(0,0,0,0.95), 0 0 10px rgba(0,0,0,0.9)' }}>
              Multiple multi-agent security reviews have been run against the codebase. The full
              findings, the fixes applied, and the items still open are tracked in the audit
              files linked below. We do not publish aggregate &ldquo;resolved&rdquo; counts here
              because the contents of those files change as work lands; read the source of truth
              directly.
            </p>
            <div className="flex flex-wrap gap-3">
              <a
                href={`${SOURCE_URL}/docs/audits/audit_101/PASS7_2026_05_03.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors"
              >
                Pass-7 audit + remediation (May 3)
              </a>
              <a
                href={`${SOURCE_URL}/docs/audits/audit_101/PASS6_2026_05_03.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors"
              >
                Pass-6 fresh-eyes audit (May 3)
              </a>
              <a
                href={`${SOURCE_URL}/docs/audits/audit_101/POST_REMEDIATION_LEDGER.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors"
              >
                Post-remediation ledger (Apr 26)
              </a>
              <a
                href={`${SOURCE_URL}/docs/archive/SECURITY_AUDIT_300_AGENT.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-purple-600 hover:bg-purple-500 transition-colors"
              >
                300-agent review
              </a>
              <a
                href={`${SOURCE_URL}/docs/audits/archive/SECURITY_AUDIT_OPUS.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white/90 border border-white/15 hover:border-white/30 transition-colors"
              >
                Opus review
              </a>
              <a
                href={`${SOURCE_URL}/docs/AUDITS.md`}
                target="_blank" rel="noopener noreferrer" data-fx-magnet="" data-fx-sheen=""
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white/90 border border-white/15 hover:border-white/30 transition-colors"
              >
                All audit files
              </a>
            </div>
          </ArtCard>
        </m.section>

        {/* Smart Contract Design */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.1 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6">Smart Contract Design</h3>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 fx-stagger">
            {PROTECTIONS.map((p, i) => {
              const Icon = iconMap[p.icon];
              const artPiece = pageArt('security', 3 + i);
              return (
                <ArtCard key={p.title} art={artPiece} padding="p-5" tilt>
                  <div className="mb-3">{Icon && <Icon />}</div>
                  <h4 className="font-semibold text-white text-sm md:text-base mb-1" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>{p.title}</h4>
                  <p className="text-[#22c55e] text-xs md:text-sm" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>{p.desc}</p>
                </ArtCard>
              );
            })}
          </div>
        </m.section>

        {/* Contract Addresses */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.15 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6">Contract Addresses</h3>
          <div className="space-y-3 fx-stagger">
            {CONTRACTS.map((c, i) => {
              const artPiece = pageArt('security', 9 + i);
              const deployed = isDeployed(c.address);
              return (
                <div key={c.name} className="rounded-xl relative overflow-hidden" style={{ border: '1px solid var(--color-purple-12)' }} data-fx-surface="" data-fx-trust-read="" data-fx-reveal="">
                  <div className="absolute inset-0">
                    <img src={artPiece.src} {...artImgProps(artPiece.src)} alt="" loading="lazy" className="w-full h-full object-cover" />
                    <span aria-hidden="true" className="fx-trust-scan pointer-events-none absolute inset-0" />
                  </div>
                  <div className="relative z-10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>{c.name}</div>
                      {deployed ? (
                        <div className="text-xs text-[#22c55e] font-mono break-all" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>{c.address}</div>
                      ) : (
                        <div className="text-xs text-amber-300 font-mono" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>Not deployed — deferred from the relaunch</div>
                      )}
                    </div>
                    {deployed ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <VerifiedBadge
                          state={verification[c.address.toLowerCase()] ?? 'unchecked'}
                          address={c.address}
                          label={c.name}
                        />
                        <a href={`https://etherscan.io/address/${c.address}`} target="_blank" rel="noopener noreferrer" className="text-xs text-purple-300 hover:text-purple-200 transition-colors">Etherscan</a>
                        <CopyButton text={c.address} display="" className="text-[#22c55e] hover:text-white transition-colors p-2 min-w-[44px] min-h-[44px] justify-center" />
                      </div>
                    ) : (
                      <span className="text-[10px] uppercase tracking-wider text-amber-300/70 shrink-0 px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10">Soon</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </m.section>

        {/* Transparency */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.2 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6">Transparency</h3>
          <ArtCard art={pageArt('security', 15)}>
            <div data-fx-trust-ticks="" data-fx-reveal="" className="space-y-3">
              {[
                "Protocol swap fees go on-chain, after a referral share, to the venue's treasury Safe (see Treasury)",
                'Sensitive admin changes are timelocked (24-48h); emergency pause and some operational setters act immediately',
                'No proxy contracts — all code is immutable after deployment',
                'Source code available for independent review',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2 text-[#22c55e]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}><span className="mt-0.5"><CheckIcon /></span>{item}</div>
              ))}
            </div>
          </ArtCard>
        </m.section>

        {/* Bug Bounty */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.25 }} className="mb-14">
          <h3 className="text-2xl font-bold mb-6">Bug Bounty</h3>
          <ArtCard art={pageArt('security', 16)}>
            <p className="text-[#22c55e] mb-5" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>Bug bounties are paid case-by-case as the treasury allows — we don&rsquo;t run a third-party platform program. Report vulnerabilities directly via Twitter DM <a href="https://twitter.com/junglebayac" target="_blank" rel="noopener noreferrer" className="text-purple-300 hover:text-purple-200">@junglebayac</a> or the disclosure channel in our community footer.</p>
            <p className="text-[#22c55e] text-sm mb-5" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>Indicative severity bands below — actual payouts are negotiated per report and paid as treasury funds allow:</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
              {BOUNTY_TIERS.map((t, i) => {
                const artPiece = pageArt('security', 17 + i);
                return (
                  <div key={t.severity} className="rounded-xl relative overflow-hidden" style={{ border: '1px solid var(--color-purple-12)' }} data-fx-surface="" data-fx-tilt="">
                    <div className="absolute inset-0">
                      <img src={artPiece.src} {...artImgProps(artPiece.src)} alt="" loading="lazy" className="w-full h-full object-cover" />
                    </div>
                    <div className="relative z-10 p-4 text-center">
                      <div className="text-lg font-bold" style={{ color: t.color, textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>{t.reward}</div>
                      <div className="text-xs text-[#22c55e] mt-1" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>{t.severity}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="text-sm text-[#22c55e]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>Contact: reach the team through the community channels linked in the site footer.</p>
          </ArtCard>
        </m.section>

        {/* Multisig & Governance */}
        <m.section initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fade} transition={{ duration: 0.5, delay: 0.3 }}>
          <h3 className="text-2xl font-bold mb-6 flex items-center gap-3"><LockIcon /> Multisig &amp; Governance</h3>
          <ArtCard art={pageArt('security', 21)}>
            <div data-fx-trust-ticks="" data-fx-reveal="" className="space-y-3">
              {[
                'Single-operator admin key today (one EOA); multisig migration in progress',
                'Sensitive parameter changes (treasury, fee recipients, fees, emission budget, oracle floors) require a 24-48h timelock',
                'That delay is your window to exit — but it does not cover emergency pause or every operational setter, which take effect at once',
                'Ownership transfer requires 2-step confirmation',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2 text-[#22c55e]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}><span className="mt-0.5"><CheckIcon /></span>{item}</div>
              ))}
            </div>
            {/* Honesty pass: admin is a single EOA today; the protocol treasury Safe
                is on-chain and linkable. The owner-key multisig migration is the
                next operational milestone (see the Risks page). */}
            <div className="mt-4 pt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
              <a href={`https://etherscan.io/address/${TREASURY_ADDRESS}`} target="_blank" rel="noopener noreferrer" className="text-purple-300 hover:text-purple-200 transition-colors">Treasury Safe ↗</a>
              <span className="text-white/85">Transitioning to multisig control · as of July 2026</span>
            </div>
          </ArtCard>
        </m.section>
        </section>

        <p className="text-center text-white/85 text-xs mt-12" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>
          Last reviewed: September 2026
        </p>

      </div>
    </div>
  );
}
