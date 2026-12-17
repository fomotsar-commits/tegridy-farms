// The visit count (visitCount.ts) carries nothing: no body, no cookie, no referrer, nothing
// kept in the browser, and nothing at all before the Privacy page's date. Pinned here at
// the request itself, so a change to any of that is seen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VISIT_COUNT_STARTS_AT_MS } from './analyticsPolicy';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countVisit, resetVisitCount, visitCountUrl } from './visitCount';

const ENDPOINT = 'https://memetics.finance/api/analytics';

describe('the visit count', () => {
  beforeEach(() => {
    resetVisitCount();
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('before the Privacy page’s date, nothing is sent', () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    expect(countVisit(VISIT_COUNT_STARTS_AT_MS - 1, ENDPOINT, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('from it on: one bare POST per page load, with no body, no cookie, no referrer', () => {
    const send = vi.fn(async (..._a: Parameters<typeof fetch>) => new Response(null, { status: 204 }));
    expect(countVisit(VISIT_COUNT_STARTS_AT_MS, ENDPOINT, send)).toBe(true);
    expect(countVisit(VISIT_COUNT_STARTS_AT_MS + 1, ENDPOINT, send)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe(`${ENDPOINT}?visit=1`);
    expect(init).toEqual({ method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', keepalive: true });
    expect(init).not.toHaveProperty('body');
    expect(init).not.toHaveProperty('headers');
  });

  it('keeps nothing in the browser, consent or not', () => {
    countVisit(VISIT_COUNT_STARTS_AT_MS, ENDPOINT, vi.fn(async () => new Response(null)));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('with no endpoint (dev, or none set), nothing is sent and nothing is counted as sent', () => {
    const send = vi.fn(async () => new Response(null));
    expect(countVisit(VISIT_COUNT_STARTS_AT_MS, undefined, send)).toBe(false);
    expect(countVisit(VISIT_COUNT_STARTS_AT_MS, '', send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('a failed or throwing request changes nothing on the page', () => {
    expect(() => countVisit(VISIT_COUNT_STARTS_AT_MS, ENDPOINT, () => { throw new Error('blocked'); })).not.toThrow();
    resetVisitCount();
    expect(() => countVisit(VISIT_COUNT_STARTS_AT_MS, ENDPOINT, () => Promise.reject(new Error('offline')))).not.toThrow();
  });

  it('the address keeps an endpoint’s own query', () => {
    expect(visitCountUrl('/api/analytics')).toBe('/api/analytics?visit=1');
    expect(visitCountUrl('/api/analytics?x=1')).toBe('/api/analytics?x=1&visit=1');
    expect(visitCountUrl(undefined)).toBeNull();
  });
});

it('the entry counts the visit once, after the first render', () => {
  const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'main.tsx'), 'utf8');
  expect(main.match(/countVisit\(/g)).toHaveLength(1);
  expect(main.indexOf('setTimeout(() => countVisit(), 0);')).toBeGreaterThan(main.indexOf('.render('));
});
