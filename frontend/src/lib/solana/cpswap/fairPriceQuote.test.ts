// @vitest-environment node
//
// The fair price rule where the site quotes one of our pools (read.ts `quoteOwnPoolOrWhy`,
// `readPoolAt`) and the helpers that decide whether it applies (fairPrice.ts). The rule's
// own maths is held to the Jupiter SDK in fairPriceVectors.test.ts; this file holds how the
// quote uses it, and that a pool with the rule off quotes exactly as before.
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';

import {
  FAIR_PRICE_COPY,
  PUMPSWAP_POOL_DISCRIMINATOR,
  PUMPSWAP_PROGRAM,
  VENUE_PUMPSWAP,
  clockSlotOf,
  fairMaxOut,
  fairPriceAccounts,
  fairPriceLimitText,
  referenceReadOf,
  roomAt,
  ruleApplies,
  signerOf,
  type FairPrice,
  type PriceReference,
  type TierRule,
} from './fairPrice';
import {
  ACCOUNT_AMM_CONFIG,
  ACCOUNT_POOL_STATE,
  AMM_CONFIG_LEN,
  AMM_CONFIG_OFFSETS,
  AMM_CONFIG_PADDING_OFFSET,
  FAIR_PRICE_WORDS,
  POOL_STATE_LEN,
  POOL_STATE_OFFSETS,
  POOL_STATE_PADDING_OFFSET,
  decodeAmmConfig,
  decodePoolState,
  type AmmConfigView,
  type PoolStateView,
} from './program';
import { quoteOwnPool, quoteOwnPoolOrWhy, readPoolAt, type AccountRpc, type PoolSnapshot } from './read';

const PROGRAM = new PublicKey('EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT');
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYSVAR = 'Sysvar1111111111111111111111111111111111111';
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const key = () => Keypair.generate().publicKey.toBase58();

// Token 0 SOL-like (9 decimals), token 1 the coin (6). Our pool: 24 SOL against 5,000,000 coin.
const MINT0 = 'So11111111111111111111111111111111111111112';
const MINT1 = key();
const R0 = 24_000_000_000n;
const R1 = 5_000_000_000_000n;
const REF: PriceReference = { venue: VENUE_PUMPSWAP, pool: key(), vault0: key(), vault1: key(), outsideFeeRate: 2_500n, depthCeiling: (1n << 64n) - 1n };
const TIER: TierRule = { mode: 2n, band: 0n, factor: 1_000_000n, windowSlots: 4n };
const SLOT = 1_000_001n;

const pool = (fairPrice?: PoolStateView['fairPrice']): PoolStateView => ({
  address: key(), ammConfig: key(), poolCreator: key(), token0Vault: key(), token1Vault: key(), lpMint: key(),
  token0Mint: MINT0, token1Mint: MINT1, token0Program: TOKEN, token1Program: TOKEN, observationKey: key(),
  status: 0, lpMintDecimals: 9, mint0Decimals: 9, mint1Decimals: 6, lpSupply: 1_000_000n,
  protocolFeesToken0: 0n, protocolFeesToken1: 0n, fundFeesToken0: 0n, fundFeesToken1: 0n, creatorFeesToken0: 0n, creatorFeesToken1: 0n,
  openTime: 0n, creatorFeeOn: 0, enableCreatorFee: false,
  ...(fairPrice ? { fairPrice } : {}),
});
const named = (windowFlow = 0n, windowStart = 1_000_000n) => ({ reference: REF, windowStart, windowFlow });
const config = (fairPrice?: TierRule): Pick<AmmConfigView, 'tradeFeeRate' | 'protocolFeeRate' | 'fundFeeRate' | 'creatorFeeRate' | 'fairPrice'> => ({
  tradeFeeRate: 10_000n, protocolFeeRate: 160_000n, fundFeeRate: 0n, creatorFeeRate: 0n, ...(fairPrice ? { fairPrice } : {}),
});
/** The reference ten times our depth, its price of the coin ours times (1 + percent / 100). */
const refAt = (percent: bigint, slot: bigint | null = SLOT) => ({ kind: 'ok' as const, reserve0: (R0 * 10n * (100n + percent)) / 100n, reserve1: R1 * 10n, slot });
const snap = (p: PoolStateView, reference?: PoolSnapshot['reference']): PoolSnapshot => ({
  pool: p, vault0Amount: R0, vault1Amount: R1, reserve0: R0, reserve1: R1, ...(reference ? { reference } : {}),
});
const SOL = 1_000_000_000n;
// A buy of 0.1 SOL: about 20,800 coin out, inside a fresh window's room of 125,000.
const BUY = SOL / 10n;

