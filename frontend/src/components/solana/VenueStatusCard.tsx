// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../../lib/solanaPolyfill';
import type { Ref } from 'react';
import { CopyButton } from '../ui/CopyButton';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import type { VenueStatus } from '../../lib/solana/cpswap/read';
import { SPENT_PROGRAM_ID, hasProgramId } from '../../lib/solana/cpswap/program';
import type { LpWriteMode } from '../../lib/launcher/solana/lpWriteFlag';
import { TEXT_PRESS } from './curve/uiFormat';

const CARD = { background: 'rgba(4,9,18,0.90)', border: '1px solid var(--color-purple-25)' } as const;

// Refresh is a finger-sized press on one small line that leaves the card the height it was
// (TEXT_PRESS, curve/uiFormat.ts): on this 16.5px line, 14px above and below makes 44.5px.
const REFRESH = TEXT_PRESS;
// A copy button is one 18px line in a chip that adds 7px each side, so 14px reaches 7px out
// of it: 46px. The live card's two chips wrap on a phone onto rows 12px apart, so there the
// first reaches 8px up (to the heading) and 5px down, the second 6px up and 7px down (short
// of Details): 45px each, and neither reaches the other.
const COPY_PRESS = 'py-3.5 -my-3.5 ring-on-words';
const COPY_PRESS_FIRST = 'pt-[15px] -mt-[15px] pb-3 -mb-3 ring-on-words';
const COPY_PRESS_SECOND = 'pt-[13px] -mt-[13px] pb-3.5 -mb-3.5 ring-on-words';

// What this site can do with the pools follows LP's own switch (lpWriteFlag.ts). Whether
// the public fee tier takes new pools is said only by the create card's live read.
const VENUE_LP_LINE: Record<LpWriteMode, (lpSection: 'above' | 'below') => string> = {
  off: () => 'This site only reads pools so far.',
  on: (lpSection) =>
    `This site can add and remove liquidity, and open new pools on the public fee tier (the pools section ${lpSection} says whether it can right now).`,
  'withdraw-only': () => 'This site can take liquidity out; adding liquidity and opening pools are paused.',
};

/**
 * The venue's real state, from the live read (useVenueStatus), on /pools.
 * Each branch names what is missing: "not deployed" and "one instruction has not run"
 * are different facts. `feeSheetBelow`: the live card points at the fee sheet read from
 * its config; /pools has none, so it passes false. `lpSection`: where the
 * pools section is from the live card; /pools puts the card under it.
 */
