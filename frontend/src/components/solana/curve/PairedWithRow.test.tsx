import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SummaryRows } from './TxFlowView';
import { KEY } from './fakeWriteApi.fixture';
import { lpCreateSummary, lpDepositSummary, lpWithdrawSummary } from '../lp/fakeLpWriteApi.fixture';
import { PLATFORM_TREASURY_VAULT } from '../../../lib/launcher/solana/curve/program';
import { WORKSHOP_WALLET } from '../../../lib/launcher/solana/write/plant';
import { USDC_QUOTE, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { TOKEN_PROGRAM } from '../../../lib/solana/lp/tokenSafety';
import type { TxSummary } from './ports';

// Owner, 2026-12-15: any token with any token. A pairing coin off the site's list goes by the
// ticker its own mint claims, which anyone can copy, so every review that names the pairing
// coin gives its whole address beside it. The site's own coins keep their ticker alone, but
// for a new range pool's review, which gives every coin's address.

const OUT = KEY(88).toBase58();
const PEPE: QuoteCoin = { mint: OUT, symbol: 'PEPE', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null, outside: true };
const POOL = KEY(30);
const TOKEN = KEY(31);

const TIER = {
  address: KEY(42).toBase58(), index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n, fundFeeRate: 0n,
  createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: 'Own1', fundOwner: 'Own2',
};
const ownSwap = (coin: QuoteCoin) => ({
  pool: POOL, origin: 'standard' as const, config: TIER, tokenMint: TOKEN, tokenDecimals: 6, coin, paysCoin: true, amountIn: 100_000_000n, minimumAmountOut: 9_000_000n,
  quoted: {
    poolAddress: POOL.toBase58(), outAmount: 9_800_000n, reserveIn: 1n, reserveOut: 1n, priceImpact: 0.01, creatorFeeOnInput: true,
    result: { outputAmount: 9_800_000n, tradeFee: 1_000_000n, protocolFee: 0n, fundFee: 0n, creatorFee: 0n, newInputVaultAmount: 0n, newOutputVaultAmount: 0n },
  },
});
const poolLine = (quote: QuoteCoin) => ({
  feeCeiling: null, pool: POOL, tokenMint: TOKEN, tokenDecimals: 6, quote, tokenIsToken0: true, tradeFeeRate: 10_000, venueShareRate: 160_000,
  protocolFeeRate: 104_000, fundFeeRate: 56_000, owner: PLATFORM_TREASURY_VAULT.toBase58(), fundOwner: WORKSHOP_WALLET.toBase58(),
});
const RANGE = { tickLower: 0, tickUpper: 1200, minPrice: 0.0002, maxPrice: 0.0005, holds: 'both' as const };
const AGREES = { state: 'agrees' as const, pool: 0.0003, reference: 0.0003, diff: 0 };
const rangeOpen = (quote: QuoteCoin): TxSummary => ({
  kind: 'range-open', nftMint: KEY(50), max: { token: 5_000_000n, quote: 1_000_000n }, quoted: { token: 4_950_000n, quote: 990_000n },
  rentLamports: 7_000_000n, unwrapsWsol: false, notices: [], warnings: [], price: AGREES, poolLine: poolLine(quote), range: RANGE,
});

/** Every review that names the pool's pairing coin, built around `coin`. */
const REVIEWS: [string, (coin: QuoteCoin) => TxSummary][] = [
  ['adding to a pool', (coin) => lpDepositSummary(POOL, TOKEN, { quote: coin })],
  ['taking out of a pool', (coin) => lpWithdrawSummary(POOL, TOKEN, KEY(32), { quote: coin })],
  ['opening a pool', (coin) => lpCreateSummary(POOL, TOKEN, { quote: coin })],
  ['a swap in our pool', (coin) => ({ kind: 'venue-swap', ...ownSwap(coin), aggregator: { kind: 'unreachable' }, unwrapsWsol: false, wsolHeldBefore: 0n, notices: [] }) as TxSummary],
  [
    'a split swap',
    (coin) => ({
      kind: 'split-swap', own: ownSwap(coin), aggregator: { label: 'Jupiter', amountIn: 100_000_000n, quotedOut: 9_700_000n, minimumAmountOut: 9_600_000n, feeBps: 0, via: [] },
      ownOnly: 1n, aggregatorOnly: 1n, rangeOnly: 0n, unwrapsWsol: false, wsolHeldBefore: 0n, notices: [],
    }),
  ],
  ['opening a range position', rangeOpen],
  [
    'taking out of a range position',
    (coin) => ({
      ...(rangeOpen(coin) as Extract<TxSummary, { kind: 'range-open' }>),
      kind: 'range-remove', position: KEY(53), percent: 50, liquidity: 1n, min: { token: 1n, quote: 1n }, quoted: { token: 1n, quote: 1n }, fees: null, rewards: [],
    }) as unknown as TxSummary,
  ],
  [
    'a swap in our range pool',
    (coin) => ({
      kind: 'range-swap', poolLine: poolLine(coin), paysCoin: true, amountIn: 100_000_000n, minimumAmountOut: 1_000_000n, quotedOut: 1_010_000n, bandsCrossed: 1,
      feeOnInput: true, aggregator: { kind: 'unreachable' }, unwrapsWsol: false, wsolHeldBefore: 0n, notices: [],
    }),
  ],
  [
    'opening a range pool',
    (coin) => ({
      kind: 'range-create', nftMint: KEY(50), max: { token: 2_500_000n, quote: 750_000n }, startPrice: 0.0003, createFee: 500_000_000n, feeReceiver: PLATFORM_TREASURY_VAULT,
      neverBack: 200_000_000n, backOnClose: 6_000_000n, unwrapsWsol: false, notices: [], warnings: [], price: AGREES, poolLine: poolLine(coin), range: RANGE,
    }),
  ],
];

const pairedWith = (summary: TxSummary) => {
  render(<SummaryRows summary={summary} decimals={6} display={(s) => s} />);
  return screen.getByText('Paired with').nextElementSibling?.textContent;
};

afterEach(cleanup);

describe('the review’s “Paired with” row', () => {
  it.each(REVIEWS)('%s: a coin off the list is named by its ticker and its whole address', (_, build) => {
    expect(pairedWith(build(PEPE))).toBe(`PEPE · ${OUT}`);
  });

  it.each(REVIEWS)('%s: one of the site’s coins as before', (what, build) => {
    expect(pairedWith(build(USDC_QUOTE))).toBe(what === 'opening a range pool' ? `USDC · ${USDC_QUOTE.mint}` : 'USDC');
  });
});
