// @vitest-environment node
//
// The price robot in a pool whose fair price rule is on (cpswap/fairPrice.ts). The pool program
// leaves the tier's keeper free of the rule in mode 1 and binds it in mode 2 (fair_price.rs
// `fair_price_for`, config.rs `is_keeper`), so the robot's quotes, plans and swaps must follow
// the same three facts: the tier's mode, whether the robot's wallet is the tier's keeper, and
// whether the pool names a reference. With the rule off, or no reference named (every pool
// today), all of it must be what it always was, byte for byte.
//
// Pools are built from bytes by the pool list's own kit and decoded by the program's decoders:
// the tier's keeper and rule words, and the pool's reference words, are written where the
// program keeps them.
import { describe, it, expect } from 'vitest';
import { PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  AMM_CONFIG_OFFSETS,
  AMM_CONFIG_PADDING_OFFSET,
  FAIR_PRICE_WORDS,
  POOL_STATE_PADDING_OFFSET,
  REGISTERED_PROGRAM_ID,
} from '../cpswap/program';
import { VENUE_PUMPSWAP, fairMaxOut, windowLimit, type PriceReference } from '../cpswap/fairPrice';
import { swapBaseInputIx } from '../cpswap/ix';
import { quoteOwnPoolOrWhy } from '../cpswap/read';
import { buildPool, key, viewOf } from '../lp/testkit.fixture';
import { arbitrage } from '../lp/poolList';
import { SOL_QUOTE, USDC_QUOTE, type QuoteCoin } from '../lp/quotes';
import type { PoolView } from '../lp/poolFinder';
import { DEFAULT_LIMITS, ownLoopPlan, ownLoops, ownPairPlan, type LoopLeg } from './plan';
import { ownSwap } from './cycle';
import { cpLeg, type CpPool } from './directLegs';

const NOW = 10_000_000;
const SOL = 10n ** 9n;
const USDC = 10n ** 6n;
const SLOT = 1_000n;
/** The robot's wallet, which the tier names its keeper; and a wallet the tier does not name. */
const ROBOT = key();
const STRANGER = key();
const mint = key();
// SOL $200, the token $11 (6 decimals): 55 lamports a base unit on the market.
const usd = new Map([[SOL_QUOTE.mint, 200], [USDC_QUOTE.mint, 1], [mint.toBase58(), 11]]);
const wide = { ...DEFAULT_LIMITS, maxTradeUsd: 10_000, lighthouseProven: true };
const lots = 1_000n * SOL;

interface Rule {
  /** The tier's mode word: 0 off, 1 on but for its keeper, 2 on for all. */
  mode: bigint;
  /** Whom the tier names its keeper; null: nobody (the all-zero key). */
  keeper?: PublicKey | null;
  /** Whether the pool names a reference. */
  named?: boolean;
  /** The reference's reserves of the pool's quote coin and of its token. */
  ref?: { quote: bigint; token: bigint };
  /** The pool's window: its first slot and the token-1 flow counted in it. */
  windowStart?: bigint;
  windowFlow?: bigint;
}

const put64 = (d: Uint8Array, at: number, v: bigint) => new DataView(d.buffer, d.byteOffset, d.byteLength).setBigUint64(at, v, true);

/**
 * One pool, twice: `plain`, its bytes as built (no keeper, no rule, no reference: a pool before
 * any of this), and `ruled`, the same pool after the tier's keeper and rule words and the pool's
 * reference words are written, decoded again, with the reference read as the pool list reads it.
 */
