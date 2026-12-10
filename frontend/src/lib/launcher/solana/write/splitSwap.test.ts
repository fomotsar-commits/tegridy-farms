// @vitest-environment node
//
// One order cut between one of our pools and the aggregator, in one transaction, against a
// fake chain whose simulator runs BOTH legs: the pool program's own swap sum for ours, and a
// constant-product venue standing in for the aggregator's route. The aggregator's leg is one
// instruction in the shape of Jupiter's route_v2, built here for the test wallet.
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT, ASSOCIATED_TOKEN_PROGRAM_ID } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import { IX_SWAP_BASE_INPUT } from '../../../solana/cpswap/program';
import { SOL_QUOTE } from '../../../solana/lp/quotes';
import { JUPITER_SWAP_PROGRAM } from '../../../solana/swap/jupiterTxGuard';
import { bestSplit } from '../../../solana/swap/split';
import { decodeIntent } from './intent';
import { checkEffect } from './prepare';
import { CPSWAP, EXT, FakeChain, addPool, cfgLocal, encodeTokenAccount, encodeTokenAccountWith, openAccount, rent, setClock, simInstructions, type PoolFixture, type SimHandler } from './testkit.fixture';
import { submitPrepared } from './submit';
import type { AggregatorLeg, IntentContext, PreparedTx, SplitSwapSummary, SwapIntent, SwapOpenGate, TxSigner, WriteRpc } from './types';
import { decodeV1, signV1WithKeypairs } from './v1';
import { SPLIT_SWAP_COPY, VENUE_SWAP_COPY, prepareSplitSwap, type SplitSwapArgs } from './venueSwap';

const W = (c: FakeChain) => c as unknown as WriteRpc;
const WALLET = Keypair.generate();
const ME = WALLET.publicKey;
const STRANGER = Keypair.generate().publicKey;
const FEE_ACCOUNT = Keypair.generate().publicKey;
const OPEN: SwapOpenGate = { kind: 'open', cfg: cfgLocal };
const JUP = new PublicKey(JUPITER_SWAP_PROGRAM);
/** Pump.fun's AMM, and the account it opens for a wallet on its first buy there: an address only that program signs for. */
const PUMP_AMM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA');
const VOLUME_ACCUMULATOR = PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), ME.toBuffer()], PUMP_AMM)[0];
const NOW = 2_000_000_000n;
const SOL = 10n ** 9n;
const TOK = 10n ** 6n;
const COIN_RESERVE = 24n * SOL;
const TOKEN_RESERVE = 5_000_000n * TOK;
const SLIPPAGE = 100n;
const FEE_BPS = 50;

const ceilPpm = (amount: bigint, ppm: bigint) => (amount * ppm + 999_999n) / 1_000_000n;
/** The pool program's sum on tier 1 (1%): fee rounded up from what goes in, payout rounded down. */
const poolOut = (amountIn: bigint, reserveIn: bigint, reserveOut: bigint) => {
  const net = amountIn - ceilPpm(amountIn, 10_000n);
  return (net * reserveOut) / (reserveIn + net);
};

/** The other venue: a constant-product pool at the same spot price, less the venue's 0.5% on what comes out. */
const outside = (reserveIn: bigint, reserveOut: bigint) => (y: bigint) => (y <= 0n ? 0n : (((reserveOut * y) / (reserveIn + y)) * 9_950n) / 10_000n);
const OUTSIDE_BUY = outside(30n * SOL, 6_250_000n * TOK);
const OUTSIDE_SELL = outside(6_250_000n * TOK, 30n * SOL);

function amountAt(c: FakeChain, k: PublicKey): bigint | null {
  const a = c.accounts.get(k.toBase58());
  if (!a || a.data.length < 72) return null;
  return new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigUint64(64, true);
}

/** Jupiter's route_v2 for the test wallet: 0 authority, 1 source, 2 destination, 7 the program (no redirect), 10 the venue's fee account. */
function aggregatorIx(o: { source: PublicKey; destination: PublicKey; inputMint: PublicKey; outputMint: PublicKey; inAmount: bigint; quotedOut: bigint; slippageBps?: number; feeBps?: number; feeAccount?: PublicKey; route?: PublicKey }): TransactionInstruction {
  const data = new Uint8Array(8 + 8 + 8 + 2 + 2 + 2 + 4);
  data.set([0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14]);
  const dv = new DataView(data.buffer);
  dv.setBigUint64(8, o.inAmount, true);
  dv.setBigUint64(16, o.quotedOut, true);
  dv.setUint16(24, o.slippageBps ?? Number(SLIPPAGE), true);
  dv.setUint16(26, o.feeBps ?? FEE_BPS, true);
  const route = o.route ?? VOLUME_ACCUMULATOR;
  const keys = [
    { pubkey: ME, isSigner: true, isWritable: false },
    { pubkey: o.source, isSigner: false, isWritable: true },
    { pubkey: o.destination, isSigner: false, isWritable: true },
    { pubkey: o.inputMint, isSigner: false, isWritable: false },
    { pubkey: o.outputMint, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: JUP, isSigner: false, isWritable: false },
    { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false },
    { pubkey: JUP, isSigner: false, isWritable: false },
    { pubkey: o.feeAccount ?? FEE_ACCOUNT, isSigner: false, isWritable: true },
    { pubkey: route, isSigner: false, isWritable: true },
  ];
  return new TransactionInstruction({ programId: JUP, keys, data: Buffer.from(data) });
}

/**
 * Runs the transaction's swaps in order on the chain's balances: the pool program's (and
 * its minimum), then the aggregator venue's at `venue` (and its slippage floor), and reports
 * the watched post-state.
 */
/** What a venue opening an account leaves there: its program and data (Pump.fun's 137-byte account by default). */
type OpenedAs = { program?: PublicKey; data?: Uint8Array };

