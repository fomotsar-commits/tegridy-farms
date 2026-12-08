import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PHANTOM_RETURN_PATH,
  PHANTOM_SIGN_IN_FRESH_MS,
  clearPhantomSignIn,
  markPhantomSignIn,
  phantomReturnUrl,
  phantomSignInPending,
  phantomSignInReturn,
  strippedOfSignInParams,
  withoutSignInParams,
} from './phantomSignIn';

afterEach(() => {
  window.sessionStorage.clear();
  vi.useRealTimers();
});

describe('the trip out to Phantom and back', () => {
  it('returns to one fixed address, the swap, on this site', () => {
    expect(PHANTOM_RETURN_PATH).toBe('/solana');
    expect(phantomReturnUrl('https://memetics.finance')).toBe('https://memetics.finance/solana');
  });

  it('is pending only after a press, and only in this tab, for 15 minutes', () => {
    vi.useFakeTimers();
    expect(phantomSignInPending()).toBe(false);
    expect(markPhantomSignIn('https://memetics.finance/solana?out=BAYLA')).toBe(true);
    expect(phantomSignInPending()).toBe(true);
    vi.advanceTimersByTime(PHANTOM_SIGN_IN_FRESH_MS + 1);
    expect(phantomSignInPending()).toBe(false);
  });

  it('takes a visitor who pressed on a coin link back to that coin', () => {
    markPhantomSignIn('https://memetics.finance/solana?out=Coin111');
    expect(phantomSignInReturn('https://memetics.finance/solana?code=abc&state=s1')).toEqual({
      back: '/solana?out=Coin111',
    });
    // Kept, so the page there loads the Solana connection and finishes the restore.
    expect(phantomSignInPending()).toBe(true);
    expect(phantomSignInReturn('https://memetics.finance/solana?out=Coin111')).toEqual({ back: null });
    expect(phantomSignInPending()).toBe(false);
  });

  it('ends the trip where it started, with no second load', () => {
    markPhantomSignIn('https://memetics.finance/solana');
    expect(phantomSignInReturn('https://memetics.finance/solana?code=abc&state=s1')).toEqual({ back: null });
    expect(phantomSignInPending()).toBe(false);
  });

  it('touches nothing when no sign-in was in progress (a page of ours may carry its own ?code=)', () => {
    expect(phantomSignInReturn('https://memetics.finance/r?code=friend')).toBeNull();
  });

  it('forgets a sign-in that never left', () => {
    markPhantomSignIn('https://memetics.finance/');
    clearPhantomSignIn();
    expect(phantomSignInPending()).toBe(false);
  });

  it("strips Phantom's params from the address, and keeps the page's own", () => {
    expect(withoutSignInParams('https://x.test/solana?out=A&code=c&state=s#top')).toBe('/solana?out=A#top');
    expect(strippedOfSignInParams('https://x.test/solana?code=c&state=s')).toBe('/solana');
    expect(strippedOfSignInParams('https://x.test/solana?error=access_denied&state=s')).toBe('/solana');
    expect(strippedOfSignInParams('https://x.test/solana?out=A')).toBeNull();
  });
});
