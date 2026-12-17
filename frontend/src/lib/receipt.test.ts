import { describe, it, expect, beforeEach } from 'vitest';
import { beginReceiptRead, clearReceipt, closeReceipt, endReceiptRead, lastReceipt, raiseReceipt, type Receipt } from './receipt';

const card = (signature: string): Receipt => ({
  signature, explorerUrl: `https://solscan.io/tx/${signature}`, wallet: 'wallet', action: 'bought',
  coin: { symbol: 'BAYLA', mint: 'mint' }, island: false, title: null, under: null, fee: { kind: 'reading' }, clock: null, holders: null, lps: null,
});

beforeEach(() => clearReceipt());

// Every form on a page (the page, the home card, the quick card) can hear a trade land: the
// card rises for the first that raises it, once in the tab, and is never opened again by another.
describe('one card per signature in this tab', () => {
  it('a second raise of a signature is refused and changes nothing, even after the card was closed', () => {
    expect(raiseReceipt(card('A'))).toBe(true);
    const up = lastReceipt();
    closeReceipt();
    expect(raiseReceipt(card('A'))).toBe(false);
    expect(lastReceipt()).toBe(up);
  });

  it('another signature rises as before', () => {
    expect(raiseReceipt(card('A'))).toBe(true);
    expect(raiseReceipt(card('B'))).toBe(true);
    expect(lastReceipt()?.signature).toBe('B');
  });

  it('the last 64 are known: the oldest before them is forgotten', () => {
    for (let i = 0; i <= 64; i++) expect(raiseReceipt(card(`S${i}`))).toBe(true);
    expect(raiseReceipt(card('S64'))).toBe(false);
    expect(raiseReceipt(card('S1'))).toBe(false);
    expect(raiseReceipt(card('S0'))).toBe(true);
  });

  it('one read of a signature at a time', () => {
    expect(beginReceiptRead('A')).toBe(true);
    expect(beginReceiptRead('A')).toBe(false);
    expect(beginReceiptRead('B')).toBe(true);
    endReceiptRead('A');
    expect(beginReceiptRead('A')).toBe(true);
  });

  it('a reload forgets them all (clearReceipt, for tests)', () => {
    raiseReceipt(card('A'));
    beginReceiptRead('A');
    clearReceipt();
    expect(raiseReceipt(card('A'))).toBe(true);
    expect(beginReceiptRead('A')).toBe(true);
  });
});