describe('whether the rule applies', () => {
  it('needs the tier on and a reference named; the keeper is free only in mode 1', () => {
    const withRef = pool(named());
    expect(ruleApplies(undefined, withRef)).toBe(false);
    expect(ruleApplies({ ...TIER, mode: 0n }, withRef)).toBe(false);
    expect(ruleApplies(TIER, pool())).toBe(false);
    expect(ruleApplies(TIER, withRef)).toBe(true);
    expect(ruleApplies(TIER, withRef, 'keeper')).toBe(true);
    expect(ruleApplies({ ...TIER, mode: 1n }, withRef)).toBe(true);
    expect(ruleApplies({ ...TIER, mode: 1n }, withRef, 'keeper')).toBe(false);
  });

  it('names the reference’s pool, then its vaults of token 0 and token 1, only when it applies', () => {
    expect(fairPriceAccounts(undefined, pool(named()))).toBeUndefined();
    expect(fairPriceAccounts(TIER, pool())).toBeUndefined();
    const a = fairPriceAccounts(TIER, pool(named()))!;
    expect([a.pool, a.vault0, a.vault1].map((k) => k.toBase58())).toEqual([REF.pool, REF.vault0, REF.vault1]);
  });

  it('reads the slot from the clock only', () => {
    const data = new Uint8Array(40);
    new DataView(data.buffer).setBigUint64(0, 77n, true);
    expect(clockSlotOf({ owner: SYSVAR, data })).toBe(77n);
    expect(clockSlotOf({ owner: key(), data })).toBeNull();
    expect(clockSlotOf({ owner: SYSVAR, data: data.subarray(0, 39) })).toBeNull();
    expect(clockSlotOf(null)).toBeNull();
  });

  it('says the limit plainly, with the room when there is some', () => {
    expect(fairPriceLimitText(0n, '5 SOL')).toBe("This pool's swap limit for this moment is used up: trade less, or a moment later. It has no room left in this moment.");
    expect(fairPriceLimitText(5n, '0.000000005 SOL')).toBe(`${FAIR_PRICE_COPY.limit} Up to 0.000000005 SOL more can trade through it in this moment.`);
    expect(fairPriceLimitText(5n, null)).toBe(FAIR_PRICE_COPY.limit);
  });
});

describe('a quote with the rule off is the quote it always was', () => {
  it('a tier with the rule off, or a pool naming no reference, quotes exactly as before', () => {
    const before = quoteOwnPool(snap(pool()), config(), MINT0, BUY, 0);
    expect(before).not.toBeNull();
    expect(before && 'fairPrice' in before).toBe(false);
    // The rule off with a reference named, and on with none named: neither is read nor used.
    for (const [p, c] of [[pool(named()), config()], [pool(), config(TIER)], [pool(named()), config({ ...TIER, mode: 0n })]] as const) {
      const q = quoteOwnPoolOrWhy(snap(p, refAt(-50n)), c, MINT0, BUY, 0);
      expect(q).toEqual({ kind: 'quote', quote: { ...before!, poolAddress: p.address } });
    }
  });
});

