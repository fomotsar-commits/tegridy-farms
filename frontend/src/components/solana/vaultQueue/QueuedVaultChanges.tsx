import { DisclosureArrow, FinePrint } from '../../ui/FinePrint';
import {
  isStale,
  loudNotice,
  queueSummary,
  readAge,
  standing,
  STANDARD_WAIT_SECS,
  unnamedPayees,
  useNowSecs,
  useVaultQueue,
  waitWords,
  type ActionKind,
  type QueuedAction,
  type QueuedProposal,
  type VaultMultisig,
} from '../../../lib/solana/vaultQueue';

// What the team's vault has queued, read from chain (api/vault-queue.js, roadmap item 20).
//
// The pool pages call the vault's wait the LP's time to leave; this is what is waiting. One
// heading and one line are always on screen, with any code change, switch-off or instruction
// this page cannot name said there too; the list is one press away (owner, 2026-10-13: minimal
// words, small print in drop-downs). The words say "queued" and "can be carried out", never that
// a change is going to happen, because the keys can still cancel it, and nothing here offers to
// carry anything out. An unread queue says so: it is never drawn as an empty one.

const KIND_WORDS: Record<ActionKind, string> = {
  upgrade: 'Code change',
  switches: 'Switch',
  fees: 'Fees',
  money: 'Money',
  keys: 'Keys',
  other: 'Other',
  unknown: 'Not decoded',
};
const KIND_STYLE: Record<ActionKind, string> = {
  upgrade: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
  switches: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
  fees: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
  money: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  keys: 'border-amber-500/50 bg-amber-500/10 text-amber-300',
  other: 'border-white/20 bg-white/5 text-white/70',
  unknown: 'border-red-500/50 bg-red-500/10 text-red-300',
};

/**
 * The vault's wait as read, said with when: its age when the rules were read again at the end of
 * the check, its slot when they were not. A read is kept for everyone for a few minutes, so a wait
 * is never said as now, and one that matches the site is a match as of that read.
 */
function waitLine(m: VaultMultisig, ago: string | null): string {
  const wait = waitWords(m.timeLockSecs);
  const stated = waitWords(STANDARD_WAIT_SECS);
  const read = m.checkedAtEnd && ago !== null ? `read ${ago} ago` : `read at slot ${m.readSlot.toLocaleString('en-US')}`;
  const again = m.checkedAtEnd ? '' : ' It could not be read again at the end of this check.';
  if (m.timeLockSecs === STANDARD_WAIT_SECS) return `The vault's wait was ${wait}, as this site states, when ${read}.${again}`;
  return wait
    ? `The vault's wait was ${wait} after approval when ${read}, not the ${stated} this site states.${again}`
    : `When ${read}, the vault had no wait: an approved change could run at once, not after the ${stated} this site states.${again}`;
}

const Mono = ({ children }: { children: string }) => (
  <span className="font-mono text-[11px] tracking-tight [overflow-wrap:anywhere]">{children}</span>
);

function ActionRow({ a }: { a: QueuedAction }) {
  const unnamed = unnamedPayees(a);
  return (
    <li className="space-y-1" data-testid="vault-action" data-kind={a.kind}>
      <div className="flex items-start gap-2">
        <span className={`text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-md border shrink-0 mt-0.5 ${KIND_STYLE[a.kind]}`}>
          {KIND_WORDS[a.kind]}
        </span>
        <span className="[overflow-wrap:anywhere]">{a.say}</span>
      </div>
      {unnamed.length > 0 && (
        <p className="text-amber-300 pl-1" data-testid="vault-action-unnamed">
          This site has no name for {unnamed.length === 1 ? 'the address it pays' : 'the addresses it pays'}: <Mono>{unnamed.join(', ')}</Mono>
        </p>
      )}
      {a.missing.length > 0 && (
        <p className="text-white/60 pl-1">
          At the read, {a.missing.length === 1 ? 'this account did' : 'these accounts did'} not exist: <Mono>{a.missing.join(', ')}</Mono>
        </p>
      )}
      {!a.decoded && (
        <div className="pl-1 text-white/70 space-y-0.5" data-testid="vault-action-raw">
          <p>
            Program: <Mono>{a.programId}</Mono>
          </p>
          {a.accounts.length > 0 && (
            <p>
              Accounts: <Mono>{a.accounts.map((x) => x.address).join(', ')}</Mono>
            </p>
          )}
          <p>
            Bytes: <Mono>{a.dataHex || '(none)'}</Mono>
          </p>
        </div>
      )}
    </li>
  );
}