function scene(p: { mint: PublicKey; quote?: QuoteCoin; sol: bigint; tok: bigint }, rule: Rule) {
  const b = buildPool({ mint: p.mint, address: key(), quote: p.quote, quoteReserve: p.sol, tokenReserve: p.tok });
  const plain = viewOf(b, { sol: p.sol, tok: p.tok });
  const cfg = b.accounts[b.config.toBase58()]!.data;
  if (rule.keeper) cfg.set(rule.keeper.toBytes(), AMM_CONFIG_OFFSETS.keeper);
  const w = FAIR_PRICE_WORDS;
  const tierWord = (word: number) => AMM_CONFIG_PADDING_OFFSET + word * 8;
  // Mode 0 with the other words set is still off: the program reads the mode first.
  put64(cfg, tierWord(w.tierMode), rule.mode);
  put64(cfg, tierWord(w.tierBand), 0n);
  put64(cfg, tierWord(w.tierFactor), 1_000_000n);
  put64(cfg, tierWord(w.tierWindowSlots), 4n);
  const reference: PriceReference = { venue: VENUE_PUMPSWAP, pool: key().toBase58(), vault0: key().toBase58(), vault1: key().toBase58(), outsideFeeRate: 2_500n, depthCeiling: (1n << 64n) - 1n };
  if (rule.named) {
    const pd = b.accounts[b.address.toBase58()]!.data;
    const poolWord = (word: number) => POOL_STATE_PADDING_OFFSET + word * 8;
    put64(pd, poolWord(w.poolVenue), reference.venue);
    pd.set(new PublicKey(reference.pool).toBytes(), poolWord(w.poolReferencePool));
    pd.set(new PublicKey(reference.vault0).toBytes(), poolWord(w.poolReferenceVault0));
    pd.set(new PublicKey(reference.vault1).toBytes(), poolWord(w.poolReferenceVault1));
    put64(pd, poolWord(w.poolOutsideFee), reference.outsideFeeRate);
    put64(pd, poolWord(w.poolDepthCeiling), reference.depthCeiling);
    put64(pd, poolWord(w.poolWindowStart), rule.windowStart ?? 0n);
    put64(pd, poolWord(w.poolWindowFlow), rule.windowFlow ?? 0n);
  }
  const v = viewOf(b, { sol: p.sol, tok: p.tok });
  // The reference at the market's price, a hundred times our pool's depth.
  const ref = rule.ref ?? { quote: 5_500n * SOL, token: 10n ** 11n };
  const read = { kind: 'ok' as const, reserve0: v.quoteIsToken0 ? ref.quote : ref.token, reserve1: v.quoteIsToken0 ? ref.token : ref.quote, slot: SLOT };
  const ruled: PoolView = rule.named ? { ...v, snapshot: { ...v.snapshot, reference: read } } : v;
  return { plain, ruled, reference, read };
}

/** Our pool: 50 SOL against 1,000 tokens, 50 lamports a base unit: 10% under the market. */
const stale = (rule: Rule) => scene({ mint, sol: 50n * SOL, tok: 10n ** 9n }, { keeper: ROBOT, ...rule });

const cpOf = (v: PoolView): CpPool => ({
  pool: v.snapshot.pool, config: v.config!, vault0: v.snapshot.vault0Amount, vault1: v.snapshot.vault1Amount,
  ...(v.snapshot.reference ? { reference: v.snapshot.reference } : {}),
});
const keysOf = (ix: TransactionInstruction) => ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable }));
const referenceKeys = (r: PriceReference) => [r.pool, r.vault0, r.vault1].map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }));
const BUY = SOL;

/* ─────────────────── the matrix: mode × signer × reference ─────────────────── */

const CASES = [0n, 1n, 2n].flatMap((mode) =>
  ([['the tier’s keeper', ROBOT], ['a wallet the tier does not name', STRANGER]] as const).flatMap(([who, signer]) =>
    [true, false].map((named) => ({
      mode,
      who,
      signer,
      named,
      // fair_price_for: mode on, a reference named, and not the keeper mode 1 leaves free.
      applies: named && mode !== 0n && !(mode === 1n && signer === ROBOT),
    })),
  ),
);

