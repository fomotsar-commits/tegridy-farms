import { CardArt } from '../../ui/CardArt';
import { FinePrint } from '../../ui/FinePrint';
import { isStale, notReadRows, partlyUnread, programsAge, readAge, useNowSecs, useVaultQueue, waitWords, type ProgramRow, type VaultQueue } from '../../../lib/solana/vaultQueue';
import { VAULT } from '../../../../api/_lib/venuePrograms.js';
import { QueuedVaultChanges } from './QueuedVaultChanges';

// The live Solana venue on the trust pages (roadmap item 20, G2-2): the four programs the venue
// runs and the vault that holds them, read from chain (api/vault-queue.js) and checked against
// the address record CI keeps (scripts/addresses.json). A row is green ONLY when the live read
// agrees with the record; when it does not, it is amber and says both values; when nothing was
// read, it says "not read" and is neither. The four program rows are always on the card: as
// read, or each "not read", whatever happened to the rest of the read. So is the vault row: its
// rules as read whenever the multisig was read, even if its queue was not. Every address is said whole.
// The read is kept for everyone and made again every few minutes, so a row says how long ago it
// was read: green is a match as of that read, never a check made as you look.

/** Before the first answer: the four rows, each not read. */
const NOT_READ_ROWS = notReadRows();

type Tone = 'ok' | 'old' | 'differs' | 'unread' | 'earlier';
const TONE: Record<Tone, { mark: string; words: string; cls: string }> = {
  // Said with the read's age: "Matched our record 3 minutes ago".
  ok: { mark: '✓', words: 'Matched our record', cls: 'text-[#22c55e]' },
  // A match read more than 20 minutes ago (STALE_AFTER_SECS): said with its age, never green.
  old: { mark: '!', words: 'Matched our record', cls: 'text-amber-300' },
  differs: { mark: '!', words: 'Differed from our record', cls: 'text-amber-300' },
  unread: { mark: '–', words: 'Not read', cls: 'text-white/60' },
  // Read at the start of the check and matched, but not read again at its end: never green.
  earlier: { mark: '–', words: 'Not checked again', cls: 'text-white/60' },
};

function Mark({ tone, ago }: { tone: Tone; ago: string | null }) {
  const t = TONE[tone];
  const words = ago !== null && (tone === 'ok' || tone === 'old' || tone === 'differs') ? `${t.words} ${ago} ago` : t.words;
  return (
    <span className={`text-[11px] font-semibold whitespace-nowrap ${t.cls}`} data-tone={tone}>
      <span aria-hidden="true">{t.mark}</span> {words}
    </span>
  );
}

const Mono = ({ children }: { children: string }) => (
  <span className="block font-mono text-[11px] tracking-tight text-white/80 [overflow-wrap:anywhere]">{children}</span>
);

function ProgramLine({ p, vault, ago, old, slot }: { p: ProgramRow; vault: string; ago: string | null; old: boolean; slot: number | null }) {
  // A row is said as read only with when it was read: the programs' own read, not the whole answer's.
  // One with a part that could not be read (its upgrade key) did not differ: it was not read.
  const read = p.read && ago !== null && !partlyUnread(p);
  const tone: Tone = !read ? 'unread' : !p.matchesRegistry ? 'differs' : old ? 'old' : 'ok';
  const key = !read || !p.upgradeAuthorityRead
    ? 'not read'
    : p.upgradeAuthority === null
      ? 'none: no one can change its code'
      : p.upgradeAuthority === vault
        ? "the team's vault"
        : p.upgradeAuthority;
  return (
    <li className="py-2.5 space-y-1" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }} data-testid="venue-program" data-id={p.id} data-tone={tone}>
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <span className="text-white font-semibold text-[13px]">{p.name}</span>
        <Mark tone={tone} ago={ago} />
      </div>
      <Mono>{p.program}</Mono>
      <p className="text-white/75 text-[12px]">
        Can change its code: <span className={tone === 'differs' ? 'text-amber-300' : ''}>{key}</span>
        {read && p.lastDeploySlot !== null ? `. Code last replaced at slot ${p.lastDeploySlot.toLocaleString('en-US')}.` : '.'}
        {/* On the row, not only in the drop-down: a green row is a match as of this slot, not now (CodeRabbit, 2026-12-11). */}
        {read && slot !== null ? ` Read at slot ${slot.toLocaleString('en-US')}.` : ''}
      </p>
      {tone === 'differs' && (
        <ul className="text-amber-300 text-[12px] list-disc pl-5">
          {p.problems.map((x) => (
            <li key={x} className="[overflow-wrap:anywhere]">{x}</li>
          ))}
          {p.problems.length === 0 && <li>The read did not agree with our record.</li>}
        </ul>
      )}
    </li>
  );
}

