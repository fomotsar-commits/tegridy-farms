// @vitest-environment node
// A buy of a major coin carries the venue's smaller majors fee, never its 50 points, so it has no cut to share and is no
// call (the Fable read at 390, 12-02: its card promised "A fifth of it is theirs" on a pair that pays nobody).
import { describe, expect, it } from 'vitest';
import { NO_CALL_MINTS, callableCoin } from './callCoins';
import { MAJOR_MINTS } from '../jupiter';

describe('the coins whose buy is no call', () => {
  it('are exactly the venue’s majors (jupiter.ts MAJOR_MINTS): the two lists cannot drift', () => {
    expect([...NO_CALL_MINTS].sort()).toEqual([...MAJOR_MINTS].sort());
  });

  it('SOL, a dollar coin or staked SOL is not callable; an island coin and any other coin are', () => {
    expect(callableCoin('So11111111111111111111111111111111111111112')).toBe(false);
    expect(callableCoin('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(false);
    expect(callableCoin('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn')).toBe(false);
    expect(callableCoin('7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump')).toBe(true);
    expect(callableCoin('J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump')).toBe(true);
  });
});
