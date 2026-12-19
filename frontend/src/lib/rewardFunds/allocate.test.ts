// The owner's split rules of 2026-12-09, one test per rule, plus the two that hold whatever
// the inputs: a list never pays more than the fund has, and rounding only ever leaves coins
// behind in the fund.
import { describe, expect, it } from 'vitest';
import { allocateFund, freeToPay, lpFeesUsd, recognisedMints, settle, shareHours, splitByWeight } from './allocate.js';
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
const OTHER = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'; // USDT: recognised, no pool of its own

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

describe('LP fees', () => {
  it('turns protocol-fee growth into LP fees, and a collected counter into what built up since', () => {
    // protocol 12% of the trade fee, fund 0: LPs get 88/12 of the protocol's growth.
    const rows = [
      lpRow('P', [NATIVE_MINT, USDC_MINT], 0, {}, ['0', '0']),
      lpRow('P', [NATIVE_MINT, USDC_MINT], 1, {}, ['12000000000', '0']), // +12 SOL of protocol fee
      lpRow('P', [NATIVE_MINT, USDC_MINT], 2, {}, ['3000000000', '1200000']), // collected, then +3 SOL; +1.2 USDC
    ];
    const usd = lpFeesUsd(rows, { [NATIVE_MINT]: 100, [USDC_MINT]: 1 }).get('P')!;
    // (12 + 3) SOL x 88/12 x $100 + 1.2 USDC x 88/12 x $1
    expect(usd).toBeCloseTo(15 * (88 / 12) * 100 + 1.2 * (88 / 12), 6);
  });

  it('counts nothing for a side with no price', () => {
    const rows = [lpRow('P', [NATIVE_MINT, USDC_MINT], 0, {}, ['0', '0']), lpRow('P', [NATIVE_MINT, USDC_MINT], 1, {}, ['1000000000', '1000000'])];
    expect(lpFeesUsd(rows, { [USDC_MINT]: 1 }).get('P')).toBeCloseTo(88 / 12, 6);
  });
});