function ProposalRow({ p, threshold, now, waitSecs }: { p: QueuedProposal; threshold: number; now: number; waitSecs: number }) {
  return (
    <li className="py-2 space-y-1.5" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }} data-testid="vault-proposal" data-index={p.index}>
      <p className="text-white/90">
        <span className="font-semibold">Proposal #{p.index}</span>
        {p.type === 'config' ? ' (a change to the vault’s own rules)' : ''}. {standing(p, threshold, now, waitSecs)}
      </p>
      {p.type === 'unreadable' || p.type === 'batch' ? (
        <p className="text-red-300">
          What it does could not be read{p.whyUnreadable ? ` (${p.whyUnreadable})` : ''}. Treat it as able to change anything the vault controls.
        </p>
      ) : null}
      {p.actions.length > 0 && <ul className="space-y-1.5">{p.actions.map((a, i) => <ActionRow key={i} a={a} />)}</ul>}
      <p className="text-white/50">
        Proposal account: <Mono>{p.proposal}</Mono>
      </p>
    </li>
  );
}

/**
 * The one line a pool, and the sheet's Add forms, keep on screen (owner's rule: warnings stay
 * visible; a heading and one line, the rest in a drop-down). Amber or red when the vault's rules or
 * a program differ from our record, or something loud is queued; quiet when the vault could not be
 * read, or was read too long ago (loudNotice). Nothing at all on a calm day.
 *
 * On screen, the worst thing and how many more, in a line or two at 390: the full explanation, with
 * the earliest time a queued change can run, is one press away under it, and so is the list where no
 * Risks drop-down holds it (`list`: the sheet's Add forms). Short, so Add stays on screen with it:
 * the whole line pushed Add below the fold on every day that was not calm, and the sheet's top moved
 * when it came late (the fourth independent read, 2026-12-11).
 */
const TONE_TEXT = { red: 'text-red-300', amber: 'text-amber-300', quiet: 'text-white/60' } as const;

export function QueuedVaultWarning({ list = false }: { list?: boolean }) {
  const q = useVaultQueue();
  const now = useNowSecs(q);
  const n = loudNotice(q, now);
  if (!n) return null;
  return (
    <div role="status" data-testid="vault-queue-warning" data-tone={n.tone}>
      <details className="group">
        <summary className={`flex min-h-[44px] cursor-pointer select-none list-none items-center gap-1.5 text-[12px] font-medium leading-snug [overflow-wrap:anywhere] [&::-webkit-details-marker]:hidden ${TONE_TEXT[n.tone]}`}>
          <DisclosureArrow />
          <span data-testid="vault-queue-short">{n.short}</span>
        </summary>
        <div className="space-y-2 pb-2 text-[12px] leading-relaxed text-white/75">
          <p className={TONE_TEXT[n.tone]} data-testid="vault-queue-full">
            {n.line}
          </p>
          {list && n.tone !== 'quiet' && <QueuedVaultChanges />}
        </div>
      </details>
    </div>
  );
}

/**
 * The panel. `where` sets the heading level only: inside a Risks drop-down it is a small
 * heading, on a trust page a card's subheading.
 */