describe('the robot in a pool with the fair price rule: mode × signer × reference', () => {
  it.each(CASES)('mode $mode, signed by $who, reference named: $named', ({ mode, signer, named, applies }) => {
    const { plain, ruled, reference, read } = stale({ mode, named });
    const payer = signer.toBase58();

    // The quote: the curve's alone where the rule leaves the signer free, else capped at the reference's price.
    const base = quoteOwnPoolOrWhy(plain.snapshot, plain.config!, SOL_QUOTE.mint, BUY, NOW);
    const q = quoteOwnPoolOrWhy(ruled.snapshot, ruled.config!, SOL_QUOTE.mint, BUY, NOW, undefined, payer);
    if (base.kind !== 'quote' || q.kind !== 'quote') throw new Error(`${base.kind} / ${q.kind}`);
    const [refIn, refOut] = ruled.quoteIsToken0 ? [read.reserve0, read.reserve1] : [read.reserve1, read.reserve0];
    const fair = fairMaxOut(BUY, refIn, refOut, 0n);
    if (applies) {
      expect(fair).toBeLessThan(base.quote.outAmount);
      expect(q.quote.outAmount).toBe(fair);
      expect(q.quote.fairPrice?.kept).toBe(base.quote.outAmount - fair);
    } else {
      expect(q).toEqual(base);
    }

    // The robot's own swap: the reference's three accounts after the 13 exactly where the rule applies.
    const before = ownSwap(signer, plain, 'coin', BUY, 1n);
    const ix = ownSwap(signer, ruled, 'coin', BUY, 1n);
    expect(ix.programId.equals(before.programId)).toBe(true);
    expect(Buffer.from(ix.data).equals(Buffer.from(before.data))).toBe(true);
    expect(keysOf(ix)).toEqual(applies ? [...keysOf(before), ...referenceKeys(reference)] : keysOf(before));

    // The direct leg (directLegs.ts) in one of our pools: the same answer, quote and accounts.
    const legBefore = cpLeg(cpOf(plain), signer, SOL_QUOTE.mint, BUY, 1n, REGISTERED_PROGRAM_ID, NOW)!;
    const leg = cpLeg(cpOf(ruled), signer, SOL_QUOTE.mint, BUY, 1n, REGISTERED_PROGRAM_ID, NOW)!;
    expect(leg.out).toBe(applies ? fair : legBefore.out);
    expect(keysOf(leg.ix)).toEqual(applies ? [...keysOf(legBefore.ix), ...referenceKeys(reference)] : keysOf(legBefore.ix));
    expect(Buffer.from(leg.ix.data).equals(Buffer.from(legBefore.ix.data))).toBe(true);

    // The gap the robot finds: the curve's where it is free, none where it is paid the reference's price (the market's).
    const gapBefore = arbitrage(plain, usd, BigInt(NOW), null);
    expect(gapBefore?.side).toBe('buy');
    expect(arbitrage(ruled, usd, BigInt(NOW), null, payer)).toEqual(applies ? null : gapBefore);
  });
});

/* ─────────────────────────── every pool today ─────────────────────────── */

describe('every pool today: the tier names the robot its keeper, the rule is off, no pool names a reference', () => {
  const { plain, ruled } = stale({ mode: 0n, named: false });
  const robot = ROBOT.toBase58();

  it('decodes the keeper and nothing else new', () => {
    expect(ruled.config!.keeper).toBe(robot);
    expect(ruled.config!.fairPrice).toBeUndefined();
    expect(ruled.snapshot.pool.fairPrice).toBeUndefined();
    expect(ruled.snapshot.reference).toBeUndefined();
    const { keeper, ...rest } = ruled.config!;
    expect(keeper).toBe(robot);
    expect(rest).toEqual(plain.config);
  });

  it('quotes, finds gaps and plans exactly as without a payer (the robot before this change)', () => {
    for (const [input, amount] of [[SOL_QUOTE.mint, BUY], [mint.toBase58(), 10n ** 7n]] as const) {
      expect(quoteOwnPoolOrWhy(ruled.snapshot, ruled.config!, input, amount, NOW, undefined, robot)).toEqual(quoteOwnPoolOrWhy(ruled.snapshot, ruled.config!, input, amount, NOW));
    }
    expect(arbitrage(ruled, usd, BigInt(NOW), null, robot)).toEqual(arbitrage(ruled, usd, BigInt(NOW), null));
    const dear = scene({ mint, sol: 50n * SOL, tok: 9n * 10n ** 8n }, { mode: 0n, keeper: ROBOT }).ruled;
    expect(ownPairPlan(ruled, dear, NOW, usd, wide, lots, robot)).toEqual(ownPairPlan(ruled, dear, NOW, usd, wide, lots));
    expect(ownPairPlan(ruled, dear, NOW, usd, wide, lots)).not.toBeNull();
  });

  it('builds its swap byte for byte as before: the 13 accounts, the same data', () => {
    const { pool } = ruled.snapshot;
    const coinProgram = new PublicKey(ruled.quoteIsToken0 ? pool.token0Program : pool.token1Program);
    const tokenProgram = new PublicKey(ruled.quoteIsToken0 ? pool.token1Program : pool.token0Program);
    const coinMint = new PublicKey(SOL_QUOTE.mint);
    // ownSwap as it was written before the rule, field for field.
    const then = swapBaseInputIx({
      programId: REGISTERED_PROGRAM_ID,
      payer: ROBOT,
      ammConfig: new PublicKey(pool.ammConfig),
      poolState: new PublicKey(ruled.address),
      inputTokenAccount: getAssociatedTokenAddressSync(coinMint, ROBOT, true, coinProgram),
      outputTokenAccount: getAssociatedTokenAddressSync(mint, ROBOT, true, tokenProgram),
      inputVault: new PublicKey(ruled.quoteIsToken0 ? pool.token0Vault : pool.token1Vault),
      outputVault: new PublicKey(ruled.quoteIsToken0 ? pool.token1Vault : pool.token0Vault),
      inputTokenProgram: coinProgram,
      outputTokenProgram: tokenProgram,
      inputTokenMint: coinMint,
      outputTokenMint: mint,
      observationState: new PublicKey(pool.observationKey),
      amountIn: BUY,
      minimumAmountOut: 123n,
    });
    const now = ownSwap(ROBOT, ruled, 'coin', BUY, 123n);
    expect(now.keys).toHaveLength(13);
    expect(keysOf(now)).toEqual(keysOf(then));
    expect(Buffer.from(now.data).equals(Buffer.from(then.data))).toBe(true);
    const leg = cpLeg(cpOf(ruled), ROBOT, SOL_QUOTE.mint, BUY, 123n, REGISTERED_PROGRAM_ID, NOW)!;
    expect(keysOf(leg.ix)).toEqual(keysOf(then));
    expect(Buffer.from(leg.ix.data).equals(Buffer.from(then.data))).toBe(true);
  });
});

