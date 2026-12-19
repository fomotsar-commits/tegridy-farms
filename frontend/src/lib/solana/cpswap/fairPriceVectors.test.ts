// @vitest-environment node
// Reads the Jupiter SDK's fixtures off disk, which node is the right environment for.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  applyExactIn,
  fairMaxOut,
  fairMinIn,
  nextWindow,
  referenceReserves,
  roomAt,
  windowLimit,
  withinLimit,
  type FairPrice,
  type PriceReference,
} from './fairPrice';
import { decodeAmmConfig, decodePoolState } from './program';

/**
 * FAIR PRICE PARITY WITH THE JUPITER SDK. `tests/fair_price_vectors.rs` in
 * solana/tegridy-amm/jupiter-sdk writes `tests/fixtures/fair_price_vectors.json` from the SDK's
 * own fair price functions and checks the file against them; this file holds the site's port
 * (fairPrice.ts, and the padding words in program.ts) to every answer in it, exactly.
 */

const FILE = resolve(__dirname, '../../../../../solana/tegridy-amm/jupiter-sdk/tests/fixtures/fair_price_vectors.json');

type Account = { owner: string; data: string };
interface Vectors {
  fairMaxOut: { amountIn: string; reserveIn: string; reserveOut: string; band: string; out: string }[];
  fairMinIn: { amountOut: string; reserveIn: string; reserveOut: string; band: string; in: string | null }[];
  withinLimit: { flow: string; reserve1: string; depthCeiling: string; outsideFeeRate: string; factor: string; within: boolean }[];
  windowLimit: { reserve1: string; depthCeiling: string; outsideFeeRate: string; factor: string; limit: string }[];
  nextWindow: { start: string; used: string; slot: string; windowSlots: string; flow: string; newStart: string; newUsed: string }[];
  readers: {
    name: string;
    reference: { venue: string; pool: string; vault0: string; vault1: string };
    mint0: string;
    mint1: string;
    pool: Account;
    vault0: Account;
    vault1: Account;
    reserves: { reserve0: string; reserve1: string } | null;
  }[];
  swaps: {
    name: string;
    rule: {
      tier: { mode: string; band: string; factor: string; windowSlots: string };
      outsideFeeRate: string; depthCeiling: string; windowStart: string; windowFlow: string; reserve0: string; reserve1: string;
    };
    inputIsToken0: boolean;
    amountIn: string;
    outputAmount: string;
    slot: string;
    result: { out: string } | { refused: 'limit' };
    room: string;
  }[];
  decode: {
    tiers: { data: string; mode: string; band: string; factor: string; windowSlots: string }[];
    pools: {
      data: string;
      reference: { venue: string; pool: string; vault0: string; vault1: string; outsideFeeRate: string; depthCeiling: string } | null;
      windowStart: string;
      windowFlow: string;
    }[];
  };
}

const v = JSON.parse(readFileSync(FILE, 'utf8')) as Vectors;
const n = (s: string) => BigInt(s);
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
const account = (a: Account) => ({ owner: a.owner, data: bytes(a.data) });

