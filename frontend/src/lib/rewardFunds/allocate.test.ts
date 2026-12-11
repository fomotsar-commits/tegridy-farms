// The owner's split rules of 2026-12-09, one test per rule, plus the two that hold whatever
// the inputs: a list never pays more than the fund has, and rounding only ever leaves coins
// behind in the fund. The LP fund left the lists on 2026-12-10: it is paid by range-pool
// reward rounds, dripped every second (scripts/lp-reward-round.mjs).
import { describe, expect, it } from 'vitest';
import { LP_FUND_PAID_BY, allocateFund, freeToPay, recognisedMints, settle, shareHours, splitByWeight } from './allocate.js';
import { LADDER_POOLS, NATIVE_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT } from './constants.js';
import type { SnapshotRow } from './allocate.js';

const [BAYLA, BOBO] = LADDER_POOLS;
const H = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
const ladderRow = (pool: string, mint: string, h: number, holders: Record<string, string>): SnapshotRow => ({ hour: H(h), kind: 'ladder', pool, mints: [mint], holders });
const lpRow = (pool: string, mints: string[], h: number, holders: Record<string, string>, fees: [string, string] = ['0', '0'], rates = { protocol: '120000', fund: '0' }): SnapshotRow => ({
  hour: H(h),
  kind: 'cpswap',
  pool,
  mints,
  holders,
  fees,
  rates,
  decimals: [9, 6],
});
const total = (m: Map<string, bigint>) => [...m.values()].reduce((a, b) => a + b, 0n);

describe('share × hours', () => {
  it('counts a wallet for each hour it held, once per hour', () => {
    const rows = [
      ladderRow(BAYLA.pool, BAYLA.mint, 0, { a: '100', b: '100' }),
      ladderRow(BAYLA.pool, BAYLA.mint, 0, { a: '999' }), // the same hour again: ignored
      ladderRow(BAYLA.pool, BAYLA.mint, 1, { a: '100' }),
    ];
    const p = shareHours(rows).get(BAYLA.pool)!;
    expect(p.hours).toBe(2);
    expect(p.byOwner.get('a')).toBe(200n);
    expect(p.byOwner.get('b')).toBe(100n);
    expect(p.total).toBe(300n);
  });

  it('a deposit parked for one hour earns one hour, not the month', () => {
    const rows = Array.from({ length: 720 }, (_, h) => ladderRow(BAYLA.pool, BAYLA.mint, h, h === 719 ? { a: '100', whale: '1000000' } : { a: '100' }));
    const p = shareHours(rows).get(BAYLA.pool)!;
    const lines = allocateFund({ fund: 'stakers', coins: [{ mint: USDC_MINT, raw: 1_000_000n, tokenProgram: TOKEN_PROGRAM }], pools: shareHours(rows) });
    expect(p.byOwner.get('whale')).toBe(1_000_000n);
    // 72,000 a-hours against 1,000,000 whale-hours: the whale gets 93%, not the 99.99% a
    // single end-of-month read would have given it.
    expect(lines[0].toWallets.get('whale')! < 940_000n).toBe(true);
  });

  it('leaves out wallets that cannot sign a claim; their share goes to the rest', () => {
    const p = shareHours([ladderRow(BAYLA.pool, BAYLA.mint, 0, { a: '1', program: '5' })], (o: string) => o !== 'program').get(BAYLA.pool)!;
    expect([...p.byOwner.keys()]).toEqual(['a']);
    expect(p.total).toBe(1n);
  });
});

describe('the staker fund', () => {
  const pools = shareHours([
    ladderRow(BAYLA.pool, BAYLA.mint, 0, { a: '300', b: '100' }),
    ladderRow(BOBO.pool, BOBO.mint, 0, { c: '50' }),
  ]);
  const run = (mint: string, tokenProgram = TOKEN_PROGRAM, raw = 1_000n) => allocateFund({ fund: 'stakers', coins: [{ mint, raw, tokenProgram }], pools })[0];

  it('a coin with its own staking pool goes to that pool', () => {
    const l = run(BOBO.mint);
    expect(l.route).toBe('claim');
    expect([...l.toWallets]).toEqual([['c', 1_000n]]);
  });
  it('every other coin goes to BAYLA stakers by weight', () => {
    const l = run(USDC_MINT);
    expect([...l.toWallets]).toEqual([['a', 750n], ['b', 250n]]);
  });
  it('BAYLA goes into the BAYLA staking pool, not a claim list', () => {
    const l = run(BAYLA.mint, TOKEN_2022_PROGRAM);
    expect(l.route).toBe('ladder');
    expect(l.toPools.get(BAYLA.pool)).toBe(1_000n);
    expect(l.toWallets.size).toBe(0);
  });
  it('any other Token-2022 coin waits', () => {
    const l = run(USDC_MINT, TOKEN_2022_PROGRAM);
    expect(l.route).toBe('wait');
  });
  it("a Token-2022 coin with a staking pool of its own, not BAYLA's, waits too: only BAYLA's pool is topped up", () => {
    const l = run(BOBO.mint, TOKEN_2022_PROGRAM);
    expect(l.route).toBe('wait');
    expect(l.toPools.size).toBe(0);
  });
  it('a coin none of our pools stake or trade waits', () => {
    expect(run('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263').route).toBe('wait');
  });
  it('a pool nobody staked in this month keeps its coin in the fund', () => {
    const l = allocateFund({ fund: 'stakers', coins: [{ mint: BOBO.mint, raw: 5n, tokenProgram: TOKEN_PROGRAM }], pools: shareHours([ladderRow(BOBO.pool, BOBO.mint, 0, {})]) })[0];
    expect(l.route).toBe('wait');
  });
});

