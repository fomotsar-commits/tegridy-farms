// The swap page's notes are shared by every tab: what one tab writes must never drop
// another's, and a tab still on the earlier build, which reads only the list under the
// scope's own key, must still find every note.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_NOTES,
  PENDING_TRADE_TTL_MS,
  clearPendingTrade,
  noteKey,
  readPendingTrades,
  savePendingTrade,
  swapPendingScope,
  type PendingTrade,
} from './pendingTrade';
import { usePendingTrades } from './usePendingTrades';

const scope = swapPendingScope('9'.repeat(44));
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sigOf = (i: number) => (ALPHABET[Math.floor(i / 58)]! + ALPHABET[i % 58]!).repeat(44);
const MINE = sigOf(1);
const THEIRS = sigOf(2);
const OLDER = sigOf(3);

const note = (signature: string) => ({ kind: 'jupiter-swap' as const, signature, lastValidBlockHeight: 10 });
const send = (signature: string, now?: number) => savePendingTrade(scope, note(signature), now);
const held = (now?: number) => readPendingTrades(scope, now).map((n) => n.signature).sort();
const all = (...sigs: string[]) => [...sigs].sort();

/** What a tab on the earlier build does: it reads one list under the scope's own key, and rewrites it whole. */
const earlierBuild = {
  read: (): PendingTrade[] => JSON.parse(localStorage.getItem(scope) ?? '[]') as PendingTrade[],
  held: () => earlierBuild.read().map((n) => n.signature).sort(),
  write: (notes: object[]) =>
    notes.length === 0 ? localStorage.removeItem(scope) : localStorage.setItem(scope, JSON.stringify(notes)),
  send: (signature: string) => earlierBuild.write([{ ...note(signature), sentAt: Date.now() }, ...earlierBuild.read()]),
};

/** Storage is full: from here nothing may take more than is stored now. */
function storageFull(): void {
  const size = () => Object.keys(localStorage).reduce((n, k) => n + k.length + localStorage.getItem(k)!.length, 0);
  const quota = size();
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    const was = this.getItem(k);
    const next = size() - (was === null ? 0 : k.length + was.length) + k.length + v.length;
    if (next > quota) throw new DOMException('full', 'QuotaExceededError');
    set.call(this, k, v);
  });
}

/** Storage takes one more write and no other. */
function roomForOneWrite(): void {
  const set = Storage.prototype.setItem;
  let room = 1;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (room-- <= 0) throw new DOMException('full', 'QuotaExceededError');
    set.call(this, k, v);
  });
}

/**
 * Another tab does `theirs` after `mine` has worked out what to store and before one of its
 * writes lands. Tried before each write `mine` makes: `check` runs after every one.
 */
function interleaved(set_up: () => void, mine: () => void, theirs: () => void, check: () => void): void {
  let tried = 0;
  for (let at = 1; ; at += 1) {
    localStorage.clear();
    set_up();
    let writes = 0;
    let slipped = false;
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    const slip = () => {
      writes += 1;
      if (writes !== at || slipped) return;
      slipped = true;
      theirs();
    };
    const spies = [
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) { slip(); set.call(this, k, v); }),
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) { slip(); remove.call(this, k); }),
    ];
    mine();
    spies.forEach((s) => s.mockRestore());
    if (!slipped) break;
    tried += 1;
    check();
  }
  expect(tried, 'control: the other tab never wrote').toBeGreaterThan(0);
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('another tab writing between a write being worked out and landing', () => {
  it('a new note keeps it', () => {
    interleaved(
      () => send(OLDER),
      () => send(MINE),
      () => send(THEIRS),
      () => expect(held()).toEqual(all(OLDER, MINE, THEIRS)),
    );
  });

  it('a note written again keeps it', () => {
    interleaved(
      () => send(MINE),
      () => send(MINE),
      () => send(THEIRS),
      () => expect(held()).toEqual(all(MINE, THEIRS)),
    );
  });

  it('letting one go keeps it, and lets that one go', () => {
    interleaved(
      () => {
        send(OLDER);
        send(MINE);
      },
      () => clearPendingTrade(scope, MINE),
      () => send(THEIRS),
      () => expect(held()).toEqual(all(OLDER, THEIRS)),
    );
  });

  it('a late read of a note being let go does not write it back', () => {
    // What a send path does when a block height arrives late: look for the note, then write it again.
    const late = () => {
      if (held().includes(MINE)) send(MINE);
    };
    interleaved(
      () => send(MINE),
      () => clearPendingTrade(scope, MINE),
      late,
      () => expect(held()).toEqual([]),
    );
  });

  it.each(['before the list copy lands', 'after the list copy lands', 'before the entry lands'] as const)(
    'a note let go %s of a late write stays let go',
    (when) => {
      const sent = { ...note(MINE), sentAt: Date.now() - 5_000 };
      savePendingTrade(scope, sent);
      const set = Storage.prototype.setItem;
      let slipped = false;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        const here = !slipped && k === (when === 'before the entry lands' ? `${scope}:${MINE}` : scope);
        if (here) slipped = true;
        if (here && when !== 'after the list copy lands') clearPendingTrade(scope, MINE);
        set.call(this, k, v);
        if (here && when === 'after the list copy lands') clearPendingTrade(scope, MINE);
      });
      savePendingTrade(scope, { ...sent, lastValidBlockHeight: 11 });
      expect(slipped, 'control: the other tab never let it go').toBe(true);
      expect(held()).toEqual([]);
      expect(earlierBuild.held()).toEqual([]);
    },
  );

  it('a late write that starts after the note was let go writes nothing back', () => {
    const sent = { ...note(MINE), sentAt: Date.now() - 5_000 };
    savePendingTrade(scope, sent);
    clearPendingTrade(scope, MINE);
    savePendingTrade(scope, { ...sent, lastValidBlockHeight: 11 });
    expect(held()).toEqual([]);
    expect(earlierBuild.held()).toEqual([]);
  });

  it('"start over" keeps a note this tab has not shown yet', () => {
    const { result } = renderHook(() => usePendingTrades(scope, null, vi.fn(), { live: true }));
    act(() => result.current.hold(note(MINE)));
    expect(result.current.notes.map((n) => n.signature)).toEqual([MINE]);
    // Another tab sends: its note is in storage, and the event that says so has not arrived.
    send(THEIRS);
    act(() => result.current.dismiss());
    expect(held()).toEqual([THEIRS]);
    expect(result.current.notes.map((n) => n.signature)).toEqual([THEIRS]);
    act(() => result.current.dismiss());
    expect(held()).toEqual([]);
    expect(result.current.notes).toEqual([]);
  });
});