describe('a quote with the rule on', () => {
  const on = (reference?: PoolSnapshot['reference'], windowFlow = 0n) => snap(pool(named(windowFlow)), reference);

  it('at a fair price (the curve pays under the reference) is the curve’s quote, with the room it leaves', () => {
    const off = quoteOwnPool(snap(pool()), config(), MINT0, BUY, 0)!;
    const q = quoteOwnPoolOrWhy(on(refAt(-5n)), config(TIER), MINT0, BUY, 0);
    if (q.kind !== 'quote') throw new Error(q.kind);
    expect(q.quote.outAmount).toBe(off.outAmount);
    expect(q.quote.result).toEqual(off.result);
    // A buy of the coin (token 1) counts what it takes out.
    const room = (R1 * 10n * 2_500n) / 1_000_000n;
    expect(q.quote.fairPrice).toEqual({ kept: 0n, roomAfter: room - off.outAmount });
  });

  it('on a stale pool (the curve pays over the reference) pays the reference’s price, rounded down, and keeps the rest in the pool', () => {
    const off = quoteOwnPool(snap(pool()), config(), MINT0, BUY, 0)!;
    const ref = refAt(20n);
    const q = quoteOwnPoolOrWhy(on(ref), config(TIER), MINT0, BUY, 0);
    if (q.kind !== 'quote') throw new Error(q.kind);
    const fair = fairMaxOut(BUY, ref.reserve0, ref.reserve1, 0n);
    expect(fair).toBeLessThan(off.outAmount);
    expect(q.quote.outAmount).toBe(fair);
    expect(q.quote.result.outputAmount).toBe(fair);
    expect(q.quote.result.newOutputVaultAmount).toBe(off.result.newOutputVaultAmount + (off.outAmount - fair));
    expect(q.quote.result.tradeFee).toBe(off.result.tradeFee);
    expect(q.quote.fairPrice?.kept).toBe(off.outAmount - fair);
    // A sale of the coin is capped the same way, on the other side's reserves.
    const sold = 100_000_000_000n;
    const offSell = quoteOwnPool(snap(pool()), config(), MINT1, sold, 0)!;
    const sell = quoteOwnPoolOrWhy(on(refAt(-20n)), config(TIER), MINT1, sold, 0);
    if (sell.kind !== 'quote') throw new Error(sell.kind);
    const fairSell = fairMaxOut(sold, R1 * 10n, (R0 * 10n * 80n) / 100n, 0n);
    expect(fairSell).toBeLessThan(offSell.outAmount);
    expect(sell.quote.outAmount).toBe(fairSell);
  });

  it('takes the output coin’s transfer fee on what the rule pays, not on the curve’s payout', () => {
    const fee = { epoch: 0n, maximumFee: 1n << 60n, basisPoints: 100 };
    const ref = refAt(20n);
    const q = quoteOwnPoolOrWhy(on(ref), config(TIER), MINT0, BUY, 0, [null, fee]);
    if (q.kind !== 'quote') throw new Error(q.kind);
    const fair = fairMaxOut(BUY, ref.reserve0, ref.reserve1, 0n);
    const taken = (fair * 100n + 9_999n) / 10_000n;
    expect(q.quote.transferFees?.output).toBe(taken);
    expect(q.quote.outAmount).toBe(fair - taken);
  });

  it('refuses past the window’s room and says how much is left; the next window has room again', () => {
    const room = (R1 * 10n * 2_500n) / 1_000_000n;
    const nearlyFull = room - 1_000n;
    const q = quoteOwnPoolOrWhy(on(refAt(0n), nearlyFull), config(TIER), MINT0, BUY, 0);
    expect(q).toEqual({ kind: 'fair-price-limit', room: 1_000n });
    const rule: FairPrice = { tier: TIER, reference: REF, windowStart: 1_000_000n, windowFlow: nearlyFull, ...refAt(0n) };
    expect(roomAt(rule, SLOT)).toBe(1_000n);
    // A sale of 1,000 units fits exactly; 1,001 does not.
    expect(quoteOwnPoolOrWhy(on(refAt(0n), nearlyFull), config(TIER), MINT1, 1_000n, 0).kind).toBe('quote');
    expect(quoteOwnPoolOrWhy(on(refAt(0n), nearlyFull), config(TIER), MINT1, 1_001n, 0)).toEqual({ kind: 'fair-price-limit', room: 1_000n });
    // Four slots on, a new window.
    expect(quoteOwnPoolOrWhy(on(refAt(0n, SLOT + 4n), nearlyFull), config(TIER), MINT0, BUY, 0).kind).toBe('quote');
    // An unread clock counts the window as still running.
    expect(quoteOwnPoolOrWhy(on(refAt(0n, null), nearlyFull), config(TIER), MINT0, BUY, 0).kind).toBe('fair-price-limit');
  });

  it('gives no quote without the reference, saying whether it went unread or reads as no pool', () => {
    expect(quoteOwnPoolOrWhy(on(), config(TIER), MINT0, BUY, 0)).toEqual({ kind: 'fair-price-unread' });
    expect(quoteOwnPoolOrWhy(on({ kind: 'unread', detail: 'timeout' }), config(TIER), MINT0, BUY, 0)).toEqual({ kind: 'fair-price-unread' });
    expect(quoteOwnPoolOrWhy(on({ kind: 'unreadable', slot: SLOT }), config(TIER), MINT0, BUY, 0)).toEqual({ kind: 'fair-price-unreadable' });
    expect(quoteOwnPool(on({ kind: 'unreadable', slot: SLOT }), config(TIER), MINT0, BUY, 0)).toBeNull();
  });

  it('still refuses first what it refused before (swaps off), whatever the rule', () => {
    const p = { ...pool(named()), status: 1 << 2 };
    expect(quoteOwnPoolOrWhy(snap(p), config(TIER), MINT0, BUY, 0)).toEqual({ kind: 'none' });
  });
});

