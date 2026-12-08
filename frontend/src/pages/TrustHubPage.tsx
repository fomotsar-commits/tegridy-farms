import { Link } from 'react-router-dom';
import { m } from 'framer-motion';
import { usePageTitle } from '../hooks/usePageTitle';
import { PageArtBackdrop } from '../components/PageArtBackdrop';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';
import { SOURCE_URL } from '../lib/constants';

// TRUST HUB — the one screen that frames the three detection surfaces as a single
// anti-rug suite instead of three unrelated links buried in a "Stats" submenu.
//
// Deliberately THIN: it owns no detection logic and computes nothing. Every tool it
// points at is already built, tested and routable; this page exists purely so a
// visitor can discover the suite and move between its parts. Honest-framing rules
// apply verbatim — these are DESCRIPTIVE MEASUREMENTS with disclosed methods and
// exclusions, never verdicts on intent, and each self-gates to an explicit
// unknown/unavailable state rather than inventing a number.

interface Tool {
  to: string;
  name: string;
  question: string;
  blurb: string;
  reads: string;
}

const TOOLS: Tool[] = [
  {
    to: '/scan',
    name: 'Token Scanner',
    question: 'Who actually holds this token?',
    blurb:
      'Paste any Ethereum or Solana token address for a holder-concentration and distribution read — top-holder share, effective holder count, and the addresses it excluded, with a timestamp.',
    reads: 'Ethereum · Solana',
  },
  {
    to: '/deployer',
    name: 'Deployer Graph',
    question: 'What has this deployer shipped before?',
    blurb:
      'Look up an address and see the tokens it created and where each one stands today. Gaps are disclosed loudly — factory-launched tokens and launch-time baselines need an indexer we do not run yet.',
    reads: 'Ethereum',
  },
  {
    to: '/exposure',
    name: 'Wallet Exposure',
    question: 'What am I already holding?',
    blurb:
      'Point the same engine at your own connected wallet. Position sizes are read exactly on-chain; the concentration read behind each one self-gates when holder data is unavailable.',
    reads: 'Connected wallet',
  },
];

// The tool cards take trust:0..2 (wraps at the list length); "How to read a result" is trust:3.
const TOOL_ART_SLOTS = 3;