function splitSimulator(venue: (y: bigint) => bigint, opens = 0n, openedAs: OpenedAs = {}): SimHandler {
  return (vtx, config, chain) => {
    // A venue on the route that opens an account for the wallet (Pump.fun's AMM on a first
    // buy): `opens` lamports from the wallet into the leg's route account (index 11).
    let openedAt: PublicKey | null = null;
    const ixs = simInstructions(vtx);
    const wsolAta = associatedTokenAddress(WSOL_MINT, ME);
    const after = new Map<string, bigint>();
    const get = (k: PublicKey) => after.get(k.toBase58()) ?? amountAt(chain, k) ?? 0n;
    const add = (k: PublicKey, by: bigint) => after.set(k.toBase58(), get(k) + by);
    const fail = (program: PublicKey, code: number) => ({ err: { InstructionError: [4, { Custom: code }] }, logs: [`Program ${program.toBase58()} failed: custom program error: 0x${code.toString(16)}`], unitsConsumed: 1 });
    const u64 = (d: Uint8Array, at: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(at, true);
    const wrapped = ixs.filter((i) => i.program.equals(SYSTEM_PROGRAM_ID)).reduce((n, i) => n + u64(i.data, 4), 0n);
    if (wrapped > 0n) add(wsolAta, wrapped);
    for (const ix of ixs) {
      if (ix.program.equals(CPSWAP)) {
        if (!IX_SWAP_BASE_INPUT.every((b, i) => ix.data[i] === b)) return fail(CPSWAP, 101);
        const [amountIn, minOut] = [u64(ix.data, 8), u64(ix.data, 16)];
        const [userIn, userOut, vaultIn, vaultOut] = [ix.accounts[4]!, ix.accounts[5]!, ix.accounts[6]!, ix.accounts[7]!];
        if (get(userIn) < amountIn) return fail(TOKEN_PROGRAM_ID, 1);
        const out = poolOut(amountIn, get(vaultIn), get(vaultOut));
        if (out < minOut) return fail(CPSWAP, 6005);
        add(userIn, -amountIn);
        add(vaultIn, amountIn);
        add(vaultOut, -out);
        add(userOut, out);
      } else if (ix.program.equals(JUP)) {
        const [inAmount, quotedOut] = [u64(ix.data, 8), u64(ix.data, 16)];
        const slippage = BigInt(new DataView(ix.data.buffer, ix.data.byteOffset).getUint16(24, true));
        const [source, destination] = [ix.accounts[1]!, ix.accounts[2]!];
        if (get(source) < inAmount) return fail(TOKEN_PROGRAM_ID, 1);
        const out = venue(inAmount);
        // Jupiter's SlippageToleranceExceeded.
        if (out < (quotedOut * (10_000n - slippage)) / 10_000n) return fail(JUP, 6001);
        add(source, -inAmount);
        add(destination, out);
        if (opens > 0n) openedAt = ix.accounts[11]!;
      }
    }
    if (!config?.accounts) return { err: null, logs: [], unitsConsumed: 240_000 };
    const paidToOpen = ixs
      .filter((i) => i.program.equals(ASSOCIATED_TOKEN_PROGRAM_ID))
      .reduce((n, i) => n + openAccount(chain, i.accounts[1]!).paid, 0);
    const closes = ixs.some((i) => i.program.equals(TOKEN_PROGRAM_ID) && i.data[0] === 9);
    const wsolLamports = openAccount(chain, wsolAta).lamports;
    const wsolBefore = amountAt(chain, wsolAta) ?? 0n;
    const wsolAfter = get(wsolAta);
    const signerDelta = -Number(wrapped) - paidToOpen + (closes ? wsolLamports + Number(wsolAfter - wsolBefore) : 0) - Number(openedAt ? opens : 0n);
    const changes: Parameters<FakeChain['post']>[1] = { [ME.toBase58()]: { lamportsDelta: signerDelta } };
    if (openedAt) changes[(openedAt as PublicKey).toBase58()] = { lamportsDelta: Number(opens), program: openedAs.program ?? PUMP_AMM, data: openedAs.data ?? new Uint8Array(137) };
    for (const [k, v] of after) {
      if (k === wsolAta.toBase58()) changes[k] = closes ? { closed: true } : { tokenAmount: v, mint: WSOL_MINT, owner: ME };
      else changes[k] = { tokenAmount: v, mint: chain.accounts.has(k) ? readMint(chain, k) : TOKEN_MINT_OF.get(k) ?? PublicKey.default, owner: ME };
    }
    return { err: null, logs: [], unitsConsumed: 240_000, accounts: chain.post(config.accounts.addresses, changes) };
  };
}
const TOKEN_MINT_OF = new Map<string, PublicKey>();
const readMint = (c: FakeChain, k: string) => new PublicKey(c.accounts.get(k)!.data.subarray(0, 32));

interface World { chain: FakeChain; mint: PublicKey; pool: PoolFixture; tokenAta: PublicKey; wsolAta: PublicKey }

function world(o: { venue?: (y: bigint) => bigint; transferFee?: boolean; opens?: bigint; openedAs?: OpenedAs } = {}): World {
  const chain = FakeChain.healthy().addTier1();
  const mint = Keypair.generate().publicKey;
  if (o.transferFee) chain.mint2022(mint, [[EXT.TransferFeeConfig, 108]], { decimals: 6 });
  else chain.mint(mint, { decimals: 6 });
  const pool = addPool(chain, mint, { sol: COIN_RESERVE, tokens: TOKEN_RESERVE, quote: SOL_QUOTE, ammConfig: undefined, openTime: NOW - 100n, ...(o.transferFee ? { tokenProgram: new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb') } : {}) });
  setClock(chain, NOW);
  chain.fund(ME, Number(20n * SOL));
  const tokenAta = associatedTokenAddress(mint, ME);
  chain.tokenAccount(tokenAta, mint, ME, 2_000_000n * TOK);
  TOKEN_MINT_OF.set(tokenAta.toBase58(), mint);
  chain.simulate = splitSimulator(o.venue ?? OUTSIDE_BUY, o.opens, o.openedAs);
  return { chain, mint, pool, tokenAta, wsolAta: associatedTokenAddress(WSOL_MINT, ME) };
}

/** The best cut of `amountIn` between our pool and the outside venue, and the split args built from it. */
function splitBuy(w: World, amountIn: bigint, over: { leg?: Partial<AggregatorLeg['quote']>; ix?: Partial<Parameters<typeof aggregatorIx>[0]>; whole?: bigint; ownIn?: bigint; rangeOnly?: bigint } = {}): SplitSwapArgs {
  const own = (x: bigint) => poolOut(x, COIN_RESERVE, TOKEN_RESERVE);
  const plan = bestSplit(amountIn, own, OUTSIDE_BUY)!;
  const ownIn = over.ownIn ?? plan.ownIn;
  const otherIn = amountIn - ownIn;
  const quote = { inputMint: WSOL_MINT.toBase58(), outputMint: w.mint.toBase58(), inAmount: String(otherIn), outAmount: String(OUTSIDE_BUY(otherIn)), slippageBps: Number(SLIPPAGE), ...over.leg };
  return {
    owner: ME,
    txVersion: 1,
    pool: w.pool.address,
    inputMint: WSOL_MINT,
    outputMint: w.mint,
    amountIn,
    ownIn,
    slippageBps: SLIPPAGE,
    rangeOnly: over.rangeOnly ?? 0n,
    aggregator: {
      leg: { quote, feeBps: FEE_BPS, feeAccount: FEE_ACCOUNT.toBase58() },
      ix: aggregatorIx({ source: w.wsolAta, destination: w.tokenAta, inputMint: WSOL_MINT, outputMint: w.mint, inAmount: BigInt(quote.inAmount), quotedOut: BigInt(quote.outAmount), ...over.ix }),
      label: 'Jupiter',
      via: ['Orca'],
      whole: over.whole ?? OUTSIDE_BUY(amountIn),
    },
  };
}

function ok(r: Awaited<ReturnType<typeof prepareSplitSwap>>): PreparedTx {
  if (!r.ok) throw new Error(`not prepared: ${r.outcome.message}`);
  return r.prepared;
}
const summaryOf = (p: PreparedTx): SplitSwapSummary => {
  if (p.summary.kind !== 'split-swap') throw new Error('kind');
  return p.summary;
};
const refusal = async (w: World, a: SplitSwapArgs) => {
  const r = await prepareSplitSwap(W(w.chain), OPEN, a);
  if (r.ok) throw new Error('it prepared');
  return r.outcome;
};
const instructionsOf = (p: PreparedTx) => {
  if (p.wire.version !== 1) throw new Error('not version 1');
  return decodeV1(p.wire.bytes).instructions;
};
const decodeAgain = (p: PreparedTx, ixs: TransactionInstruction[], intent: IntentContext = p.check.intent) =>
  decodeIntent(ixs, intent, p.wire.version === 1 ? { config: p.wire.config } : {});

describe('a buy with SOL, cut between our pool and the aggregator', () => {
  it('fills both in one transaction and pays more than either alone', async () => {
    const w = world();
    const a = splitBuy(w, 6n * SOL);
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, a));
    const s = summaryOf(p);
    expect(p.kind).toBe('split-swap');
    expect(p.wire.version).toBe(1);
    expect(p.steps.map((x) => x.kind)).toEqual(['create-token-account', 'wrap-sol', 'sync-wsol', 'create-token-account', 'pool-swap', 'aggregator-swap', 'close-wsol']);
    // The whole order is wrapped once; each leg spends its part of it.
    const wrap = p.steps.find((x) => x.kind === 'wrap-sol');
    expect(wrap?.kind === 'wrap-sol' && wrap.lamports).toBe(6n * SOL);
    expect(s.own.amountIn + s.aggregator.amountIn).toBe(6n * SOL);
    expect(s.own.amountIn).toBe(a.ownIn);
    const total = s.own.quoted.outAmount + s.aggregator.quotedOut;
    expect(total > s.ownOnly).toBe(true);
    expect(total > s.aggregatorOnly).toBe(true);
    expect(s.ownOnly).toBe(poolOut(6n * SOL, COIN_RESERVE, TOKEN_RESERVE));
    // Each leg is held to its own floor, at the trade's one slippage.
    expect(s.own.minimumAmountOut).toBe((s.own.quoted.outAmount * 9_900n) / 10_000n);
    expect(s.aggregator.minimumAmountOut).toBe((s.aggregator.quotedOut * 9_900n) / 10_000n);
    expect(s.aggregator).toMatchObject({ label: 'Jupiter', feeBps: FEE_BPS, via: ['Orca'] });
    expect(s.unwrapsWsol).toBe(true);
    // The simulated wallet: exactly the order out, both legs' tokens in.
    expect(p.simulated.signerLamportsDelta).toBe(-(6n * SOL));
  });

  it('is version 1 only: a wallet that signs only the older format gets no split', async () => {
    const w = world();
    const o = await refusal(w, { ...splitBuy(w, 6n * SOL), txVersion: 'legacy' });
    expect(o.message).toBe(SPLIT_SWAP_COPY.needsV1);
    // A verdict: the page keeps this trade off the split.
    expect(o.retry).toBeUndefined();
  });

  it('a pool read that fails is no verdict: the outcome says to ask again', async () => {
    // The page keeps a refused split off for that trade (NotSent without retry); a read
    // that could not run must not count as one.
    const w = world();
    const a = splitBuy(w, 6n * SOL);
    w.chain.getMultipleAccountsInfo = async () => {
      throw new Error('HTTP 502');
    };
    expect(await refusal(w, a)).toMatchObject({ stage: 'build', message: VENUE_SWAP_COPY.poolUnread, retry: true });
  });

  it('is not built when the two parts do not add up to the order', async () => {
    const w = world();
    const a = splitBuy(w, 6n * SOL);
    expect((await refusal(w, { ...a, ownIn: a.ownIn + 1n })).message).toBe(SPLIT_SWAP_COPY.legsDisagree);
    expect((await refusal(w, { ...a, ownIn: 0n })).message).toBe(SPLIT_SWAP_COPY.legsDisagree);
    expect((await refusal(w, splitBuy(w, 6n * SOL, { leg: { slippageBps: 50 } }))).message).toBe(SPLIT_SWAP_COPY.legsDisagree);
    expect((await refusal(w, splitBuy(w, 6n * SOL, { leg: { outputMint: STRANGER.toBase58() } }))).message).toBe(SPLIT_SWAP_COPY.legsDisagree);
  });

  it('is not built when the aggregator alone now pays as much', async () => {
    const w = world();
    const a = splitBuy(w, 6n * SOL);
    const total = poolOut(a.ownIn, COIN_RESERVE, TOKEN_RESERVE) + OUTSIDE_BUY(6n * SOL - a.ownIn);
    expect((await refusal(w, { ...a, aggregator: { ...a.aggregator, whole: total } })).message).toBe(SPLIT_SWAP_COPY.noLongerBetter);
  });

  it('is not built when our pool alone now pays as much: a tie is our pool', async () => {
    const w = world();
    // A leg so poorly priced that the split pays no more than our pool alone.
    const ownAlone = poolOut(6n * SOL, COIN_RESERVE, TOKEN_RESERVE);
    const a = splitBuy(w, 6n * SOL);
    const own = poolOut(a.ownIn, COIN_RESERVE, TOKEN_RESERVE);
    // The aggregator alone is set to pay nothing, so only our pool alone can refuse this.
    const poor = splitBuy(w, 6n * SOL, { leg: { outAmount: String(ownAlone - own) }, whole: 1n });
    expect(poolOut(a.ownIn, COIN_RESERVE, TOKEN_RESERVE) + BigInt(poor.aggregator.leg.quote.outAmount)).toBe(ownAlone);
    expect((await refusal(w, poor)).message).toBe(SPLIT_SWAP_COPY.noLongerBetter);
  });

  it('is not built when our range pool, as the form showed it, pays as much; one that pays less is carried to the review', async () => {
    const w = world();
    const a = splitBuy(w, 6n * SOL);
    const total = poolOut(a.ownIn, COIN_RESERVE, TOKEN_RESERVE) + OUTSIDE_BUY(6n * SOL - a.ownIn);
    expect((await refusal(w, splitBuy(w, 6n * SOL, { rangeOnly: total }))).message).toBe(SPLIT_SWAP_COPY.noLongerBetter);
    expect(summaryOf(ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL, { rangeOnly: total - 1n })))).rangeOnly).toBe(total - 1n);
  });

  it('is not built for a token that keeps a fee on every transfer', async () => {
    const w = world({ transferFee: true });
    expect((await refusal(w, splitBuy(w, 6n * SOL))).message).toBe(SPLIT_SWAP_COPY.transferFee);
  });

  it('is blocked when the aggregator would pay less than its floor', async () => {
    // The venue the simulator runs pays 3% less than the leg was quoted: past the 1% slippage.
    const w = world({ venue: (y) => (OUTSIDE_BUY(y) * 97n) / 100n });
    const r = await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome.stage).toBe('simulate');
  });
});