/* ─────────────────────── mode 2 binds the robot; mode 1 does not ─────────────────────── */

describe('mode 2: the robot is bound like anyone', () => {
  it('meets the window’s limit: no quote, no leg, no gap; mode 1 leaves it the curve', () => {
    const ref = { quote: 5_500n * SOL, token: 10n ** 11n };
    const probe = stale({ mode: 2n, named: true, ref });
    const reserve1 = probe.read.reserve1;
    const full = windowLimit(reserve1, probe.reference.depthCeiling, probe.reference.outsideFeeRate, 1_000_000n);
    const robot = ROBOT.toBase58();
    // The window the read's slot falls in, already full.
    const at = { named: true, ref, windowStart: SLOT, windowFlow: full };
    const bound = stale({ mode: 2n, ...at }).ruled;
    expect(quoteOwnPoolOrWhy(bound.snapshot, bound.config!, SOL_QUOTE.mint, BUY, NOW, undefined, robot)).toEqual({ kind: 'fair-price-limit', room: 0n });
    expect(cpLeg(cpOf(bound), ROBOT, SOL_QUOTE.mint, BUY, 1n, REGISTERED_PROGRAM_ID, NOW)).toBeNull();
    expect(arbitrage(bound, usd, BigInt(NOW), null, robot)).toBeNull();
    const free = stale({ mode: 1n, ...at });
    expect(quoteOwnPoolOrWhy(free.ruled.snapshot, free.ruled.config!, SOL_QUOTE.mint, BUY, NOW, undefined, robot)).toEqual(
      quoteOwnPoolOrWhy(free.plain.snapshot, free.plain.config!, SOL_QUOTE.mint, BUY, NOW),
    );
  });

  it('needs the reference read: without it the robot gets no quote and builds no leg; mode 1 needs none', () => {
    const robot = ROBOT.toBase58();
    for (const missing of [undefined, { kind: 'unread' as const, detail: 'timeout' }]) {
      const strip = (v: PoolView): PoolView => {
        const { reference: _dropped, ...snapshot } = v.snapshot;
        void _dropped;
        return { ...v, snapshot: missing ? { ...snapshot, reference: missing } : snapshot };
      };
      const bound = strip(stale({ mode: 2n, named: true }).ruled);
      expect(quoteOwnPoolOrWhy(bound.snapshot, bound.config!, SOL_QUOTE.mint, BUY, NOW, undefined, robot)).toEqual({ kind: 'fair-price-unread' });
      expect(cpLeg(cpOf(bound), ROBOT, SOL_QUOTE.mint, BUY, 1n, REGISTERED_PROGRAM_ID, NOW)).toBeNull();
      const free = stale({ mode: 1n, named: true });
      const freeNoRead = strip(free.ruled);
      expect(quoteOwnPoolOrWhy(freeNoRead.snapshot, freeNoRead.config!, SOL_QUOTE.mint, BUY, NOW, undefined, robot)).toEqual(
        quoteOwnPoolOrWhy(free.plain.snapshot, free.plain.config!, SOL_QUOTE.mint, BUY, NOW),
      );
      expect(cpLeg(cpOf(freeNoRead), ROBOT, SOL_QUOTE.mint, BUY, 1n, REGISTERED_PROGRAM_ID, NOW)!.ix.keys).toHaveLength(13);
    }
  });
});

/* ───────────────────────── trips through our own pools ───────────────────────── */

