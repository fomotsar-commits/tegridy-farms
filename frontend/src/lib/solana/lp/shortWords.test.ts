// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { SHORT_TOKEN_CODES, STAYS_WHOLE, shortCannotFund, shortCheckLine, shortPriceState, shortTokenWarning } from './shortWords';
import { cannotFundText } from '../../../components/solana/lp/panelKit';
import { assessPool, comparePrice, RESERVES_MOVED_WARNING, TOO_NEW_WARNING, TOO_QUIET_WARNING, NEARLY_EMPTY, tokenReasons, type PriceCheck } from './poolHealth';
import { assessOpening } from './opening';
import { SOL_QUOTE, USDC_QUOTE, WITHDRAW_ONLY_LINE } from './quotes';
import { LAUNCH_TIER_POOL, type PoolView } from './poolFinder';
import { POOL_STATUS_DISABLE_DEPOSIT, POOL_STATUS_DISABLE_SWAP, POOL_STATUS_DISABLE_WITHDRAW } from '../cpswap/program';
import { TOKEN_2022_NATIVE_MINT, type SafetyReason, type TokenSafety } from './tokenSafety';
import { buildPool, key, viewOf } from './testkit.fixture';
import { LP_COPY } from '../../launcher/solana/write/liquidity';

const here = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');