// Live, 12-07: Jupiter's part went through Pump.fun's AMM, which opens a 137-byte account
// for a wallet's first buy there, paid from the wallet's SOL. The check had no room for it.
describe('an account a venue on the aggregator route opens for the wallet', () => {
  // Its rent: 137 bytes and the header (1,346,200 lamports on mainnet now; this chain's rent is the older one).
  const PUMP_DEPOSIT = BigInt(rent(137));
  const routeOf = (a: SplitSwapArgs) => a.aggregator.ix.keys[11]!.pubkey;

  it('is watched, its deposit allowed and shown, and the check after signing holds to it exactly', async () => {
    const w = world({ opens: PUMP_DEPOSIT });
    const a = splitBuy(w, 6n * SOL);
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, a));
    expect(p.check.watch.mayOpen?.map((k) => k.toBase58())).toContain(routeOf(a).toBase58());
    // Our own accounts are never in it: their deposits are already in what the screen says.
    expect(p.check.watch.mayOpen?.some((k) => k.equals(w.wsolAta) || k.equals(w.tokenAta) || k.equals(ME))).toBe(false);
    expect(p.simulated.opened?.find((o) => o.account.equals(routeOf(a)))?.deposit).toBe(PUMP_DEPOSIT);
    expect(p.simulated.signerLamportsDelta).toBe(-(6n * SOL) - PUMP_DEPOSIT);
    expect(p.fees.newAccountRentLamports).toBe(PUMP_DEPOSIT);
    expect(p.check.expect.maxOpened).toBe(PUMP_DEPOSIT);
    // After signing: one lamport more into the new account than the review showed is refused.
    const more = { ...p.simulated, signerLamportsDelta: p.simulated.signerLamportsDelta - 1n, opened: [{ account: routeOf(a), deposit: PUMP_DEPOSIT + 1n }] };
    expect(checkEffect(more, p.check.expect, 0n)).toMatch(/new accounts taking more SOL/);
  });

  it('is blocked past two token accounts’ deposits', async () => {
    const w = world({ opens: 2n * BigInt(rent(165)) + 1n });
    const r = await refusal(w, splitBuy(w, 6n * SOL));
    expect(r).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows new accounts taking more SOL than this screen says.' });
  });

  it('SOL sent to an account that already existed is no deposit: blocked', async () => {
    const w = world({ opens: PUMP_DEPOSIT });
    const a = splitBuy(w, 6n * SOL);
    w.chain.fund(routeOf(a), 1);
    const r = await refusal(w, a);
    expect(r).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows more SOL leaving your wallet than this screen says.' });
  });

  it('is a deposit only into an account a program opened for this wallet: SOL anywhere else is refused, and said', async () => {
    const blocked = (why: string) => ({ stage: 'simulate', message: `Blocked: the simulation shows SOL going to a new account that was not opened for your wallet (${why}).` });
    // A plain wallet: SOL sent away, not an account opened.
    const plain = world({ opens: PUMP_DEPOSIT, openedAs: { program: SYSTEM_PROGRAM_ID, data: new Uint8Array(0) } });
    expect(await refusal(plain, splitBuy(plain, 6n * SOL))).toMatchObject(blocked('it is a plain wallet'));
    // A program's account at an address someone holds a key to.
    const keyed = world({ opens: PUMP_DEPOSIT });
    expect(await refusal(keyed, splitBuy(keyed, 6n * SOL, { ix: { route: Keypair.generate().publicKey } }))).toMatchObject(blocked('someone holds a key to it'));
    // A token account opened for someone else, paid with this wallet's SOL.
    const theirs = world({ opens: BigInt(rent(165)), openedAs: { program: TOKEN_PROGRAM_ID, data: encodeTokenAccount(WSOL_MINT, STRANGER, 0n) } });
    expect(await refusal(theirs, splitBuy(theirs, 6n * SOL))).toMatchObject(blocked('it is a token account someone else holds'));
    // This wallet's token account, but one someone else can close (and so take its SOL), or spend from.
    const closable = world({ opens: BigInt(rent(165)), openedAs: { program: TOKEN_PROGRAM_ID, data: encodeTokenAccountWith(WSOL_MINT, ME, 0n, { closeAuthority: STRANGER }) } });
    expect(await refusal(closable, splitBuy(closable, 6n * SOL))).toMatchObject(blocked('someone else can close it and take its SOL'));
    const delegated = world({ opens: BigInt(rent(165)), openedAs: { program: TOKEN_PROGRAM_ID, data: encodeTokenAccountWith(WSOL_MINT, ME, 0n, { delegate: STRANGER, delegatedAmount: 1n }) } });
    expect(await refusal(delegated, splitBuy(delegated, 6n * SOL))).toMatchObject(blocked('someone else may move what it holds'));
    // Closable by this wallet itself: still its own.
    const ownClose = world({ opens: BigInt(rent(165)), openedAs: { program: TOKEN_PROGRAM_ID, data: encodeTokenAccountWith(WSOL_MINT, ME, 0n, { closeAuthority: ME }) } });
    expect(ok(await prepareSplitSwap(W(ownClose.chain), OPEN, splitBuy(ownClose, 6n * SOL))).simulated.opened?.find((o) => o.deposit > 0n)?.deposit).toBe(BigInt(rent(165)));
    // Pump.fun's account, but another wallet's: the address it opens for this wallet is the only one.
    const strangers = PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), STRANGER.toBuffer()], PUMP_AMM)[0];
    const other = world({ opens: PUMP_DEPOSIT });
    expect(await refusal(other, splitBuy(other, 6n * SOL, { ix: { route: strangers } }))).toMatchObject(blocked('it is not your account at that program'));
    // A program this site does not know: whose account it keeps cannot be told.
    const UNKNOWN = Keypair.generate().publicKey;
    const unknown = world({ opens: PUMP_DEPOSIT, openedAs: { program: UNKNOWN } });
    const itsAccount = PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), ME.toBuffer()], UNKNOWN)[0];
    expect(await refusal(unknown, splitBuy(unknown, 6n * SOL, { ix: { route: itsAccount } }))).toMatchObject(blocked('this site does not know whose account that program keeps'));
    // The same, held by this wallet: its own account, a deposit.
    const own = world({ opens: BigInt(rent(165)), openedAs: { program: TOKEN_PROGRAM_ID, data: encodeTokenAccount(WSOL_MINT, ME, 0n) } });
    expect(ok(await prepareSplitSwap(W(own.chain), OPEN, splitBuy(own, 6n * SOL))).simulated.opened?.find((o) => o.deposit > 0n)?.deposit).toBe(BigInt(rent(165)));
  });

  it('is held to its account’s rent: a lamport more is SOL paid away', async () => {
    const w = world({ opens: PUMP_DEPOSIT + 1n });
    expect(await refusal(w, splitBuy(w, 6n * SOL))).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows a new account taking more SOL than its rent.' });
    // Exactly its rent passes, at the rent per byte read while preparing.
    const exact = world({ opens: PUMP_DEPOSIT });
    const p = ok(await prepareSplitSwap(W(exact.chain), OPEN, splitBuy(exact, 6n * SOL)));
    expect(p.check.expect.rentPerByte).toBe(BigInt(rent(165)) / 293n);
  });

  it('a split whose route opens nothing takes no deposit and has no ceiling for one', async () => {
    const w = world();
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL)));
    expect(p.simulated.opened?.every((o) => o.deposit === 0n)).toBe(true);
    expect(p.fees.newAccountRentLamports).toBe(0n);
    expect(p.check.expect.maxOpened).toBe(0n);
  });
});

