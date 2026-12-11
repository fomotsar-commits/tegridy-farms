// What the team's Solana vault has queued, and who holds the four Solana programs, as
// /api/vault-queue reads them from chain (api/_lib/vault-queue.js; roadmap item 20).
//
// Fail closed: an answer that is not exactly the shape the server sends is "unread", and a
// part that was not read never draws a green row or an empty list ("nothing queued" is a claim,
// and it is made only from a read that returned). The four program rows are always there: as
// read, or each "not read" (the programs and the queue are read side by side, and one failing
// never hides the other). The vault's own rules are their own read too: a queue that was not
// read keeps them when the multisig was, so a cut or removed wait is still said. Read only:
// nothing here signs or links to anything that could carry a proposal out.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { VENUE_PROGRAMS } from '../../../api/_lib/venuePrograms.js';

export const VAULT_QUEUE_URL = '/api/vault-queue';
/** The server keeps its answer a few minutes; asking more often only reads its cache. */
export const VAULT_QUEUE_REFRESH_MS = 3 * 60_000;
/**
 * How long the browser waits. The server gives up on the chain at READ_DEADLINE_MS (10 s, in
 * api/_lib/vault-queue.js) and answers 502 itself, so the browser hears the server's own answer;
 * the server's test pins the order.
 */
export const VAULT_QUEUE_TIMEOUT_MS = 15_000;

export type ActionKind = 'upgrade' | 'switches' | 'fees' | 'money' | 'keys' | 'other' | 'unknown';
const KINDS: readonly ActionKind[] = ['upgrade', 'switches', 'fees', 'money', 'keys', 'other', 'unknown'];

export interface QueuedAction {
  program: string | null;
  programId: string;
  name: string | null;
  kind: ActionKind;
  say: string;
  accounts: { address: string; label?: string }[];
  /** The accounts it would send money or SOL to, each with its name when this site has one. */
  paysTo: { address: string; label?: string }[];
  dataHex: string | null;
  decoded: boolean;
  /** Accounts it would close or upgrade from that did not exist at the read. */
  missing: string[];
}

export type ProposalStatus = 'draft' | 'active' | 'approved' | 'running' | 'unreadable';

export interface QueuedProposal {
  index: number;
  proposal: string;
  status: ProposalStatus;
  /** Unix seconds of the status (the approval time, for an approved one). */
  statusAt: number | null;
  approvals: number | null;
  /** Unix seconds from which an approved one may be carried out: approval + the time lock. */
  runnableAt: number | null;
  canStillRun: boolean;
  whyNot: string | null;
  /** Accounts it would close or upgrade from that do not exist now: as the chain stands it would fail. */
  blockedBy: string[];
  type: 'vault' | 'config' | 'batch' | 'unreadable';
  whyUnreadable: string | null;
  actions: QueuedAction[];
}

export interface ProgramRow {
  id: string;
  name: string;
  program: string;
  programData: string;
  /** False when the server could not read this program: then every value below is null or false. */
  read: boolean;
  /** Who can change its code. Null with `upgradeAuthorityRead` is no one; null without it is not read. */
  upgradeAuthority: string | null;
  upgradeAuthorityRead: boolean;
  registryUpgradeAuthority: string;
  lastDeploySlot: number | null;
  matchesRegistry: boolean;
  problems: string[];
}

export interface VaultMultisig {
  address: string;
  vault: string;
  threshold: number;
  members: number;
  timeLockSecs: number;
  matchesRegistry: boolean;
  problems: string[];
  /** The slot these rules were read at. */
  readSlot: number;
  /**
   * True when they were read at the end of the check, after the queue. False when they are an
   * earlier read that could not be read again: never drawn as a match.
   */
  checkedAtEnd: boolean;
}

export type VaultQueue =
  /**
   * `multisig` is the vault's rules when the multisig was read, null when it was not. `readAt` is
   * when the server read them; an answer that does not say keeps no rules and no read rows.
   */
  | ({ state: 'unread'; readAt: Date | null; multisig: VaultMultisig | null; programs: ProgramRow[] } & ProgramsRead)
  | ({
      state: 'ok';
      readAt: Date;
      slot: number;
      /**
       * The slots the proposals were read at, earliest and latest. Past 100 they are read in
       * batches, each at its own slot: the same slot twice only when every batch shared it.
       */
      proposalsSlots: { from: number; to: number };
      multisig: VaultMultisig;
      queued: QueuedProposal[];
      scanned: { from: number | null; to: number | null };
      programs: ProgramRow[];
    } & ProgramsRead);

/**
 * The programs' own read: the slot the chain answered it at and when, both null when they were
 * not read. A program row is dated by this read, never by when the whole answer was made: a node
 * that answered the programs from an older slot cannot borrow a newer read's age.
 */
