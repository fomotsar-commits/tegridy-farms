// TOWELI staking v1 takes no new stakes (lib/stakingBetaOver.ts), so its row on /earn and the
// dashboard must not offer the lock ladder's terms: it says the pool is closing, and claims only.
import { describe, it, expect } from 'vitest';
import { venuePoolRows, hasLadder } from './venuePools';
import { STAKING_V1_TAKES_NEW_STAKES } from './stakingBetaOver';
import { DEFAULT_BUNGALOW_ID } from './bungalows';

describe("TOWELI's pool row while staking v1 is closing", () => {
  it('says closing, claim only, and carries no lock ladder', () => {
    expect(STAKING_V1_TAKES_NEW_STAKES).toBe(false);
    const toweli = venuePoolRows().find((r) => r.id === DEFAULT_BUNGALOW_ID);
    expect(toweli, 'the TOWELI row is still listed, so a staker can find the claim').toBeDefined();
    expect(toweli!.terms).toBe('Closing: claim only');
    expect(hasLadder(toweli!.terms)).toBe(false);
  });
});
