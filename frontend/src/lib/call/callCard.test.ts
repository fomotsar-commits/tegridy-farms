import { describe, expect, it } from 'vitest';
import { callCard, callCoinName, callHoldWait, callToken, callerName, type CallCardIn } from './callCard';
import type { HeatReading } from '../heat/heatOracle';

const DAY = 86_400;
const NOW = 1_770_000_000;
const CALLER = '9WAugU3gHv4bPaJ5aD7x1d8m2KqyX4aZTq8f2Lr3dy2F';
const BUYER = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
const MINT = 'J9zjM2nn4DBYpFy3qrReaUzY66g4EFMwLa61YSGCpump';

const reading = (over: Partial<HeatReading> = {}): HeatReading => ({
  address: CALLER, degrees: 120.5, tier: 'Resident', isCold: false, heldSinceUnix: NOW - 173 * DAY, asOfUnix: NOW, tokenCount: 2,
  breakdown: [], observedAt: NOW, xHandle: 'caller', daysToNextTier: 216, daysToPlant: null, ...over,
});

const base = (over: Partial<CallCardIn> = {}): CallCardIn => ({
  buy: { signature: 'sig', caller: CALLER, mint: MINT, at: NOW - 41 * DAY, bought: 1_000_000_000n, decimals: 6, paid: 500_000_000n, account: 'acc', tokenProgram: null },
  coin: '$BIG BRAIN',
  who: '@caller',
  viewer: BUYER,
  now: NOW,
  heat: reading(),
  balance: 5n,
  soldAt: null,
  answers: { bought: 23, holding: 19, paid: 23_800_000n, more: false },
  priceNow: { total: 500_000_000n, out: 724_637_681n },
  ...over,
});

const rows = (c: ReturnType<typeof callCard>) => c.rows.map((r) => [r.label, r.value, r.small ?? null]);

describe('a stranger’s phone, the caller still holding (the island’s page, v3)', () => {
  it('the title, the line under it, and the four rows, in the page’s words', () => {
    const c = callCard(base());
    expect(c.own).toBe(false);
    expect(c.cold).toBe(false);
    expect(c.title).toBe('@caller called $BIG BRAIN');
    expect(c.under).toBe('41 days ago · still holding');
    expect(rows(c)).toEqual([
      ['Their heat', 'Resident · 173 days held', null],
      ['Since the call', '+38%', null],
      ['Answered', '23 bought · 19 still hold', null],
      ['You pay', null, '0.5% fee. A fifth of it is theirs, only while they hold.'],
    ]);
    expect(c.hold).toBe('Hold to buy with them');
    expect(c.hintTail).toBe(' Your buy becomes your own call.');
  });

  it('a share as the page says it, rate by rate', () => {
    expect(callCard(base({ heat: reading({ tier: 'Elder' }) })).rows[3]!.small).toBe('0.5% fee. Two fifths of it is theirs, only while they hold.');
    expect(callCard(base({ heat: reading({ tier: 'Observer' }) })).rows[3]!.small).toBe('0.5% fee. 16% of it is theirs, only while they hold.');
    expect(callCard(base({ heat: reading({ tier: 'Drifter', degrees: 12.25 }) })).rows[3]!.small).toBe('0.5% fee. A tenth of it is theirs, only while they hold.');
  });

  it('a reading under Observer prints its degrees, never the word Drifter; a cold wallet reads Cold', () => {
    expect(callCard(base({ heat: reading({ tier: 'Drifter', degrees: 12.25 }) })).rows[0]!.value).toBe('12.3° · 173 days held');
    expect(callCard(base({ heat: reading({ isCold: true, tier: 'Drifter', degrees: 0, heldSinceUnix: null }) })).rows[0]!.value).toBe('Cold');
  });

  it('a price fallen since the call, with the page’s minus sign', () => {
    expect(callCard(base({ priceNow: { total: 500_000_000n, out: 2_564_102_564n } })).rows[1]!.value).toBe('−61%');
  });

  it('a call made today, and more answers than were read', () => {
    const c = callCard(base({ buy: { ...base().buy, at: NOW - 3_600 }, answers: { bought: 25, holding: 20, paid: 1n, more: true } }));
    expect(c.under).toBe('today · still holding');
    expect(c.rows[2]!.value).toBe('25+ bought · 20 still hold');
  });
});

describe('the caller sold: the call stays up, cold, for good', () => {
  it('says when, pays nobody, and the button is a plain buy', () => {
    const c = callCard(base({ balance: 0n, soldAt: NOW - 38 * DAY }));
    expect(c.cold).toBe(true);
    expect(c.under).toBe('41 days ago · sold 3 days later');
    expect(c.rows[3]).toEqual({ label: 'You pay', value: null, small: '0.5% fee. None of it goes to them: they sold.' });
    expect(c.hold).toBe('Hold to buy');
    expect(c.hintTail).toBe('');
  });

  it('a sale the same day; a sale whose day was not read', () => {
    expect(callCard(base({ balance: 0n, soldAt: NOW - 41 * DAY + 60 })).under).toBe('41 days ago · sold the same day');
    expect(callCard(base({ balance: 0n, soldAt: null })).under).toBe('41 days ago · sold');
  });
});