export interface ProgramsRead {
  programsSlot: number | null;
  programsReadAt: Date | null;
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isAddress = (v: unknown): v is string => typeof v === 'string' && ADDRESS.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/**
 * A time the server sent (ms since the epoch) as a date, or null: a count past what a Date can hold
 * makes an Invalid Date, which would read as just now (CodeRabbit, 2026-12-11).
 */
const dateOf = (v: unknown): Date | null => {
  if (!isCount(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 2_000;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const orNull = <T>(v: unknown, ok: (x: unknown) => x is T): T | null | undefined => (v === null ? null : ok(v) ? v : undefined);

class Bad extends Error {}
function need<T>(v: T | undefined): T {
  if (v === undefined) throw new Bad();
  return v;
}

function action(raw: unknown): QueuedAction {
  const a = raw as Record<string, unknown>;
  if (!a || typeof a !== 'object') throw new Bad();
  const kind = a.kind as ActionKind;
  if (!KINDS.includes(kind) || typeof a.decoded !== 'boolean' || !isText(a.say)) throw new Bad();
  // A raw action from a lookup table names its program "lookup #n": only a raw one may.
  const lookup = typeof a.programId === 'string' && /^lookup #\d+$/.test(a.programId);
  if (!isAddress(a.programId) && !(lookup && kind === 'unknown' && a.decoded === false)) throw new Bad();
  if (!a.decoded && kind !== 'unknown') throw new Bad(); // never draw an undecoded action as anything but unknown
  if (!Array.isArray(a.accounts)) throw new Bad();
  const account = (x: unknown) => {
    const r = x as Record<string, unknown>;
    if (!r || typeof r.address !== 'string') throw new Bad();
    return r.label === undefined ? { address: r.address } : { address: r.address, label: need(isText(r.label) ? r.label : undefined) };
  };
  const accounts = a.accounts.map(account);
  // Whom it pays: a decoded action always says (an empty list when it pays no one), so a payout is
  // never judged from silence. A raw one is loud as it is.
  if (a.decoded ? !Array.isArray(a.paysTo) : a.paysTo !== undefined && !Array.isArray(a.paysTo)) throw new Bad();
  const paysTo = ((a.paysTo as unknown[] | undefined) ?? []).map((x) => {
    const t = account(x);
    if (!isAddress(t.address)) throw new Bad();
    return t;
  });
  const missing = a.missing === undefined ? [] : need(Array.isArray(a.missing) && a.missing.every(isAddress) ? (a.missing as string[]) : undefined);
  return {
    program: need(orNull(a.program, isText)),
    programId: a.programId as string,
    name: need(orNull(a.name, isText)),
    kind,
    say: a.say as string,
    accounts,
    paysTo,
    dataHex: need(orNull(a.dataHex, (v): v is string => typeof v === 'string' && /^[0-9a-f]*$/.test(v))),
    decoded: a.decoded as boolean,
    missing,
  };
}

const STATUSES: readonly ProposalStatus[] = ['draft', 'active', 'approved', 'running', 'unreadable'];
const TYPES = ['vault', 'config', 'batch', 'unreadable'] as const;

function proposal(raw: unknown): QueuedProposal {
  const p = raw as Record<string, unknown>;
  if (!p || !isCount(p.index) || p.index === 0 || !isAddress(p.proposal)) throw new Bad();
  const status = p.status as ProposalStatus;
  const type = p.type as QueuedProposal['type'];
  if (!STATUSES.includes(status) || !TYPES.includes(type) || typeof p.can_still_run !== 'boolean' || !Array.isArray(p.actions)) throw new Bad();
  const runnableAt = need(orNull(p.runnable_at, isCount));
  if (status === 'approved' && runnableAt === null) throw new Bad(); // an approved one always has its time
  const actions = p.actions.map(action);
  // A transaction with nothing in it to show is unreadable, never "does nothing".
  if (actions.length === 0 && type !== 'unreadable') throw new Bad();
  const blockedBy = need(Array.isArray(p.blocked_by) && p.blocked_by.every(isAddress) ? (p.blocked_by as string[]) : undefined);
  return {
    index: p.index,
    proposal: p.proposal,
    status,
    statusAt: need(orNull(p.status_at, isCount)),
    approvals: need(orNull(p.approvals, isCount)),
    runnableAt,
    canStillRun: p.can_still_run,
    whyNot: need(orNull(p.why_not, isText)),
    blockedBy,
    type,
    whyUnreadable: need(orNull(p.why_unreadable, isText)),
    actions,
  };
}

function program(raw: unknown): ProgramRow {
  const r = raw as Record<string, unknown>;
  if (!r || !isText(r.id) || !isText(r.name) || !isAddress(r.program) || !isAddress(r.program_data) || !isAddress(r.registry_upgrade_authority)) throw new Bad();
  if (typeof r.read !== 'boolean' || typeof r.matches_registry !== 'boolean' || !isTexts(r.problems) || typeof r.upgrade_authority_read !== 'boolean') throw new Bad();
  const upgradeAuthority = need(orNull(r.upgrade_authority, isAddress));
  if (!r.upgrade_authority_read && upgradeAuthority !== null) throw new Bad(); // a key not read carries no key
  // A row the server could not read states nothing: one that claims a match, a key or a slot is refused.
  if (!r.read && (r.matches_registry || r.upgrade_authority_read || r.last_deploy_slot !== null)) throw new Bad();
  // Green only when the live key was read, IS the registry's, and nothing else disagreed.
  const matchesRegistry = r.read && r.matches_registry && r.problems.length === 0 && r.upgrade_authority_read && upgradeAuthority === r.registry_upgrade_authority;
  return {
    id: r.id,
    name: r.name,
    program: r.program,
    programData: r.program_data,
    read: r.read,
    upgradeAuthority,
    upgradeAuthorityRead: r.upgrade_authority_read,
    registryUpgradeAuthority: r.registry_upgrade_authority,
    lastDeploySlot: need(orNull(r.last_deploy_slot, isCount)),
    matchesRegistry,
    problems: r.problems,
  };
}

/** The four venue programs, each "not read": what the card says when nothing about them was read. */
export function notReadRows(): ProgramRow[] {
  return VENUE_PROGRAMS.map((p) => ({
    id: p.id,
    name: p.name,
    program: p.program,
    programData: p.programData,
    read: false,
    upgradeAuthority: null,
    upgradeAuthorityRead: false,
    registryUpgradeAuthority: p.upgradeAuthority,
    lastDeploySlot: null,
    matchesRegistry: false,
    problems: [],
  }));
}

/** The server's four program rows, each the program it should be and in its place, or null. */
function programRows(raw: unknown): ProgramRow[] | null {
  try {
    if (!Array.isArray(raw) || raw.length !== VENUE_PROGRAMS.length) return null;
    const rows = raw.map(program);
    const inPlace = rows.every((r, i) => {
      const p = VENUE_PROGRAMS[i];
      return !!p && r.id === p.id && r.name === p.name && r.program === p.program && r.programData === p.programData && r.registryUpgradeAuthority === p.upgradeAuthority;
    });
    return inPlace ? rows : null;
  } catch {
    return null;
  }
}

/**
 * The four program rows with their own read's slot and time; null when the rows themselves are not
 * the server's. Rows that say no time of their own are said as not read: a match is only ever said
 * as of its own read.
 */
function programsPart(b: Record<string, unknown> | null | undefined): ({ programs: ProgramRow[] } & ProgramsRead) | null {
  const rows = programRows(b?.programs);
  if (!rows) return null;
  const at = dateOf(b?.programs_read_at);
  const slot = b?.programs_slot;
  if (at && isCount(slot) && slot > 0) return { programs: rows, programsSlot: slot, programsReadAt: at };
  return { programs: notReadRows(), programsSlot: null, programsReadAt: null };
}

/** The server's multisig, read whole, or Bad. */
function multisig(raw: unknown): VaultMultisig {
  const m = raw as Record<string, unknown>;
  if (!m || m.read !== true || !isAddress(m.address) || !isAddress(m.vault) || !isCount(m.threshold) || !isCount(m.members) || !isCount(m.time_lock_secs)) throw new Bad();
  if (typeof m.matches_registry !== 'boolean' || !isTexts(m.problems)) throw new Bad();
  if (!isCount(m.read_slot) || typeof m.checked_at_end !== 'boolean') throw new Bad();
  return {
    address: m.address,
    vault: m.vault,
    threshold: m.threshold,
    members: m.members,
    timeLockSecs: m.time_lock_secs,
    matchesRegistry: m.matches_registry && m.problems.length === 0,
    problems: m.problems,
    readSlot: m.read_slot,
    checkedAtEnd: m.checked_at_end,
  };
}

/** The vault's rules when the server read its multisig whole; null when it did not, or said them in any other shape. */
function readMultisig(raw: unknown): VaultMultisig | null {
  try {
    return multisig(raw);
  } catch {
    return null;
  }
}

/**
 * Unread, with what the server did read: its program rows when they parse (each "not read" when
 * they do not), and the vault's rules when the multisig was read. Only with when it was read: a
 * match is said as of its read, so an answer that does not say when keeps none of it.
 */
const unread = (b?: Record<string, unknown> | null): VaultQueue => {
  const readAt = dateOf(b?.read_at);
  const part = readAt ? programsPart(b) : null;
  return {
    state: 'unread',
    readAt,
    multisig: readAt ? readMultisig(b?.multisig) : null,
    programs: part?.programs ?? notReadRows(),
    programsSlot: part?.programsSlot ?? null,
    programsReadAt: part?.programsReadAt ?? null,
  };
};

/** The server's answer, or unread when any part of it is not what the server sends. */
export function parseVaultQueue(body: unknown): VaultQueue {
  const b = (body && typeof body === 'object' ? body : null) as Record<string, unknown> | null;
  try {
    const readAt = dateOf(b?.read_at);
    if (!b || b.state !== 'ok' || !readAt || !isCount(b.slot)) return unread(b);
    const m = multisig(b.multisig);
    const part = programsPart(b);
    // A list is said only beside rules read again after it, and with the slots it was read at.
    const ps = b.proposals_slots as Record<string, unknown> | null | undefined;
    if (!Array.isArray(b.queued) || !part || !m.checkedAtEnd) return unread(b);
    if (!ps || !isCount(ps.from) || !isCount(ps.to) || ps.from > ps.to) return unread(b);
    const s = b.scanned as Record<string, unknown>;
    const scanned = { from: need(orNull(s?.from, isCount)), to: need(orNull(s?.to, isCount)) };
    return {
      state: 'ok',
      readAt,
      slot: b.slot,
      proposalsSlots: { from: ps.from, to: ps.to },
      multisig: m,
      queued: b.queued.map(proposal),
      scanned,
      ...part,
    };
  } catch {
    return unread(b);
  }
}

export async function fetchVaultQueue(fetchImpl: typeof fetch = fetch): Promise<VaultQueue> {
  try {
    const r = await fetchImpl(VAULT_QUEUE_URL, { signal: AbortSignal.timeout(VAULT_QUEUE_TIMEOUT_MS) });
    if (!r.ok) {
      // The server's own "not read" still carries the vault's rules and the four program rows,
      // each as read or not read.
      const body: unknown = await r.json().catch(() => null);
      return unread(body && typeof body === 'object' ? (body as Record<string, unknown>) : null);
    }
    return parseVaultQueue(await r.json());
  } catch {
    return unread();
  }
}

// One read shared by every panel on the page, refreshed every few minutes while one is on
// screen. A plain store rather than react-query, so a section that draws the panel needs no
// provider around it (and its tests none either).
let current: VaultQueue | null = null;
let readAtMs = 0;
let loading: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

/** The vault's rules warn: a wait other than the one this site states, or keys or rules not as our record. */
const rulesWarn = (m: VaultMultisig | null): m is VaultMultisig => m !== null && (m.timeLockSecs !== STANDARD_WAIT_SECS || !m.matchesRegistry);
/** The queue warns: something loud queued that can still run. */
const queueWarns = (q: VaultQueue): q is VaultQueue & { state: 'ok' } => q.state === 'ok' && q.queued.some((p) => p.canStillRun && loudOf(p).length > 0);
/** The earlier of two read times, either one when the other is missing. */
const earlier = (a: Date | null, b: Date | null): Date | null => (a && b ? (a.getTime() <= b.getTime() ? a : b) : (a ?? b));

/**
 * What the page shows once `next` comes in over `shown`, part by part: the vault's rules, its queue,
 * and each program row. A part that warns on screen stays until that same part is read again as of
 * its own slot or later: the rules at their read slot, the queue at its proposals' slots, a program
 * row read whole at the programs' slot. A read of another part says nothing about it, and a read that
 * failed reads none, so neither clears it (the fifth independent read and CodeRabbit, 2026-12-11:
 * a warning, then a newer read that failed, then an older calm answer from another server, and the
 * sheet showed nothing). Every other part is next's, warning or not: a warning next brings is shown.
 * A part kept is shown with its own age, so the page says how old it is.
 */
export function mergeVaultQueue(next: VaultQueue, shown: VaultQueue | null): VaultQueue {
  if (shown === null) return next;
  const keepRules = rulesWarn(shown.multisig) && !(next.multisig && next.multisig.readSlot >= shown.multisig.readSlot);
  const rules = keepRules ? shown.multisig : next.multisig;

  const shownSlot = shown.programsSlot;
  const held: ProgramRow[] = [];
  const programs = next.programs.map((row) => {
    const old = shown.programs.find((p) => p.id === row.id);
    if (!old || !differs(old)) return row;
    const readAgain = row.read && !partlyUnread(row) && next.programsSlot !== null && shownSlot !== null && next.programsSlot >= shownSlot;
    if (readAgain) return row;
    held.push(old);
    return old;
  });
  // A row kept from the older read dates every row by the older read: never newer than any of them.
  const progs: ProgramsRead & { programs: ProgramRow[] } = held.length
    ? { programs, programsSlot: Math.min(shownSlot ?? Infinity, next.programsSlot ?? Infinity), programsReadAt: earlier(shown.programsReadAt, next.programsReadAt) }
    : { programs, programsSlot: next.programsSlot, programsReadAt: next.programsReadAt };

  if (queueWarns(shown) && !(next.state === 'ok' && next.proposalsSlots.from >= shown.proposalsSlots.to)) {
    return { ...shown, multisig: rules ?? shown.multisig, ...progs };
  }
  return next.state === 'ok' ? { ...next, multisig: rules ?? next.multisig, ...progs } : { ...next, multisig: rules, ...progs };
}

function load(): void {
  if (loading) return;
  loading = fetchVaultQueue()
    .then((q) => {
      readAtMs = Date.now();
      current = mergeVaultQueue(q, current);
      for (const l of listeners) l();
    })
    .finally(() => {
      loading = null;
      schedule();
    });
}
function schedule(): void {
  if (timer || listeners.size === 0) return;
  timer = setTimeout(() => {
    timer = null;
    if (listeners.size) load();
  }, VAULT_QUEUE_REFRESH_MS);
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!current || Date.now() - readAtMs >= VAULT_QUEUE_REFRESH_MS) load();
  else schedule();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/**
 * Starts the shared read before anything on screen asks for it: a room, the pools or the sheet
 * calls it as it loads (AppLayout), so the vault's line is there when the Add sheet is drawn, not
 * after it (the independent read, 2026-12-11). An answer still fresh is used as it is; an older one
 * is read again, as when a panel asks (CodeRabbit, 2026-12-11). The answer is kept at the edge for
 * minutes, so this costs the chain nothing more.
 */
export function startVaultQueueRead(): void {
  if (!current || Date.now() - readAtMs >= VAULT_QUEUE_REFRESH_MS) load();
}

/** The shared read: null until the first answer, then the answer (unread included). */
export function useVaultQueue(): VaultQueue | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** Tests only: forget the shared read. */
export function __resetVaultQueueStore(): void {
  current = null;
  readAtMs = 0;
  loading = null;
  if (timer) clearTimeout(timer);
  timer = null;
  listeners.clear();
}

/**
 * Seconds since the epoch, moved on every 30 seconds while a panel is on screen, and again as
 * soon as a new answer arrives. Every age on the page is counted from it ("Read from chain 3
 * minutes ago", "Matched our record 3 minutes ago"): a clock that stood still would say an old
 * read was new.
 */
export function useNowSecs(answer: unknown): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    const fresh = setTimeout(tick, 0);
    const id = setInterval(tick, 30_000);
    return () => {
      clearTimeout(fresh);
      clearInterval(id);
    };
  }, [answer]);
  return now;
}

/**
 * How long ago the server read this answer, in words ("3 minutes"), or null when it does not say.
 * The answer is kept for everyone and read again every few minutes, so this is never "now".
 */
export function readAge(q: VaultQueue | null, nowSecs: number): string | null {
  return q?.readAt ? ageOf(q.readAt, nowSecs) : null;
}
const ageOf = (readAt: Date, nowSecs: number): string => timeLeft(Math.max(0, nowSecs - Math.floor(readAt.getTime() / 1000)));

/** How long ago the programs were read, by their own read; null when they were not. */
export function programsAge(q: VaultQueue | null, nowSecs: number): string | null {
  return q?.programsReadAt ? ageOf(q.programsReadAt, nowSecs) : null;
}

/**
 * Past this a read is never calm or green: the server reads every few minutes, so a read this old
 * means something kept it (a cache gone wrong). Said in amber, with its age.
 */
export const STALE_AFTER_SECS = 20 * 60;
export function isStale(readAt: Date | null, nowSecs: number): boolean {
  return readAt !== null && nowSecs - Math.floor(readAt.getTime() / 1000) > STALE_AFTER_SECS;
}

/** "1 day 4 hours", "3 hours 20 minutes", "12 minutes": the time left, in two parts at most. */
export function timeLeft(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (d > 0) return h > 0 ? `${part(d, 'day')} ${part(h, 'hour')}` : part(d, 'day');
  if (h > 0) return m > 0 ? `${part(h, 'hour')} ${part(m, 'minute')}` : part(h, 'hour');
  return m > 0 ? part(m, 'minute') : 'under a minute';
}

/**
 * The vault's set wait in words, in hours as the site states its own: "48 hours", "1 hour",
 * "90 minutes", "45 seconds", never "2 days" beside "48 hours". The server says it the same way
 * (api/_lib/vault-queue.js waitWords). Null when there is no wait at all, so a sentence can say so
 * plainly ("under a minute" is for a countdown that has some time left).
 */
export function waitWords(secs: number): string | null {
  const s = Math.max(0, Math.floor(secs));
  if (s === 0) return null;
  const part = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
  if (s % 3_600 === 0) return part(s / 3_600, 'hour');
  if (s % 60 === 0) return part(s / 60, 'minute');
  return part(s, 'second');
}

/** A UTC time as "Dec 5, 03:53 UTC". */
export function utc(secs: number): string {
  const d = new Date(secs * 1000);
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mon} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/**
 * Where a queued proposal stands, in one line. Says "queued" and "can be carried out", never that it
 * is going to happen. `waitSecs` is the vault's wait as read (null when it was not): a proposal
 * being voted on is told the wait it would meet, or that there is none.
 */
export function standing(p: QueuedProposal, threshold: number, nowSecs: number, waitSecs: number | null = null): string {
  if (!p.canStillRun) return p.whyNot ?? 'It can no longer run.';
  switch (p.status) {
    case 'approved': {
      const at = p.runnableAt as number;
      if (p.blockedBy.length) {
        // It stays queued: an account created again at that address would let it run.
        const one = p.blockedBy.length === 1;
        const needs = `it needs ${one ? 'an account that does' : 'accounts that do'} not exist now, so as the chain stands it would fail`;
        return at > nowSecs
          ? `Approved. Queued until ${utc(at)}: ${timeLeft(at - nowSecs)} left, but ${needs}.`
          : `Approved. Its wait ended ${utc(at)}, but ${needs}. If ${one ? 'an account is created at that address' : 'accounts are created at those addresses'}, it could run at any time.`;
      }
      return at > nowSecs
        ? `Approved. Queued until ${utc(at)}: ${timeLeft(at - nowSecs)} left.`
        : `Approved. Its wait ended ${utc(at)}: the vault can carry it out at any time.`;
    }
    case 'active':
      return `Being voted on: ${p.approvals ?? 0} of ${threshold} approvals. ${
        waitSecs === null ? 'Once approved, it waits before it can run.' : waitSecs > 0 ? `Once approved, it waits ${waitWords(waitSecs)} before it can run.` : 'Once approved, it can run at once: the vault has no wait.'
      }`;
    case 'draft':
      return 'A draft, not yet open for votes.';
    case 'running':
      return 'Marked as running by the vault.';
    default:
      return 'Its proposal could not be read.';
  }
}

/**
 * The kinds an LP should see before opening the list. `keys` is the vault's own keys and rules
 * (who must approve, how long an approved change waits) and who holds a program's upgrade key or
 * collects the venue's share: a queued cut of the wait shortens every wait queued with it, since
 * Squads applies the wait as it stands when a change is carried out. `fees` is any change to a fee
 * or to how one is shared: what a trade costs and what LPs earn. Money is loud only when it would go
 * to an address this site has no name for (`unnamed`); money to a named one, like #18 and #39, is a
 * calm count in the list (the owner's call, 2026-12-10).
 */
export const LOUD: readonly ActionKind[] = ['upgrade', 'switches', 'keys', 'fees', 'unknown'];

/** Why a proposal is loud, in the order it is said. */
type LoudWhy = 'upgrade' | 'switches' | 'keys' | 'fees' | 'unnamed' | 'unknown';
const LOUD_ORDER: readonly LoudWhy[] = ['upgrade', 'switches', 'keys', 'fees', 'unnamed', 'unknown'];
/**
 * The worst first, for the one kind a line with several names (queuedNotice) and the one line on
 * screen. Money to an address this site has no name for comes first: a leak is said first, never
 * folded into "and N more" (the owner's rule; the fifth independent read, 2026-12-11).
 */
const WORST_FIRST: readonly LoudWhy[] = ['unnamed', 'unknown', 'upgrade', 'keys', 'switches', 'fees'];

const LOUD_WORDS: Record<LoudWhy, string> = {
  upgrade: 'a program code change',
  switches: 'a switch on a pool or fee tier',
  keys: "a change to the vault's keys or rules, or to who holds a key or collects a fee",
  fees: 'a change to a fee or to how it is shared',
  unnamed: 'money sent to an address this site has no name for',
  unknown: 'an instruction this page cannot name',
};

/** What a proposal holds, by kind: one that could not be read, or a batch, is "unknown". */
const kindsOf = (p: QueuedProposal): ActionKind[] => (p.type === 'unreadable' || p.type === 'batch' ? ['unknown'] : p.actions.map((a) => a.kind));
/** The addresses an action would pay that this site has no name for. */
export const unnamedPayees = (a: QueuedAction): string[] => [...new Set(a.paysTo.filter((t) => !t.label).map((t) => t.address))];
/** Why a proposal is loud: its loud kinds, and money it would send to an address with no name here. */
const loudOf = (p: QueuedProposal): LoudWhy[] => {
  const why = new Set<LoudWhy>(kindsOf(p).filter((k): k is LoudWhy & ActionKind => LOUD.includes(k)));
  if (p.actions.some((a) => unnamedPayees(a).length > 0)) why.add('unnamed');
  return LOUD_ORDER.filter((w) => why.has(w));
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The one line on screen: how many are queued, and anything loud among them. */
export function queueSummary(q: VaultQueue | null, nowSecs: number): { line: string; loud: string | null; tone: 'calm' | 'amber' | 'red' } {
  if (q === null) return { line: 'Reading what the vault has queued…', loud: null, tone: 'calm' };
  if (q.state === 'unread') {
    // When the vault's rules were read, the card says them: only the queue was not read.
    // "We could not read" is true however it went: the vault, the node, the reader's own budget, a limit.
    const what = q.multisig ? "we could not read the vault's queue just now" : 'we could not read the vault just now';
    return { line: `Not read: ${what}. That does not mean nothing is queued.`, loud: null, tone: 'amber' };
  }
  const live = q.queued.filter((p) => p.canStillRun);
  const ago = ageOf(q.readAt, nowSecs);
  // A vault past the server's scan cap was read from its newest proposals only: the line says so.
  const from = q.scanned.from !== null && q.scanned.from > 1 ? q.scanned.from : null;
  const unscanned = from === null ? '' : ` Proposals before #${from} were not read.`;
  // Proposals read in batches that answered at different slots are no one moment: the line says
  // so itself, and never that nothing IS queued (the drop-down has the slots).
  const batched = q.proposalsSlots.from !== q.proposalsSlots.to;
  // A read this old is said as old, and never calm (STALE_AFTER_SECS).
  const old = isStale(q.readAt, nowSecs);
  // An empty list is said as of its read, never as now, from one slot too: a proposal can open
  // for a transaction already made after its account was read, and the vault's own bytes do not
  // change, so the check at the end does not see it (CodeRabbit, 2026-12-10).
  const empty = live.length === 0;
  const read = (batched
    ? `Read from chain in batches ${ago} ago, so a change proposed during that read may only show at the next one.`
    : empty
      ? `Read from chain ${ago} ago, so a change proposed since then may only show at the next read.`
      : `Read from chain ${ago} ago.`) + (old ? ' That is longer ago than it should be: it is read every few minutes.' : '');
  if (empty) {
    return from === null
      ? { line: `Nothing was queued at the last read. ${read}`, loud: null, tone: old ? 'amber' : 'calm' }
      : { line: `Nothing was queued among proposals #${from} to #${q.scanned.to} at the last read.${unscanned} ${read}`, loud: null, tone: 'amber' };
  }
  const approved = live.filter((p) => p.status === 'approved');
  const ready = approved.filter((p) => (p.runnableAt ?? Infinity) <= nowSecs).length;
  const blocked = approved.filter((p) => p.blockedBy.length > 0).length;
  // A draft is not open for votes yet: it is counted apart, never as "being voted on".
  const voting = live.filter((p) => p.status === 'active').length;
  const drafts = live.filter((p) => p.status === 'draft').length;
  const its = (n: number) => (n === 1 ? 'its' : 'their');
  // Those waiting on an account are counted among the approved, never beside them: a reader adds up
  // only what is said once (the independent read, 2026-12-10).
  const needs = (n: number) => `${n === 1 ? 'needs an account that does' : 'need accounts that do'} not exist now`;
  const among = approved.length === 1 ? `it ${needs(1)}` : `${blocked} of ${ready === approved.length ? 'them' : `the ${approved.length} approved`} ${needs(blocked)}`;
  const parts = [
    (approved.length === 0
      ? ''
      : ready === approved.length
        ? `${approved.length} approved and past ${its(ready)} wait`
        : ready
          ? `${approved.length} approved, ${ready} past ${its(ready)} wait`
          : `${approved.length} approved`) + (blocked ? `; ${among}` : ''),
    voting ? `${voting} being voted on` : '',
    drafts ? plural(drafts, 'draft not yet open for votes', 'drafts not yet open for votes') : '',
    live.length - approved.length - voting - drafts > 0 ? `${live.length - approved.length - voting - drafts} other` : '',
  ].filter(Boolean);
  const why = new Set<LoudWhy>(live.flatMap(loudOf));
  const loudKinds = LOUD_ORDER.filter((w) => why.has(w));
  const loud = loudKinds.length ? `Includes ${loudKinds.map((k) => LOUD_WORDS[k]).join('; ')}.` : null;
  return {
    line: `${plural(live.length, 'change', 'changes')} queued in the vault: ${parts.join(blocked ? '; ' : ', ')}.${unscanned} ${read}`,
    loud,
    tone: loudKinds.includes('unknown') ? 'red' : loudKinds.length || from !== null || old ? 'amber' : 'calm',
  };
}

/** The wait this site states (48 hours), and the multisig's record. */
export const STANDARD_WAIT_SECS = 172_800;

/**
 * A program row the server read, but with a part it could not read (its upgrade key, say): "not
 * read", never "differs". It did not differ; it was not read (the independent read, 2026-12-11).
 */
export const partlyUnread = (p: ProgramRow): boolean =>
  p.read && !p.matchesRegistry && p.problems.length > 0 && p.problems.every((x) => /could not be read/i.test(x));
/** A program row read, but not as our record says: a difference, not a read that fell short. */
export const differs = (p: ProgramRow): boolean => p.read && !p.matchesRegistry && !partlyUnread(p);
/** A program row not read as of the programs' own read: not read at all, undated, or read in part. */
const programUnread = (p: ProgramRow, q: VaultQueue): boolean => !p.read || q.programsReadAt === null || partlyUnread(p);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Each loud kind queued, as the one line on screen says it: the drop-down says it in full (LOUD_WORDS). */
const LOUD_SHORT: Record<LoudWhy, string> = {
  upgrade: 'a program code change',
  switches: 'a pool switch',
  keys: 'a key or rule change',
  fees: 'a fee change',
  unnamed: 'money to an unnamed address',
  unknown: 'an instruction this page cannot name',
};

export type VaultNotice = { line: string; short: string; tone: 'amber' | 'red' | 'quiet' };

/**
 * What stays on screen outside a drop-down (owner's rule: warnings stay visible; a heading and one
 * line, the rest in a drop-down). Amber (red for an instruction this page cannot name) when the
 * vault's rules or a program already differ from our record, or something loud is queued. Quiet when
 * the vault or the programs could not be read, or were read longer ago than they should be: silence
 * there would look like a calm day (the independent reads, 2026-12-10 and -11).
 *
 * `short` is the one line on screen: the worst thing and how many more ("Queued in the vault: a fee
 * change, and 2 more."), or on a quiet day its one fact in a few words ("Vault not read."). `line`
 * says everything in full, with the earliest time a queued change can run, in the drop-down under it
 * (the fourth independent read, 2026-12-11: the whole line on screen pushed Add below the fold).
 * Null while the first read is on its way, and on a calm day.
 */
export function loudNotice(q: VaultQueue | null, nowSecs: number): VaultNotice | null {
  if (q === null) return null;
  const said: string[] = [];
  const differences: string[] = [];
  const rules = q.multisig;
  // Rules read early in a check that could not read them again are said with their slot (CodeRabbit, 2026-12-11).
  const unchecked = rules && !rules.checkedAtEnd ? ` That was read at slot ${rules.readSlot.toLocaleString('en-US')} and could not be checked again.` : '';
  if (rules && rules.timeLockSecs !== STANDARD_WAIT_SECS) {
    const w = waitWords(rules.timeLockSecs);
    said.push(`The team's vault ${w ? `waits ${w}` : 'has no wait'} after approval, not the 48 hours this site states.${unchecked}`);
    differences.push(w ? `The vault waits ${w}, not 48 hours` : 'The vault has no wait, not 48 hours');
  } else if (rules && !rules.matchesRegistry) {
    said.push(`The team's vault's keys or rules do not match our record.${unchecked}`);
    differences.push("The vault's keys or rules differ from our record");
  }
  const moved = q.programs.filter(differs);
  if (moved.length) {
    const names = moved.map((p) => `the ${p.name.toLowerCase()}`);
    said.push(`${capital(names.join(' and '))} ${moved.length === 1 ? 'does' : 'do'} not match our record.`);
    differences.push(moved.length === 1 ? `${capital(names[0] as string)} differs from our record` : `${moved.length} programs differ from our record`);
  }
  const queued = q.state === 'ok' ? queuedNotice(q, nowSecs) : null;
  if (queued) said.unshift(queued.line);

  // What could not be read, or was read long ago: said quietly, and counted beside a warning.
  const unreadProgs = q.programs.filter((p) => programUnread(p, q));
  const all = unreadProgs.length > 0 && unreadProgs.length === q.programs.length;
  const progs = unreadProgs.length === 0 ? null : all ? "the venue's programs" : unreadProgs.map((p) => `the ${p.name.toLowerCase()}`).join(' and ');
  const quiet: { line: string; short: string }[] = [];
  if (q.state === 'unread') {
    if (said.length) quiet.push({ line: "The vault's queue could not be read just now.", short: 'Vault queue not read' });
    else if (rules) quiet.push({ line: "The queue in the team's vault could not be read just now: something may be queued.", short: 'Vault queue not read' });
    else if (all) return { line: "The team's vault and the venue's programs could not be read just now: something may be queued.", short: 'Vault not read.', tone: 'quiet' };
    else quiet.push({ line: "The team's vault could not be read just now: something may be queued.", short: 'Vault not read' });
  } else if (isStale(q.readAt, nowSecs) && q.readAt) {
    // Beside a warning too: the warning is as of then (CodeRabbit, 2026-12-11).
    quiet.push({ line: `The team's vault was last read ${ageOf(q.readAt, nowSecs)} ago: a change queued since may not show.`, short: 'Vault not read recently' });
  }
  if (progs) {
    const one = unreadProgs.length === 1 ? (unreadProgs[0] as ProgramRow).name : null;
    quiet.push({ line: `${capital(progs)} could not be read just now.`, short: all ? 'Programs not read' : one ? `${one} not read` : `${unreadProgs.length} programs not read` });
  }
  // Programs read, but longer ago than they should be: their own read, apart from the queue's
  // (CodeRabbit, 2026-12-11). Read with a queue as old, the line about the vault says it already.
  const vaultAsOld = q.state === 'ok' && isStale(q.readAt, nowSecs) && q.programsReadAt !== null && q.programsReadAt.getTime() >= q.readAt.getTime();
  if (!all && q.programsReadAt && isStale(q.programsReadAt, nowSecs) && !vaultAsOld) {
    quiet.push({ line: `The venue's programs were last read ${ageOf(q.programsReadAt, nowSecs)} ago.`, short: 'Programs not read recently' });
  }

  if (said.length === 0) {
    const first = quiet[0];
    return first ? { line: quiet.map((x) => x.line).join(' '), short: `${first.short}.`, tone: 'quiet' } : null;
  }
  // The one line: something loud queued, worst first, and how many other kinds are queued; else what
  // already differs. "And N more" counts only what is queued (the fifth independent read, 2026-12-11:
  // it counted rules and unread reads as more queued changes). The rest is in the line in full.
  const kinds = queued?.kinds ?? [];
  const short = kinds.length
    ? `Queued in the vault: ${LOUD_SHORT[kinds[0] as LoudWhy]}${kinds.length > 1 ? `, and ${kinds.length - 1} more` : ''}.`
    : `${differences[0]}.`;
  return { line: [...said, ...quiet.map((x) => x.line)].join(' '), short, tone: queued?.tone === 'red' ? 'red' : 'amber' };
}

/** Something loud queued, with the earliest time it can run, and its kinds worst first; null when nothing loud is queued. */
function queuedNotice(q: VaultQueue & { state: 'ok' }, nowSecs: number): { line: string; tone: 'amber' | 'red'; kinds: LoudWhy[] } | null {
  const loud = q.queued.filter((p) => p.canStillRun && loudOf(p).length > 0);
  if (loud.length === 0) return null;
  const kinds = LOUD_ORDER.filter((k) => loud.some((p) => loudOf(p).includes(k)));
  // One or two kinds are named. More are said as the worst and how many others: the line stays
  // short, and the whole list is in the drop-down under it ("Includes …", queueSummary). The worst is
  // money to an address with no name here, then one this page cannot name, then a code change (the
  // independent reads, 2026-12-11: 80 words in red; a leak said last).
  const worst = WORST_FIRST.find((k) => kinds.includes(k)) as LoudWhy;
  const what = kinds.length <= 2 ? kinds.map((k) => LOUD_WORDS[k]).join('; ') : `${LOUD_SHORT[worst]}, and ${plural(kinds.length - 1, 'other kind', 'other kinds')} of change`;
  const one = loud.length === 1;
  const lead = `Queued in the team's vault: ${what}.`;
  const wait = waitWords(q.multisig.timeLockSecs);
  let when: string;
  if (loud.some((p) => p.status === 'unreadable')) {
    when = `${one ? 'It' : 'A proposal among them'} could not be read: treat it as able to run at any time.`;
  } else {
    // Approved (or marked running): from approval plus the wait. Not approved yet: the wait from then.
    const runs = loud.filter((p) => p.status === 'approved' || p.status === 'running');
    // One waiting on an account that does not exist now would fail as the chain stands: it is never
    // the one that "can run" from a time (CodeRabbit, 2026-12-11). It stays in the list.
    const times = runs.filter((p) => p.blockedBy.length === 0).map((p) => p.runnableAt ?? nowSecs);
    if (runs.length === 0) {
      when = wait
        ? `Not approved yet: once approved, ${one ? 'it waits' : 'each waits'} ${wait} before it can run.`
        : 'Not approved yet: there is no wait, so once approved it can run at once.';
    } else if (times.length === 0) {
      when = `${runs.length === 1 ? 'It needs an account that does' : 'Each needs an account that does'} not exist now: as the chain stands, it would fail.`;
    } else {
      const first = Math.min(...times);
      when = first <= nowSecs
        ? `${one ? 'Its wait has ended' : 'The wait has ended for one of them'}: the vault can carry it out at any time.`
        : `${one ? 'It' : 'The first'} can run from ${utc(first)}.`;
    }
  }
  return { line: `${lead} ${when}`, tone: kinds.includes('unknown') ? 'red' : 'amber', kinds: WORST_FIRST.filter((k) => kinds.includes(k)) };
}