describe('the tier’s keeper: free in mode 1, bound in mode 2 (the price robot)', () => {
  const KEEPER = key();
  const tier = (mode: bigint, keeper: string | null = KEEPER) => ({ ...config({ ...TIER, mode }), ...(keeper ? { keeper } : {}) });

  it('is the payer the tier names (config.rs is_keeper), and nobody where it names none', () => {
    expect(signerOf({ keeper: KEEPER }, KEEPER)).toBe('keeper');
    expect(signerOf({ keeper: KEEPER }, key())).toBe('user');
    expect(signerOf({ keeper: KEEPER })).toBe('user');
    expect(signerOf({}, KEEPER)).toBe('user');
    expect(signerOf({ keeper: null }, KEEPER)).toBe('user');
  });

  it('hands the reference’s accounts to anyone in mode 2, to all but the keeper in mode 1', () => {
    const p = pool(named());
    expect(fairPriceAccounts({ ...TIER, mode: 1n }, p, 'keeper')).toBeUndefined();
    expect(fairPriceAccounts({ ...TIER, mode: 1n }, p, 'user')?.pool.toBase58()).toBe(REF.pool);
    expect(fairPriceAccounts({ ...TIER, mode: 2n }, p, 'keeper')?.pool.toBase58()).toBe(REF.pool);
    expect(fairPriceAccounts({ ...TIER, mode: 2n }, pool(), 'keeper')).toBeUndefined();
    expect(fairPriceAccounts(undefined, p, 'keeper')).toBeUndefined();
  });

  it('quotes the keeper the curve in mode 1, and the reference’s price in mode 2, as anyone else in either', () => {
    const p = pool(named());
    const ref = refAt(20n);
    const stale = snap(p, ref);
    const curve = quoteOwnPool(snap(pool()), config(), MINT0, BUY, 0)!;
    expect(quoteOwnPoolOrWhy(stale, tier(1n), MINT0, BUY, 0, undefined, KEEPER)).toEqual({ kind: 'quote', quote: { ...curve, poolAddress: p.address } });
    const fair = fairMaxOut(BUY, ref.reserve0, ref.reserve1, 0n);
    expect(fair).toBeLessThan(curve.outAmount);
    // Mode 1 for anyone else (or a payer left out), mode 2 for the keeper too, and mode 1 on a tier naming no keeper.
    for (const [c, payer] of [[tier(1n), key()], [tier(1n), undefined], [tier(2n), KEEPER], [tier(1n, null), KEEPER]] as const) {
      expect(quoteOwnPool(stale, c, MINT0, BUY, 0, undefined, payer)?.outAmount).toBe(fair);
    }
    // The keeper in mode 1 needs no reference read at all; in mode 2 it does.
    expect(quoteOwnPoolOrWhy(snap(p), tier(1n), MINT0, BUY, 0, undefined, KEEPER).kind).toBe('quote');
    expect(quoteOwnPoolOrWhy(snap(p), tier(2n), MINT0, BUY, 0, undefined, KEEPER)).toEqual({ kind: 'fair-price-unread' });
  });

  it('decodes the tier’s keeper where the program keeps it, and nothing for the all-zero key', () => {
    expect(AMM_CONFIG_OFFSETS.keeper + 32).toBe(AMM_CONFIG_PADDING_OFFSET);
    const bytes = () => {
      const d = new Uint8Array(AMM_CONFIG_LEN);
      d.set(ACCOUNT_AMM_CONFIG, 0);
      return d;
    };
    const none = decodeAmmConfig(KEEPER, bytes())!;
    expect('keeper' in none).toBe(false);
    const d = bytes();
    d.set(new PublicKey(KEEPER).toBytes(), AMM_CONFIG_OFFSETS.keeper);
    const named = decodeAmmConfig(KEEPER, d)!;
    expect(named.keeper).toBe(KEEPER);
    const { keeper: _k, ...rest } = named;
    void _k;
    expect(rest).toEqual(none);
  });
});

