import { describe, it, expect, vi } from 'vitest';
import { BUNGALOWS, DEFAULT_BUNGALOW_ID } from './bungalows';
import { EARN_PATH, earnPoolPath, isEarnPoolId, legacyFarmTarget, TOWELI_EARN_PATH } from './earnRoutes';
import { BAR_NAV, EARN_SECTION } from './navConfig';

const live = BUNGALOWS.find((b) => b.live && b.id !== DEFAULT_BUNGALOW_ID)!;
const retired = BUNGALOWS.find((b) => !b.live);

describe("Earn's addresses", () => {
  it('the Earn word and its first tab go to the list, never to one pool', () => {
    // Owner, 2026-09-30: from inside a pool the word "stays on the same page" when it points
    // at an address whose content the active room chose.
    expect(BAR_NAV.find((n) => n.label === 'Earn')?.to).toBe(EARN_PATH);
    expect(EARN_SECTION.hub).toBe(EARN_PATH);
    expect(EARN_SECTION.items[0]?.to).toBe(EARN_PATH);
    expect(EARN_PATH).toBe('/earn');
  });

  it('gives each pool its own address under the list', () => {
    expect(earnPoolPath('bayla')).toBe('/earn/bayla');
    expect(TOWELI_EARN_PATH).toBe(`/earn/${DEFAULT_BUNGALOW_ID}`);
  });

  // Owner, 2026-12-17: Call to Arms, btrumpet's lock ladder, a pool of the venue with no room.
  it.each([
    ['the mainnet program', 'EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ', true],
    ['no program', '', false],
  ])("opens the venue pool's page (Call to Arms) with %s: %s", async (_label, program, opens) => {
    vi.resetModules();
    vi.stubEnv('VITE_BAYLA_LADDER_PROGRAM', program);
    try {
      const m = await import('./earnRoutes');
      expect(m.isEarnPoolId('call-to-arms')).toBe(opens);
      expect(m.isVenuePoolId('call-to-arms')).toBe(opens);
      expect(m.isEarnPoolId('big-brain')).toBe(opens);
      expect(m.isVenuePoolId('big-brain')).toBe(opens);
      expect(m.isVenuePoolId('bayla'), "a resident's pool is never the venue's").toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);

  it('opens a pool page only for a live resident', () => {
    expect(isEarnPoolId(live.id)).toBe(true);
    expect(isEarnPoolId(DEFAULT_BUNGALOW_ID)).toBe(true);
    expect(isEarnPoolId('not-a-resident')).toBe(false);
    expect(isEarnPoolId('')).toBe(false);
    if (retired) expect(isEarnPoolId(retired.id)).toBe(false);
  });
});

describe('an old /farm link keeps its meaning', () => {
  it("goes to the active room's pool", () => {
    expect(legacyFarmTarget('', '', { id: live.id })).toBe(`/earn/${live.id}`);
    expect(legacyFarmTarget('', '', { id: DEFAULT_BUNGALOW_ID })).toBe('/earn/toweli');
  });

  it('goes to the list with no room, or a room that has no pool page', () => {
    expect(legacyFarmTarget('', '', null)).toBe('/earn');
    expect(legacyFarmTarget('', '', { id: 'not-a-resident' })).toBe('/earn');
  });

  it('spends ?bungalow= on the choice and keeps every other query and the hash', () => {
    expect(legacyFarmTarget(`?bungalow=${live.id}`, '', { id: live.id })).toBe(`/earn/${live.id}`);
    expect(legacyFarmTarget(`?bungalow=${live.id}&ref=0xabc`, '#lp', { id: live.id })).toBe(
      `/earn/${live.id}?ref=0xabc#lp`,
    );
    expect(legacyFarmTarget('?ref=0xabc', '', null)).toBe('/earn?ref=0xabc');
  });
});
