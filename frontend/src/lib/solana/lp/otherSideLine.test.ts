// @vitest-environment node
//
// Where a pairing coin's pool with a coin ranked below it is found and opened, in one plain
// sentence (pre-merge read, 2026-11-14: "A pool of BAYLA and BOBO, SOY, BRAINLET or RIZZ is
// found and opened from the other side" was hard to follow). Same facts, no more words.
import { describe, expect, it } from 'vitest';
import { BAYLA_QUOTE, BRAINLET_QUOTE, RIZZ_QUOTE, USDC_QUOTE, otherSideLine } from './quotes';

const OLD_BAYLA = 'A pool of BAYLA and BOBO, SOY, BRAINLET or RIZZ is found and opened from the other side: look up BOBO, SOY, BRAINLET or RIZZ and pair it with BAYLA.';
// "or any other coin" (owner, 2026-12-15) adds three words to the line that replaced it.
const ANY_COIN_WORDS = 3;
const words = (s: string) => s.split(/\s+/).length;

describe('otherSideLine', () => {
  it('says to look up the lower coin and pair it with this one, to find or to open such a pool', () => {
    expect(otherSideLine(BAYLA_QUOTE.mint)).toBe('To find or open a pool of BAYLA with BOBO, SOY, BRAINLET, RIZZ or any other coin, look up that coin and pair it with BAYLA.');
    expect(otherSideLine(USDC_QUOTE.mint)).toBe('To find or open a pool of USDC with BAYLA, BOBO, SOY, BRAINLET, RIZZ or any other coin, look up that coin and pair it with USDC.');
    expect(otherSideLine(BRAINLET_QUOTE.mint)).toBe('To find or open a pool of BRAINLET with RIZZ or any other coin, look up that coin and pair it with BRAINLET.');
  });

  // Owner, 2026-12-15: any coin may be paired with any coin, and every coin off the list is
  // ranked below every listed one, so even the last listed coin's pools with it are found
  // from the other coin's side.
  it('points even the last coin in rank to any other coin; says nothing for a token that is no pairing coin', () => {
    expect(otherSideLine(RIZZ_QUOTE.mint)).toBe('To find or open a pool of RIZZ with any other coin, look up that coin and pair it with RIZZ.');
    expect(otherSideLine('So11111111111111111111111111111111111111111x')).toBeNull();
  });

  it('is no longer than the sentence it replaced', () => {
    expect(words(otherSideLine(BAYLA_QUOTE.mint)!)).toBeLessThanOrEqual(words(OLD_BAYLA) + ANY_COIN_WORDS);
  });
});