// CodeRabbit, 9th review: what a venue on the route opens hangs on the chain, not only on
// the signed bytes. A split the wallet signed exactly as it was built is tested once more
// just before it is sent, against the chain as it is then, and held to what the review showed.
describe('signed as it was built, a split is tested once more just before it is sent', () => {
  const PUMP_DEPOSIT = BigInt(rent(137));
  const wallet: TxSigner = {
    publicKey: ME,
    signTransaction: async () => {
      throw new Error('a split is version 1 only');
    },
    signV1: async (bytes) => signV1WithKeypairs(bytes, [WALLET]),
  };
  const deps = { sleep: async () => {}, intervalMs: 1 };
  const prepared = async (w: World) => {
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL)));
    w.chain.calls = [];
    return p;
  };
  const notSent = (message: string | RegExp) => ({ status: 'not-sent', stage: 'sign', message: typeof message === 'string' ? message : expect.stringMatching(message) });

  it('the chain as it was: tested once, then sent', async () => {
    const w = world({ opens: PUMP_DEPOSIT });
    const p = await prepared(w);
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toMatchObject({ status: 'confirmed' });
    expect(w.chain.calls.filter((c) => c === 'simulateTransaction')).toHaveLength(1);
    expect(w.chain.calls.indexOf('simulateTransaction')).toBeLessThan(w.chain.calls.indexOf('sendRawTransaction'));
  });

  it('a route that would now open an account the review did not show: nothing is sent', async () => {
    const w = world();
    const p = await prepared(w);
    expect(p.check.expect.maxOpened).toBe(0n);
    w.chain.simulate = splitSimulator(OUTSIDE_BUY, PUMP_DEPOSIT);
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual(
      notSent('Blocked just before sending: the simulation shows new accounts taking more SOL than this screen says. Nothing was sent.'),
    );
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  it('one that would now fail, or that cannot be tested, is not sent either', async () => {
    const fails = world({ opens: PUMP_DEPOSIT });
    const p = await prepared(fails);
    fails.chain.simulate = splitSimulator((y) => OUTSIDE_BUY(y) / 2n, PUMP_DEPOSIT);
    expect(await submitPrepared(W(fails.chain), wallet, p, deps)).toEqual(notSent(/^Tested again just before sending, this no longer works: .+ Nothing was sent\.$/));
    expect(fails.chain.calls).not.toContain('sendRawTransaction');

    const unread = world({ opens: PUMP_DEPOSIT });
    const q = await prepared(unread);
    unread.chain.simulate = () => ({ err: null, logs: [], unitsConsumed: 1, accounts: [] });
    expect(await submitPrepared(W(unread.chain), wallet, q, deps)).toEqual(notSent(/^The test just before sending could not confirm this: .+\. Nothing was sent\.$/));
    expect(unread.chain.calls).not.toContain('sendRawTransaction');

    const down = world({ opens: PUMP_DEPOSIT });
    const r = await prepared(down);
    down.chain.simulate = () => {
      throw new Error('503');
    };
    expect(await submitPrepared(W(down.chain), wallet, r, deps)).toEqual(notSent('Could not test this again just before sending (503), so nothing was sent.'));
    expect(down.chain.calls).not.toContain('sendRawTransaction');
  });

  it('a blockhash the network no longer knows reads as signing that took too long, as the send itself would say', async () => {
    const w = world({ opens: PUMP_DEPOSIT });
    const p = await prepared(w);
    w.chain.simulate = () => ({ err: 'BlockhashNotFound', logs: [], unitsConsumed: 0 });
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual(
      notSent('The network refused this before sending it: It most likely took too long to sign, so it ran out of time. Start over to make a new one. Nothing was sent.'),
    );
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });
});