export function QueuedVaultChanges({ where = 'pools' }: { where?: 'pools' | 'trust' }) {
  const q = useVaultQueue();
  const now = useNowSecs(q);
  const s = queueSummary(q, now);
  const live = q?.state === 'ok' ? q.queued.filter((p) => p.canStillRun) : [];
  const dead = q?.state === 'ok' ? q.queued.filter((p) => !p.canStillRun) : [];
  // The vault's rules, whenever its multisig was read: a queue that was not read never hides a cut wait.
  const rules = q?.multisig ?? null;
  const waitDiffers = rules !== null && rules.timeLockSecs !== STANDARD_WAIT_SECS;
  const wait = rules ? waitWords(rules.timeLockSecs) : null;
  // On a pool the wait is said even when it matches, with when it was read. On the trust card the
  // vault row above says it, dated, so only a wait that differs is said again here.
  const sayWait = rules !== null && (waitDiffers || where === 'pools');
  // A match read long ago is not calm (STALE_AFTER_SECS).
  const waitTone = waitDiffers || isStale(q?.readAt ?? null, now) ? 'amber' : 'calm';
  const Heading = where === 'trust' ? 'h3' : 'p';
  return (
    <div className="space-y-1.5 text-[12px] leading-relaxed" data-testid="vault-queue" id={where === 'trust' ? 'vault-queue' : undefined}>
      <Heading className="text-white font-semibold text-[13px]">Queued vault changes</Heading>
      {/* One polite status region: a change to the wait is announced too, also when the queue was not
          read and the wait is the one thing that changed (CodeRabbit, 2026-12-10). */}
      <div role="status" className="space-y-1.5" data-testid="vault-queue-status">
        <p className={s.tone === 'calm' ? 'text-white/80' : 'text-amber-300'} data-testid="vault-queue-line">
          {s.line}
        </p>
        {s.loud && (
          <p className={s.tone === 'red' ? 'text-red-300' : 'text-amber-300'} data-testid="vault-queue-loud">
            {s.loud}
          </p>
        )}
        {sayWait && rules && (
          <p className={waitTone === 'amber' ? 'text-amber-300' : 'text-white/70'} data-testid="vault-queue-wait" data-tone={waitTone}>
            {waitLine(rules, readAge(q, now))}
          </p>
        )}
      </div>
      {q?.state === 'ok' && (
        <FinePrint summary={live.length ? 'The list' : 'How this is read'} testId="vault-queue-list">
          {live.length > 0 && (
            <ul>
              {live.map((p) => (
                <ProposalRow key={p.index} p={p} threshold={q.multisig.threshold} now={now} waitSecs={q.multisig.timeLockSecs} />
              ))}
            </ul>
          )}
          {dead.length > 0 && (
            <>
              <p className="pt-2 text-white/70">Still open on chain, but can no longer run:</p>
              <ul>
                {dead.map((p) => (
                  <ProposalRow key={p.index} p={p} threshold={q.multisig.threshold} now={now} waitSecs={q.multisig.timeLockSecs} />
                ))}
              </ul>
            </>
          )}
          <p className="pt-2 text-white/60">
            Read from chain every few minutes: every proposal of the vault&apos;s multisig <Mono>{q.multisig.address}</Mono> that can still be
            approved or carried out, decoded from the instructions it holds.{' '}
            {wait ? `Each one waits ${wait} after its approval before it can run` : 'Each one can run as soon as it is approved: there is no wait'}, and
            the keys can still cancel it, so a queued change may never happen. A queued change to the vault&apos;s own rules can shorten that
            wait: the vault applies the wait as it stands when a change is carried out, so once a cut runs, changes approved before it can
            run sooner. An instruction this page cannot name is shown as its raw bytes.{' '}
            {q.proposalsSlots.from === q.proposalsSlots.to
              ? `Proposals as they stood at slot ${q.proposalsSlots.to.toLocaleString('en-US')}`
              : `Proposals were read in batches from slot ${q.proposalsSlots.from.toLocaleString('en-US')} to slot ${q.proposalsSlots.to.toLocaleString('en-US')}, so one opened in between may only show at the next read`}
            {q.scanned.from && q.scanned.from > 1 ? `; proposals before #${q.scanned.from} were not read` : ''}. The vault&apos;s rules were read
            again at slot {q.multisig.readSlot.toLocaleString('en-US')}, after the list, and had not changed.
          </p>
        </FinePrint>
      )}
    </div>
  );
}