function VaultLine({ q, ago, old }: { q: VaultQueue | null; ago: string | null; old: boolean }) {
  const m = q?.multisig ?? null;
  if (m === null || ago === null) {
    return (
      <li className="py-2.5 flex items-baseline justify-between gap-3 flex-wrap" data-testid="venue-vault" data-tone="unread">
        <span className="text-white font-semibold text-[13px]">The team&apos;s vault</span>
        <Mark tone="unread" ago={null} />
      </li>
    );
  }
  // A difference is said whenever it was read; a match only when the rules were read again at the end.
  const tone: Tone = !m.matchesRegistry ? 'differs' : !m.checkedAtEnd ? 'earlier' : old ? 'old' : 'ok';
  const wait = waitWords(m.timeLockSecs);
  return (
    <li className="py-2.5 space-y-1" data-testid="venue-vault" data-tone={tone}>
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <span className="text-white font-semibold text-[13px]">The team&apos;s vault</span>
        <Mark tone={tone} ago={ago} />
      </div>
      <Mono>{m.vault}</Mono>
      <p className="text-white/75 text-[12px]">
        {m.threshold} of its {m.members} keys must approve an action, then {wait ? `it waits ${wait} before it can run` : 'it can run at once: there is no wait'}.
      </p>
      {!m.checkedAtEnd && (
        <p className="text-white/60 text-[12px]">
          Read at slot {m.readSlot.toLocaleString('en-US')}, but it could not be read again at the end of this check.
        </p>
      )}
      {!m.matchesRegistry && (
        <ul className="text-amber-300 text-[12px] list-disc pl-5">
          {m.problems.map((x) => (
            <li key={x} className="[overflow-wrap:anywhere]">{x}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** The card. `artPageId`/`artIdx` name its registered art surface (lib/artSurfaces.ts). */
export function SolanaVenueLive({ artPageId, artIdx }: { artPageId: string; artIdx: number }) {
  const q = useVaultQueue();
  const now = useNowSecs(q);
  const ago = readAge(q, now);
  const progAgo = programsAge(q, now);
  return (
    <section
      className="relative isolate rounded-2xl p-4 md:p-5"
      style={{ border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(0,0,0,0.55)' }}
      aria-labelledby={`solana-venue-${artPageId}`}
      data-testid="solana-venue-live"
    >
      <CardArt pageId={artPageId} idx={artIdx} />
      <h2 id={`solana-venue-${artPageId}`} className="text-white font-bold text-lg md:text-xl mb-1" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>
        The Solana venue, read from chain
      </h2>
      <p className="text-white/80 text-[13px] mb-2" style={{ textShadow: '0 1px 3px rgba(0,0,0,0.85)' }}>
        Our four Solana programs and the vault that holds them, read from chain and checked against our address record.
      </p>
      <ul className="mb-3">
        <VaultLine q={q} ago={ago} old={isStale(q?.readAt ?? null, now)} />
        {(q?.programs ?? NOT_READ_ROWS).map((p) => (
          <ProgramLine key={p.id} p={p} vault={q?.multisig?.vault ?? VAULT} ago={progAgo} old={isStale(q?.programsReadAt ?? null, now)} slot={q?.programsSlot ?? null} />
        ))}
      </ul>
      <div className="pt-3" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
        <QueuedVaultChanges where="trust" />
      </div>
      <FinePrint summary="How this is checked" className="mt-2">
        <p className="text-white/70 text-[12px] leading-relaxed">
          Each program row reads two accounts from chain: the program, which must point at its code account, and the code account, which
          names who can change the code and the slot it last changed. A row is green only when both agree with the record our checks keep
          (scripts/addresses.json in the source). When they differ, the row says what the chain shows and what the record says. The vault
          row reads its multisig: how many keys must approve and how long an approved action waits. Read every few minutes, for everyone at
          once, and kept in between: each row says how long ago it was read, so a green row is a match as of that read, not a check made as
          you look. A read more than 20 minutes old is never green.
          {q?.programsSlot
            ? ` The programs were read at slot ${q.programsSlot.toLocaleString('en-US')}${q.multisig ? ", no earlier than this check's first read of the vault" : ''}. An answer from a node more than three minutes behind is never used.`
            : ''}
        </p>
      </FinePrint>
    </section>
  );
}