/** Every code the token check can return, read from tokenSafety.ts itself: a new code fails here until it has a short line. */
function codesInTokenSafety(): string[] {
  const src = here('./tokenSafety.ts');
  const union = src.match(/export interface SafetyReason \{\s*code:([\s\S]*?);\s*text: string;/);
  expect(union).not.toBeNull();
  const fromUnion = [...union![1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
  // And every code written where a reason is made, so a literal outside the union is caught too.
  const written = [...src.matchAll(/code:\s*(?:[^'\n,]*\?\s*)?'([a-z0-9-]+)'(?:\s*:\s*'([a-z0-9-]+)')?/g)].flatMap((m) => [m[1], m[2]].filter(Boolean) as string[]);
  return [...new Set([...fromUnion, ...written])];
}

const mint = key();
const SOL = 10n * 10n ** 9n;
const TOK = 1_000n * 10n ** 6n;
const OK: TokenSafety = { kind: 'read', mint: mint.toBase58(), verdict: 'ok', blocks: [], warnings: [], facts: null, name: null, symbol: null, metadataSource: 'none' };
const warnOf = (codes: SafetyReason['code'][]): TokenSafety => ({ ...OK, verdict: 'warn', warnings: codes.map((code) => ({ code, text: code })) });

function view(o: { openTime?: bigint; status?: number; sol?: bigint; tok?: bigint; frozen?: boolean; config?: PoolView['config'] | 'decoded'; lpSupply?: bigint } = {}): PoolView {
  const b = buildPool({ mint, quoteReserve: o.sol ?? SOL, tokenReserve: o.tok ?? TOK, openTime: o.openTime ?? 100n, status: o.status ?? 0, ...(o.lpSupply !== undefined ? { lpSupply: o.lpSupply } : {}) });
  return viewOf(b, { sol: o.sol ?? SOL, tok: o.tok ?? TOK, frozen: o.frozen, config: o.config });
}
const base = { tokenDecimals: 6 as number | null, chainNow: 1_000n as bigint | null, safety: OK as TokenSafety | null };
const outside = (p: number) => ({ kind: 'ok' as const, solPerToken: p, source: 'Jupiter' as const });
const noRoute = { kind: 'no-route' as const, detail: 'Jupiter has no route for this token' };

describe('shortTokenWarning', () => {
  it('has a short line for every code tokenSafety.ts can return, and no line for a code it cannot', () => {
    const codes = codesInTokenSafety();
    expect(codes.length).toBeGreaterThanOrEqual(18);
    for (const c of codes) expect(shortTokenWarning(c), c).toBeTruthy();
    expect([...SHORT_TOKEN_CODES].sort()).toEqual([...codes].sort());
    expect(shortTokenWarning('nope')).toBeNull();
    expect(shortTokenWarning('toString')).toBeNull();
  });

  it('every short line is a fact in at most 8 words, never a bare "warning"', () => {
    for (const c of SHORT_TOKEN_CODES) {
      const s = shortTokenWarning(c)!;
      expect(s.split(/\s+/).length, s).toBeLessThanOrEqual(8);
      expect(s).not.toMatch(/warning|read this/i);
    }
  });
});

describe('shortPriceState', () => {
  it('says every state a price check can be in', () => {
    const states: Array<[PriceCheck | { state: 'empty' }, string | null]> = [
      [{ state: 'empty' }, null],
      [comparePrice(0.0101, 0.01, 'outside'), 'Price within 3% of market'],
      [comparePrice(0.0112, 0.01, 'outside'), 'Price 12.0% above market'],
      [comparePrice(0.008, 0.01, 'own-average'), 'Price 20.0% below its own average'],
      [comparePrice(0.1, 0.01, 'launch-pool'), 'Price 900.0% above the launch pool'],
      [{ state: 'no-trades-yet', pool: 1 }, 'Launch price, no trades yet'],
      [{ state: 'reserves-moved', pool: 1 }, 'Untraded, yet holds extra'],
      [{ state: 'too-quiet', pool: 1, reference: 1, diff: 0 }, 'Too few trades to check price'],
      [{ state: 'too-new', pool: 1, historySecs: 10n }, 'Too new to check its price'],
      [{ state: 'empty-pool' }, 'One side is empty: no price'],
      [{ state: 'no-market', of: 'token', pool: 1, detail: '' }, 'No market price to check against'],
      [{ state: 'no-market', of: 'coin', pool: 1, detail: '' }, 'No USDC price to check against'],
      [{ state: 'skipped', pool: 1, detail: '' }, 'Price not compared'],
      [{ state: 'unread', pool: 1, detail: '', outside: true }, 'Outside price not read'],
      [{ state: 'unread', pool: null, detail: '' }, 'Price not checked'],
    ];
    for (const [p, says] of states) expect(shortPriceState(p, 'USDC')).toBe(says);
  });
});

describe('shortCheckLine', () => {
  /** Every reason and warning these checks give, in their own words. */
  function allLines(): string[] {
    const lines: string[] = [];
    const take = (r: { reasons: string[]; warnings: string[] }) => lines.push(...r.reasons, ...r.warnings);
    // tokenReasons: every warned code, a block, an absent and an unread token, for both actions.
    const every = warnOf(['copies-known-name', 'freeze-authority', 'interest-bearing', 'scaled-amount', 'transfer-fee', 'transfer-fee-mutable']);
    for (const action of ['deposits', 'pools'] as const) {
      for (const s of [every, warnOf(['freeze-authority-accepted']), { ...OK, verdict: 'blocked' as const }, { kind: 'absent' as const, mint: 'x' }, { kind: 'unread' as const, mint: 'x', detail: 'x' }, null]) {
        const t = tokenReasons(s, action);
        lines.push(...t.refused, ...t.unchecked, ...t.warned);
      }
    }
    // assessPool: each switch, clock, freeze, emptiness and price state it can reach here.
    const cases: Array<Parameters<typeof assessPool>[0]> = [
      { ...base, view: view({ status: POOL_STATUS_DISABLE_DEPOSIT | POOL_STATUS_DISABLE_WITHDRAW | 0b1000 }), outside: outside(0.01) },
      { ...base, view: view({ status: POOL_STATUS_DISABLE_SWAP }), outside: outside(0.01) },
      { ...base, view: view({ openTime: 5_000n }), outside: outside(0.01) },
      { ...base, view: view({ openTime: 10_000_000n }), outside: outside(0.01) },
      { ...base, chainNow: null, view: view(), outside: outside(0.01) },
      { ...base, view: view({ frozen: true }), outside: outside(0.01) },
      { ...base, view: { ...view(), tokenMint: TOKEN_2022_NATIVE_MINT }, outside: outside(0.01) },
      { ...base, view: { ...view(), launchTierWithoutLaunch: true }, outside: outside(0.01) },
      { ...base, view: view({ config: null }), outside: outside(0.01) },
      { ...base, view: view({ tok: 0n }), outside: outside(0.01) },
      { ...base, view: view({ lpSupply: 100n }), outside: outside(0.01) },
      { ...base, view: view(), outside: outside(0.02) },
      { ...base, view: view(), outside: outside(0.005) },
      { ...base, view: view(), outside: noRoute },
      { ...base, view: { ...view(), quote: USDC_QUOTE }, outside: outside(0.01), coinOutside: noRoute },
      { ...base, tokenDecimals: null, view: view(), outside: outside(0.01) },
      { ...base, view: view(), outside: { kind: 'unread' as const, detail: 'timed out' } },
      { ...base, safety: every, view: view(), outside: outside(0.01) },
    ];
    for (const c of cases) take(assessPool(c).deposits);
    // The three warnings that need a launch pool's own price record, by the words they are held in.
    lines.push(TOO_NEW_WARNING, RESERVES_MOVED_WARNING, TOO_QUIET_WARNING, NEARLY_EMPTY, LAUNCH_TIER_POOL, WITHDRAW_ONLY_LINE);
    lines.push(
      'Its price is 4.0% above its own average over the last half hour. Someone may have just pushed it; if you add now, x.',
      'Its price is 4.0% below the launch pool’s price. If you add now, x.',
      'We could not check its price (the token’s decimals were not read).',
      'We could not check its price against the launch pool’s price (x).',
    );
    // assessOpening: refused, unchecked and each warning.
    const open = { tokenMint: mint.toBase58(), quote: SOL_QUOTE, quoteAmount: SOL, token: TOK, tokenDecimals: 6 as number | null, safety: OK as TokenSafety | null };
    take(assessOpening({ ...open, outside: outside(0.02) }));
    take(assessOpening({ ...open, outside: noRoute }));
    take(assessOpening({ ...open, quote: USDC_QUOTE, quoteAmount: 10n * 10n ** 6n, outside: outside(0.01), coinOutside: noRoute }));
    take(assessOpening({ ...open, outside: null }));
    take(assessOpening({ ...open, tokenDecimals: null, outside: outside(0.01) }));
    take(assessOpening({ ...open, tokenMint: TOKEN_2022_NATIVE_MINT, outside: outside(0.01) }));
    take(assessOpening({ ...open, quote: { ...USDC_QUOTE, symbol: 'ZZZ', mint: key().toBase58() }, outside: outside(0.01) }));
    take(assessOpening({ ...open, safety: every, outside: outside(0.01) }));
    return [...new Set(lines)];
  }

  it('has a short line for every reason and warning the pool, deposit and opening checks give', () => {
    const lines = allLines();
    expect(lines.length).toBeGreaterThan(30);
    const missing = lines.filter((l) => !shortCheckLine(l) && !STAYS_WHOLE.has(l));
    expect(missing).toEqual([]);
    for (const l of lines.filter((x) => !STAYS_WHOLE.has(x))) expect(shortCheckLine(l)!.split(/\s+/).length, l).toBeLessThanOrEqual(8);
  });

  // The review folds the builder's own lines (curve/TxFlowView.tsx). Cut to its first words, the cost
  // line read "At these amounts, a move back to the outside price would…": the number was not in view.
  it('says the builder’s own review lines with their figure in view', () => {
    for (const back of ['the outside price', 'its own average', 'the launch pool’s price', 'the market price']) {
      expect(shortCheckLine(LP_COPY.priceGapLoss('0.0045 SOL', back))).toBe('Could lose up to about 0.0045 SOL');
      expect(shortCheckLine(LP_COPY.priceGapLoss(null, back))).toBe('Cost of the price gap not worked out');
    }
    expect(shortCheckLine(LP_COPY.delegatedSource(key().toBase58(), '1,500.25', 'USDC', key().toBase58()))).toBe('A spender can move your USDC');
  });

  it('keeps the numbers of a price gap', () => {
    expect(shortCheckLine('Its price is 12.0% above the outside price. If you add now, x.')).toBe('Price 12.0% above market');
    expect(shortCheckLine('Your opening price is 2.6% below the market price (Jupiter). x')).toBe('Opening 2.6% below market');
    expect(shortCheckLine('Jupiter has no price for USDC right now, so x')).toBe('No USDC price to check against');
    expect(shortCheckLine('something new')).toBeNull();
    expect(shortCheckLine(WITHDRAW_ONLY_LINE)).toBeNull();
  });
});

describe('shortCannotFund', () => {
  it('says something exactly when cannotFundText does, for every pairing and balance', () => {
    const u = [null, 0n, 5n];
    for (const quote of [SOL_QUOTE, USDC_QUOTE])
      for (const lamports of [null, 1n, 10n ** 10n])
        for (const setAside of [null, 100n])
          for (const availableQuote of u)
            for (const availableToken of u) {
              const a = { quote, lamports, setAside, availableQuote, availableToken };
              const whole = cannotFundText({ ...a, doing: 'add to this pool', forWhat: 'fees' });
              expect(shortCannotFund(a) === null, JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? String(v) : v))).toBe(whole === null);
            }
  });
});
