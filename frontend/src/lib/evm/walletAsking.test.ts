// The mark that the wallet is being asked about a swap (lib/evm/walletAsking.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ASKS, askingKey, clearAsking, markAsking, markUnclear, newAskId, readAsks, subscribeAsks } from './walletAsking';

let n = 0;
let key: string;
beforeEach(() => {
  localStorage.clear();
  n += 1;
  key = askingKey(1, `0x${n.toString(16).padStart(40, 'a')}`);
});

/** What storage holds for this wallet, however it is laid out. */
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith(key));

describe('a wallet-asking mark', () => {
  it('is kept per wallet and chain, whatever the case of the address', () => {
    expect(askingKey(1, '0xABCDEF')).toBe(askingKey(1, '0xabcdef'));
    expect(askingKey(1, '0xabcdef')).not.toBe(askingKey(8453, '0xabcdef'));
  });

  it('is written, read back, and cleared by its id', () => {
    const id = newAskId();
    markAsking(key, id, '0.01 ETH for TOWELI');
    expect(readAsks(key)).toMatchObject([{ id, what: '0.01 ETH for TOWELI' }]);
    expect(clearAsking(key, 'nothere123')).toBe(false);
    expect(readAsks(key)).toHaveLength(1);
    expect(clearAsking(key, id)).toBe(true);
    expect(readAsks(key)).toBe(NO_ASKS);
    expect(stored()).toEqual([]);
  });

  it('keeps its identity between reads, so a store watching it does not redraw for nothing', () => {
    markAsking(key, newAskId(), 'x');
    expect(readAsks(key)).toBe(readAsks(key));
  });

  it('ids are unique and fit the format a stored mark is held to', () => {
    const ids = new Set(Array.from({ length: 50 }, newAskId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-z]{6,32}$/);
  });

  it('draws the newest three, and drops none: the rest show when those are let go', () => {
    let t = 1_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
    for (let i = 0; i < 5; i += 1) markAsking(key, `id${i}abcdef`, `swap ${i}`);
    expect(readAsks(key).map((a) => a.what)).toEqual(['swap 4', 'swap 3', 'swap 2']);
    for (const a of readAsks(key)) clearAsking(key, a.id);
    expect(readAsks(key).map((a) => a.what)).toEqual(['swap 1', 'swap 0']);
    clock.mockRestore();
  });

  it('tells a listener in this tab, and when another tab writes', () => {
    const told = vi.fn();
    const off = subscribeAsks(told);
    markAsking(key, newAskId(), 'x');
    expect(told).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    expect(told).toHaveBeenCalledTimes(2);
    off();
    markAsking(key, newAskId(), 'y');
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('draws nothing it did not write: rubbish, long text, bad ids and bad times are dropped', () => {
    const now = Date.now();
    localStorage.setItem(key, JSON.stringify([
      { id: 'goodid12', what: 'fine', at: now },
      { id: 'Bad Id!', what: 'bad id', at: now },
      { id: 'longtext1', what: 'x'.repeat(81), at: now },
      { id: 'notime123', what: 'no time', at: 'now' },
      { id: 'negtime12', what: 'negative', at: -5 },
      'a string',
      null,
    ]));
    expect(readAsks(key).map((a) => a.what)).toEqual(['fine']);
    localStorage.setItem(key, '{not json');
    expect(readAsks(key)).toBe(NO_ASKS);
    localStorage.setItem(key, '{"id":"goodid12"}');
    expect(readAsks(key)).toBe(NO_ASKS);
    // One bad entry does not hide a good one.
    localStorage.removeItem(key);
    markAsking(key, 'goodid12', 'fine');
    localStorage.setItem(`${key}:junk0001`, '{not json');
    expect(readAsks(key).map((a) => a.what)).toEqual(['fine']);
  });

  it('strips control and direction-override characters from what it draws', () => {
    markAsking(key, 'goodid12', 'a‮b\nc\u0000d');
    expect(readAsks(key)[0]?.what).toBe('abcd');
    localStorage.setItem(key, JSON.stringify([{ id: 'goodid12', what: 'e‮f', at: Date.now() }]));
    expect(readAsks(key)[0]?.what).toBe('ef');
  });

  it('when storage will not take it, this tab still holds', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const id = newAskId();
    markAsking(key, id, 'x');
    expect(readAsks(key)).toHaveLength(1);
    expect(clearAsking(key, id)).toBe(true);
    expect(readAsks(key)).toHaveLength(0);
    set.mockRestore();
  });

  it('remembers an answer that did not say whether it was sent, with the time first asked', () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1_000);
    markAsking(key, 'goodid12', '1 ETH for TOWELI');
    markUnclear(key, 'goodid12', '1 ETH for TOWELI');
    expect(readAsks(key)).toEqual([{ id: 'goodid12', what: '1 ETH for TOWELI', at: 1_000, unclear: true }]);
    // Only a true is believed.
    localStorage.setItem(`${key}:goodid12`, JSON.stringify({ id: 'goodid12', what: 'x', at: 1, unclear: 'yes' }));
    expect(readAsks(key)[0]).not.toHaveProperty('unclear');
    vi.restoreAllMocks();
  });

  it('writes it again if the mark was already let go, and keeps it when storage will not', () => {
    markUnclear(key, 'goodid12', 'x');
    expect(readAsks(key)).toMatchObject([{ id: 'goodid12', unclear: true }]);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    markUnclear(key, 'otherid34', 'y');
    expect(readAsks(key).map((a) => a.what)).toEqual(['y', 'x']);
    set.mockRestore();
  });

  it('a removal storage refused still lets the mark go here, and a later unclear answer holds again', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    markUnclear(key, 'goodid12', 'x');
    markAsking(key, 'otherid34', 'y');
    expect(readAsks(key)).toHaveLength(2);
    const refusing = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('SecurityError'); });
    const told = vi.fn();
    const off = subscribeAsks(told);
    expect(clearAsking(key, 'goodid12')).toBe(true);
    expect(clearAsking(key, 'goodid12')).toBe(false);
    off();
    refusing.mockRestore();
    expect(told).toHaveBeenCalled();
    expect(readAsks(key).map((a) => a.id)).toEqual(['otherid34']);
    markUnclear(key, 'goodid12', 'x');
    expect(readAsks(key).map((a) => a.id).sort()).toEqual(['goodid12', 'otherid34']);
    vi.restoreAllMocks();
  });
});