// CodeRabbit, 10th review: the test just before sending measured the run against the wallet
// as it was read for the review. SOL the wallet spent or received while it was signing is not
// the split's, so the wallet is read again just before that test; and when something the
// limits were worked out from has changed (an account opened, closed or topped up), the split
// is not sent and has to be built again.
describe('the test just before sending starts from the wallet as it is then', () => {
  const wallet: TxSigner = {
    publicKey: ME,
    signTransaction: async () => {
      throw new Error('a split is version 1 only');
    },
    signV1: async (bytes) => signV1WithKeypairs(bytes, [WALLET]),
  };
  const deps = { sleep: async () => {}, intervalMs: 1 };
  const prepared = async (w: World) => {
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL)));
    w.chain.calls = [];
    return p;
  };
  /** From now on the run takes `lamports` more SOL from the wallet than it did for the review. */
  const takesMore = (w: World, lamports: number) => {
    const before = w.chain.simulate;
    w.chain.simulate = (v, config, c) => {
      const r = before(v, config, c);
      const [me, ...rest] = r.accounts ?? [];
      return me ? { ...r, accounts: [{ ...me, lamports: me.lamports - lamports }, ...rest] } : r;
    };
  };
  const MOVED = 'An account this uses changed after the review (it was opened, closed or topped up), so it cannot be held to what the review showed. Nothing was sent. Start over to build it again.';

  it('SOL the wallet spent elsewhere while signing is not counted as the split’s: it is sent', async () => {
    const w = world();
    const p = await prepared(w);
    w.chain.fund(ME, Number(20n * SOL - SOL / 10n));
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toMatchObject({ status: 'confirmed' });
  });

  it('SOL the wallet received while signing does not hide SOL the split would now take: nothing is sent', async () => {
    const w = world();
    const p = await prepared(w);
    w.chain.fund(ME, Number(21n * SOL));
    takesMore(w, Number(SOL / 2n));
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({
      status: 'not-sent',
      stage: 'sign',
      message: 'Blocked just before sending: the simulation shows more SOL leaving your wallet than this screen says. Nothing was sent.',
    });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  it('tokens that arrived while signing are only a balance: it is sent', async () => {
    const w = world();
    const p = await prepared(w);
    w.chain.tokenAccount(w.tokenAta, w.mint, ME, 2_500_000n * TOK);
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toMatchObject({ status: 'confirmed' });
    // Wrapped SOL that arrived in an account the wallet already had: its SOL rises with its
    // balance, so the SOL above the balance, which the limits count, is as it was.
    const held = world();
    const reserve = { native: { reserve: BigInt(rent(165)) } };
    held.chain.tokenAccount(held.wsolAta, WSOL_MINT, ME, SOL, reserve);
    const q = await prepared(held);
    held.chain.tokenAccount(held.wsolAta, WSOL_MINT, ME, 2n * SOL, reserve);
    expect(await submitPrepared(W(held.chain), wallet, q, deps)).toMatchObject({ status: 'confirmed' });
  });

  it('an account opened, closed or topped up since the review: not tested against the old limits, not sent', async () => {
    // The wallet's token account closed.
    const closed = world();
    const p = await prepared(closed);
    closed.chain.accounts.delete(closed.tokenAta.toBase58());
    expect(await submitPrepared(W(closed.chain), wallet, p, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: MOVED });
    expect(closed.chain.calls).not.toContain('simulateTransaction');
    expect(closed.chain.calls).not.toContain('sendRawTransaction');
    // Its wrapped-SOL account opened.
    const opened = world();
    const q = await prepared(opened);
    opened.chain.tokenAccount(opened.wsolAta, WSOL_MINT, ME, 0n, { native: { reserve: BigInt(rent(165)) } });
    expect(await submitPrepared(W(opened.chain), wallet, q, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: MOVED });
    expect(opened.chain.calls).not.toContain('sendRawTransaction');
    // SOL someone sent to its address, where no account is yet: opening it there now costs less.
    const topped = world();
    const r = await prepared(topped);
    topped.chain.fund(topped.wsolAta, 1_000_000);
    expect(await submitPrepared(W(topped.chain), wallet, r, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: MOVED });
    expect(topped.chain.calls).not.toContain('sendRawTransaction');
    // An account opened where only SOL sat, holding that same SOL: an account now, where the review opened one.
    const bare = world();
    bare.chain.fund(bare.tokenAta, rent(165));
    const t = await prepared(bare);
    bare.chain.tokenAccount(bare.tokenAta, bare.mint, ME, 0n);
    expect(await submitPrepared(W(bare.chain), wallet, t, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: MOVED });
    expect(bare.chain.calls).not.toContain('sendRawTransaction');
  });

  it('a wallet that cannot be read again is not sent either', async () => {
    const w = world();
    const p = await prepared(w);
    w.chain.getMultipleAccountsInfo = async () => {
      throw new Error('503');
    };
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({
      status: 'not-sent',
      stage: 'sign',
      message: 'Could not test this again just before sending (503), so nothing was sent.',
    });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  // CodeRabbit, 11th review: the wallet was read in one call and the run made in another, so
  // SOL that reached the wallet between the two still counted as the split's. A run is now
  // measured only against a read from the block it ran on.
  it('SOL that reaches the wallet between its read and the run does not hide SOL the split would now take: read again on the run’s block, it is not sent', async () => {
    const w = world();
    const p = await prepared(w);
    takesMore(w, Number(SOL / 2n));
    betweenReadAndRun(w.chain, () => w.chain.fund(ME, Number(20n * SOL + SOL / 2n)));
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({
      status: 'not-sent',
      stage: 'sign',
      message: 'Blocked just before sending: the simulation shows more SOL leaving your wallet than this screen says. Nothing was sent.',
    });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  it('with the run as reviewed, SOL arriving between the read and the run is only a balance: it is sent', async () => {
    const w = world();
    const p = await prepared(w);
    betweenReadAndRun(w.chain, () => w.chain.fund(ME, Number(20n * SOL + SOL / 2n)));
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toMatchObject({ status: 'confirmed' });
  });

  it('a read and a run that never come from one block are not measured: not sent', async () => {
    const w = world();
    const p = await prepared(w);
    everyCallANewBlock(w.chain);
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: `The test just before sending could not confirm this: ${NEVER_ONE_BLOCK}. Nothing was sent.` });
    expect(w.chain.calls.filter((c) => c === 'simulateTransaction')).toHaveLength(4);
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  it('answers that name no block cannot be put on one: not sent', async () => {
    const w = world();
    const p = await prepared(w);
    namesNoBlock(w.chain);
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: `The test just before sending could not confirm this: ${NEVER_ONE_BLOCK}. Nothing was sent.` });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });

  it('an account topped up between the read and the run: the read taken again is held to the review too, not sent', async () => {
    const w = world();
    const p = await prepared(w);
    betweenReadAndRun(w.chain, () => w.chain.fund(w.wsolAta, 1_000_000));
    expect(await submitPrepared(W(w.chain), wallet, p, deps)).toEqual({ status: 'not-sent', stage: 'sign', message: MOVED });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
  });
});

/** Just before the first run that reads balances back, `then` happens and the chain moves on a block: the read before it saw neither. */
function betweenReadAndRun(c: FakeChain, then: () => void) {
  const run = c.simulateTransaction;
  let first = true;
  c.simulateTransaction = async (...a: Parameters<FakeChain['simulateTransaction']>) => {
    if (first && a[1]?.accounts) {
      first = false;
      then();
      c.slot += 1;
    }
    return run(...a);
  };
}

/** Every read and every run lands on a block of its own. */
function everyCallANewBlock(c: FakeChain) {
  const read = c.getMultipleAccountsInfoAndContext;
  const run = c.simulateTransaction;
  c.getMultipleAccountsInfoAndContext = async (...a: Parameters<FakeChain['getMultipleAccountsInfoAndContext']>) => {
    c.slot += 1;
    return read(...a);
  };
  c.simulateTransaction = async (...a: Parameters<FakeChain['simulateTransaction']>) => {
    c.slot += 1;
    return run(...a);
  };
}

/** The node answers without saying which block it read or ran on. */
function namesNoBlock(c: FakeChain) {
  const read = c.getMultipleAccountsInfoAndContext;
  const run = c.simulateTransaction;
  c.getMultipleAccountsInfoAndContext = async (...a: Parameters<FakeChain['getMultipleAccountsInfoAndContext']>) =>
    ({ value: (await read(...a)).value }) as unknown as Awaited<ReturnType<typeof read>>;
  c.simulateTransaction = async (...a: Parameters<FakeChain['simulateTransaction']>) =>
    ({ value: (await run(...a)).value }) as unknown as Awaited<ReturnType<typeof run>>;
}

const NEVER_ONE_BLOCK = 'the network kept moving between reading your wallet and testing this';

describe('the review measures its run against the wallet as it was on the block the run used', () => {
  it('SOL that reaches the wallet while the review is prepared is not counted as the split’s', async () => {
    const clean = world();
    const q = ok(await prepareSplitSwap(W(clean.chain), OPEN, splitBuy(clean, 6n * SOL)));
    const w = world();
    betweenReadAndRun(w.chain, () => w.chain.fund(ME, Number(20n * SOL + SOL / 2n)));
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL)));
    expect(p.simulated.signerLamportsDelta).toBe(q.simulated.signerLamportsDelta);
    expect(p.check.pre.signerLamports).toBe(20n * SOL + SOL / 2n);
  });

  it('a read and a run that never come from one block: no review, ask again', async () => {
    const w = world();
    everyCallANewBlock(w.chain);
    expect(await refusal(w, splitBuy(w, 6n * SOL))).toEqual({
      status: 'not-sent',
      stage: 'simulate',
      message: `The safety check could not confirm this: ${NEVER_ONE_BLOCK}.`,
      retry: true,
    });
  });
});