describe('the fair price rule against the Jupiter SDK (tests/fixtures/fair_price_vectors.json)', () => {
  it('holds every section, none of them empty', () => {
    expect(v.fairMaxOut.length).toBeGreaterThanOrEqual(10);
    expect(v.fairMinIn.length).toBeGreaterThanOrEqual(8);
    expect(v.withinLimit.length).toBeGreaterThanOrEqual(10);
    expect(v.windowLimit.length).toBeGreaterThanOrEqual(5);
    expect(v.nextWindow.length).toBeGreaterThanOrEqual(8);
    expect(v.readers.length).toBeGreaterThanOrEqual(30);
    expect(v.swaps.length).toBeGreaterThanOrEqual(15);
    expect(v.decode.tiers.length + v.decode.pools.length).toBeGreaterThanOrEqual(8);
  });

  it.each(v.fairMaxOut.map((c, i) => [i, c] as const))('fairMaxOut #%i', (_i, c) => {
    expect(fairMaxOut(n(c.amountIn), n(c.reserveIn), n(c.reserveOut), n(c.band))).toBe(n(c.out));
  });

  it.each(v.fairMinIn.map((c, i) => [i, c] as const))('fairMinIn #%i', (_i, c) => {
    expect(fairMinIn(n(c.amountOut), n(c.reserveIn), n(c.reserveOut), n(c.band))).toBe(c.in === null ? null : n(c.in));
  });

  it.each(v.withinLimit.map((c, i) => [i, c] as const))('withinLimit #%i', (_i, c) => {
    expect(withinLimit(n(c.flow), n(c.reserve1), n(c.depthCeiling), n(c.outsideFeeRate), n(c.factor))).toBe(c.within);
  });

  it.each(v.windowLimit.map((c, i) => [i, c] as const))('windowLimit #%i', (_i, c) => {
    expect(windowLimit(n(c.reserve1), n(c.depthCeiling), n(c.outsideFeeRate), n(c.factor))).toBe(n(c.limit));
  });

  it.each(v.nextWindow.map((c, i) => [i, c] as const))('nextWindow #%i', (_i, c) => {
    expect(nextWindow(n(c.start), n(c.used), n(c.slot), n(c.windowSlots), n(c.flow))).toEqual({ start: n(c.newStart), used: n(c.newUsed) });
  });

  it.each(v.readers.map((c) => [c.name, c] as const))('reader: %s', (_name, c) => {
    const reference: PriceReference = { ...c.reference, venue: n(c.reference.venue), outsideFeeRate: 2_500n, depthCeiling: (1n << 64n) - 1n };
    const read = referenceReserves(reference, account(c.pool), account(c.vault0), account(c.vault1), c.mint0, c.mint1);
    expect(read).toEqual(c.reserves === null ? null : { reserve0: n(c.reserves.reserve0), reserve1: n(c.reserves.reserve1) });
  });

  it.each(v.swaps.map((c) => [c.name, c] as const))('swap: %s', (_name, c) => {
    const r = c.rule;
    const rule: FairPrice = {
      tier: { mode: n(r.tier.mode), band: n(r.tier.band), factor: n(r.tier.factor), windowSlots: n(r.tier.windowSlots) },
      // The swap's maths never reads the reference's keys or venue.
      reference: { venue: 1n, pool: '', vault0: '', vault1: '', outsideFeeRate: n(r.outsideFeeRate), depthCeiling: n(r.depthCeiling) },
      windowStart: n(r.windowStart),
      windowFlow: n(r.windowFlow),
      reserve0: n(r.reserve0),
      reserve1: n(r.reserve1),
    };
    const got = applyExactIn(rule, c.inputIsToken0, n(c.amountIn), n(c.outputAmount), n(c.slot));
    expect(got).toEqual('out' in c.result ? { kind: 'ok', out: n(c.result.out) } : { kind: 'limit' });
    expect(roomAt(rule, n(c.slot))).toBe(n(c.room));
  });

  it.each(v.decode.tiers.map((c, i) => [i, c] as const))("a tier's rule words #%i", (_i, c) => {
    const tier = decodeAmmConfig('tier', bytes(c.data));
    expect(tier).not.toBeNull();
    // The site carries the rule only when its mode is on, so a tier with it off decodes as it always did.
    if (n(c.mode) === 0n) expect(tier && 'fairPrice' in tier).toBe(false);
    else expect(tier?.fairPrice).toEqual({ mode: n(c.mode), band: n(c.band), factor: n(c.factor), windowSlots: n(c.windowSlots) });
  });

  it.each(v.decode.pools.map((c, i) => [i, c] as const))("a pool's reference words #%i", (_i, c) => {
    const pool = decodePoolState('pool', bytes(c.data));
    expect(pool).not.toBeNull();
    // The site carries the reference and window only for a pool naming a reference.
    if (c.reference === null) expect(pool && 'fairPrice' in pool).toBe(false);
    else {
      expect(pool?.fairPrice).toEqual({
        reference: { ...c.reference, venue: n(c.reference.venue), outsideFeeRate: n(c.reference.outsideFeeRate), depthCeiling: n(c.reference.depthCeiling) },
        windowStart: n(c.windowStart),
        windowFlow: n(c.windowFlow),
      });
    }
  });
});
