import { describe, expect, it } from 'vitest';
import { IN_VIEW_WORDS, shortLine } from './shortLine';

describe('shortLine', () => {
  it('a line short enough stays whole: nothing to fold', () => {
    expect(shortLine('Nothing was charged.')).toBeNull();
    expect(shortLine('one two three four five six seven eight nine ten eleven twelve')).toBeNull();
  });

  it('folds under its own first sentence when that is short', () => {
    expect(shortLine('It may still land. Sending again could make you pay twice. Check again, or look it up on the explorer.')).toBe('It may still land');
  });

  it('a number’s own point does not end a sentence', () => {
    expect(shortLine('Nothing moved except the fees: 0.25 SOL of it went to the network. The rest stayed in your wallet, all of it.')).toBe(
      'Nothing moved except the fees: 0.25 SOL of it went…',
    );
  });

  it('a long first sentence is cut to its first words, and says it was cut', () => {
    const cut = shortLine('The program refused this because the account it was given does not belong to the pool that the transaction names.');
    expect(cut).toBe('The program refused this because the account it was given…');
    expect(cut!.split(' ').length).toBeLessThanOrEqual(IN_VIEW_WORDS);
  });
});
