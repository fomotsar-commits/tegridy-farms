// Every add that lands ends on its receipt (addReceipt.ts), so every landed add is counted
// there: the pool's two tickers and whether it went in with one coin or both. Nothing is
// sent before the date the Privacy page's notice gives (lib/analyticsPolicy.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { raiseAddReceipt } from './addReceipt';
import { clearReceipt } from '../../../lib/receipt';
import { track } from '../../../lib/analytics';
import { LP_ADD_COUNT_STARTS_AT_MS } from '../../../lib/analyticsPolicy';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';

vi.mock('../../../lib/solana/receiptRead', () => ({ settleAddReceipt: vi.fn(() => Promise.resolve()) }));
vi.mock('../../../lib/analytics', async (orig) => ({ ...(await orig<typeof import('../../../lib/analytics')>()), track: vi.fn() }));
const tracked = vi.mocked(track);

const WALLET = '8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv';
const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const OUTSIDE = 'Dez1gNhtg3ry6CXAy5n7SnUdTj4bLTjbrxanZzBApump';
const rpc = { getTransaction: vi.fn() } as unknown as Parameters<typeof raiseAddReceipt>[0];
const view = (tokenMint: string) =>
  ({
    address: 'Pool1111111111111111111111111111111111111111',
    tokenMint,
    quote: { mint: 'So11111111111111111111111111111111111111112', symbol: 'SOL', decimals: 9 },
    quoteIsToken0: true,
    config: null,
  }) as unknown as PoolView;
const add = (over: Partial<Parameters<typeof raiseAddReceipt>[2]> = {}) =>
  raiseAddReceipt(rpc, `add-${'x'.repeat(80)}`, { view: view(BAYLA), wallet: WALLET, ticker: 'BAYLA', named: true, decimals: 6, holders: undefined, ...over });

beforeEach(() => {
  clearReceipt();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('a landed add is counted at its receipt', () => {
  it('before the Privacy page’s date, nothing is sent', () => {
    vi.setSystemTime(LP_ADD_COUNT_STARTS_AT_MS - 1);
    add();
    expect(tracked).not.toHaveBeenCalled();
  });

  it('from it on: both coins in, or one coin with its swap first', () => {
    vi.setSystemTime(LP_ADD_COUNT_STARTS_AT_MS);
    add();
    add({ leg: { signature: 'step-one', paid: 'quote' } });
    expect(tracked.mock.calls).toEqual([
      ['solana_lp_add', { token: 'BAYLA', pairing: 'SOL', mode: 'two-coins' }],
      ['solana_lp_add', { token: 'BAYLA', pairing: 'SOL', mode: 'one-coin' }],
    ]);
  });

  it('a coin with no ticker of its own is "unnamed", never "tokens" or a copy’s name', () => {
    vi.setSystemTime(LP_ADD_COUNT_STARTS_AT_MS);
    add({ view: view(OUTSIDE), ticker: 'tokens', named: false });
    add({ view: view(OUTSIDE), ticker: 'fake BAYLA', named: false });
    expect(tracked.mock.calls.map((c) => (c[1] as { token: string }).token)).toEqual(['unnamed', 'unnamed']);
  });
});