export function VenueStatusCard({ status, onRefresh, lpMode, feeSheetBelow = true, lpSection = 'below', ref }: {
  /** The card's own section, whichever state it shows, for a page that scrolls to it. */
  ref?: Ref<HTMLElement>;
  status: VenueStatus | null;
  onRefresh: () => void;
  lpMode: LpWriteMode;
  feeSheetBelow?: boolean;
  lpSection?: 'above' | 'below';
}) {
  const amber = { background: 'rgba(28,21,6,0.92)', border: '1px solid rgba(227,179,65,0.45)' };
  const green = { background: 'rgba(6,24,14,0.92)', border: '1px solid rgba(34,197,94,0.45)' };
  // A card that is scrolled to stops with air above it. The page's scroll-padding
  // (index.css) is what clears the fixed header and the tab strip.
  // FX: every state of the card rises into place on scroll; on sheet P-01 the pointer's light comes back over
  // its art (data-fx-swap-solana-band); the live card's label carries a beacon (styles/fx-swap-solana.css).
  const frame = ref ? 'relative isolate rounded-2xl p-6 scroll-mt-5' : 'relative isolate rounded-2xl p-6';

  if (status === null) {
    return (
      <section ref={ref} className={frame} data-fx-rise="" style={CARD} data-dwg="band" data-tone="reading" data-fx-swap-solana-band="">
        <CardArt pageId="venue-amm" idx={0} />
        <p className="text-white/70 text-[13px]">Reading the venue&rsquo;s status from the chain…</p>
      </section>
    );
  }

  // The live card and the not-live card below open the same way (section, row, label,
  // Refresh), so a re-read that changes the state keeps the pressed Refresh and its focus.
  if (status.kind === 'live') {
    return (
      <section ref={ref} className={frame} data-fx-rise="" style={green} aria-label="Venue status" data-dwg="band" data-tone="live" data-fx-swap-solana-band="">
        <CardArt pageId="venue-amm" idx={0} />
        <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
          <p className="text-[10px] uppercase tracking-wider" style={{ color: '#4ade80' }} data-fx-swap-solana-beacon="">Venue · LIVE</p>
          <button type="button" onClick={onRefresh} className={REFRESH}><span className="ring-words">Refresh</span></button>
        </div>
        <h2 className="heading-luxury text-xl text-white mb-2">Pools are open</h2>
        {status.config.disableCreatePool && (
          <p className="text-white/80 text-[13px] leading-relaxed mb-2">New pools on fee tier {status.config.index} are switched off.</p>
        )}
        <div className="flex flex-wrap gap-3 text-[12px]">
          <Addr label="Program" value={status.programId} press={COPY_PRESS_FIRST} />
          <Addr label="Config" value={status.config.address} press={COPY_PRESS_SECOND} />
        </div>
        <FinePrint summary="Details" className="mt-2">
          <p>
            {status.config.disableCreatePool
              ? `The AMM is deployed and its config exists, but opening new pools on fee tier ${status.config.index} is switched off by the pool program’s admin, so on chain anyone can only provide liquidity to pools that already exist.`
              : 'The AMM is deployed and its config exists, so anyone can open a pool and provide liquidity on chain.'}{' '}
            {VENUE_LP_LINE[lpMode](lpSection)}
            {feeSheetBelow && ' Fees below are read from that config.'}
          </p>
        </FinePrint>
      </section>
    );
  }

  const body = (() => {
    switch (status.kind) {
      case 'no-program-id':
        return {
          title: 'This page has no program id to read',
          lines: [
            'This build of the site was not given the AMM’s program id, so it has no program to read and shows no fees or pools. That says nothing about what is on chain.',
            'The id the venue ran on until 2026-08-13 is closed and permanently spent, and this page never reads it.',
          ],
          spent: true,
        };
      case 'program':
        return {
          title: status.deployment.kind === 'closed'
            ? 'That program id is closed'
            : status.deployment.kind === 'not-a-program'
              ? 'Something is at that address, but it is not a program'
              : 'No program at the configured id',
          lines: [
            status.deployment.kind === 'closed'
              ? 'Its bytecode account is gone, so nothing can run there and the id can never be reused. A configured id that reads as closed means the env var is pointing at a spent address.'
              : status.deployment.kind === 'not-a-program'
                ? `The account is owned by ${status.deployment.owner} and is not executable. A program id is a public address and anyone can send lamports to it.`
                : 'The configured program id has no account at all.',
          ],
          spent: false,
        };
      case 'no-config':
        return {
          title: 'Deployed, one instruction from open',
          lines: [
            'The AMM is on chain, but its fee tier (AmmConfig index 0) has not been created, so there is no tier for a pool to belong to and every pool creation would fail. The missing instruction is create_amm_config, which only the program’s admin can run.',
          ],
          spent: false,
        };
      case 'unreadable':
        return {
          title: 'The chain could not be read',
          lines: [`That is an outage on our side, not a statement about the venue: ${status.detail}`],
          spent: false,
        };
    }
  })();

  return (
    <section ref={ref} className={frame} data-fx-rise="" style={amber} aria-label="Venue status" data-dwg="band" data-tone="warn" data-fx-swap-solana-band="">
      <CardArt pageId="venue-amm" idx={0} />
      <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
        <p className="text-[10px] uppercase tracking-wider" style={{ color: '#e3b341' }}>Venue status · live chain read</p>
        <button type="button" onClick={onRefresh} className={REFRESH}><span className="ring-words">Refresh</span></button>
      </div>
      <h2 className="heading-luxury text-xl text-white mb-2">{body.title}</h2>

      {body.spent && (
        <div className="mt-3 text-[12px]">
          <Addr label="Spent id" value={SPENT_PROGRAM_ID.toBase58()} />
        </div>
      )}

      <FinePrint summary="Details" className="mt-2">
        {body.lines.map((l) => (
          <p key={l.slice(0, 24)}>{l}</p>
        ))}
        {!hasProgramId() && (
          <p>
            This site takes the id from <code className="font-mono">VITE_SOLANA_CPSWAP_PROGRAM</code> when
            it is built.
          </p>
        )}
      </FinePrint>
    </section>
  );
}

function Addr({ label, value, press = COPY_PRESS }: { label: string; value: string; press?: string }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5"
      style={{ background: 'rgba(0,0,0,0.5)', border: '1px solid var(--color-kyle-40)' }}>
      <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--color-kyle)' }}>{label}</span>
      <CopyButton text={value} display={`${value.slice(0, 4)}…${value.slice(-4)}`} className={`font-mono text-[12px] ${press}`} wordsClassName="ring-words" style={{ color: 'var(--color-kyle)' }} />
    </span>
  );
}