export default function TrustHubPage() {
  usePageTitle(
    'Trust Tools',
    'Check a token, a deployer, or your own wallet before you ape — holder-concentration and distribution reads with a disclosed method, exclusions, and timestamp.',
  );

  return (
    <>
      <PageArtBackdrop pageId="scanner" />
      <div className="relative z-10 max-w-[860px] mx-auto px-4 md:px-6 pt-8 pb-28 md:pb-16">
        {/* ── Intro ──────────────────────────────────────────────────── */}
        <m.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mb-6">
          <h1 data-fx-trust-title="" className="heading-luxury text-2xl md:text-4xl text-text-primary tracking-tight mb-2">Trust Tools</h1>
          <p className="text-[14px] text-text-secondary max-w-[640px]">
            Three free checks for <span className="text-text-primary font-medium">any</span> token, deployer or wallet.
          </p>
        </m.div>

        {/* ── The suite ──────────────────────────────────────────────── */}
        <div className="grid gap-3 sm:grid-cols-2">
          {TOOLS.map((t, i) => (
            <m.div
              key={t.to}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.04 * (i + 1) }}
              className={t.to === '/exposure' ? 'sm:col-span-2' : undefined}
            >
              <Link
                to={t.to}
                data-fx-magnet=""
                className="glass-card relative isolate rounded-xl p-4 h-full flex flex-col hover:border-emerald-500/40 transition-colors"
              >
                <CardArt pageId="trust" idx={0 + (i % TOOL_ART_SLOTS)} />
                <div className="flex items-baseline justify-between gap-3 mb-1">
                  <span className="text-text-primary font-semibold text-[15px]">{t.name}</span>
                  <span className="text-[10px] uppercase tracking-wider text-text-muted shrink-0">{t.reads}</span>
                </div>
                <p className="text-[13px] text-emerald-300/90 mb-1.5">{t.question}</p>
                <span data-fx-trust-go="" className="mt-auto pt-2 text-[12px] text-emerald-400/80 group-hover:text-emerald-300">Open {t.name} →</span>
              </Link>
            </m.div>
          ))}
        </div>
        {/* The per-tool blurbs, folded. A <details> cannot sit inside a card
            that is itself a link, so the three share one fold under the grid. */}
        <FinePrint summary="What each reads" className="mt-2">
          {TOOLS.map((t) => (
            <p key={t.to}>
              <span className="text-text-primary">{t.name}:</span> {t.blurb}
            </p>
          ))}
        </FinePrint>

        {/* ── How to read a result ───────────────────────────────────── */}
        <div data-fx-rise="" className="glass-card relative isolate rounded-xl p-4 mt-4">
          <CardArt pageId="trust" idx={3} />
          <h2 className="text-text-primary font-semibold text-[14px] mb-1">How to read a result</h2>
          <p className="text-[13px] text-text-secondary">Measurements, not verdicts. A gap shows as a gap, never zero.</p>
          <FinePrint>
          <p>
            Each one is a <span className="text-text-primary font-medium">descriptive measurement</span>: a disclosed
            method, the addresses it excluded, and a timestamp. None of them is a verdict on anyone&apos;s intent, and
            none will invent a number when the underlying data is missing — they say so instead.
          </p>
          <ul className="space-y-1.5 list-disc pl-4">
            <li>
              <span className="text-text-primary">Concentration is not fraud.</span> A high top-holder share can be a
              locked LP, a bridge, or a treasury — the report lists what it excluded so you can judge the rest.
            </li>
            <li>
              <span className="text-text-primary">A gap is shown as a gap.</span> Where a data source is unavailable the
              report says &ldquo;unmeasured&rdquo;, never zero. An unknown never silently becomes a passing grade.
            </li>
            <li>
              <span className="text-text-primary">Every read is a link.</span> The address lives in the URL, so any
              result can be shared or re-checked later — including by whoever you are asking about.
            </li>
          </ul>
          <p>
            Launching something yourself? The{' '}
            <Link to="/launch" className="text-emerald-400/80 hover:text-emerald-300 underline transition-colors">
              launcher
            </Link>{' '}
            publishes the same kind of disclosure as a Fact Sheet at launch.
          </p>
          </FinePrint>
        </div>

        {/* ── Our own posture (honest cross-link, not a claim) ───────── */}
        {/* WAVE SEVEN, element C: the security badge, moved here from the venue
            arrival's hero. This is the page where a visitor is already asking
            what is checkable, so the record leads and the paragraph below
            explains where to go with it.

            The text is the record, not a grade, and every term of it is
            checkable in one click: the waves and the suite are on /security,
            Slither runs on every CI run. It deliberately states no aggregate
            "findings resolved" count, which is the claim /security itself
            refuses to publish. */}
        <Link
          to="/security"
          aria-label="View security details: internal audit waves, Slither CI, and the test suite"
          data-fx-magnet=""
          data-fx-sheen=""
          className="relative inline-flex items-center gap-2 mt-6 px-3 py-1.5 rounded-full text-[12px] font-medium transition-all hover:opacity-90"
          style={{
            background: 'rgba(139, 92, 246, 0.12)',
            border: '1px solid rgba(245, 228, 184, 0.25)',
            color: '#f5e4b8',
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3l8 3v6c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V6l8-3z" />
            <path d="M9 12l2 2 4-4" />
          </svg>
          Internal audit waves · Slither CI · 1,500+ tests
          {/* The badge's seal: a ring of light at its edge (styles/fx-trust.css). Out of flow, no words. */}
          <span aria-hidden="true" data-fx-trust-seal="gold" className="fx-trust-seal pointer-events-none absolute inset-0 rounded-[inherit]" />
        </Link>
        {/* WAVE SEVEN, answer eight, ruling 7: THE TRUST STRIP LIVES HERE NOW.
            These four claims used to render ungated inside HomePage, which is
            both the arrival AND all fourteen bungalow doors: a sixth thing on a
            line the island ruled is five things and nothing else, and TOWELI's
            protocol facts standing inside every other resident's room.
            They are checks, and this is the page a visitor is already on to
            make them, so they sit beside the record above. Labels and
            destinations are unchanged byte for byte, so the e2e reads the same
            four strings here that it refuses on the arrival and in the doors. */}
        <div className="flex flex-wrap items-center gap-2 mt-4 fx-stagger">
          {[
            { label: 'Contracts Verified', to: '/contracts' },
            { label: 'Timelocked Admin', to: '/security' },
            { label: 'Responsible Disclosure', to: '/security' },
            { label: 'Open Source', href: SOURCE_URL },
          ].map((b) => (
            'href' in b ? (
              <a key={b.label} href={b.href} target="_blank" rel="noopener noreferrer" data-fx-sheen=""
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] transition-all hover:opacity-90"
                style={{ background: 'rgba(139, 92, 246, 0.12)', border: '1px solid rgba(245, 228, 184, 0.25)', color: '#f5e4b8' }}>
                <span data-fx-trust-check="" data-fx-reveal="" className="text-emerald-400">&#10003;</span> {b.label}
              </a>
            ) : (
              <Link key={b.label} to={b.to} data-fx-sheen=""
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] transition-all hover:opacity-90"
                style={{ background: 'rgba(139, 92, 246, 0.12)', border: '1px solid rgba(245, 228, 184, 0.25)', color: '#f5e4b8' }}>
                <span data-fx-trust-check="" data-fx-reveal="" className="text-emerald-400">&#10003;</span> {b.label}
              </Link>
            )
          ))}
        </div>
        <p className="text-[12px] text-text-muted mt-4 leading-relaxed">
          How this venue is secured, and what is not audited:{' '}
          <Link to="/security" className="text-emerald-400/80 hover:text-emerald-300 underline transition-colors">
            Security
          </Link>{' '}
          and{' '}
          <Link to="/risks" className="text-emerald-400/80 hover:text-emerald-300 underline transition-colors">
            Risks
          </Link>
          .
        </p>
      </div>
    </>
  );
}