describe('the LP fund', () => {
  it('is never paid by a list: the owner directs it into range-pool reward rounds', () => {
    const pools = shareHours([lpRow('SOL-BOBO', [NATIVE_MINT, BOBO.mint], 0, { a: '10' })]);
    expect(() => allocateFund({ fund: 'lps', coins: [{ mint: NATIVE_MINT, raw: 4_000n, tokenProgram: TOKEN_PROGRAM }], pools })).toThrow(LP_FUND_PAID_BY);
    expect(LP_FUND_PAID_BY).toMatch(/range-pool reward rounds/);
  });
  it('a fund with any other name is refused', () => {
    expect(() => allocateFund({ fund: 'treasury' as 'stakers', coins: [], pools: new Map() })).toThrow(/no fund called treasury/);
  });
  it('our standard and range pools still tell the staker fund which coins they trade', () => {
    const pools = shareHours([ladderRow(BAYLA.pool, BAYLA.mint, 0, { s: '1' }), lpRow('SOL-X', [NATIVE_MINT, 'Mint111'], 0, { a: '1' })]);
    const [l] = allocateFund({ fund: 'stakers', coins: [{ mint: 'Mint111', raw: 9n, tokenProgram: TOKEN_PROGRAM }], pools });
    expect(l.route).toBe('claim');
    expect([...l.toWallets.keys()]).toEqual(['s']);
  });
});

describe('never more than the fund holds', () => {
  it('rounds down everywhere, for any weights', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let run = 0; run < 200; run++) {
      const holders: Record<string, string> = {};
      for (let i = 0; i < 1 + Math.floor(rnd() * 30); i++) holders[`w${i}`] = String(1 + Math.floor(rnd() * 1e9));
      const rows = [ladderRow(BAYLA.pool, BAYLA.mint, 0, holders), ladderRow(BAYLA.pool, BAYLA.mint, 1, { ...holders, z: '3' })];
      const raw = BigInt(Math.floor(rnd() * 1e12));
      const [l] = allocateFund({ fund: 'stakers', coins: [{ mint: NATIVE_MINT, raw, tokenProgram: TOKEN_PROGRAM }], pools: shareHours(rows) });
      expect(total(l.toWallets) <= raw).toBe(true);
      expect(total(l.toPools) <= raw).toBe(true);
    }
  });
  it('splitByWeight gives nothing when there is no weight', () => {
    expect(splitByWeight(10n, new Map([['a', 0n]])).size).toBe(0);
  });
});

describe('small amounts wait for next month', () => {
  it('lists a wallet worth $1 or more, sets the rest aside, and adds last month\'s', () => {
    // 6 decimals at $0.50: 2,000,000 raw = $1.00.
    const { pay, carry } = settle(new Map([['a', 2_000_000n], ['b', 1_000_000n], ['c', 500_000n]]), { c: '1500000', d: '10' }, { price: 0.5, decimals: 6, minUsd: 1 });
    expect(pay).toEqual([{ claimant: 'a', amount: 2_000_000n }, { claimant: 'c', amount: 2_000_000n }]);
    expect(carry).toEqual({ b: '1000000', d: '10' });
  });
  it('the set-aside is not paid twice: it comes off what is free to pay', () => {
    expect(freeToPay(100n, { a: '30', b: '20' })).toBe(50n);
    expect(() => freeToPay(40n, { a: '30', b: '20' })).toThrow(/set aside/);
  });
  it('knows SOL, USDC and every pool coin', () => {
    const set = recognisedMints(shareHours([lpRow('X', [NATIVE_MINT, 'Mint111'], 0, { a: '1' })]));
    expect(set.has('Mint111')).toBe(true);
    expect(set.has(USDC_MINT)).toBe(true);
    expect(set.has(BOBO.mint)).toBe(true);
  });
});