describe('a sell for SOL, cut between our pool and the aggregator', () => {
  it('pays both legs into the wrapped-SOL account and unwraps it once', async () => {
    const w = world({ venue: OUTSIDE_SELL });
    const amountIn = 1_200_000n * TOK;
    const own = (x: bigint) => poolOut(x, TOKEN_RESERVE, COIN_RESERVE);
    const plan = bestSplit(amountIn, own, OUTSIDE_SELL)!;
    expect(plan).not.toBeNull();
    const otherIn = amountIn - plan.ownIn;
    const quote = { inputMint: w.mint.toBase58(), outputMint: WSOL_MINT.toBase58(), inAmount: String(otherIn), outAmount: String(OUTSIDE_SELL(otherIn)), slippageBps: Number(SLIPPAGE) };
    const a: SplitSwapArgs = {
      owner: ME, txVersion: 1, pool: w.pool.address, inputMint: w.mint, outputMint: WSOL_MINT, amountIn, ownIn: plan.ownIn, slippageBps: SLIPPAGE, rangeOnly: 0n,
      aggregator: {
        leg: { quote, feeBps: FEE_BPS, feeAccount: FEE_ACCOUNT.toBase58() },
        ix: aggregatorIx({ source: w.tokenAta, destination: w.wsolAta, inputMint: w.mint, outputMint: WSOL_MINT, inAmount: otherIn, quotedOut: BigInt(quote.outAmount) }),
        label: 'Jupiter', via: ['Orca'], whole: OUTSIDE_SELL(amountIn),
      },
    };
    const p = ok(await prepareSplitSwap(W(w.chain), OPEN, a));
    expect(p.steps.map((x) => x.kind)).toEqual(['create-token-account', 'pool-swap', 'aggregator-swap', 'close-wsol']);
    const s = summaryOf(p);
    expect(s.own.amountIn + s.aggregator.amountIn).toBe(amountIn);
    expect(p.simulated.signerLamportsDelta > s.own.minimumAmountOut + s.aggregator.minimumAmountOut).toBe(true);
  });
});