describe('the notes of one wallet', () => {
  it('are all kept: none is dropped to make room', () => {
    const t0 = Date.now() - 5_000;
    const sigs = Array.from({ length: MAX_NOTES + 6 }, (_, i) => sigOf(i + 10));
    sigs.forEach((s, i) => send(s, t0 + i));
    expect(held(t0 + sigs.length)).toEqual(all(...sigs));
    expect(earlierBuild.read(), 'the list is no longer than that build kept it').toHaveLength(MAX_NOTES);
  });

  it('are shown by a tab told of one by its own entry alone', () => {
    const { result } = renderHook(() => usePendingTrades(scope, null, vi.fn(), { live: true }));
    send(MINE);
    // As after two tabs wrote at once: the list under the scope's key lost it.
    const entry = Object.keys(localStorage).find((k) => k !== scope)!;
    localStorage.removeItem(scope);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: entry })));
    expect(result.current.notes.map((n) => n.signature)).toEqual([MINE]);
  });

  it('never show one filed under another note’s name: it could not be let go', () => {
    localStorage.setItem(`${scope}:${OLDER}`, JSON.stringify({ ...note(MINE), sentAt: Date.now() }));
    expect(held()).toEqual([]);
  });

  it('are not hidden by one entry that cannot be read', () => {
    send(MINE);
    localStorage.setItem(`${scope}:${OLDER}`, '{not json');
    localStorage.setItem(scope, '{not json');
    expect(held()).toEqual([MINE]);
  });

  it('leave no entry behind: one past its time, of any wallet, is cleared away at the next send', () => {
    const now = Date.now();
    const other = swapPendingScope('8'.repeat(44));
    savePendingTrade(other, note(THEIRS), now - PENDING_TRADE_TTL_MS - 1);
    send(OLDER, now - PENDING_TRADE_TTL_MS / 2);
    // A lost wallet answer's time is shorter, and its entry's name has a colon of its own.
    savePendingTrade(scope, { kind: 'jupiter-swap', signature: null, lastValidBlockHeight: null }, now - 3 * 60_000);
    send(MINE, now);
    const entries = Object.keys(localStorage).filter((k) => k !== scope && k !== other).sort();
    expect(entries).toEqual([`${scope}:${MINE}`, `${scope}:${OLDER}`].sort());
    expect(localStorage.getItem(other), 'a list is for the tab that reads it').not.toBeNull();
    expect(held(now)).toEqual(all(OLDER, MINE));
  });

  it('have room for a new one when only notes past their time were taking it', () => {
    savePendingTrade(swapPendingScope('8'.repeat(44)), note(THEIRS), Date.now() - PENDING_TRADE_TTL_MS - 1);
    storageFull();
    send(MINE);
    expect(held()).toEqual([MINE]);
    expect(earlierBuild.held()).toEqual([MINE]);
  });

  it('never lose one to make room: a list can change between being read and an entry going', () => {
    const other = swapPendingScope('8'.repeat(44));
    savePendingTrade(other, note(THEIRS));
    storageFull();
    // Another tab rewrites that wallet's list, from a read older than the note, just as an entry would go.
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
      if (k.startsWith(`${other}:`)) remove.call(this, other);
      remove.call(this, k);
    });
    send(MINE);
    expect(readPendingTrades(other).map((n) => n.signature)).toEqual([THEIRS]);
  });

  it('are let go in the tab that sent one when another tab does, though only the list took it', () => {
    const { result } = renderHook(() => usePendingTrades(scope, null, vi.fn(), { live: true }));
    roomForOneWrite();
    act(() => result.current.hold(note(MINE)));
    expect(result.current.notes.map((n) => n.signature)).toEqual([MINE]);
    clearPendingTrade(scope, MINE);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: scope })));
    expect(result.current.notes).toEqual([]);
  });

  it('are read with all that either copy knows, when only the list had room for the later write', () => {
    const t0 = Date.now() - 5_000;
    const sent = { kind: 'jupiter-swap' as const, signature: MINE, lastValidBlockHeight: null, sentAt: t0 };
    savePendingTrade(scope, sent);
    roomForOneWrite();
    const blockhash = { hash: '9'.repeat(44), validAt: 5 };
    savePendingTrade(scope, { ...sent, lastValidBlockHeight: 99, blockhash, sentAt: t0 + 1_000 });
    expect(readPendingTrades(scope)).toEqual([expect.objectContaining({ lastValidBlockHeight: 99, blockhash, sentAt: t0 + 1_000 })]);
  });

  it('hold again when the same swap is sent after it was let go, whatever arrives late for the first', () => {
    const first = { ...note(MINE), sentAt: Date.now() - 5_000 };
    savePendingTrade(scope, first);
    clearPendingTrade(scope, MINE);
    send(MINE, Date.now() + 5);
    savePendingTrade(scope, first);
    expect(held()).toEqual([MINE]);
    expect(earlierBuild.held()).toEqual([MINE]);
  });

  it('leave nothing of a let-go note behind once it could no longer hold', () => {
    const t0 = Date.now();
    send(MINE, t0);
    clearPendingTrade(scope, MINE);
    send(THEIRS, t0 + PENDING_TRADE_TTL_MS + 1_000);
    expect(Object.keys(localStorage).filter((k) => k.includes(MINE))).toEqual([]);
  });

  it('are none of another wallet’s', () => {
    send(MINE);
    expect(readPendingTrades(swapPendingScope('8'.repeat(44)))).toEqual([]);
  });
});

