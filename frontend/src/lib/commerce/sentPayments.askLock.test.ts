// Pay asks the wallet only while it holds the invoice's lock (askUnderLock). The page's own
// tests (components/commerce/CheckoutWidget.paidOnce.test.tsx) cover what the buyer sees.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { askUnderLock } from './sentPayments';

type Lock = { name: string } | null;
type Request = (name: string, opts: object, run: (lock: Lock) => unknown) => Promise<unknown>;

const useLocks = (request: Request) =>
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
const answeredBy = () => {
  const answer = {} as { resolve: () => void };
  return { promise: new Promise<void>((resolve) => Object.assign(answer, { resolve })), answer };
};

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks');
});

describe('askUnderLock', () => {
  it('asks once and holds the lock until the asking settles', async () => {
    let released = false;
    useLocks(async (name, _opts, run) => {
      await run({ name });
      released = true;
    });
    const { promise, answer } = answeredBy();
    const ask = vi.fn(() => promise);
    askUnderLock('k', ask, vi.fn());
    expect(ask).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(released).toBe(false);
    answer.resolve();
    await promise;
    await vi.waitFor(() => expect(released).toBe(true));
  });

  it('asks nothing and says so when a page already holds the lock', () => {
    useLocks((_name, _opts, run) => Promise.resolve(run(null)));
    const [ask, refused] = [vi.fn(() => Promise.resolve()), vi.fn()];
    askUnderLock('k', ask, refused);
    expect(ask).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('asks as before when the browser has no Web Locks', () => {
    const [ask, refused] = [vi.fn(() => Promise.resolve()), vi.fn()];
    askUnderLock('k', ask, refused);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(refused).not.toHaveBeenCalled();
  });

  it.each([
    ['rejects the request', () => Promise.reject(new DOMException('denied', 'SecurityError'))],
    ['throws on the request', () => { throw new TypeError('not allowed here'); }],
  ])('asks once, as before, when the browser %s', async (_, request) => {
    useLocks(request as Request);
    const ask = vi.fn(() => Promise.resolve());
    askUnderLock('k', ask, vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('does not ask a second time when the browser rejects the request after it ran the ask', async () => {
    useLocks((name, _opts, run) => {
      void run({ name });
      return Promise.reject(new DOMException('gone', 'AbortError'));
    });
    const ask = vi.fn(() => new Promise<void>(() => {}));
    askUnderLock('k', ask, vi.fn());
    await Promise.resolve();
    await Promise.resolve();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
