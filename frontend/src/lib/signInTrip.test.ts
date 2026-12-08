import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_IN_FRESH_MS, SIGN_IN_RETURN_PATH, phantomTrip, privyTrip, signInPending, type SignInTrip } from './signInTrip';

afterEach(() => {
  window.sessionStorage.clear();
  vi.useRealTimers();
});

// Each service's own return params: Phantom's OAuth 2 pair, Privy's three (its React SDK's).
const RETURNS: Array<[string, SignInTrip, string, string]> = [
  ['Phantom', phantomTrip, 'code=abc&state=s1', 'error=access_denied&state=s1'],
  ['Privy', privyTrip, 'privy_oauth_code=abc&privy_oauth_state=s1&privy_oauth_provider=twitter', 'privy_oauth_state=s1'],
];

describe.each(RETURNS)('the trip out to %s and back', (_service, trip, back, refused) => {
  it('returns to one fixed address, the swap, on this site', () => {
    expect(SIGN_IN_RETURN_PATH).toBe('/solana');
    expect(trip.returnUrl('https://memetics.finance')).toBe('https://memetics.finance/solana');
  });

  it('is pending only after a press, and only in this tab, for 15 minutes', () => {
    vi.useFakeTimers();
    expect(trip.pending()).toBe(false);
    expect(signInPending()).toBe(false);
    expect(trip.mark('https://memetics.finance/solana?out=BAYLA')).toBe(true);
    expect(trip.pending()).toBe(true);
    expect(signInPending()).toBe(true);
    vi.advanceTimersByTime(SIGN_IN_FRESH_MS + 1);
    expect(trip.pending()).toBe(false);
    expect(signInPending()).toBe(false);
  });

  it('takes a visitor who pressed on a coin link back to that coin', () => {
    trip.mark('https://memetics.finance/solana?out=Coin111');
    expect(trip.returned(`https://memetics.finance/solana?${back}`)).toEqual({ back: '/solana?out=Coin111' });
    // Kept, so the page there loads the Solana connection and finishes the restore.
    expect(trip.pending()).toBe(true);
    expect(trip.returned('https://memetics.finance/solana?out=Coin111')).toEqual({ back: null });
    expect(trip.pending()).toBe(false);
  });

  it('ends the trip where it started, with no second load', () => {
    trip.mark('https://memetics.finance/solana');
    expect(trip.returned(`https://memetics.finance/solana?${back}`)).toEqual({ back: null });
    expect(trip.pending()).toBe(false);
  });

  it('touches nothing when no sign-in was in progress (a page of ours may carry its own ?code=)', () => {
    expect(trip.returned(`https://memetics.finance/r?${back}`)).toBeNull();
  });

  it('forgets a sign-in that never left', () => {
    trip.mark('https://memetics.finance/');
    trip.clear();
    expect(trip.pending()).toBe(false);
  });

  it("strips the service's params from the address, and keeps the page's own", () => {
    expect(trip.without(`https://x.test/solana?out=A&${back}#top`)).toBe('/solana?out=A#top');
    expect(trip.stripped(`https://x.test/solana?${back}`)).toBe('/solana');
    expect(trip.stripped(`https://x.test/solana?${refused}`)).toBe('/solana');
    expect(trip.stripped('https://x.test/solana?out=A')).toBeNull();
  });
});

describe('two services, two trips', () => {
  it("never reads one service's return as the other's", () => {
    phantomTrip.mark('https://memetics.finance/solana?out=A');
    expect(privyTrip.pending()).toBe(false);
    expect(privyTrip.returned('https://memetics.finance/solana?code=abc&state=s1')).toBeNull();
    expect(privyTrip.stripped('https://memetics.finance/solana?code=abc&state=s1')).toBeNull();
    expect(phantomTrip.stripped('https://memetics.finance/solana?privy_oauth_code=abc')).toBeNull();
  });
});