describe('trips through our own pools, each leg quoted as the robot', () => {
  // The token at 50 lamports in one SOL pool and about 55.6 in the other; each names a
  // reference at the market's 55 (one reference per pool, as the settings must be).
  const pair = (mode: bigint) => [
    scene({ mint, sol: 50n * SOL, tok: 10n ** 9n }, { mode, keeper: ROBOT, named: true }),
    scene({ mint, sol: 50n * SOL, tok: 9n * 10n ** 8n }, { mode, keeper: ROBOT, named: true }),
  ] as const;
  const figures = (p: ReturnType<typeof ownPairPlan>) => p && { coinIn: p.coinIn, tokens: p.tokens, coinOut: p.coinOut, minProfit: p.minProfit, cheap: p.cheap.address, dear: p.dear.address };

  it('between two pools of one pair: the curve’s trip in mode 1 for the keeper; none where the rule pays it the reference’s price', () => {
    const robot = ROBOT.toBase58();
    const [a, b] = pair(1n);
    const today = ownPairPlan(a.plain, b.plain, NOW, usd, wide, lots);
    expect(today).not.toBeNull();
    expect(figures(ownPairPlan(a.ruled, b.ruled, NOW, usd, wide, lots, robot))).toEqual(figures(today));
    // Not the keeper (or no payer said): both legs at the reference's price, which pays nothing back.
    expect(ownPairPlan(a.ruled, b.ruled, NOW, usd, wide, lots, STRANGER.toBase58())).toBeNull();
    expect(ownPairPlan(a.ruled, b.ruled, NOW, usd, wide, lots)).toBeNull();
    const [c, d] = pair(2n);
    expect(ownPairPlan(c.ruled, d.ruled, NOW, usd, wide, lots, robot)).toBeNull();
    expect(figures(ownPairPlan(c.plain, d.plain, NOW, usd, wide, lots, robot))).toEqual(figures(ownPairPlan(c.plain, d.plain, NOW, usd, wide, lots)));
  });

  it('round three pools: the curve’s loop in mode 1 for the keeper; none in mode 2', () => {
    const robot = ROBOT.toBase58();
    const token = key();
    // loops.test.ts's loop: the token at 50 lamports against SOL, 5% dearer against USDC. The
    // token's SOL pool names a reference at the USDC pool's price (52.5 lamports).
    const ref = { quote: 5_250n * SOL, token: 10n ** 11n };
    const usdcSol = scene({ mint: new PublicKey(USDC_QUOTE.mint), sol: 50n * SOL, tok: 10_000n * USDC }, { mode: 0n }).plain;
    const tokenUsdc = scene({ mint: token, quote: USDC_QUOTE, sol: 10_500n * USDC, tok: 10n ** 9n }, { mode: 0n }).plain;
    const loopFrom = (tokenSol: PoolView): LoopLeg[] => ownLoops([tokenSol, tokenUsdc, usdcSol]).find((l) => l[0]!.view === tokenSol)!;
    const money = new Map([...usd, [token.toBase58(), 10.5]]);
    const outs = (p: ReturnType<typeof ownLoopPlan>) => p && { coinIn: p.coinIn, outs: p.outs, coinOut: p.coinOut };

    const one = scene({ mint: token, sol: 50n * SOL, tok: 10n ** 9n }, { mode: 1n, keeper: ROBOT, named: true, ref });
    const today = ownLoopPlan(loopFrom(one.plain), NOW, money, wide, lots);
    expect(today).not.toBeNull();
    expect(outs(ownLoopPlan(loopFrom(one.ruled), NOW, money, wide, lots, robot))).toEqual(outs(today));
    expect(ownLoopPlan(loopFrom(one.ruled), NOW, money, wide, lots)).toBeNull();
    const two = scene({ mint: token, sol: 50n * SOL, tok: 10n ** 9n }, { mode: 2n, keeper: ROBOT, named: true, ref });
    expect(ownLoopPlan(loopFrom(two.ruled), NOW, money, wide, lots, robot)).toBeNull();
  });
});

/* ───────────────────────── a pool that is not ours ───────────────────────── */

describe('cpLeg in a cp-swap pool of another program (Raydium CPMM)', () => {
  it('never reads the rule there: the curve’s leg and the 13 accounts, whatever its spare words hold', () => {
    const other = key();
    const { plain, ruled } = stale({ mode: 2n, named: true });
    const before = cpLeg(cpOf(plain), ROBOT, SOL_QUOTE.mint, BUY, 1n, other, NOW)!;
    const leg = cpLeg(cpOf(ruled), ROBOT, SOL_QUOTE.mint, BUY, 1n, other, NOW)!;
    expect(leg.out).toBe(before.out);
    expect(keysOf(leg.ix)).toEqual(keysOf(before.ix));
    expect(leg.ix.keys).toHaveLength(13);
  });
});
