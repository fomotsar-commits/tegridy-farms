import { describe, expect, it } from 'vitest';
import { CALL_FEE_BPS, CALL_RATES, FIRST_CALL_BPS, callCut, callRateBps, callSplit } from './callMoney';

const SOL = 'So11111111111111111111111111111111111111112';
const COIN = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';
const BUYER = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
const CALLER = '9WAugU3gdy2Fcz1111111111111111111111111111';

const base = { buyer: BUYER, caller: CALLER, holds: true as boolean | null, tier: 'Resident' as string | null, venueBps: 50, payMint: SOL, coinMint: COIN, feeMint: SOL as string | null };

describe('the rates are whole points of the venue fee (the owner, 11-28)', () => {
  it('first call 10% = 5, Observer 16% = 8, Resident 20% = 10, Builder 30% = 15, Elder 40% = 20', () => {
    expect(CALL_FEE_BPS).toBe(50);
    expect(FIRST_CALL_BPS).toBe(5);
    expect(callRateBps('Observer')).toBe(8);
    expect(callRateBps('Resident')).toBe(10);
    expect(callRateBps('Builder')).toBe(15);
    expect(callRateBps('Elder')).toBe(20);
    expect([...CALL_RATES].sort((a, b) => a - b)).toEqual([5, 8, 10, 15, 20]);
  });

  it('a caller under Observer, an unknown word, or a heat answer that could not be read is paid the first-call rate', () => {
    expect(callRateBps('Drifter')).toBe(5);
    expect(callRateBps(null)).toBe(5);
    expect(callRateBps('elder')).toBe(5);
    expect(callRateBps('Wizard')).toBe(5);
  });

  it('no rate is half the fee or more: the venue always keeps the larger part', () => {
    for (const r of CALL_RATES) expect(r * 2).toBeLessThan(CALL_FEE_BPS);
  });
});

describe('the cut comes out of what the buyer pays, never on top of it', () => {
  it('a 0.5 SOL buy through a Resident: 0.0005 SOL to the caller, 0.4995 SOL swapped', () => {
    expect(callSplit(500_000_000n, 10)).toEqual({ cut: 500_000n, swapped: 499_500_000n });
  });

  it('rounds the cut down, so the buyer never pays a lamport more than they picked', () => {
    expect(callSplit(1_999n, 10)).toEqual({ cut: 1n, swapped: 1_998n });
    expect(callSplit(999n, 10)).toEqual({ cut: 0n, swapped: 999n });
    const { cut, swapped } = callSplit(123_456_789n, 20);
    expect(cut + swapped).toBe(123_456_789n);
  });

  it('the fee in all is at most the venue fee of what the buyer pays', () => {
    for (const bps of CALL_RATES) {
      const total = 500_000_000n;
      const { cut, swapped } = callSplit(total, bps);
      const venue = (swapped * BigInt(CALL_FEE_BPS - bps)) / 10_000n;
      expect(cut + venue).toBeLessThanOrEqual((total * BigInt(CALL_FEE_BPS)) / 10_000n);
    }
  });

  it('refuses a rate that is not one of the five, or an amount that is not whole', () => {
    expect(() => callSplit(500_000_000n, 25)).toThrow();
    expect(() => callSplit(500_000_000n, 0)).toThrow();
    expect(() => callSplit(-1n, 10)).toThrow();
  });
});

describe('who is paid at signing', () => {
  it('a caller who still holds is paid their tier rate', () => {
    expect(callCut(base)).toEqual({ bps: 10, why: 'paid' });
    expect(callCut({ ...base, tier: 'Elder' })).toEqual({ bps: 20, why: 'paid' });
    expect(callCut({ ...base, tier: null })).toEqual({ bps: 5, why: 'paid' });
  });

  it('a call to the buyer’s own wallet pays nobody', () => {
    expect(callCut({ ...base, caller: BUYER })).toEqual({ bps: 0, why: 'own-call' });
  });

  it('a caller who no longer holds the coin is paid nothing', () => {
    expect(callCut({ ...base, holds: false })).toEqual({ bps: 0, why: 'sold' });
  });

  it('a balance that could not be read pays nothing: holding is never assumed', () => {
    expect(callCut({ ...base, holds: null })).toEqual({ bps: 0, why: 'balance-unread' });
  });

  it('only a SOL buy whose venue fee is the 50 points, taken in SOL, carries a cut', () => {
    expect(callCut({ ...base, venueBps: 5 })).toEqual({ bps: 0, why: 'no-fee' });
    expect(callCut({ ...base, venueBps: 0 })).toEqual({ bps: 0, why: 'no-fee' });
    expect(callCut({ ...base, feeMint: null })).toEqual({ bps: 0, why: 'no-fee' });
    expect(callCut({ ...base, feeMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' })).toEqual({ bps: 0, why: 'no-fee' });
    expect(callCut({ ...base, payMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' })).toEqual({ bps: 0, why: 'no-fee' });
  });

  it('the buyer’s own wallet is refused before anything else is weighed', () => {
    expect(callCut({ ...base, caller: BUYER, holds: null, venueBps: 5 })).toEqual({ bps: 0, why: 'own-call' });
  });
});
