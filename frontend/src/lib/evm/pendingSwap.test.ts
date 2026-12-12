// The note of a sent swap (lib/evm/pendingSwap.ts): what holds Swap until the chain answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NO_SWAPS,
  dropPendingSwap,
  notePendingNonce,
  pendingSwapKey,
  readPendingSwaps,
  recordPendingSwap,
  settlePendingSwap,
  subscribePendingSwaps,
} from './pendingSwap';

let n = 0;
let wallet: string;
let key: string;
beforeEach(() => {
  localStorage.clear();
  n += 1;
  wallet = `0x${n.toString(16).padStart(40, 'a')}`;
  key = pendingSwapKey(1, wallet);
});
afterEach(() => vi.restoreAllMocks());

const hashOf = (i: number) => `0x${i.toString(16).padStart(64, '0')}` as const;
const send = (i: number, what: string) => recordPendingSwap(undefined, 1, wallet, hashOf(i), what);
const held = () => readPendingSwaps(key).map((s) => s.what).sort();
/** What storage holds for this wallet, however it is laid out. */
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith(key));
const throwOnWrite = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
const throwOnRemove = () =>
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('SecurityError'); });
/** What a later visit of this browser would read: a store that remembers nothing of this one. */
async function nextVisit() {
  vi.resetModules();
  return (await import('./pendingSwap')).readPendingSwaps(key);
}

/** Another tab sends a swap after `write` has worked out what to store and before it lands. */
function whileWriting(write: () => void) {
  const set = Storage.prototype.setItem;
  const remove = Storage.prototype.removeItem;
  let done = false;
  const slip = () => {
    if (done) return;
    done = true;
    send(99, 'theirs');
  };
  const spies = [
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) { slip(); set.call(this, k, v); }),
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) { slip(); remove.call(this, k); }),
  ];
  write();
  spies.forEach((s) => s.mockRestore());
  expect(done, 'control: the other tab never wrote').toBe(true);
}

// Several tabs share these. One write must never drop a note another tab has just added.
describe('another tab writing between a write being worked out and landing', () => {
  it('a new note keeps it', () => {
    send(1, 'mine');
    whileWriting(() => send(2, 'mine too'));
    expect(held()).toEqual(['mine', 'mine too', 'theirs']);
  });

  it('letting one go keeps it', () => {
    send(1, 'mine');
    whileWriting(() => dropPendingSwap(key, hashOf(1)));
    expect(held()).toEqual(['theirs']);
  });

  it('the page\'s own wait answering keeps it', () => {
    send(1, 'mine');
    whileWriting(() => settlePendingSwap(hashOf(1)));
    expect(held()).toEqual(['theirs']);
  });

  it('learning a nonce keeps it', () => {
    send(1, 'mine');
    whileWriting(() => notePendingNonce(key, hashOf(1), 7));
    expect(held()).toEqual(['mine', 'theirs']);
    expect(readPendingSwaps(key).find((s) => s.what === 'mine')?.nonce).toBe(7);
  });
});

describe('the notes of one wallet', () => {
  it('are all kept, newest first: none is dropped to make room', () => {
    let t = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
    for (let i = 1; i <= 30; i += 1) send(i, `swap ${i}`);
    expect(readPendingSwaps(key).map((s) => s.what)).toEqual(Array.from({ length: 30 }, (_, i) => `swap ${30 - i}`));
  });

  it('keep their identity between reads, so a store watching them does not redraw for nothing', () => {
    send(1, 'x');
    expect(readPendingSwaps(key)).toBe(readPendingSwaps(key));
  });

  it('are one per hash: a swap noted again is not listed twice', () => {
    send(1, 'x');
    send(1, 'x again');
    expect(held()).toEqual(['x again']);
  });

  it('are let go one at a time, and leave nothing behind', () => {
    send(1, 'x');
    expect(dropPendingSwap(key, hashOf(2))).toBe(false);
    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    expect(dropPendingSwap(key, hashOf(1))).toBe(false);
    expect(readPendingSwaps(key)).toBe(NO_SWAPS);
    expect(stored()).toEqual([]);
  });

  it('include no entry that could not be let go: one under another note\'s name, or rubbish', () => {
    localStorage.setItem(`${key}:${hashOf(1)}`, JSON.stringify({ hash: hashOf(2), nonce: null, what: 'astray', sentAt: 1 }));
    localStorage.setItem(`${key}:junk`, '{not json');
    expect(readPendingSwaps(key)).toBe(NO_SWAPS);
    // One bad entry does not hide a good one.
    send(3, 'fine');
    expect(held()).toEqual(['fine']);
  });
});

