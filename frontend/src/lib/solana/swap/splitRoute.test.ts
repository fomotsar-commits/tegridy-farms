// @vitest-environment node
import { describe, it, expect } from 'vitest';
import type { PublicKey } from '@solana/web3.js';
import { CLOCK, LAUNCH, PROGRAM, buildPool, clockAccount, fakeIndex, fakeRpc, key, mintBytes, type FakeAccount } from '../lp/testkit.fixture';
import { TOKEN_PROGRAM, WSOL_MINT } from '../lp/tokenSafety';
import { EXT, encodeMint2022, writeTransferFee } from '../../launcher/solana/write/testkit.fixture';
import { confirmSplit, splitFloor, splitImpact, splitToAsk } from './splitRoute';
import { aggregatorCurve, bestSplit } from './split';
import { quoteVenuePools, readVenuePools, type VenuePoolsRead } from './venuePools';
import type { RangePoolCandidate } from './rangePools';

const NOW = 2_000_000_000n;
const SOL = 10n ** 9n;
const TOK = 10n ** 6n;

async function readPool(o: { quoteReserve: bigint; tokenReserve: bigint; transferFee?: boolean }): Promise<{ read: VenuePoolsRead; mint: PublicKey }> {
  const mint = key();
  const pool = buildPool({ mint, configIndex: 1, quoteReserve: o.quoteReserve, tokenReserve: o.tokenReserve });
  const mintAccount: FakeAccount = o.transferFee
    ? { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: writeTransferFee(encodeMint2022([[EXT.TransferFeeConfig, 108]], { decimals: 6 }), { basisPoints: 100, maximumFee: 10n ** 12n }) }
    : { owner: TOKEN_PROGRAM, data: mintBytes(null, 6) };
  const accounts: Record<string, FakeAccount> = { [CLOCK]: clockAccount(NOW), [mint.toBase58()]: mintAccount, ...pool.accounts };
  const read = await readVenuePools(fakeRpc(accounts), WSOL_MINT, mint.toBase58(), { programId: PROGRAM, launchProgramId: LAUNCH, fetchImpl: fakeIndex({}) });
  return { read, mint };
}

/** The other venue: a constant-product pool at `price` tokens a SOL, with `depthSol` on its SOL side, fee-free. */
const venue = (depthSol: bigint, price: bigint) => (y: bigint) => (price * depthSol * TOK * y) / (depthSol * SOL + y);
const quoteOf = (amountIn: bigint, out: bigint, impact: number) => ({ inAmount: String(amountIn), outAmount: String(out), priceImpactPct: String(impact) });

