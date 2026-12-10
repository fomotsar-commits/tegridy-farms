// What a swap's receipt is read by is kept in this tab under its signature from the moment it
// is sent, so a reload before the chain answers still ends on the receipt (swapReceiptAsks.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { PENDING_TRADE_TTL_MS } from '../solana/curve/pendingTrade';
import { keepReceiptAsk, takeReceiptAsk, type ReceiptAsk } from './swapReceiptAsks';

const SIG = '5'.repeat(88);
const ASK: ReceiptAsk = {
  wallet: '9'.repeat(44), done: 'Sold',
  pay: { mint: 'B'.repeat(44), symbol: 'BAYLA', decimals: 6 }, buy: { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', decimals: 9 },
  sent: 2_000_000_000_000n,
  route: { kind: 'split', pool: 'P'.repeat(44), rates: { protocolFeeRate: 160_000n, fundFeeRate: 0n }, feeOwner: 'F'.repeat(44) },
};

describe('a kept receipt reading', () => {
  beforeEach(() => sessionStorage.clear());

  it('is given back whole, its amounts and fee rates as they were, and only once', () => {
    keepReceiptAsk(SIG, ASK, 1_000);
    expect(takeReceiptAsk(SIG, 2_000)).toEqual(ASK);
    expect(takeReceiptAsk(SIG, 2_000)).toBeNull();
  });

  it('lives as long as its note: past ten minutes it is gone', () => {
    keepReceiptAsk(SIG, ASK, 1_000);
    expect(takeReceiptAsk(SIG, 1_000 + PENDING_TRADE_TTL_MS + 1)).toBeNull();
  });

  it('is kept in this tab only, never where other tabs read', () => {
    keepReceiptAsk(SIG, ASK);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.getItem('swap:receipt-asks')).toContain(SIG);
  });

  it('unreadable storage gives nothing back, and does not throw', () => {
    sessionStorage.setItem('swap:receipt-asks', '{not json');
    expect(takeReceiptAsk(SIG)).toBeNull();
    // An amount that is not one read back as such: nothing.
    sessionStorage.setItem('swap:receipt-asks', JSON.stringify({ [SIG]: { at: Date.now(), ask: { wallet: ASK.wallet, done: 'Sold', sent: 5 } } }));
    expect(takeReceiptAsk(SIG)).toBeNull();
  });
});