describe('the checker reads the aggregator leg out of the bytes', () => {
  const prepared = async () => {
    const w = world();
    return { w, p: ok(await prepareSplitSwap(W(w.chain), OPEN, splitBuy(w, 6n * SOL))) };
  };
  const legIndex = (ixs: TransactionInstruction[]) => ixs.findIndex((i) => i.programId.equals(JUP));

  it('passes the prepared transaction itself', async () => {
    const { p } = await prepared();
    expect(decodeAgain(p, instructionsOf(p)).ok).toBe(true);
  });

  it('refuses the leg paying a stranger', async () => {
    const { p } = await prepared();
    const ixs = instructionsOf(p);
    const leg = ixs[legIndex(ixs)]!;
    ixs[legIndex(ixs)] = new TransactionInstruction({ programId: JUP, data: leg.data, keys: leg.keys.map((k, i) => (i === 2 ? { ...k, pubkey: associatedTokenAddress(new PublicKey(p.check.intent.kind === 'split-swap' ? (p.check.intent as { aggregator: AggregatorLeg }).aggregator.quote.outputMint : ''), STRANGER) } : k)) });
    const r = decodeAgain(p, ixs);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/pays into an account that is not yours/);
  });

  it('refuses a second leg, and a leg before our pool’s swap', async () => {
    const { p } = await prepared();
    const ixs = instructionsOf(p);
    const leg = ixs[legIndex(ixs)]!;
    const twice = [...ixs.slice(0, legIndex(ixs) + 1), leg, ...ixs.slice(legIndex(ixs) + 1)];
    const r2 = decodeAgain(p, twice);
    expect(!r2.ok && r2.reason).toMatch(/exactly one swap through the aggregator/);
    const pool = ixs.findIndex((i) => i.programId.equals(CPSWAP));
    const swapped = [...ixs];
    [swapped[pool], swapped[legIndex(ixs)]] = [swapped[legIndex(ixs)]!, swapped[pool]!];
    const r3 = decodeAgain(p, swapped);
    expect(!r3.ok && r3.reason).toMatch(/through the aggregator before our pool/);
  });

  it('refuses the aggregator in a swap that is not a split', async () => {
    const { p } = await prepared();
    const r = decodeAgain(p, instructionsOf(p), { ...(p.check.intent as SwapIntent), kind: 'venue-swap', aggregator: undefined });
    expect(!r.ok && r.reason).toMatch(/calls a program this page never uses/);
  });

  it('refuses a leg that sells more than it was quoted for', async () => {
    const { p } = await prepared();
    const ixs = instructionsOf(p);
    const leg = ixs[legIndex(ixs)]!;
    const data = Buffer.from(leg.data);
    data.writeBigUInt64LE(data.readBigUInt64LE(8) + 1n, 8);
    ixs[legIndex(ixs)] = new TransactionInstruction({ programId: JUP, keys: leg.keys, data });
    const r = decodeAgain(p, ixs);
    expect(!r.ok && r.reason).toMatch(/sells a different amount/);
  });
});
