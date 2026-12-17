// A split swap's note is kept as 'venue-swap'. Swap notes live in localStorage, shared by
// every tab, and a tab still on an earlier build drops a kind it does not know: kept as
// 'split-swap', that tab would not hold Buy while the split may still land.
import { beforeEach, describe, expect, it } from 'vitest';
import { readPendingTrades, savePendingTrade, swapPendingScope } from './pendingTrade';

const WALLET = '9'.repeat(44);
const SIG = '5'.repeat(88);
const scope = swapPendingScope(WALLET);
// The kinds the build before the split knew: the ones a note may carry there.
const EARLIER_KINDS = ['buy', 'sell', 'migrate', 'pool-buy', 'pool-sell', 'venue-swap', 'jupiter-swap', 'lp-deposit', 'lp-withdraw', 'lp-create', 'lp-restart', 'range-open', 'range-remove', 'range-close', 'range-create', 'range-swap'];

describe("a split swap's pending note", () => {
  beforeEach(() => localStorage.clear());

  it("is kept as 'venue-swap', a kind an earlier build reads, and is read back here", () => {
    const now = 1_800_000_000_000;
    expect(savePendingTrade(scope, { kind: 'split-swap', signature: SIG, lastValidBlockHeight: 10 }, now)).toBe(true);
    const raw = JSON.parse(localStorage.getItem(scope) ?? '[]') as Array<{ kind: string; signature: string }>;
    expect(raw).toHaveLength(1);
    expect(raw[0]!.kind).toBe('venue-swap');
    expect(EARLIER_KINDS).toContain(raw[0]!.kind);
    expect(readPendingTrades(scope, now)).toEqual([expect.objectContaining({ kind: 'venue-swap', signature: SIG, pool: null })]);
  });
});