describe('when storage will not take a write', () => {
  it('this tab still holds, learns the nonce, and can let it go', () => {
    throwOnWrite();
    send(1, 'mine');
    expect(held()).toEqual(['mine']);
    notePendingNonce(key, hashOf(1), 7);
    expect(readPendingSwaps(key)[0]?.nonce).toBe(7);
    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    expect(readPendingSwaps(key)).toHaveLength(0);
  });

  it('a nonce it refused stands over the copy it holds, and both go together', () => {
    send(1, 'mine');
    throwOnWrite();
    notePendingNonce(key, hashOf(1), 7);
    expect(readPendingSwaps(key).map((s) => s.nonce)).toEqual([7]);
    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    expect(readPendingSwaps(key)).toHaveLength(0);
    expect(stored()).toEqual([]);
  });

  it('a removal it refused still lets the note go here, and tells whoever is watching', () => {
    send(1, 'mine');
    send(2, 'other');
    expect(held()).toEqual(['mine', 'other']);
    throwOnRemove();
    const told = vi.fn();
    const off = subscribePendingSwaps(told);
    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    off();
    expect(told).toHaveBeenCalled();
    expect(held()).toEqual(['other']);
    expect(dropPendingSwap(key, hashOf(1))).toBe(false);
  });

  it('a swap noted again after that is held again, even word for word', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    send(1, 'mine');
    const refusing = throwOnRemove();
    dropPendingSwap(key, hashOf(1));
    refusing.mockRestore();
    expect(held()).toEqual([]);
    send(1, 'mine');
    expect(held()).toEqual(['mine']);
  });
});

describe('a list left by the page before this one', () => {
  const old = () =>
    localStorage.setItem(key, JSON.stringify([
      { hash: hashOf(1), nonce: null, what: 'older', sentAt: 1 },
      { hash: hashOf(2), nonce: 3, what: 'old', sentAt: 2 },
    ]));

  it('still holds beside new notes, learns its nonce, and can be let go', () => {
    old();
    expect(held()).toEqual(['old', 'older']);
    send(3, 'new');
    expect(readPendingSwaps(key).map((s) => s.what)).toEqual(['new', 'old', 'older']);
    notePendingNonce(key, hashOf(1), 7);
    expect(readPendingSwaps(key).map((s) => s.nonce)).toEqual([null, 3, 7]);

    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    expect(held()).toEqual(['new', 'old']);
    expect(dropPendingSwap(key, hashOf(1))).toBe(false);
    expect(dropPendingSwap(key, hashOf(2))).toBe(true);
    expect(dropPendingSwap(key, hashOf(3))).toBe(true);
    expect(readPendingSwaps(key)).toBe(NO_SWAPS);
    expect(stored()).toEqual([]);
  });

  it('can be let go one by one when storage will not rewrite it', () => {
    old();
    expect(held()).toEqual(['old', 'older']);
    throwOnWrite();
    expect(dropPendingSwap(key, hashOf(1))).toBe(true);
    expect(held()).toEqual(['old']);
    expect(dropPendingSwap(key, hashOf(2))).toBe(true);
    expect(readPendingSwaps(key)).toBe(NO_SWAPS);
  });

  it('keeps a learned nonce when a release could not rewrite the list', async () => {
    old();
    notePendingNonce(key, hashOf(1), 7);
    throwOnWrite();
    dropPendingSwap(key, hashOf(1));
    const later = await nextVisit();
    expect(later.find((s) => s.hash === hashOf(1))?.nonce).toBe(7);
  });

  it('letting one of its notes go keeps what another tab writes', () => {
    old();
    whileWriting(() => dropPendingSwap(key, hashOf(1)));
    expect(held()).toEqual(['old', 'theirs']);
  });
});
