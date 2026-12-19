// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Keypair } from '@solana/web3.js';
import type { PoolView } from '../lp/poolFinder';
import type { Arbitrage } from '../lp/poolList';
import { BAYLA_QUOTE, SOL_QUOTE, USDC_QUOTE } from '../lp/quotes';
import type { JupiterApi, JupiterQuote } from './jupiterApi';

/**
 * A pass hands the keeper's wallet to every quote of our pools it makes: the gap it finds
 * (lp/poolList.ts arbitrage), trips between two of our pools and round three of them (plan.ts),
 * and both Jupiter trips (cycle.ts jupiterTrip, viaTrip). The pool program leaves the tier's
 * keeper free of the fair price rule in mode 1 (cpswap/fairPrice.ts signerOf), so a quote
 * without the wallet would price the robot's own exempt trips as capped and skip the paying
 * ones. Every quote is recorded here, with the payer it was given; the trips stop where Jupiter
 * would build its swap.
 */

const gaps = new Map<string, Arbitrage>();
const asked: { gap: unknown[]; quote: { pool: unknown; payer: unknown }[] } = { gap: [], quote: [] };
let pools: PoolView[] = [];
vi.mock('../lp/poolList', async (orig) => ({
  ...(await orig<typeof import('../lp/poolList')>()),
  listPools: vi.fn(async () => ({ kind: 'ok', list: { pools, chainNow: 100n } })),
  readMarketPrices: vi.fn(async () => ({ kind: 'ok', usd: new Map([[SOL_QUOTE.mint, 100], [USDC_QUOTE.mint, 1], [BAYLA_QUOTE.mint, 0.01]]) })),
  arbitrage: vi.fn((view: PoolView, _usd: unknown, _now: unknown, _fee: unknown, payer?: string) => {
    asked.gap.push(payer);
    return gaps.get(view.address) ?? null;
  }),
  rowTokenFee: vi.fn(() => null),
}));
vi.mock('../lp/tokenSafety', async (orig) => ({ ...(await orig<typeof import('../lp/tokenSafety')>()), readTokenSafety: vi.fn(async () => new Map()) }));
vi.mock('./plan', async (orig) => ({ ...(await orig<typeof import('./plan')>()), poolProblem: vi.fn(() => null) }));
vi.mock('./rule', async (orig) => ({ ...(await orig<typeof import('./rule')>()), tokenGate: vi.fn(() => null) }));
// Every pool of ours x·y = k, 40.8 SOL against 40,000 tokens, whatever goes in.
vi.mock('../cpswap/read', async (orig) => ({
  ...(await orig<typeof import('../cpswap/read')>()),
  quoteOwnPool: vi.fn((snapshot: { pool: unknown }, _config: unknown, inputMint: string, amountIn: bigint, _now: unknown, _fees: unknown, payer?: string) => {
    asked.quote.push({ pool: snapshot.pool, payer });
    const [rin, rout] = inputMint === SOL_QUOTE.mint ? [40_800_000_000n, 40_000_000_000n] : [40_000_000_000n, 40_800_000_000n];
    return { outAmount: (rout * amountIn) / (rin + amountIn) };
  }),
}));

const { runCycle, DEFAULT_SETTINGS } = await import('./cycle');
const { DEFAULT_LIMITS } = await import('./plan');

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const key = () => Keypair.generate().publicKey.toBase58();
function view(tokenMint: string, quote = SOL_QUOTE): PoolView {
  return {
    address: key(),
    tokenMint,
    quote,
    quoteIsToken0: true,
    vaultsFrozen: false,
    quoteReserve: 1n,
    tokenReserve: 1n,
    config: {},
    snapshot: { pool: { token0Program: TOKEN_PROGRAM, token1Program: TOKEN_PROGRAM, token0Vault: key(), token1Vault: key() } },
  } as unknown as PoolView;
}
const sell = { side: 'sell', gap: 0.02, profitUsd: 0.4, tradeUsd: 40 } as unknown as Arbitrage;

function holding(amount: bigint) {
  const data = new Uint8Array(165);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  return { data: [Buffer.from(data).toString('base64'), 'base64'], owner: TOKEN_PROGRAM, lamports: 2_039_280, executable: false, rentEpoch: 0 };
}
// The keeper holds 5 of everything: each trip gets as far as Jupiter's swap.
const rpc = vi.fn(async (_method: string, params: unknown[]) => ({ value: (params[0] as string[]).map(() => holding(5_000_000_000n)) }));
// Jupiter: one deep x·y = k pool for anything.
const quote = vi.fn(async (p: { amount: bigint; slippageBps: number; inputMint: string; outputMint: string }): Promise<JupiterQuote> => ({
  inputMint: p.inputMint,
  outputMint: p.outputMint,
  inAmount: String(p.amount),
  outAmount: String((400_000_000_000n * p.amount) / (400_000_000_000n + p.amount)),
  otherAmountThreshold: '0',
  swapMode: 'ExactIn',
  slippageBps: p.slippageBps,
  routePlan: [],
}));
const swapInstructions = vi.fn(async () => {
  throw new Error('stopped where Jupiter builds the swap');
});
const settings = { ...DEFAULT_LIMITS, ...DEFAULT_SETTINGS, maxTradeUsd: 40, lighthouseProven: true, minProfitUsd: 0.01, allowRaydium: true, raydiumPrograms: [], outsidePools: [] };

beforeEach(() => {
  gaps.clear();
  asked.gap = [];
  asked.quote = [];
});

describe('runCycle: every quote of our pools is the keeper’s', () => {
  it('names the keeper’s wallet to the gap finder, the pair and loop planners and both Jupiter trips', async () => {
    const token = key();
    // Against Jupiter: a SOL pool and a pool priced in BAYLA (a trip through SOL), both dear here.
    const jupiterPool = view(key());
    const viaPool = view(key(), BAYLA_QUOTE);
    // Two SOL pools of one token (a pair), and round three pools: token/SOL, token/USDC, USDC/SOL.
    const pairA = view(token);
    const pairB = view(token);
    const tokenUsdc = view(token, USDC_QUOTE);
    const usdcSol = view(USDC_QUOTE.mint);
    pools = [jupiterPool, viaPool, pairA, pairB, tokenUsdc, usdcSol];
    gaps.set(jupiterPool.address, sell);
    gaps.set(viaPool.address, sell);
    const owner = Keypair.generate().publicKey;

    const r = await runCycle({ rpc, jupiter: { quote, swapInstructions } as unknown as JupiterApi, owner, indexFetch: fetch, log: vi.fn() }, settings);

    const wallet = owner.toBase58();
    expect(asked.gap).toHaveLength(pools.length);
    expect(new Set(asked.gap)).toEqual(new Set([wallet]));
    expect(new Set(asked.quote.map((q) => q.payer))).toEqual(new Set([wallet]));
    // Each path quoted its own pool: the pair's two, the loop's three, and both Jupiter trips'.
    const quoted = new Set(asked.quote.map((q) => q.pool));
    for (const v of [jupiterPool, viaPool, pairA, pairB, tokenUsdc, usdcSol]) expect(quoted.has(v.snapshot.pool)).toBe(true);
    expect(r.loops).toBeGreaterThan(0);
  });
});