// Several tabs share these. One write must never drop a mark another tab has just added.
describe('another tab writing between a write being worked out and landing', () => {
  function whileWriting(otherTab: () => void, write: () => void) {
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    let done = false;
    const slip = () => {
      if (done) return;
      done = true;
      otherTab();
    };
    const spies = [
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) { slip(); set.call(this, k, v); }),
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) { slip(); remove.call(this, k); }),
    ];
    write();
    spies.forEach((s) => s.mockRestore());
    expect(done, 'control: the other tab never wrote').toBe(true);
  }
  const theirs = () => markAsking(key, 'theirs001', 'theirs');
  const held = () => readAsks(key).map((a) => a.what).sort();

  it('a new ask keeps it', () => {
    markAsking(key, 'mine0001', 'mine');
    whileWriting(theirs, () => markAsking(key, 'mine0002', 'mine too'));
    expect(held()).toEqual(['mine', 'mine too', 'theirs']);
  });

  it('a late unclear answer for a mark already let go keeps it', () => {
    whileWriting(theirs, () => markUnclear(key, 'mine0001', 'mine'));
    expect(held()).toEqual(['mine', 'theirs']);
  });

  it('letting one go keeps it', () => {
    markAsking(key, 'mine0001', 'mine');
    whileWriting(theirs, () => clearAsking(key, 'mine0001'));
    expect(held()).toEqual(['theirs']);
  });
});

describe('a list left by the page before this one', () => {
  it('still holds, beside new marks, and can be let go', () => {
    localStorage.setItem(key, JSON.stringify([{ id: 'oldpage01', what: 'theirs', at: 1 }, { id: 'oldpage02', what: 'theirs too', at: 2 }]));
    expect(readAsks(key)).toHaveLength(2);
    markAsking(key, 'newask001', 'mine');
    expect(readAsks(key).map((a) => a.what)).toEqual(['mine', 'theirs too', 'theirs']);
    expect(clearAsking(key, 'oldpage01')).toBe(true);
    expect(readAsks(key).map((a) => a.what)).toEqual(['mine', 'theirs too']);
    expect(clearAsking(key, 'oldpage02')).toBe(true);
    expect(clearAsking(key, 'newask001')).toBe(true);
    expect(stored()).toEqual([]);
  });

  it('can be let go one by one when storage will not rewrite it', () => {
    localStorage.setItem(key, JSON.stringify([{ id: 'oldpage01', what: 'theirs', at: 1 }, { id: 'oldpage02', what: 'theirs too', at: 2 }]));
    expect(readAsks(key)).toHaveLength(2);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(clearAsking(key, 'oldpage01')).toBe(true);
    expect(readAsks(key).map((a) => a.id)).toEqual(['oldpage02']);
    expect(clearAsking(key, 'oldpage02')).toBe(true);
    expect(readAsks(key)).toBe(NO_ASKS);
    set.mockRestore();
  });
});