describe('the staker fund', () => {
  const pools = shareHours([
    ladderRow(BAYLA.pool, BAYLA.mint, 0, { a: '300', b: '100' }),
    ladderRow(BOBO.pool, BOBO.mint, 0, { c: '50' }),
  ]);
  const run = (mint: string, tokenProgram = TOKEN_PROGRAM, raw = 1_000n) => allocateFund({ fund: 'stakers', coins: [{ mint, raw, tokenProgram }], pools })[0];

  // Owner, 2026-12-18: "send the respective coins to the respective reward pools".
  it("a coin with its own staking pool goes into that pool's rewards, a classic coin too: no claim list", () => {
    const l = run(BOBO.mint);
    expect(l.route).toBe('ladder');
    expect([...l.toPools]).toEqual([[BOBO.pool, 1_000n]]);
    expect(l.toWallets.size).toBe(0);
  });
  it("every pool's own coin takes that route, whichever token standard it is", () => {
    for (const p of LADDER_POOLS) {
      const l = run(p.mint, p.tokenProgram);
      expect([p.symbol, l.route, [...l.toPools]]).toEqual([p.symbol, 'ladder', [[p.pool, 1_000n]]]);
    }
    expect(LADDER_POOLS.map((p) => p.symbol)).toEqual(['BAYLA', 'BOBO', 'SOY', 'BRAINLET', 'RIZZ', 'btrumpet', 'BIG BRAIN']);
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
  it('btrumpet goes into its own staking pool, as BAYLA does: nobody need have staked there this month', () => {
    const BTRUMPET = LADDER_POOLS.find((l) => l.symbol === 'btrumpet')!;
    const l = run(BTRUMPET.mint, TOKEN_2022_PROGRAM);
    expect(l.route).toBe('ladder');
    expect([...l.toPools]).toEqual([[BTRUMPET.pool, 1_000n]]);
    expect(l.toWallets.size).toBe(0);
  });
  it('a coin none of our pools stake or trade waits', () => {
    expect(run('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263').route).toBe('wait');
  });
  it('BAYLA stakers nobody staked with this month keep a claim coin in the fund', () => {
    const l = allocateFund({ fund: 'stakers', coins: [{ mint: USDC_MINT, raw: 5n, tokenProgram: TOKEN_PROGRAM }], pools: shareHours([ladderRow(BAYLA.pool, BAYLA.mint, 0, {})]) })[0];
    expect(l.route).toBe('wait');
  });
});

describe('the LP fund', () => {
  const rows = [
    lpRow('SOL-BOBO', [NATIVE_MINT, BOBO.mint], 0, { a: '10' }, ['0', '0']),
    lpRow('SOL-BOBO', [NATIVE_MINT, BOBO.mint], 1, { a: '10' }, ['3000000000', '0']),
    lpRow('SOL-USDC', [NATIVE_MINT, USDC_MINT], 0, { b: '5', c: '5' }, ['0', '0']),
    lpRow('SOL-USDC', [NATIVE_MINT, USDC_MINT], 1, { b: '5', c: '5' }, ['1000000000', '0']),
    lpRow('EMPTY', [NATIVE_MINT, USDC_MINT], 0, {}, ['0', '0']),
  ];
  const pools = shareHours(rows);
  const fees = lpFeesUsd(rows, { [NATIVE_MINT]: 100, [USDC_MINT]: 1, [BOBO.mint]: 0.001 });
  const run = (mint: string, tokenProgram = TOKEN_PROGRAM) => allocateFund({ fund: 'lps', coins: [{ mint, raw: 4_000n, tokenProgram }], pools, feesUsd: fees })[0];

  it('a coin goes only to our pools that trade it', () => {
    const l = run(BOBO.mint);
    expect([...l.toPools.keys()]).toEqual(['SOL-BOBO']);
    expect(l.toWallets.get('a')).toBe(4_000n);
  });
  it('split between those pools by the LP fees each earned (3 : 1), rounding down', () => {
    const l = run(NATIVE_MINT);
    // $2,200 against $733.33: 3,000 and 999.99…, and the part of a unit stays in the fund.
    expect(l.toPools.get('SOL-BOBO')).toBe(3_000n);
    expect(l.toPools.get('SOL-USDC')).toBe(999n);
    expect(l.toWallets.get('b')).toBe(499n);
  });
  it('a coin no pool trades goes to every pool with LPs, the same way', () => {
    const l = run('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB');
    expect(l.toPools.get('SOL-BOBO')).toBe(3_000n);
    expect(l.toPools.has('EMPTY')).toBe(false);
  });
  it('with no fees at all, pools split equally', () => {
    const l = allocateFund({ fund: 'lps', coins: [{ mint: NATIVE_MINT, raw: 4_000n, tokenProgram: TOKEN_PROGRAM }], pools, feesUsd: new Map() })[0];
    expect(l.toPools.get('SOL-BOBO')).toBe(2_000n);
    expect(l.toPools.get('SOL-USDC')).toBe(2_000n);
  });
  it('a Token-2022 coin waits', () => {
    expect(run(BAYLA.mint, TOKEN_2022_PROGRAM).route).toBe('wait');
  });
});

describe('never more than the fund holds', () => {
  it('rounds down everywhere, for any weights', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let run = 0; run < 200; run++) {
      const holders: Record<string, string> = {};
      for (let i = 0; i < 1 + Math.floor(rnd() * 30); i++) holders[`w${i}`] = String(1 + Math.floor(rnd() * 1e9));
      const rows = [lpRow('A', [NATIVE_MINT, USDC_MINT], 0, holders, ['0', '0']), lpRow('A', [NATIVE_MINT, USDC_MINT], 1, holders, [String(Math.floor(rnd() * 1e9)), '0']), lpRow('B', [NATIVE_MINT, OTHER], 0, { z: '3' }, ['0', '0']), lpRow('B', [NATIVE_MINT, OTHER], 1, { z: '3' }, [String(Math.floor(rnd() * 1e9)), '0'])];
      const raw = BigInt(Math.floor(rnd() * 1e12));
      const [l] = allocateFund({ fund: 'lps', coins: [{ mint: NATIVE_MINT, raw, tokenProgram: TOKEN_PROGRAM }], pools: shareHours(rows), feesUsd: lpFeesUsd(rows, { [NATIVE_MINT]: 100 }) });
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