describe('a tab still on the earlier build, which reads only the list under the scope’s key', () => {
  it('finds every note this build writes, and loses it when this build lets it go', () => {
    send(MINE);
    send(THEIRS);
    expect(earlierBuild.held()).toEqual(all(MINE, THEIRS));
    clearPendingTrade(scope, MINE);
    expect(earlierBuild.held()).toEqual([THEIRS]);
    clearPendingTrade(scope);
    expect(earlierBuild.held()).toEqual([]);
  });

  it('finds a note when storage has room for one write only', () => {
    roomForOneWrite();
    send(MINE);
    expect(earlierBuild.held()).toEqual([MINE]);
    expect(held()).toEqual([MINE]);
  });

  it('writes a note this build reads, and can let go', () => {
    earlierBuild.send(MINE);
    expect(held()).toEqual([MINE]);
    clearPendingTrade(scope, MINE);
    expect(held()).toEqual([]);
    expect(earlierBuild.held()).toEqual([]);
  });

  it('rewriting its list from a stale read drops nothing here', () => {
    send(OLDER);
    const stale = earlierBuild.read();
    send(MINE);
    earlierBuild.write([{ ...note(THEIRS), sentAt: Date.now() }, ...stale]);
    expect(held()).toEqual(all(OLDER, MINE, THEIRS));
  });

  it('emptying its list leaves this build’s notes held', () => {
    send(MINE);
    earlierBuild.write([]);
    expect(held()).toEqual([MINE]);
    expect(readPendingTrades(scope).map(noteKey)).toEqual([MINE]);
  });
});

describe('a scope of one tab', () => {
  it('is stored as it always was, one list under its key', () => {
    sessionStorage.clear();
    savePendingTrade('lp:pending', note(MINE));
    savePendingTrade('lp:pending', note(THEIRS));
    expect(Object.keys(sessionStorage)).toEqual(['lp:pending']);
    expect(localStorage.length).toBe(0);
  });
});