describe('the split the swap page offers', () => {
  it('cuts an order too big for our pool alone, and offers it once the aggregator confirms its part', async () => {
    // Our pool: 24 SOL deep at 208,333 a SOL. The other venue: 30 SOL deep at the same price.
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = 6n * SOL;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    const other = venue(30n, 208_333n);
    const whole = other(amountIn);
    // A constant-product venue's impact at this size: amountIn / (reserve + amountIn).
    const ask = splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator: quoteOf(amountIn, whole, 6 / 36) });
    expect(ask).not.toBeNull();
    expect(ask!.plan.ownIn > 0n && ask!.plan.otherIn > 0n).toBe(true);
    expect(ask!.ownOnly).toBe(pools[0]!.outAmount);
    // Its part, as the aggregator really quotes it.
    const offer = confirmSplit(ask!, { inAmount: String(ask!.plan.otherIn), outAmount: String(other(ask!.plan.otherIn)), priceImpactPct: '0.08' });
    expect(offer).not.toBeNull();
    expect(offer!.total > offer!.ownOnly && offer!.total > offer!.aggregatorOnly).toBe(true);
    expect(offer!.ownIn + offer!.otherIn).toBe(amountIn);
    // Each part's price impact, for the page's warning: ours is our pool's own figure for OUR PART, not the whole order's.
    const ownPart = quoteVenuePools(read, WSOL_MINT, offer!.ownIn).candidates[0]!;
    expect(offer!.ownImpact).toBe(ownPart.quote.priceImpact);
    expect(offer!.ownImpact! > 0 && offer!.ownImpact! < pools[0]!.quote.priceImpact).toBe(true);
    expect(offer!.otherImpact).toBe(0.08);
    // A venue that says no impact, or one that cannot be read, is no figure: never a zero.
    expect(confirmSplit(ask!, { inAmount: String(ask!.plan.otherIn), outAmount: String(other(ask!.plan.otherIn)) })!.otherImpact).toBeNull();
    expect(confirmSplit(ask!, { inAmount: String(ask!.plan.otherIn), outAmount: String(other(ask!.plan.otherIn)), priceImpactPct: 'n/a' })!.otherImpact).toBeNull();
  });

  it('is not offered when the aggregator’s real quote for its part is worse than the model said', async () => {
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = 6n * SOL;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    const other = venue(30n, 208_333n);
    const ask = splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator: quoteOf(amountIn, other(amountIn), 6 / 36) })!;
    // So poor that the two parts pay no more than the aggregator alone: a tie is no split.
    const tie = ask.aggregatorOnly - ask.plan.ownOut;
    expect(confirmSplit(ask, { inAmount: String(ask.plan.otherIn), outAmount: String(tie) })).toBeNull();
    expect(confirmSplit(ask, { inAmount: String(ask.plan.otherIn), outAmount: String(tie + 1n) })).not.toBeNull();
    // A quote for another amount than the cut is not this split's.
    expect(confirmSplit(ask, { inAmount: String(ask.plan.otherIn + 1n), outAmount: String(tie + 1_000n) })).toBeNull();
  });

  it('must pay more than our range pools too, which take no part in it, and waits while they are read', async () => {
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = 6n * SOL;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    const other = venue(30n, 208_333n);
    const aggregator = quoteOf(amountIn, other(amountIn), 6 / 36);
    const range = (outAmount: bigint) =>
      ({ venue: 'own-pool', poolAddress: 'a-range-pool', label: 'range pool', outAmount, priceImpact: 0, range: {}, quote: { outAmount, priceImpact: 0, bands: [] } }) as unknown as RangePoolCandidate;
    const plain = splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator })!;
    const remainder = { inAmount: String(plain.plan.otherIn), outAmount: String(other(plain.plan.otherIn)) };
    const total = confirmSplit(plain, remainder)!.total;
    // A range pool that alone pays what the cut would: no split is asked about.
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools: [...pools, range(plain.plan.total)], aggregator })).toBeNull();
    // One that pays less: the cut is still our constant-product pool's, and the split must beat the range pool once confirmed.
    const ask = splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools: [range(plain.ownOnly), ...pools], aggregator })!;
    expect(ask.pool.poolAddress).toBe(pools[0]!.poolAddress);
    expect(ask.rangeOnly).toBe(plain.ownOnly);
    expect(confirmSplit({ ...ask, rangeOnly: total }, remainder)).toBeNull();
    expect(confirmSplit({ ...ask, rangeOnly: total - 1n }, remainder)).toMatchObject({ total, rangeOnly: total - 1n });
    // While the range pools are being read, what they pay is not known: nothing is asked.
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator, rangeReading: true })).toBeNull();
  });

  it('is not asked about for a small order that one route fills best', async () => {
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = SOL / 100n;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    // The other venue far deeper and fee-free: our 1% pool loses from the first coin.
    const other = venue(10_000n, 208_333n);
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator: quoteOf(amountIn, other(amountIn), 0.000001) })).toBeNull();
  });

  it('is not asked about when a cut exists but gains under a basis point: not worth the shared allowance', async () => {
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = SOL / 1_000n;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    // The aggregator quotes exactly what our pool does: a half-and-half cut gains a sliver.
    const out = pools[0]!.outAmount;
    const impact = Number(amountIn) / Number(24n * SOL + amountIn);
    const own = (x: bigint) => (x <= 0n ? 0n : (quoteVenuePools(read, WSOL_MINT, x).candidates[0]?.outAmount ?? 0n));
    const plan = bestSplit(amountIn, own, aggregatorCurve(amountIn, out, impact));
    expect(plan).not.toBeNull();
    expect((plan!.total - out) * 10_000n < out).toBe(true);
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator: quoteOf(amountIn, out, impact) })).toBeNull();
  });

  it('is never asked about without an aggregator quote, without a pool, or for a token with a transfer fee', async () => {
    const { read } = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK });
    const amountIn = 6n * SOL;
    const pools = quoteVenuePools(read, WSOL_MINT, amountIn).candidates;
    const agg = quoteOf(amountIn, venue(30n, 208_333n)(amountIn), 6 / 36);
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools, aggregator: null })).toBeNull();
    expect(splitToAsk({ read, inputMint: WSOL_MINT, amountIn, pools: [], aggregator: agg })).toBeNull();
    const fee = await readPool({ quoteReserve: 24n * SOL, tokenReserve: 5_000_000n * TOK, transferFee: true });
    expect(fee.read.kind === 'ok' && !!fee.read.tokenFee).toBe(true);
    const feePools = quoteVenuePools(fee.read, WSOL_MINT, amountIn).candidates;
    expect(splitToAsk({ read: fee.read, inputMint: WSOL_MINT, amountIn, pools: feePools, aggregator: agg })).toBeNull();
  });
});

describe('what the page says of a split', () => {
  it('its minimum received is each part’s floor, added: never one floor on the sum', () => {
    // 1% of 999 is 9.99, floored per part: 989 + 989. On the sum it would be 1978.02, floored 1978.
    expect(splitFloor({ ownOut: 999n, otherOut: 999n }, 100n)).toBe(1_978n);
    expect(splitFloor({ ownOut: 999n, otherOut: 1n }, 100n)).toBe(989n + 0n);
    expect(splitFloor({ ownOut: 999n, otherOut: 999n }, 10_000n)).toBeNull();
  });

  it('its price impact is the larger part’s, a figure only when a venue said one', () => {
    expect(splitImpact({ ownImpact: 0.02, otherImpact: 0.05 })).toBe(0.05);
    expect(splitImpact({ ownImpact: 0.07, otherImpact: -0.01 })).toBe(0.07);
    expect(splitImpact({ ownImpact: null, otherImpact: 0.03 })).toBe(0.03);
    expect(splitImpact({ ownImpact: Number.NaN, otherImpact: null })).toBeNull();
  });
});
