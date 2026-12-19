// THE GLOW (the island, the owner's word 11-20): the moment for held time. It plays the first time the venue
// reads the connected wallet's heat past a line (30, 80, 300, 800: the island's tier lines, TIER_FLOORS). The
// headline is the line crossed, never the reading: the reading sits under it. The post carries the headline word
// for word (his yes, 11-20 11:36 PM). Once a line has played for a wallet in this browser it never plays again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearGlowForTests, glowClip, glowFor, glowIsFor, glowLine, glowPost, glowSeen, glowWarmth, markGlowSeen } from './glow';
import type { HeatReading } from './heat/heatOracle';

const SOL = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
const EVM = '0x2c0000000000000000000000000000000000620E';
const DAY = 86_400;
const AS_OF = 1_795_000_000;

function reading(over: Partial<HeatReading> = {}): HeatReading {
  return {
    address: SOL,
    degrees: 823.9,
    tier: 'Elder',
    isCold: false,
    heldSinceUnix: AS_OF - 949 * DAY,
    asOfUnix: AS_OF,
    tokenCount: 7,
    breakdown: [],
    observedAt: null,
    xHandle: null,
    daysToNextTier: null,
    daysToPlant: null,
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  clearGlowForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('the line a reading sits past', () => {
  it('is the served tier word, at its line, never the degrees rounded', () => {
    expect(glowLine(reading())).toEqual({ deg: 800, tier: 'Elder' });
    expect(glowLine(reading({ tier: 'Builder', degrees: 338 }))).toEqual({ deg: 300, tier: 'Builder' });
    expect(glowLine(reading({ tier: 'Resident', degrees: 82.3 }))).toEqual({ deg: 80, tier: 'Resident' });
    expect(glowLine(reading({ tier: 'Observer', degrees: 48.6 }))).toEqual({ deg: 30, tier: 'Observer' });
  });
  it('is none below 30 and none for a cold wallet', () => {
    expect(glowLine(reading({ tier: 'Drifter', degrees: 12 }))).toBeNull();
    expect(glowLine(reading({ isCold: true, degrees: 0, tier: 'Drifter' }))).toBeNull();
  });
});

describe('when the glow plays', () => {
  it("plays for the connected wallet's own reading the first time it is read past a line", () => {
    const g = glowFor(reading(), SOL);
    expect(g).toMatchObject({ wallet: SOL, line: { deg: 800, tier: 'Elder' }, degrees: 823.9, days: 949, coins: 7, next: null });
  });
  it('never plays for a wallet that is not the connected one (a pasted or shared wallet)', () => {
    expect(glowFor(reading(), null)).toBeNull();
    expect(glowFor(reading(), 'AnotherWa11etAnotherWa11etAnotherWa11etAno')).toBeNull();
  });
  it('matches an Ethereum account whatever its letter case', () => {
    expect(glowFor(reading({ address: EVM.toLowerCase() }), EVM)).not.toBeNull();
  });
  it('plays a line once: after it landed, the same line never plays again, a higher one does', () => {
    markGlowSeen(SOL, 300);
    expect(glowSeen(SOL)).toBe(300);
    expect(glowFor(reading({ tier: 'Builder', degrees: 338 }), SOL)).toBeNull();
    expect(glowFor(reading(), SOL)?.line.deg).toBe(800);
    markGlowSeen(SOL, 800);
    expect(glowFor(reading(), SOL)).toBeNull();
  });
  it('never lowers what was seen: a wallet that cooled and warms again does not replay a lower line', () => {
    markGlowSeen(SOL, 800);
    markGlowSeen(SOL, 80);
    expect(glowSeen(SOL)).toBe(800);
  });
  it('names the next line ahead, none past Elder', () => {
    expect(glowFor(reading({ tier: 'Resident', degrees: 82.3 }), SOL)?.next).toEqual({ deg: 300, tier: 'Builder' });
    expect(glowFor(reading({ tier: 'Observer', degrees: 48.6 }), SOL)?.next).toEqual({ deg: 80, tier: 'Resident' });
  });
  it('says no days when the island reckoned none (an inverted or missing stamp): never a zero', () => {
    expect(glowFor(reading({ heldSinceUnix: null }), SOL)?.days).toBeNull();
    expect(glowFor(reading({ heldSinceUnix: AS_OF + DAY }), SOL)?.days).toBeNull();
  });
  it('still plays, and never throws, where the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(glowFor(reading(), SOL)).not.toBeNull();
    expect(() => markGlowSeen(SOL, 800)).not.toThrow();
    // Kept in memory for the tab: it does not play twice on one page.
    expect(glowFor(reading(), SOL)).toBeNull();
  });
});

describe('the post: the headline word for word (his yes, 11-20)', () => {
  it('is the line, the tier, the island, the days, and the line nobody can buy, with the card as its one link', () => {
    const g = glowFor(reading(), SOL)!;
    const post = glowPost(g);
    expect(post.text).toBe(`800°. Elder on Jungle Bay Island.\n949 days held. Nobody can buy a day. https://memetics.wtf/card/${SOL}`);
    expect(post.intent).toBe(`https://x.com/intent/post?text=${encodeURIComponent(post.text)}`);
  });
  it('says no days when none were reckoned', () => {
    const g = glowFor(reading({ tier: 'Resident', degrees: 82.3, heldSinceUnix: null }), SOL)!;
    expect(glowPost(g).text).toBe(`80°. Resident on Jungle Bay Island.\nNobody can buy a day. https://memetics.wtf/card/${SOL}`);
  });
  it('says one day as one day', () => {
    const g = glowFor(reading({ tier: 'Observer', degrees: 31, heldSinceUnix: AS_OF - DAY }), SOL)!;
    expect(glowPost(g).text.startsWith('30°. Observer on Jungle Bay Island.\n1 day held.')).toBe(true);
  });
  it('writes a thousand days with its comma', () => {
    const g = glowFor(reading({ heldSinceUnix: AS_OF - 1203 * DAY }), SOL)!;
    expect(glowPost(g).text).toContain('1,203 days held.');
  });
});

// ── The venue's review of #1395 (2026-11-29): whose card it is, and how far the moment's warmth runs. ──
describe('the card is the connected wallet’s own (review of #1395)', () => {
  it('only while that wallet is connected, matched as glowFor matches it', () => {
    const g = glowFor(reading(), SOL)!;
    expect(glowIsFor(g, SOL)).toBe(true);
    expect(glowIsFor(g, null)).toBe(false);
    expect(glowIsFor(g, 'AnotherWa11etAnotherWa11etAnotherWa11etAno')).toBe(false);
    const e = glowFor(reading({ address: EVM.toLowerCase() }), EVM)!;
    expect(glowIsFor(e, EVM)).toBe(true);
  });
});

describe('the warmth the moment runs to (review of #1395)', () => {
  it('is the reading itself when the tier word and the degrees agree', () => {
    expect(glowWarmth(glowFor(reading(), SOL)!)).toBe(823.9);
    expect(glowWarmth(glowFor(reading({ tier: 'Resident', degrees: 82.3 }), SOL)!)).toBe(82.3);
    // Right under the next line it is still the reading itself, to the last decimal (the review's second look).
    expect(glowWarmth(glowFor(reading({ tier: 'Resident', degrees: 299.995 }), SOL)!)).toBe(299.995);
    expect(glowWarmth(glowFor(reading({ tier: 'Resident', degrees: 299.9999 }), SOL)!)).toBe(299.9999);
  });
  it('is held between the card’s line and the next one when they do not: the word rules', () => {
    const low = glowWarmth(glowFor(reading({ tier: 'Resident', degrees: 61.2 }), SOL)!);
    expect(low).toBe(80);
    const high = glowWarmth(glowFor(reading({ tier: 'Resident', degrees: 350 }), SOL)!);
    expect(high).toBeGreaterThanOrEqual(80);
    expect(high).toBeLessThan(300);
  });
});

describe('the post carries the moment: the glow as a GIF from the island’s maker, kind "glow" (answer forty-one)', () => {
  it('is asked by the wallet and the line crossed, named by the line, and carries the post word for word', () => {
    const g = glowFor(reading(), SOL)!;
    const clip = glowClip(g);
    expect(clip.kind).toBe('glow');
    expect(clip.url).toBe(`/share/moment/glow-${SOL}-800.gif`);
    expect(clip.name).toBe('memetics-finance-glow-elder.gif');
    expect(clip.text).toBe(glowPost(g).text);
    expect(clip.intent).toBe(glowPost(g).intent);
  });
  it('names each line by its own word', () => {
    const at = (tier: HeatReading['tier'], degrees: number) => glowClip(glowFor(reading({ tier, degrees }), SOL)!);
    expect(at('Observer', 48.6).url).toBe(`/share/moment/glow-${SOL}-30.gif`);
    expect(at('Resident', 82.3).name).toBe('memetics-finance-glow-resident.gif');
    expect(at('Builder', 338).url).toBe(`/share/moment/glow-${SOL}-300.gif`);
  });
  it('asks for an Ethereum account in lower case, as the island serves it and names its file', () => {
    const clip = glowClip(glowFor(reading({ address: EVM }), EVM)!);
    expect(clip.url).toBe(`/share/moment/glow-${EVM.toLowerCase()}-800.gif`);
    expect(clip.text).toContain(`https://memetics.wtf/card/${EVM}`);
  });
});