describe('what was not read is said as not read, never as nothing', () => {
  it('a balance not read yet, or that could not be read: the age alone, never "sold"', () => {
    expect(callCard(base({ balance: undefined })).under).toBe('41 days ago');
    expect(callCard(base({ balance: null })).under).toBe('41 days ago');
    expect(callCard(base({ balance: null })).cold).toBe(false);
  });

  it('heat and answers being read, or unread', () => {
    const reading_ = callCard(base({ heat: null, answers: undefined }));
    expect(reading_.rows[0]!.value).toBe('…');
    expect(reading_.rows[2]!.value).toBe('…');
    // The share waits for the heat: never "A tenth" turning into "A fifth" under the reader's eyes (the Fable read, 12-02).
    expect(reading_.rows[3]!.small).toBe('0.5% fee.');
    const unread = callCard(base({ heat: 'unread', answers: null }));
    expect(unread.rows[0]!.value).toBe('could not be read');
    expect(unread.rows[2]!.value).toBe('could not be read');
    // The page's share before the heat is read is the first call's: what signing pays when it cannot read it.
    expect(unread.rows[3]!.small).toBe('0.5% fee. A tenth of it is theirs, only while they hold.');
  });

  it('no price now, or a call paid in a dollar coin: no "Since the call" row', () => {
    expect(callCard(base({ priceNow: null })).rows.map((r) => r.label)).not.toContain('Since the call');
    expect(callCard(base({ buy: { ...base().buy, paid: null } })).rows.map((r) => r.label)).not.toContain('Since the call');
  });
});

describe('the caller’s own phone', () => {
  it('holding: what the call paid them, their cut, and the next rate', () => {
    const c = callCard(base({ viewer: CALLER }));
    expect(c.own).toBe(true);
    expect(c.title).toBe('Your call on $BIG BRAIN');
    expect(c.under).toBe('41 days ago · still holding');
    expect(rows(c)).toEqual([
      ['Answered', '23 bought · 19 still hold', null],
      ['Paid to you', '0.0238 SOL', 'from the buyers’ own fees'],
      ['Your cut', '20% as a Resident', null],
      ['Next', '30% as a Builder', 'in 216 more days of holding'],
    ]);
    expect(c.ownHint).toEqual({ lead: 'Every buy through your call pays you, ', strong: 'only while you hold.', tail: '' });
  });

  it('an Elder has no next rate; a first call is said as one', () => {
    expect(callCard(base({ viewer: CALLER, heat: reading({ tier: 'Elder' }) })).rows.map((r) => r.label)).not.toContain('Next');
    expect(callCard(base({ viewer: CALLER, heat: reading({ tier: 'Drifter', degrees: 3 }) })).rows[2]!.value).toBe('10% from a first call');
  });

  it('sold: the cut stopped, and it is on their record for good', () => {
    const c = callCard(base({ viewer: CALLER, balance: 0n, soldAt: NOW - 38 * DAY }));
    expect(c.under).toBe('41 days ago · you sold 3 days later');
    expect(rows(c)).toEqual([
      ['Answered', '23 bought · 19 still hold', null],
      ['Paid to you', '0.0238 SOL', 'stopped when you sold'],
      ['Your cut', 'Nothing since you sold', null],
      ['On your record', 'For good', null],
    ]);
    expect(c.ownHint).toEqual({ lead: '', strong: 'You sold.', tail: ' This call pays nobody now, and it stays on your record.' });
  });
});

describe('names', () => {
  it('the caller by their X handle, else their address’s head and tail', () => {
    expect(callerName(CALLER, reading())).toBe('@caller');
    expect(callerName(CALLER, reading({ xHandle: null }))).toBe('9WAu…dy2F');
    expect(callerName(CALLER, null)).toBe('9WAu…dy2F');
    expect(callerName(CALLER, reading({ address: BUYER }))).toBe('9WAu…dy2F');
  });

  it('the coin by a ticker of its own after a $, a copy as the venue names it, else its address', () => {
    expect(callCoinName(MINT, 'BIG BRAIN')).toBe('$BIG BRAIN');
    expect(callCoinName('7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', 'BAYLA')).toBe('$BAYLA');
    expect(callCoinName(MINT, null)).toBe('J9zj…pump');
  });
});

// The review of #1418 (CodeRabbit).
describe('what the page says while it cannot buy yet', () => {
  it('a route that takes no venue fee says so: nobody is paid on it', () => {
    expect(callCard(base({ noFee: true })).rows.at(-1)!.small).toBe('No fee on this route, so nobody is paid.');
  });

  it('a caller who sold, on a route that takes no fee: the card names no 0.5% the route does not take', () => {
    expect(callCard(base({ noFee: true, balance: 0n })).rows.at(-1)!.small).toBe('No fee on this route, so nobody is paid.');
    expect(callCard(base({ balance: 0n })).rows.at(-1)!.small).toBe('0.5% fee. None of it goes to them: they sold.');
  });

  it('the hold says why it waits: the price on its way, or none just now', () => {
    expect(callHoldWait(undefined)).toBe('Reading the price…');
    expect(callHoldWait(null)).toBe('No price just now');
    expect(callHoldWait({ outAmount: '1' })).toBeNull();
  });

  it('a coin Jupiter’s search does not know is bought by the buy’s own decimals and named by its address', () => {
    expect(callToken(MINT, null, 6)).toEqual({ mint: MINT, symbol: 'J9zj…pump', name: 'J9zj…pump', decimals: 6 });
    const known = { mint: MINT, symbol: 'BIG BRAIN', name: 'Big Brain', decimals: 6 };
    expect(callToken(MINT, known, 9)).toBe(known);
  });
});
