// The mark that the wallet is being asked about a swap (lib/evm/walletAsking.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ASKS, askingKey, clearAsking, markAsking, newAskId, readAsks, subscribeAsks } from './walletAsking';

let n = 0;
let key: string;
beforeEach(() => {
  localStorage.clear();
  n += 1;
  key = askingKey(1, `0x${n.toString(16).padStart(40, 'a')}`);
});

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
    expect(localStorage.getItem(key)).toBeNull();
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

  it('keeps the newest three', () => {
    for (let i = 0; i < 5; i += 1) markAsking(key, `id${i}abcdef`, `swap ${i}`);
    expect(readAsks(key).map((a) => a.what)).toEqual(['swap 4', 'swap 3', 'swap 2']);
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
});