/* ───────────── readPoolAt: the reference read with the pool ───────────── */

function tokenBytes(mint: string, amount: bigint): Uint8Array {
  const d = new Uint8Array(165);
  d.set(new PublicKey(mint).toBytes(), 0);
  new DataView(d.buffer).setBigUint64(64, amount, true);
  d[108] = 1;
  return d;
}

function poolBytes(p: PoolStateView, reference: PriceReference | null): Uint8Array {
  const d = new Uint8Array(POOL_STATE_LEN);
  d.set(ACCOUNT_POOL_STATE, 0);
  const o = POOL_STATE_OFFSETS;
  const put = (at: number, k: string) => d.set(new PublicKey(k).toBytes(), at);
  put(o.ammConfig, p.ammConfig);
  put(o.token0Vault, p.token0Vault);
  put(o.token1Vault, p.token1Vault);
  put(o.token0Mint, p.token0Mint);
  put(o.token1Mint, p.token1Mint);
  put(o.token0Program, TOKEN);
  put(o.token1Program, TOKEN);
  const v = new DataView(d.buffer);
  if (reference) {
    const w = FAIR_PRICE_WORDS;
    const at = (word: number) => POOL_STATE_PADDING_OFFSET + word * 8;
    v.setBigUint64(at(w.poolVenue), reference.venue, true);
    put(at(w.poolReferencePool), reference.pool);
    put(at(w.poolReferenceVault0), reference.vault0);
    put(at(w.poolReferenceVault1), reference.vault1);
    v.setBigUint64(at(w.poolOutsideFee), reference.outsideFeeRate, true);
    v.setBigUint64(at(w.poolDepthCeiling), reference.depthCeiling, true);
    v.setBigUint64(at(w.poolWindowStart), 1_000_000n, true);
  }
  return d;
}

function pumpswapBytes(base: string, quote: string): Uint8Array {
  const d = new Uint8Array(301);
  d.set(PUMPSWAP_POOL_DISCRIMINATOR, 0);
  d.set(new PublicKey(base).toBytes(), 139);
  d.set(new PublicKey(quote).toBytes(), 171);
  return d;
}

function rpcOver(accounts: Record<string, { owner: string; data: Uint8Array }>, calls: string[], fail = new Set<string>()): AccountRpc {
  return {
    getAccountInfo: async (k: PublicKey) => {
      calls.push(k.toBase58());
      if (fail.has(k.toBase58())) throw new Error('the network did not answer');
      const a = accounts[k.toBase58()];
      return a ? { data: a.data, owner: new PublicKey(a.owner), lamports: 1, executable: false } : null;
    },
  } as unknown as AccountRpc;
}

describe('readPoolAt reads a named reference with the pool', () => {
  const p = pool();
  const address = new PublicKey(p.address);
  const clock = () => {
    const d = new Uint8Array(40);
    new DataView(d.buffer).setBigUint64(0, SLOT, true);
    return { owner: SYSVAR, data: d };
  };
  const base = (reference: PriceReference | null) => ({
    [p.address]: { owner: PROGRAM.toBase58(), data: poolBytes(p, reference) },
    [p.token0Vault]: { owner: TOKEN, data: tokenBytes(MINT0, R0) },
    [p.token1Vault]: { owner: TOKEN, data: tokenBytes(MINT1, R1) },
  });

  it('reads nothing more for a pool naming no reference, and its snapshot is as before', async () => {
    const calls: string[] = [];
    const r = await readPoolAt(rpcOver(base(null), calls), PROGRAM, address);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(calls).toEqual([p.address, p.token0Vault, p.token1Vault]);
    expect(Object.keys(r.value).sort()).toEqual(['pool', 'reserve0', 'reserve1', 'vault0Amount', 'vault1Amount']);
  });

  it('reads the reference’s pool, its two vaults and the clock, into reserves at a slot', async () => {
    const calls: string[] = [];
    const accounts = {
      ...base(REF),
      [REF.pool]: { owner: PUMPSWAP_PROGRAM, data: pumpswapBytes(REF.vault1, REF.vault0) },
      [REF.vault0]: { owner: TOKEN, data: tokenBytes(MINT0, 300n * SOL) },
      [REF.vault1]: { owner: TOKEN, data: tokenBytes(MINT1, 40_000_000n * 1_000_000n) },
      [CLOCK]: clock(),
    };
    const r = await readPoolAt(rpcOver(accounts, calls), PROGRAM, address);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(calls.slice(3).sort()).toEqual([REF.pool, REF.vault0, REF.vault1, CLOCK].sort());
    expect(r.value.reference).toEqual({ kind: 'ok', reserve0: 300n * SOL, reserve1: 40_000_000n * 1_000_000n, slot: SLOT });
    expect(decodePoolState(p.address, poolBytes(p, REF))?.fairPrice?.reference).toEqual(REF);
  });

  it('a reference the network did not answer for is unread; one that is not its venue’s pool is unreadable', async () => {
    const accounts = { ...base(REF), [REF.pool]: { owner: key(), data: pumpswapBytes(REF.vault0, REF.vault1) }, [REF.vault0]: { owner: TOKEN, data: tokenBytes(MINT0, 1n) }, [REF.vault1]: { owner: TOKEN, data: tokenBytes(MINT1, 1n) }, [CLOCK]: clock() };
    const unread = await readPoolAt(rpcOver(accounts, [], new Set([REF.vault1])), PROGRAM, address);
    if (unread.kind !== 'ok') throw new Error(unread.kind);
    expect(unread.value.reference).toEqual({ kind: 'unread', detail: expect.any(String) });
    const wrong = await readPoolAt(rpcOver(accounts, []), PROGRAM, address);
    if (wrong.kind !== 'ok') throw new Error(wrong.kind);
    expect(wrong.value.reference).toEqual({ kind: 'unreadable', slot: SLOT });
  });

  it('referenceReadOf holds the slot whatever the reserves read as', () => {
    expect(referenceReadOf(p, REF, { pool: null, vault0: null, vault1: null }, 9n)).toEqual({ kind: 'unreadable', slot: 9n });
  });

  it('the tier’s words sit where the program keeps them', () => {
    expect(AMM_CONFIG_PADDING_OFFSET).toBe(156);
    expect(POOL_STATE_PADDING_OFFSET).toBe(413);
  });
});
