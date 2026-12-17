// @vitest-environment node
//
// Every prepare* function against a fake chain whose simulation we control. What is
// pinned: the simulate-first rule (a failed simulation never reaches a wallet, and
// says why in the failing program's own words), the balance check (a simulation
// that drains more than the screen says is BLOCKED), the compute limit and capped
// priority fee, and that the summary equals what the bytes encode.
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, WSOL_MINT, globalPda, poolStatePda } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import { quoteBuyOnCurve, quoteSellOnCurve } from '../curve/math';
import { readCurve, type CurveAccount } from '../curve/read';
import { quoteOwnPool, readPoolAt } from '../../../solana/cpswap/read';
import type { LaunchPool } from '../discover/pool';
import { MAX_OWN_PRIORITY_LAMPORTS } from './budget';
import { CP_CREATE_POOL_FEE_RECEIVER, launchIndexAddress, readWriteGate } from './config';
import { prepareMigrate } from './graduate';
import { LAUNCH_TERMS_CHANGED, METADATA_URI_MAX_BYTES, prepareCreateLaunch, quoteOpeningBuy } from './launch';
import { BAYLA_MINT, WORKSHOP_BAYLA_ACCOUNT, WORKSHOP_WALLET, baylaAccountOf } from './plant';
import { preparePoolSwap } from './poolSwap';
import { SOL_QUOTE, withdrawOnlyRefusal } from '../../../solana/lp/quotes';
import { whileDelisted } from '../../../solana/lp/delisted.fixture';
import { TX_SIZE_LIMIT, checkEffect, rentPerByteOf, simulatedEffect } from './prepare';
import { prepareCurveBuy, prepareCurveSell, priceImpactBps } from './trade';
import {
  AMM_CONFIG,
  CPSWAP,
  FakeChain,
  LAUNCH,
  VAULT,
  addLaunchPool,
  addPlantAccounts,
  encodeGlobal,
  cfgLocal,
  freshCurve,
  globalValue,
  legacyTx,
  plantMoved,
  rent,
  setClock,
  FIXTURE_CHAIN_NOW,
} from './testkit.fixture';
import type { OpenGate, Prepared, WriteRpc } from './types';

/** The fake answers every call the write path makes; Connection’s overloads are not worth re-typing. */
const W = (c: FakeChain) => c as unknown as WriteRpc;
import { cpPermissionPda, migrationAuthorityPda } from '../curve/program';

const ME = Keypair.generate().publicKey;
const CREATOR = Keypair.generate().publicKey;
const MINT = Keypair.generate().publicKey;
const ATA = associatedTokenAddress(MINT, ME);
const TOKEN_RENT = rent(165);
const SOL = 1_000_000_000;

async function setup(opts: { paused?: boolean; curve?: ReturnType<typeof freshCurve>; curveLamports?: bigint } = {}) {
  const chain = FakeChain.healthy(globalValue({ paused: opts.paused ?? false }));
  chain.set(cpPermissionPda(migrationAuthorityPda(LAUNCH), CPSWAP), { lamports: 1, owner: CPSWAP, data: new Uint8Array(8) });
  chain.tokenAccount(CP_CREATE_POOL_FEE_RECEIVER, WSOL_MINT, VAULT, 0n);
  chain.fund(ME, 10 * SOL);
  // ME holds 250,000 $BAYLA, and the Workshop's account is there: a launch can plant.
  addPlantAccounts(chain, ME);
  chain.addCurve(opts.curve ?? freshCurve(MINT, CREATOR), opts.curveLamports);
  const gate = (await readWriteGate(chain, cfgLocal)) as OpenGate;
  expect(gate.kind).toBe('open');
  const c = await readCurve(chain, MINT, LAUNCH);
  if (c.kind !== 'ok') throw new Error('curve fixture');
  chain.calls = [];
  return { chain, gate, curve: c.value as CurveAccount };
}

type Changes = Parameters<FakeChain['post']>[1];

/** Simulation that succeeds, reporting `changes` for whatever balances it is asked about. */
function simulating(chain: FakeChain, changes: Changes, units = 60_000) {
  chain.simulate = (_vtx, config) => ({
    err: null,
    logs: ['Program log: ok'],
    unitsConsumed: units,
    ...(config?.accounts ? { accounts: chain.post(config.accounts.addresses, changes) } : {}),
  });
}

const ok = (p: Prepared) => {
  if (!p.ok) throw new Error(`expected prepared, got: ${p.outcome.message}`);
  return p.prepared;
};

describe('curve buy', () => {
  it('builds [limit, price, create-ATA, buy], limit from the simulation, priority capped, summary from the bytes', async () => {
    const { chain, gate, curve } = await setup();
    const lamportsIn = 300_000_000n;
    const q = quoteBuyOnCurve(curve.curve, lamportsIn, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(Number(lamportsIn) + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn, slippageBps: 100n }));

    expect(legacyTx(p).instructions).toHaveLength(4);
    expect(p.steps.map((s) => s.kind)).toEqual(['compute-limit', 'compute-price', 'create-token-account', 'curve-buy']);
    expect(p.steps[0]).toEqual({ kind: 'compute-limit', units: 69_000 }); // ceil(60,000 × 1.15)
    expect(p.steps[1]).toEqual({ kind: 'compute-price', microLamports: 10_000n }); // p75 of [0,0,10k,20k]
    expect(p.fees.priorityLamports).toBe(690n);
    expect(p.fees.priorityLamports).toBeLessThanOrEqual(MAX_OWN_PRIORITY_LAMPORTS);
    expect(p.fees.baseLamports).toBe(5_000n);
    expect(p.fees.newAccountRentLamports).toBe(BigInt(TOKEN_RENT));
    expect(p.summary.kind).toBe('buy');
    if (p.summary.kind !== 'buy') return;
    expect(p.summary.minTokensOut).toBe((q.value.tokensOut * 9_900n) / 10_000n);
    expect(p.summary.minTokensOut).toBeGreaterThan(0n);
    expect(p.summary.feeSplit).toEqual({ total: q.value.feeLamports, creator: q.value.feeLamports / 2n, platform: q.value.feeLamports - q.value.feeLamports / 2n });
    expect(p.simulated.signerLamportsDelta).toBe(-(lamportsIn + BigInt(TOKEN_RENT)));
    expect(legacyTx(p).feePayer?.equals(ME)).toBe(true);
    // Two simulations: one to size it, one of the final bytes.
    expect(chain.simulateCalls).toHaveLength(2);
  });

  it('BLOCKS when the simulation shows more SOL leaving than the screen says', async () => {
    const { chain, gate, curve } = await setup();
    const q = quoteBuyOnCurve(curve.curve, 300_000_000n, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(300_000_000 + TOKEN_RENT + 50_000_000) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome).toMatchObject({ stage: 'simulate', message: expect.stringMatching(/more SOL leaving/) });
  });

  it('BLOCKS when the simulation shows fewer tokens than the minimum', async () => {
    const { chain, gate, curve } = await setup();
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(300_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: 1n, mint: MINT, owner: ME },
    });
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/different token amount/);
  });

  it('a failed simulation stops before any wallet, in the failing program’s own words', async () => {
    const { chain, gate, curve } = await setup();
    chain.simulate = () => ({
      err: { InstructionError: [3, { Custom: 6007 }] },
      logs: [
        `Program ${LAUNCH.toBase58()} invoke [1]`,
        'Program log: AnchorError occurred. Error Code: SlippageExceeded. Error Number: 6007.',
        `Program ${LAUNCH.toBase58()} failed: custom program error: 0x1777`,
      ],
    });
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.outcome.stage).toBe('simulate');
    expect(r.outcome.message).toMatch(/price moved past your limit/);
    expect(r.outcome.logs?.length).toBe(3);
    expect(chain.calls).not.toContain('sendRawTransaction');
  });

  it('a test run that could not run, a node behind on blockhashes, or an answer without the balances asked for is a read that failed, not a refusal', async () => {
    const { chain, gate, curve } = await setup();
    const buy = () => prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
    const notSent = async () => {
      const r = await buy();
      if (r.ok) throw new Error('prepared');
      return r.outcome;
    };
    chain.simulate = () => { throw new Error('HTTP 502'); };
    expect(await notSent()).toMatchObject({ stage: 'simulate', retry: true });
    chain.simulate = () => ({ err: 'BlockhashNotFound', logs: [] });
    expect(await notSent()).toMatchObject({ stage: 'simulate', retry: true });
    chain.simulate = () => ({ err: null, logs: [], unitsConsumed: 50_000 });
    expect(await notSent()).toMatchObject({ stage: 'simulate', retry: true });
    // A program that refused is a verdict.
    chain.simulate = () => ({ err: { InstructionError: [3, { Custom: 6007 }] }, logs: [] });
    expect((await notSent()).retry).toBeUndefined();
  });

  it('the second test run (of the final bytes) and the reads before the first are reads that failed too', async () => {
    const { chain, gate, curve } = await setup();
    const notSent = async () => {
      const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
      if (r.ok) throw new Error('prepared');
      return r.outcome;
    };
    const base = chain.simulate;
    const secondFails: (() => ReturnType<typeof base>)[] = [() => { throw new Error('HTTP 502'); }, () => ({ err: 'BlockhashNotFound', logs: [] })];
    for (const second of secondFails) {
      let n = 0;
      chain.simulate = (v, c, ch) => ((n += 1) === 2 ? second() : base(v, c, ch));
      expect(await notSent()).toMatchObject({ stage: 'simulate', retry: true });
      expect(n).toBe(2);
    }
    chain.simulate = base;
    chain.getLatestBlockhash = async () => { throw new Error('HTTP 429'); };
    expect(await notSent()).toMatchObject({ stage: 'build', retry: true });
  });

  it('refuses while paused, an over-5% price limit, and a zero price limit', async () => {
    const paused = await setup({ paused: true });
    let r = await prepareCurveBuy(W(paused.chain), paused.gate, { trader: ME, mint: MINT, curve: paused.curve, lamportsIn: 1n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/paused.*Selling still works/);
    const { chain, gate, curve } = await setup();
    r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: SOL_n(), slippageBps: 501n });
    expect(!r.ok && r.outcome.message).toMatch(/at most 5%/);
    r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: SOL_n(), slippageBps: 0n });
    expect(!r.ok && r.outcome.message).toMatch(/above 0%/);
    expect(chain.simulateCalls).toHaveLength(0);
  });

  it('a priority-fee read failure falls back to 0 and says so', async () => {
    const { chain, gate, curve } = await setup();
    chain.fees = new Error('down');
    const q = quoteBuyOnCurve(curve.curve, 300_000_000n, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(300_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n }));
    expect(p.fees.priorityFeeRead).toBe(false);
    expect(p.fees.priorityLamports).toBe(0n);
  });

  it('recent fees far above the cap are capped at 0.001 SOL', async () => {
    const { chain, gate, curve } = await setup();
    chain.fees = [1e12, 1e12, 1e12, 1e12];
    const q = quoteBuyOnCurve(curve.curve, 300_000_000n, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(300_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n }));
    expect(p.fees.priorityLamports).toBeLessThanOrEqual(MAX_OWN_PRIORITY_LAMPORTS);
    expect(p.fees.priorityLamports).toBeGreaterThan(MAX_OWN_PRIORITY_LAMPORTS - 100n);
  });

  // F1: the page hands in the curve it loaded, possibly minutes ago. The quote and
  // the minimum must come from the curve as the chain has it now.
  it('quotes a buy from the curve as it is NOW, not from the copy the page loaded', async () => {
    const { chain, gate, curve } = await setup();
    const moved = { ...curve.curve, realSolReserves: 400_000_000n, realTokenReserves: curve.curve.realTokenReserves - 120_000_000_000_000n };
    chain.addCurve(moved);
    const now = quoteBuyOnCurve(moved, 100_000_000n, { now: curve.chainNow });
    const stale = quoteBuyOnCurve(curve.curve, 100_000_000n, { now: curve.chainNow });
    if (!now.ok || !stale.ok) throw new Error('quote');
    expect(now.value.tokensOut).toBeLessThan(stale.value.tokensOut);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(100_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: now.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 100_000_000n, slippageBps: 100n }));
    if (p.summary.kind !== 'buy') throw new Error('kind');
    expect(p.summary.minTokensOut).toBe((now.value.tokensOut * 9_900n) / 10_000n);
    expect(p.summary.quote.tokensOut).toBe(now.value.tokensOut);
  });

  it('a curve that cannot be read again stops the buy before anything is simulated', async () => {
    const { chain, gate, curve } = await setup();
    chain.getAccountInfo = async () => {
      throw new Error('rpc down');
    };
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 100_000_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/Could not read the curve/);
    expect(chain.simulateCalls).toHaveLength(0);
  });

  // F2: the program takes min(max_lamports_in, what is left to the target) when it
  // RUNS. Signed for the typed amount, a sell landing first lets it take more than
  // the review's "at most".
  it('a buy that fills the curve is SIGNED for what the curve can take, not the amount typed', async () => {
    const base = freshCurve(MINT, CREATOR);
    const nearFull = { ...base, realSolReserves: 1_000_000_000n, realTokenReserves: base.realTokenReserves - 300_000_000_000_000n };
    const { chain, gate, curve } = await setup({ curve: nearFull });
    const q = quoteBuyOnCurve(curve.curve, SOL_n(), { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    expect(q.value.capped).toBe(true);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(Number(q.value.lamportsIn) + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: SOL_n(), slippageBps: 100n }));
    const step = p.steps.find((s) => s.kind === 'curve-buy');
    expect(step && step.kind === 'curve-buy' && step.maxLamportsIn).toBe(q.value.lamportsIn);
    if (p.summary.kind !== 'buy') throw new Error('kind');
    expect(p.summary).toMatchObject({ fillsCurve: true, maxLamportsIn: q.value.lamportsIn, requestedLamports: SOL_n() });
    expect(p.check.expect.maxSolOut).toBe(q.value.lamportsIn + BigInt(TOKEN_RENT));

    // A simulation that takes the whole typed amount is outside what the screen says.
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(Number(SOL_n()) + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: SOL_n(), slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/more SOL leaving/);
  });
});

function SOL_n() {
  return 1_000_000_000n;
}

describe('curve sell', () => {
  it('quotes WITH the rent floor, stays open while paused, and prepares when exactly the tokens sold leave', async () => {
    const bought = freshCurve(MINT, CREATOR);
    const curveState = { ...bought, realSolReserves: 500_000_000n, realTokenReserves: bought.realTokenReserves - 100_000_000_000_000n };
    const { chain, gate, curve } = await setup({ paused: true, curve: curveState });
    chain.tokenAccount(ATA, MINT, ME, 10_000_000_000_000n);
    const tokensIn = 5_000_000_000_000n;
    const floor = BigInt(rent(187));
    const q = quoteSellOnCurve(curve.curve, tokensIn, 0n, { curveAccountLamports: curve.lamports, rentExemptLamports: floor });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: Number(q.value.lamportsOut) },
      [ATA.toBase58()]: { tokenAmount: 5_000_000_000_000n, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveSell(W(chain), gate, { trader: ME, mint: MINT, curve, curveRentFloor: floor, tokensIn, slippageBps: 100n }));
    expect(p.summary.kind).toBe('sell');
    if (p.summary.kind !== 'sell') return;
    expect(p.summary.minLamportsOut).toBe((q.value.lamportsOut * 9_900n) / 10_000n);
    expect(p.steps.map((s) => s.kind)).toEqual(['compute-limit', 'compute-price', 'curve-sell']);
  });

  it('BLOCKS a simulation that takes more tokens than the sell says', async () => {
    const bought = freshCurve(MINT, CREATOR);
    const { chain, gate, curve } = await setup({ curve: { ...bought, realSolReserves: 500_000_000n, realTokenReserves: bought.realTokenReserves - 100_000_000_000_000n } });
    chain.tokenAccount(ATA, MINT, ME, 10_000_000_000_000n);
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: 50_000_000 }, [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME } });
    const r = await prepareCurveSell(W(chain), gate, { trader: ME, mint: MINT, curve, curveRentFloor: BigInt(rent(187)), tokensIn: 5_000_000_000_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/different token amount/);
  });

  // The balance is read a slot or more before the test run, and anyone who holds the token
  // can send one unit in between. A row that allowed only the exact change let that block
  // every Review of a sale. What protects the seller stays: no more may leave than the sale says.
  it('a token a stranger sends between the balance read and the test run does not block the sale; one more leaving than the sale says still does', async () => {
    const bought = freshCurve(MINT, CREATOR);
    const curveState = { ...bought, realSolReserves: 500_000_000n, realTokenReserves: bought.realTokenReserves - 100_000_000_000_000n };
    const held = 10_000_000_000_000n;
    const tokensIn = 5_000_000_000_000n;
    const floor = BigInt(rent(187));
    for (const [extra, prepares] of [[1n, true], [-1n, false]] as const) {
      const { chain, gate, curve } = await setup({ curve: curveState });
      chain.tokenAccount(ATA, MINT, ME, held);
      const q = quoteSellOnCurve(curve.curve, tokensIn, 0n, { curveAccountLamports: curve.lamports, rentExemptLamports: floor });
      if (!q.ok) throw new Error('quote');
      simulating(chain, {
        [ME.toBase58()]: { lamportsDelta: Number(q.value.lamportsOut) },
        [ATA.toBase58()]: { tokenAmount: held - tokensIn + extra, mint: MINT, owner: ME },
      });
      const r = await prepareCurveSell(W(chain), gate, { trader: ME, mint: MINT, curve, curveRentFloor: floor, tokensIn, slippageBps: 100n });
      expect(r.ok, `${extra}`).toBe(prepares);
      if (r.ok) expect(r.prepared.simulated.tokenDeltas[0]!.delta).toBe(extra - tokensIn);
      else expect(r.outcome).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows a different token amount than this screen says.' });
    }
  });

  it('quotes a sell from the curve as it is NOW (reserves and account balance), not the page copy', async () => {
    const bought = freshCurve(MINT, CREATOR);
    const atLoad = { ...bought, realSolReserves: 500_000_000n, realTokenReserves: bought.realTokenReserves - 100_000_000_000_000n };
    const { chain, gate, curve } = await setup({ curve: atLoad });
    const later = { ...atLoad, realSolReserves: 250_000_000n, realTokenReserves: atLoad.realTokenReserves + 30_000_000_000_000n };
    chain.addCurve(later);
    chain.tokenAccount(ATA, MINT, ME, 10_000_000_000_000n);
    const floor = BigInt(rent(187));
    const now = quoteSellOnCurve(later, 5_000_000_000_000n, 0n, { curveAccountLamports: floor + later.realSolReserves, rentExemptLamports: floor });
    if (!now.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: Number(now.value.lamportsOut) },
      [ATA.toBase58()]: { tokenAmount: 5_000_000_000_000n, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveSell(W(chain), gate, { trader: ME, mint: MINT, curve, curveRentFloor: floor, tokensIn: 5_000_000_000_000n, slippageBps: 100n }));
    if (p.summary.kind !== 'sell') throw new Error('kind');
    expect(p.summary.minLamportsOut).toBe((now.value.lamportsOut * 9_900n) / 10_000n);
  });

  it('a sell the curve cannot pay (rent floor) is refused before building', async () => {
    const { chain, gate, curve } = await setup();
    const r = await prepareCurveSell(W(chain), gate, { trader: ME, mint: MINT, curve, curveRentFloor: BigInt(rent(187)), tokensIn: 1_000_000_000n, slippageBps: 100n });
    expect(r.ok).toBe(false);
    expect(chain.simulateCalls).toHaveLength(0);
  });
});

describe('create', () => {
  // The largest details the encoder allows: name 32, symbol 10, link 80 bytes.
  const worst = { name: 'N'.repeat(32), symbol: 'S'.repeat(10), uri: `ipfs://${'b'.repeat(73)}` };
  /** The platform reserve create_launch pays at 369 bps of the fixture supply. */
  const reserveOf = (g = globalValue()) => (g.tokenTotalSupply * g.platformReserveBps) / 10_000n;
  /** What the program does to the treasury's token account: it receives the reserve, exactly. */
  const treasuryGets = (mint: PublicKey, amount = reserveOf()) => ({
    [associatedTokenAddress(mint, VAULT).toBase58()]: { tokenAmount: amount, mint, owner: VAULT },
  });
  /** Mint, curve, vault and treasury token account rent, and the token details. */
  const createRent = () => rent(82) + rent(187) + TOKEN_RENT + TOKEN_RENT + rent(607);

  it('one transaction, mint signs too, opening buy minimum = the quote EXACTLY, launch index trailing', async () => {
    const { chain, gate } = await setup();
    const mintKp = Keypair.generate();
    const lamportsIn = 50_000_000n;
    const q = quoteOpeningBuy(gate.global, lamportsIn);
    if (!q.ok) throw new Error('quote');
    const creatorAta = associatedTokenAddress(mintKp.publicKey, ME);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(createRent() + Number(lamportsIn) + TOKEN_RENT) },
      [creatorAta.toBase58()]: { tokenAmount: q.value.tokensOut, mint: mintKp.publicKey, owner: ME },
      ...treasuryGets(mintKp.publicKey),
      ...plantMoved(ME),
    }, 120_000);
    const p = ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst, openingBuy: { lamportsIn } }));
    expect(p.extraSigners).toEqual([mintKp]);
    expect(p.summary.kind).toBe('create');
    if (p.summary.kind !== 'create') return;
    expect(p.summary.openingBuy?.minTokensOut).toBe(q.value.tokensOut);
    expect(p.summary.name).toBe(worst.name);
    // 11 accounts (the reserve-at-create program), then the launch index.
    const launchIx = legacyTx(p).instructions.find((i) => i.programId.equals(LAUNCH) && i.keys.length === 12);
    expect(launchIx?.keys[8]?.pubkey.equals(VAULT)).toBe(true);
    expect(launchIx?.keys[9]?.pubkey.equals(associatedTokenAddress(mintKp.publicKey, VAULT))).toBe(true);
    expect(launchIx?.keys[10]?.pubkey.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(launchIx?.keys[11]?.pubkey.equals(launchIndexAddress(LAUNCH))).toBe(true);
  });

  // The opening buy runs inside create_launch, second 0 of the coin's opening minute,
  // so the program charges it the opening fee's start (owner, 2026-12-07): 50%.
  it("the opening buy is quoted at the opening fee's start, 50%, as create_launch charges it", async () => {
    const { gate } = await setup();
    const q = quoteOpeningBuy(gate.global, 1_000_000_000n);
    if (!q.ok) throw new Error(q.error);
    expect(gate.global.tradeFeeBps).toBeLessThan(5_000n);
    expect(q.value.feeBps).toBe(5_000n);
    expect(q.value.feeLamports).toBe(500_000_000n);
    expect(q.value.lamportsToCurve).toBe(500_000_000n);
  });

  // Reserve at create (owner decision 2026-09-26).
  it('the review carries the reserve, its receiver READ FROM CHAIN, and the treasury account rent read from the cluster', async () => {
    const { chain, gate } = await setup();
    const mintKp = Keypair.generate();
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: -createRent() }, ...treasuryGets(mintKp.publicKey), ...plantMoved(ME) });
    const p = ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst }));
    if (p.summary.kind !== 'create') throw new Error('kind');
    const treasuryToken = associatedTokenAddress(mintKp.publicKey, VAULT);
    expect(p.summary.platformReserve).toEqual({ amount: reserveOf(), bps: 369n, recipient: VAULT, treasuryToken });
    // rent(165) from getMinimumBalanceForRentExemption, never a constant in the code.
    expect(p.summary.treasuryAccountRent).toBe(BigInt(TOKEN_RENT));
    expect(p.fees.newAccountRentLamports).toBe(BigInt(rent(82) + rent(187) + 2 * TOKEN_RENT));
    expect(p.steps).toContainEqual({ kind: 'create-launch', mint: mintKp.publicKey, feeRecipient: VAULT, treasuryToken });
    // The test run proves the reserve lands in the treasury, and says whose tokens they are.
    expect(p.simulated.tokenDeltas).toContainEqual({ mint: mintKp.publicKey, account: treasuryToken, delta: reserveOf(), role: 'treasury' });
  });

  it('BLOCKS a test run in which the treasury receives anything but the reserve', async () => {
    for (const amount of [reserveOf() - 1n, reserveOf() + 1n, 0n]) {
      const { chain, gate } = await setup();
      const mintKp = Keypair.generate();
      simulating(chain, {
        [ME.toBase58()]: { lamportsDelta: -createRent() },
        ...(amount > 0n ? treasuryGets(mintKp.publicKey, amount) : {}),
        ...plantMoved(ME),
      });
      const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst });
      expect(!r.ok && r.outcome.message).toMatch(/different token amount/);
    }
  });

  it('a treasury token account that already exists costs the creator nothing, and says so', async () => {
    const { chain, gate } = await setup();
    const mintKp = Keypair.generate();
    chain.tokenAccount(associatedTokenAddress(mintKp.publicKey, VAULT), mintKp.publicKey, VAULT, 0n);
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: -(createRent() - TOKEN_RENT) }, ...treasuryGets(mintKp.publicKey), ...plantMoved(ME) });
    const p = ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst }));
    if (p.summary.kind !== 'create') throw new Error('kind');
    expect(p.summary.treasuryAccountRent).toBe(0n);
    expect(p.fees.newAccountRentLamports).toBe(BigInt(rent(82) + rent(187) + TOKEN_RENT));
  });

  // The treasury's own wallet launching: its token account and the treasury's are one
  // account, which receives the reserve AND the buy. Two exact checks on that one
  // account could never both pass, so it is refused up front, in plain words.
  it('the treasury wallet: an opening buy is refused before anything is simulated; no buy builds', async () => {
    const { chain, gate } = await setup();
    chain.fund(VAULT, 10 * SOL);
    addPlantAccounts(chain, VAULT);
    const mintKp = Keypair.generate();
    const q = quoteOpeningBuy(gate.global, 50_000_000n);
    if (!q.ok) throw new Error('quote');
    const same = associatedTokenAddress(mintKp.publicKey, VAULT);
    simulating(chain, {
      [VAULT.toBase58()]: { lamportsDelta: -(createRent() + 50_000_000) },
      [same.toBase58()]: { tokenAmount: reserveOf() + q.value.tokensOut, mint: mintKp.publicKey, owner: VAULT },
    });
    const r = await prepareCreateLaunch(W(chain), gate, { creator: VAULT, mint: mintKp, metadata: worst, openingBuy: { lamportsIn: 50_000_000n } });
    expect(!r.ok && r.outcome).toMatchObject({
      stage: 'build',
      message:
        'This wallet is the platform treasury, so an opening buy would land in the same token account as the platform reserve. Launch without an opening buy, then buy on the curve.',
    });
    expect(chain.simulateCalls).toHaveLength(0);
    const plain = Keypair.generate();
    simulating(chain, { [VAULT.toBase58()]: { lamportsDelta: -createRent() }, ...treasuryGets(plain.publicKey), ...plantMoved(VAULT) });
    ok(await prepareCreateLaunch(W(chain), gate, { creator: VAULT, mint: plain, metadata: worst }));
  });

  it('rent that cannot be read stops the launch before anything is simulated', async () => {
    const { chain, gate } = await setup();
    chain.getMinimumBalanceForRentExemption = async () => {
      throw new Error('HTTP 429');
    };
    const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: Keypair.generate(), metadata: worst });
    expect(!r.ok && r.outcome).toMatchObject({ stage: 'build', message: 'Could not read the network to prepare this launch.' });
    expect(chain.simulateCalls).toHaveLength(0);
  });

  // Measured 2026-10-01: 1,210 of 1,232 bytes (1,069 before the plant's 4 keys and 2
  // instructions; the link cap went 100 -> 80). The create NO LONGER keeps 150 bytes for
  // a wallet's own guard instructions: 22 are left. Whether a wallet then skips its
  // guards or refuses is unmeasured, and only a real wallet can say.
  it('the true worst case (name 32, symbol 10, link 80, opening buy, plant) is 1,210 bytes, under the 1,232 limit', async () => {
    expect(new TextEncoder().encode(worst.uri).length).toBe(METADATA_URI_MAX_BYTES);
    expect(METADATA_URI_MAX_BYTES).toBe(80);
    const { chain, gate } = await setup();
    const mintKp = Keypair.generate();
    const q = quoteOpeningBuy(gate.global, 50_000_000n);
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(createRent() + TOKEN_RENT + 50_000_000) },
      [associatedTokenAddress(mintKp.publicKey, ME).toBase58()]: { tokenAmount: q.value.tokensOut, mint: mintKp.publicKey, owner: ME },
      ...treasuryGets(mintKp.publicKey),
      ...plantMoved(ME),
    });
    const p = ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst, openingBuy: { lamportsIn: 50_000_000n } }));
    expect(p.steps.map((s) => s.kind).slice(-4)).toEqual(['create-token-account', 'curve-buy', 'plant-burn', 'plant-transfer']);
    process.stdout.write(`[size] worst-case create with opening buy and plant: ${p.sizeBytes} of ${TX_SIZE_LIMIT} bytes\n`);
    expect(p.sizeBytes).toBeLessThanOrEqual(TX_SIZE_LIMIT);
    expect(p.sizeBytes).toBe(1_210);
  });

  // The plant (island ruling 2): 100,000 $BAYLA from the maker's own $BAYLA account, in
  // the create transaction itself: 50,000 burned, 50,000 to the island's Workshop.
  describe('the plant', () => {
    const T22 = TOKEN_2022_PROGRAM_ID.toBase58();
    const MINE = baylaAccountOf(ME);
    const build = async (chain: FakeChain, gate: OpenGate, creator: PublicKey = ME) =>
      prepareCreateLaunch(W(chain), gate, { creator, mint: Keypair.generate(), metadata: worst });

    it('rides in the create transaction; the review is read back out of the bytes; the test run proves both halves', async () => {
      const { chain, gate } = await setup();
      const mintKp = Keypair.generate();
      simulating(chain, { [ME.toBase58()]: { lamportsDelta: -createRent() }, ...treasuryGets(mintKp.publicKey), ...plantMoved(ME) });
      const p = ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst }));
      expect(legacyTx(p).instructions.slice(-2).map((i) => i.programId.toBase58())).toEqual([T22, T22]);
      if (p.summary.kind !== 'create') throw new Error('kind');
      expect(p.summary.plant).toEqual({
        total: 100_000_000_000n,
        burned: 50_000_000_000n,
        toWorkshop: 50_000_000_000n,
        from: MINE,
        workshopAccount: WORKSHOP_BAYLA_ACCOUNT,
        mint: BAYLA_MINT,
        decimals: 6,
      });
      expect(p.simulated.tokenDeltas).toContainEqual({ mint: BAYLA_MINT, account: MINE, delta: -100_000_000_000n });
      expect(p.simulated.tokenDeltas).toContainEqual({ mint: BAYLA_MINT, account: WORKSHOP_BAYLA_ACCOUNT, delta: 50_000_000_000n, role: 'workshop' });
      // The mint is never watched as a token account: its bytes at offset 64 are not an amount.
      expect(p.check.watch.tokenAccounts.some((t) => t.account.equals(BAYLA_MINT))).toBe(false);
      // It moves no SOL and creates no account: rent and the SOL bound are what they were.
      expect(p.fees.newAccountRentLamports).toBe(BigInt(rent(82) + rent(187) + 2 * TOKEN_RENT));
    });

    it('BLOCKS a test run in which less than 50,000 $BAYLA reaches the Workshop', async () => {
      for (const toWorkshop of [49_999_999_999n, 0n]) {
        const { chain, gate } = await setup();
        const mintKp = Keypair.generate();
        // Your side still loses exactly 100,000: only the Workshop's half is short.
        simulating(chain, {
          [ME.toBase58()]: { lamportsDelta: -createRent() },
          ...treasuryGets(mintKp.publicKey),
          ...plantMoved(ME, { burned: 100_000_000_000n - toWorkshop, toWorkshop }),
        });
        const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst });
        expect(!r.ok && r.outcome.message, String(toWorkshop)).toMatch(/different token amount/);
      }
    });

    it('BLOCKS a test run in which more than 100,000 $BAYLA leaves your account', async () => {
      for (const o of [{ burned: 50_000_000_001n }, { toWorkshop: 50_000_000_001n }, { burned: 100_000_000_000n }]) {
        const { chain, gate } = await setup();
        const mintKp = Keypair.generate();
        simulating(chain, {
          [ME.toBase58()]: { lamportsDelta: -createRent() },
          ...treasuryGets(mintKp.publicKey),
          ...plantMoved(ME, o),
        });
        const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst });
        expect(!r.ok && r.outcome.message, JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? `${v}` : v))).toMatch(
          /different token amount/,
        );
      }
    });

    // Anyone can send $BAYLA to the Workshop or to your account without your signature:
    // another launch's plant, or dust. The balances are read before the test run, so a
    // credit landing in between must not read as a different plant.
    it("a stranger's $BAYLA landing on the Workshop or on your account during the test run does not block it", async () => {
      const cases: Array<[string, PublicKey, bigint]> = [
        ['another launch plants into the Workshop', WORKSHOP_BAYLA_ACCOUNT, 50_000_000_000n],
        ['dust to the Workshop', WORKSHOP_BAYLA_ACCOUNT, 1n],
        ['dust to your $BAYLA account', MINE, 1n],
      ];
      for (const [label, account, credit] of cases) {
        const { chain, gate } = await setup();
        const mintKp = Keypair.generate();
        const moved = plantMoved(ME);
        moved[account.toBase58()]!.tokenAmount += credit;
        simulating(chain, { [ME.toBase58()]: { lamportsDelta: -createRent() }, ...treasuryGets(mintKp.publicKey), ...moved });
        const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst });
        expect(r.ok ? 'built' : r.outcome.message, label).toBe('built');
      }
    });

    it('the Workshop’s own wallet cannot launch: refused before anything is read', async () => {
      const { chain, gate } = await setup();
      chain.fund(WORKSHOP_WALLET, 10 * SOL);
      addPlantAccounts(chain, WORKSHOP_WALLET);
      chain.calls = [];
      const r = await build(chain, gate, WORKSHOP_WALLET);
      expect(!r.ok && r.outcome).toMatchObject({ stage: 'build', message: expect.stringMatching(/is the island's Workshop/) });
      expect(chain.calls).toEqual([]);
    });

    it('no $BAYLA account, or less than 100,000 in it: refused before anything is simulated; exactly 100,000 builds', async () => {
      const none = await setup();
      none.chain.accounts.delete(MINE.toBase58());
      let r = await build(none.chain, none.gate);
      expect(!r.ok && r.outcome).toMatchObject({ stage: 'build', message: 'Your wallet holds no $BAYLA. A launch plants 100,000 $BAYLA, so nothing was built.' });
      expect(none.chain.simulateCalls).toHaveLength(0);

      const short = await setup();
      addPlantAccounts(short.chain, ME, 99_999_999_999n);
      r = await build(short.chain, short.gate);
      expect(!r.ok && r.outcome).toMatchObject({
        stage: 'build',
        message: 'Your $BAYLA account holds 99,999.999999 $BAYLA. A launch plants 100,000 $BAYLA from it, so nothing was built.',
      });
      expect(short.chain.simulateCalls).toHaveLength(0);

      const exact = await setup();
      addPlantAccounts(exact.chain, ME, 100_000_000_000n);
      const mintKp = Keypair.generate();
      simulating(exact.chain, {
        [ME.toBase58()]: { lamportsDelta: -createRent() },
        ...treasuryGets(mintKp.publicKey),
        ...plantMoved(ME, { makerAmount: 100_000_000_000n }),
      });
      ok(await prepareCreateLaunch(W(exact.chain), exact.gate, { creator: ME, mint: mintKp, metadata: worst }));
    });

    it('the Workshop account missing, or not the Workshop’s Token-2022 $BAYLA account: refused before anything is simulated', async () => {
      const stranger = Keypair.generate().publicKey;
      const cases: Array<[string, (c: FakeChain) => void]> = [
        ['missing', (c) => void c.accounts.delete(WORKSHOP_BAYLA_ACCOUNT.toBase58())],
        ['another owner', (c) => void c.token2022Account(WORKSHOP_BAYLA_ACCOUNT, BAYLA_MINT, stranger, 1n)],
        ['another mint', (c) => void c.token2022Account(WORKSHOP_BAYLA_ACCOUNT, Keypair.generate().publicKey, WORKSHOP_WALLET, 1n)],
        ['the legacy token program', (c) => void c.tokenAccount(WORKSHOP_BAYLA_ACCOUNT, BAYLA_MINT, WORKSHOP_WALLET, 1n)],
      ];
      for (const [label, spoil] of cases) {
        const { chain, gate } = await setup();
        spoil(chain);
        const r = await build(chain, gate);
        expect(!r.ok && r.outcome.stage, label).toBe('build');
        expect(!r.ok && r.outcome.message, label).toMatch(label === 'missing' ? /Workshop has no \$BAYLA account/ : /Workshop account is not the \$BAYLA account/);
        expect(chain.simulateCalls, label).toHaveLength(0);
      }
    });

    it('a $BAYLA read that fails refuses; it never passes as "enough"', async () => {
      for (const [target, why] of [
        [MINE, /Could not read your \$BAYLA balance/],
        [WORKSHOP_BAYLA_ACCOUNT, /Could not read the island's Workshop account/],
      ] as const) {
        const { chain, gate } = await setup();
        const real = chain.getAccountInfo;
        chain.getAccountInfo = async (a: PublicKey) => {
          if (a.equals(target)) throw new Error('HTTP 429');
          return real(a);
        };
        const r = await build(chain, gate);
        expect(!r.ok && r.outcome).toMatchObject({ stage: 'build', message: expect.stringMatching(why) });
        expect(chain.simulateCalls).toHaveLength(0);
      }
    });
  });

  it('refused while paused, and a name the details instruction cannot hold is refused before any network call', async () => {
    const paused = await setup({ paused: true });
    let r = await prepareCreateLaunch(W(paused.chain), paused.gate, { creator: ME, mint: Keypair.generate(), metadata: worst });
    expect(!r.ok && r.outcome.message).toMatch(/paused/);
    const { chain, gate } = await setup();
    r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: Keypair.generate(), metadata: { ...worst, name: 'N'.repeat(33) } });
    expect(!r.ok && r.outcome.stage).toBe('build');
    expect(chain.simulateCalls).toHaveLength(0);
  });

  // R6-4: create_launch copies the program's settings AS THEY ARE when it runs. The
  // form showed the settings read when the page loaded; an operator change since then
  // would launch the creator on terms the page never showed. That includes WHO gets
  // the platform reserve: the program pays whatever fee_recipient says at that moment.
  it('re-reads the launch terms: changed since the page loaded = refused, nothing simulated', async () => {
    for (const change of [
      { tradeFeeBps: 200n },
      { creatorFeeShareBps: 1_000n },
      { platformReserveBps: 900n },
      { graduationTargetLamports: 1n },
      { migrationReserveLamports: 1n },
      { initialVirtualSol: 1n },
      { initialVirtualToken: 1n },
      { feeRecipient: Keypair.generate().publicKey },
    ]) {
      const { chain, gate } = await setup();
      chain.set(globalPda(LAUNCH), { lamports: rent(202), owner: LAUNCH, data: encodeGlobal(globalValue(change)) });
      simulating(chain, { [ME.toBase58()]: { lamportsDelta: -createRent() } });
      const r = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: Keypair.generate(), metadata: worst });
      expect(r.ok, JSON.stringify(change, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe(false);
      expect(!r.ok && r.outcome).toMatchObject({ stage: 'build', message: LAUNCH_TERMS_CHANGED });
      expect(chain.simulateCalls).toHaveLength(0);
    }
    // Paused since the page loaded: refused as paused.
    const { chain, gate } = await setup();
    chain.set(globalPda(LAUNCH), { lamports: rent(202), owner: LAUNCH, data: encodeGlobal(globalValue({ paused: true })) });
    const p = await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: Keypair.generate(), metadata: worst });
    expect(!p.ok && p.outcome.message).toMatch(/paused/);
    // Unreadable is not "unchanged".
    const u = await setup();
    u.chain.getAccountInfo = async () => {
      throw new Error('down');
    };
    const q = await prepareCreateLaunch(W(u.chain), u.gate, { creator: ME, mint: Keypair.generate(), metadata: worst });
    expect(!q.ok && q.outcome.message).toMatch(/Could not read the launch terms/);
  });

  it('the same terms as the page showed: builds as before', async () => {
    const { chain, gate } = await setup();
    const mintKp = Keypair.generate();
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: -createRent() }, ...treasuryGets(mintKp.publicKey), ...plantMoved(ME) });
    ok(await prepareCreateLaunch(W(chain), gate, { creator: ME, mint: mintKp, metadata: worst }));
  });
});

describe('graduate', () => {
  it('migrate: compute floor 400,000, the pool is the launch program’s own address', async () => {
    const c = freshCurve(MINT, CREATOR);
    const full = { ...c, realSolReserves: c.graduationTargetLamports + c.migrationReserveLamports };
    const { chain, gate, curve } = await setup({ curve: full });
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: -TOKEN_RENT } }, 270_000);
    const p = ok(await prepareMigrate(W(chain), gate, { payer: ME, mint: MINT, curve }));
    expect(p.steps[0]).toEqual({ kind: 'compute-limit', units: 400_000 });
    expect(p.summary).toEqual({ kind: 'migrate', mint: MINT, pool: poolStatePda(MINT, LAUNCH) });
  });

  it('migrate BLOCKED when the simulation charges the clicker more than two token accounts of rent', async () => {
    const c = freshCurve(MINT, CREATOR);
    const { chain, gate, curve } = await setup({ curve: { ...c, realSolReserves: c.graduationTargetLamports + c.migrationReserveLamports } });
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: -(3 * TOKEN_RENT + 100_000) } }, 270_000);
    const r = await prepareMigrate(W(chain), gate, { payer: ME, mint: MINT, curve });
    expect(!r.ok && r.outcome.message).toMatch(/more SOL leaving/);
  });

  it('a race lost to another graduation reads as "someone already finished this"', async () => {
    const c = freshCurve(MINT, CREATOR);
    const { chain, gate, curve } = await setup({ curve: { ...c, realSolReserves: c.graduationTargetLamports + c.migrationReserveLamports } });
    chain.simulate = () => ({ err: { InstructionError: [2, { Custom: 6005 }] }, logs: [`Program ${LAUNCH.toBase58()} failed: custom program error: 0x1775`] });
    const r = await prepareMigrate(W(chain), gate, { payer: ME, mint: MINT, curve });
    expect(!r.ok && r.outcome.message).toMatch(/someone may have just finished it/);
  });

  // L3/F3: the "One-time account rent" line must match what the signed transaction keeps.
  it('migrate shows no account rent: the program closes the accounts it opens back to the payer', async () => {
    const c = freshCurve(MINT, CREATOR);
    const { chain, gate, curve } = await setup({ curve: { ...c, realSolReserves: c.graduationTargetLamports + c.migrationReserveLamports } });
    // lib.rs: 2 ATA rents + the seed top-up out, 3 ATA rents back, so the payer ends ahead.
    simulating(chain, { [ME.toBase58()]: { lamportsDelta: TOKEN_RENT - 890_880 } }, 270_000);
    const p = ok(await prepareMigrate(W(chain), gate, { payer: ME, mint: MINT, curve }));
    expect(p.fees.newAccountRentLamports).toBe(0n);
  });

  // release_platform_reserve is gone from the program (reserve paid at create).
  it('the write layer offers no reserve release', async () => {
    const graduate = await import('./graduate');
    expect(Object.keys(graduate)).toEqual(['prepareMigrate']);
  });
});

describe('pool swap', () => {
  const POOL = poolStatePda(MINT, LAUNCH);
  const RESERVES = { sol: 20_000_000_000n, tokens: 700_000_000_000_000n };

  /** A graduated pool on the chain, and the page's verified copy of it (read now). */
  async function poolSetup(o: { status?: number; openTime?: bigint; clock?: bigint | null } = {}) {
    const s = await setup();
    addLaunchPool(s.chain, MINT, { ...RESERVES, status: o.status, openTime: o.openTime });
    setClock(s.chain, o.clock === undefined ? 1_000n : o.clock);
    const r = await readPoolAt(s.chain, CPSWAP, POOL);
    if (r.kind !== 'ok') throw new Error('pool fixture');
    const lp: LaunchPool = { address: POOL, snapshot: r.value, ammConfigAddress: AMM_CONFIG, ammConfig: s.gate.ammConfig, chainTime: 1_000n };
    s.chain.calls = [];
    return { ...s, lp };
  }

  it('buy: wraps, swaps, and closes a WSOL account it created; output is the signer’s own token account', async () => {
    const { chain, gate, lp } = await poolSetup();
    const WSOL_ATA = associatedTokenAddress(WSOL_MINT, ME);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(100_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: quoteOwnPool(lp.snapshot, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { closed: true },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n }));
    expect(p.steps.map((s) => s.kind)).toEqual([
      'compute-limit', 'compute-price', 'create-token-account', 'wrap-sol', 'sync-wsol', 'create-token-account', 'pool-swap', 'close-wsol',
    ]);
    expect(p.summary).toMatchObject({ kind: 'pool-buy', unwrapsWsol: true, pool: POOL });
    // An account the buy closes ends where it began, exactly: a close pays out everything in it.
    expect(p.check.expect.tokens.find((t) => t.account.equals(WSOL_ATA))).toMatchObject({ minDelta: 0n, maxDelta: 0n });
  });

  // Mainnet, 2026-10-02: a kept WSOL account set up under the old rent gains its old
  // reserve's surplus (550,840) as balance at the wrap's sync. An exact 0 blocked the buy.
  // The surplus is the least that must be there after the buy: one lamport less means the
  // wallet's own wrapped SOL was spent. More is wrapped SOL a stranger sent in after the
  // balance read, and an exact row let that dust block every Review of a buy.
  it('buy, keeping a WSOL account set up under the old rent: one lamport less than its surplus is blocked; wrapped SOL a stranger sends in between is not', async () => {
    const SURPLUS = 550_840n;
    const WSOL_ATA = associatedTokenAddress(WSOL_MINT, ME);
    for (const [credited, prepares] of [[SURPLUS, true], [SURPLUS + 1n, true], [SURPLUS - 1n, false]] as const) {
      const { chain, gate, lp } = await poolSetup();
      const out = quoteOwnPool(lp.snapshot, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount;
      chain.tokenAccount(WSOL_ATA, WSOL_MINT, ME, 5n, { native: { reserve: BigInt(TOKEN_RENT) + SURPLUS } });
      simulating(chain, {
        [ME.toBase58()]: { lamportsDelta: -(100_000_000 + TOKEN_RENT) },
        [ATA.toBase58()]: { tokenAmount: out, mint: MINT, owner: ME },
        [WSOL_ATA.toBase58()]: { tokenAmount: 5n + credited, mint: WSOL_MINT, owner: ME },
      });
      const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n });
      expect(r.ok, `credited ${credited}`).toBe(prepares);
      if (r.ok) expect(r.prepared.summary).toMatchObject({ kind: 'pool-buy', unwrapsWsol: false });
      else expect(r.outcome).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows a different token amount than this screen says.' });
    }
  });

  it('sell: does NOT unwrap a WSOL account that already held wrapped SOL', async () => {
    const { chain, gate, lp } = await poolSetup();
    const WSOL_ATA = associatedTokenAddress(WSOL_MINT, ME);
    chain.tokenAccount(WSOL_ATA, WSOL_MINT, ME, 5n);
    chain.tokenAccount(ATA, MINT, ME, 10_000_000_000n);
    simulating(chain, {
      [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { tokenAmount: 5n + quoteOwnPool(lp.snapshot, gate.ammConfig, MINT.toBase58(), 10_000_000_000n)!.outAmount, mint: WSOL_MINT, owner: ME },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: 10_000_000_000n, slippageBps: 100n }));
    expect(p.summary).toMatchObject({ kind: 'pool-sell', unwrapsWsol: false });
    expect(p.steps.some((s) => s.kind === 'close-wsol')).toBe(false);
  });

  // Spec 2026-11-14: a launch's own pool is priced in SOL, so it is withdraw-only while SOL is delisted.
  it('nothing is built for a launch’s own pool while SOL is delisted', async () => {
    const { chain, gate, lp } = await poolSetup();
    for (const side of ['buy', 'sell'] as const) {
      const r = await whileDelisted(SOL_QUOTE, () => preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side, amountIn: 1_000n, slippageBps: 100n }));
      expect(!r.ok && r.outcome.message).toBe(withdrawOnlyRefusal(SOL_QUOTE));
    }
  });

  it('the pool opens by the CHAIN clock: not open yet by the chain = nothing built; unknown clock with a future open = refused', async () => {
    const early = await poolSetup({ openTime: 1_001n });
    let r = await preparePoolSwap(W(early.chain), early.gate, { owner: ME, mint: MINT, pool: early.lp, side: 'buy', amountIn: 1_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/no price for this trade/);
    const noClock = await poolSetup({ openTime: 1_001n, clock: null });
    r = await preparePoolSwap(W(noClock.chain), noClock.gate, { owner: ME, mint: MINT, pool: noClock.lp, side: 'buy', amountIn: 1_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/network clock/);
    expect(early.chain.simulateCalls).toHaveLength(0);
    expect(noClock.chain.simulateCalls).toHaveLength(0);
  });

  it('a pool closed to swaps cannot be quoted, so nothing is built', async () => {
    const { chain, gate, lp } = await poolSetup({ status: 4 });
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 1_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/no price for this trade/);
  });

  // F1: the page's copy of the pool is from page load. The quote, and the minimum
  // built from it, must come from the pool as the chain has it now.
  it('quotes from the pool as it is NOW, not from the copy the page loaded', async () => {
    const { chain, gate, lp } = await poolSetup();
    // Someone sold into the pool after the page loaded: more tokens per SOL now.
    addLaunchPool(chain, MINT, { sol: RESERVES.sol / 2n, tokens: RESERVES.tokens * 2n });
    const now = await readPoolAt(chain, CPSWAP, POOL);
    if (now.kind !== 'ok') throw new Error('pool');
    const fresh = quoteOwnPool(now.value, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount;
    const stale = quoteOwnPool(lp.snapshot, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount;
    expect(fresh).toBeGreaterThan(stale * 3n);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(100_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: fresh, mint: MINT, owner: ME },
      [associatedTokenAddress(WSOL_MINT, ME).toBase58()]: { closed: true },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n }));
    if (p.summary.kind !== 'pool-buy') throw new Error('kind');
    expect(p.summary.minimumAmountOut).toBe((fresh * 9_900n) / 10_000n);
  });

  it('a pool that no longer matches the verified copy is refused', async () => {
    const { chain, gate, lp } = await poolSetup();
    addLaunchPool(chain, MINT, { ...RESERVES, ammConfig: Keypair.generate().publicKey });
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 1_000n, slippageBps: 100n });
    expect(!r.ok && r.outcome.message).toMatch(/no longer matches/);
    expect(chain.simulateCalls).toHaveLength(0);
  });

  // F4: the operator may change global.amm_config for FUTURE graduations. A pool
  // keeps its own for life, and cp-swap accepts only that one.
  it('names the POOL’s own fee settings, even after global.amm_config has changed', async () => {
    const { chain, gate, lp } = await poolSetup();
    const moved: OpenGate = { ...gate, global: { ...gate.global, ammConfig: Keypair.generate().publicKey } };
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(100_000_000 + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: quoteOwnPool(lp.snapshot, gate.ammConfig, WSOL_MINT.toBase58(), 100_000_000n)!.outAmount, mint: MINT, owner: ME },
      [associatedTokenAddress(WSOL_MINT, ME).toBase58()]: { closed: true },
    });
    const p = ok(await preparePoolSwap(W(chain), moved, { owner: ME, mint: MINT, pool: lp, side: 'buy', amountIn: 100_000_000n, slippageBps: 100n }));
    const swap = legacyTx(p).instructions.find((ix) => ix.programId.equals(CPSWAP))!;
    expect(swap.keys[2]!.pubkey.equals(AMM_CONFIG)).toBe(true);
  });
});

// F3: an impact that could not be computed came back as 0n and showed as "0.00%".
describe('priceImpactBps', () => {
  const k = Keypair.generate().publicKey;
  it('is null, never 0, when the curve gives no price to measure against', () => {
    const c = freshCurve(k, k);
    expect(priceImpactBps({ ...c, virtualSolReserves: 0n, realSolReserves: 0n }, 'buy', 1_000n, 1n)).toBeNull();
    expect(priceImpactBps({ ...c, virtualSolReserves: 2n ** 64n }, 'sell', 1_000n, 1n)).toBeNull();
  });
  it('is a real number for a real trade', () => {
    const c = freshCurve(k, k);
    const q = quoteBuyOnCurve(c, 5_000_000_000n, { now: FIXTURE_CHAIN_NOW });
    if (!q.ok) throw new Error('quote');
    const bps = priceImpactBps(c, 'buy', q.value.lamportsToCurve, q.value.tokensOut);
    expect(bps).not.toBeNull();
    expect(bps!).toBeGreaterThan(0n);
  });
});

// D27: an expectation the simulation was never asked about used to count as "no
// change", so any band holding 0 passed for an account nobody watched.
describe('the balance check only passes rows it watched', () => {
  const watched = Keypair.generate().publicKey;
  const unwatched = Keypair.generate().publicKey;
  const effect = { signerLamportsDelta: 0n, tokenDeltas: [{ mint: WSOL_MINT, account: watched, delta: 0n }] };
  const band = (account: PublicKey) => ({ maxSolOut: 0n, tokens: [{ account, mint: WSOL_MINT, minDelta: 0n, maxDelta: 0n }] });

  it('an expectation on an account the check does not watch is refused', () => {
    expect(checkEffect(effect, band(unwatched), 0n)).toMatch(/did not watch/);
  });

  it('the same band on an account it watched still passes', () => {
    expect(checkEffect(effect, band(watched), 0n)).toBeNull();
  });
});

// A split's aggregator part may open an account for the wallet (Pump.fun's AMM does on a
// first buy). Its deposit is allowed on top of what the screen says, under its own ceiling.
describe('the balance check and deposits for accounts a step opened', () => {
  // As Pump.fun's AMM opens one: a program's account, at an address only it signs for.
  const PROGRAM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA');
  const opened = PublicKey.findProgramAddressSync([Buffer.from('user_volume_accumulator'), ME.toBuffer()], PROGRAM)[0];
  const D = 1_346_200n;
  const SIZE = 137;
  const program = (lamports: number) => ({ lamports, data: [Buffer.alloc(SIZE).toString('base64')], owner: PROGRAM.toBase58() });
  const buy = { maxSolOut: 5n, tokens: [] };
  const sell = { maxSolOut: 0n, minSolIn: 100n, tokens: [] };
  const took = (signerLamportsDelta: bigint, deposit: bigint) => ({ signerLamportsDelta, tokenDeltas: [], opened: [{ account: opened, deposit }] });

  it('a deposit under the ceiling is allowed on top of what goes out, and not a lamport more', () => {
    expect(checkEffect(took(-5n - D, D), { ...buy, maxOpened: D }, 0n)).toBeNull();
    expect(checkEffect(took(-5n - D - 1n, D), { ...buy, maxOpened: D }, 0n)).toMatch(/more SOL leaving your wallet/);
  });

  it('a deposit over the ceiling, or with no ceiling, is refused', () => {
    expect(checkEffect(took(-5n - D, D), { ...buy, maxOpened: D - 1n }, 0n)).toMatch(/new accounts taking more SOL/);
    expect(checkEffect(took(-5n - D, D), buy, 0n)).toMatch(/new accounts taking more SOL/);
  });

  it('only an account that held no SOL before can take a deposit: SOL reaching one that existed is a payment', () => {
    // It existed by the time the balances were read (opened between the split's own read and this one).
    const watch = { signer: ME, tokenAccounts: [], mayOpen: [opened] };
    const post = (lamports: number) => [{ lamports: 1, data: [''] }, program(lamports)];
    const was = (lamports: bigint) => ({ signerLamports: 1n, tokens: new Map(), sol: new Map([[opened.toBase58(), lamports]]) });
    const fresh = simulatedEffect(watch, was(0n), post(Number(D)));
    const existed = simulatedEffect(watch, was(5n), post(Number(D) + 5));
    if (typeof fresh === 'string' || typeof existed === 'string') throw new Error('unread');
    expect(fresh.opened).toEqual([{ account: opened, deposit: D, size: SIZE }]);
    expect(existed.opened).toEqual([{ account: opened, deposit: 0n }]);
  });

  it('a new account the network does not say the program of takes no deposit, and the check refuses it', () => {
    const watch = { signer: ME, tokenAccounts: [], mayOpen: [opened] };
    const was = { signerLamports: 1n, tokens: new Map(), sol: new Map([[opened.toBase58(), 0n]]) };
    const { owner: _owner, ...unsaid } = program(Number(D));
    const effect = simulatedEffect(watch, was, [{ lamports: 1, data: [''] }, unsaid]);
    if (typeof effect === 'string') throw new Error('unread');
    expect(effect.opened).toEqual([{ account: opened, deposit: 0n, notOpened: 'the network did not say what it is' }]);
    expect(checkEffect({ ...effect, signerLamportsDelta: -5n - D }, { ...buy, maxOpened: D }, 0n)).toMatch(/not opened for your wallet \(the network did not say/);
  });

  it("each deposit is held to its own account's rent, header counted", () => {
    const perByte = rentPerByteOf({ tokenAccount: (128n + 165n) * 5_080n } as Parameters<typeof rentPerByteOf>[0]);
    expect(perByte).toBe(5_080n);
    const rentOf = perByte * BigInt(128 + SIZE);
    const sized = (deposit: bigint) => ({ signerLamportsDelta: -5n - deposit, tokenDeltas: [], opened: [{ account: opened, deposit, size: SIZE }] });
    expect(checkEffect(sized(rentOf), { ...buy, maxOpened: 2n * D, rentPerByte: perByte }, 0n)).toBeNull();
    expect(checkEffect(sized(rentOf + 1n), { ...buy, maxOpened: 2n * D, rentPerByte: perByte }, 0n)).toMatch(/more SOL than its rent/);
  });

  it('on a sell, the deposit comes off what arrives, and nothing else may', () => {
    expect(checkEffect(took(100n - D, D), { ...sell, maxOpened: D }, 0n)).toBeNull();
    expect(checkEffect(took(99n - D, D), { ...sell, maxOpened: D }, 0n)).toMatch(/less SOL arriving/);
  });
});

// D27: a sell that closes the wrapped-SOL account pays out EVERYTHING in it. With no
// row for that account, wrapped SOL that reached it after the builder's read was
// unwrapped and passed as "more SOL arrived".
describe('pool swap: the wrapped-SOL account is always checked', () => {
  const POOL = poolStatePda(MINT, LAUNCH);
  const WSOL_ATA = associatedTokenAddress(WSOL_MINT, ME);
  const SELL = 10_000_000_000n;

  async function sellSetup() {
    const s = await setup();
    addLaunchPool(s.chain, MINT, { sol: 20_000_000_000n, tokens: 700_000_000_000_000n });
    setClock(s.chain, 1_000n);
    const r = await readPoolAt(s.chain, CPSWAP, POOL);
    if (r.kind !== 'ok') throw new Error('pool fixture');
    const lp: LaunchPool = { address: POOL, snapshot: r.value, ammConfigAddress: AMM_CONFIG, ammConfig: s.gate.ammConfig, chainTime: 1_000n };
    s.chain.tokenAccount(ATA, MINT, ME, SELL);
    s.chain.calls = [];
    return { ...s, lp, out: quoteOwnPool(lp.snapshot, s.gate.ammConfig, MINT.toBase58(), SELL)!.outAmount };
  }

  it('sell with unwrap: wrapped SOL that appears before the balance read is BLOCKED, not unwrapped', async () => {
    const { chain, gate, lp, out } = await sellSetup();
    const gift = 2n * BigInt(SOL);
    // The builder reads the account as absent, so it plans to close it. Then wrapped
    // SOL lands there before the pipeline reads balances.
    const read = chain.getAccountInfo;
    chain.getAccountInfo = async (k) => {
      const info = await read(k);
      if (k.equals(WSOL_ATA)) chain.tokenAccount(WSOL_ATA, WSOL_MINT, ME, gift);
      return info;
    };
    // The close pays that wrapped SOL out as plain SOL, on top of the sale.
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: Number(gift + out) + TOKEN_RENT },
      [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { closed: true },
    });
    const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: SELL, slippageBps: 100n });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome).toMatchObject({ stage: 'simulate', message: expect.stringMatching(/different token amount/) });
  });

  it('sell with unwrap: an absent account is opened, closed, and the sale arrives as plain SOL', async () => {
    const { chain, gate, lp, out } = await sellSetup();
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: Number(out) },
      [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { closed: true },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: SELL, slippageBps: 100n }));
    expect(p.summary).toMatchObject({ kind: 'pool-sell', unwrapsWsol: true });
  });

  // Anyone can send SOL to the wrapped-SOL address before the account exists. The swap's
  // own create-if-missing opens the account over it, and the close hands those lamports
  // to the signer with the sale.
  it('sell with unwrap: an address that only holds SOL someone sent it is opened, closed, and the sale arrives as plain SOL', async () => {
    const { chain, gate, lp, out } = await sellSetup();
    const sent = rent(0);
    chain.fund(WSOL_ATA, sent);
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: Number(out) + sent },
      [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { closed: true },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: SELL, slippageBps: 100n }));
    expect(p.summary).toMatchObject({ kind: 'pool-sell', unwrapsWsol: true });
    expect(p.check.pre.tokens.get(WSOL_ATA.toBase58())).toEqual({ exists: false, amount: 0n, lamports: BigInt(sent), nativeReserve: null });
  });

  it('each watched account says what it is, and wrapped SOL carries its own 9 decimals', async () => {
    const { chain, gate, lp, out } = await sellSetup();
    chain.tokenAccount(WSOL_ATA, WSOL_MINT, ME, 5n);
    simulating(chain, {
      [ATA.toBase58()]: { tokenAmount: 0n, mint: MINT, owner: ME },
      [WSOL_ATA.toBase58()]: { tokenAmount: 5n + out, mint: WSOL_MINT, owner: ME },
    });
    const p = ok(await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: SELL, slippageBps: 100n }));
    expect(p.check.watch.tokenAccounts).toEqual([
      { account: ATA, mint: MINT, role: 'token' },
      { account: WSOL_ATA, mint: WSOL_MINT, role: 'wsol', decimals: 9 },
    ]);
    expect(p.simulated.tokenDeltas).toContainEqual({ mint: WSOL_MINT, account: WSOL_ATA, delta: out, role: 'wsol', decimals: 9 });
    expect(p.simulated.tokenDeltas).toContainEqual({ mint: MINT, account: ATA, delta: -SELL, role: 'token' });
  });

  // The balance is read a slot or more before the test run, and anyone who holds the token
  // can send one unit in between. A row that allowed only the exact change let that block
  // every Review of a sale, whether the sale arrives as plain SOL or stays wrapped. What
  // protects the seller stays: no more may leave than the sale says.
  it('sell: a token a stranger sends between the balance read and the test run does not block it, unwrapped or kept; one more leaving than the sale says still does', async () => {
    const LEFT = 5n;
    for (const kept of [false, true]) {
      for (const [extra, prepares] of [[1n, true], [-1n, false]] as const) {
        const label = `${kept ? 'kept' : 'unwrapped'} ${extra}`;
        const { chain, gate, lp, out } = await sellSetup();
        chain.tokenAccount(ATA, MINT, ME, SELL + LEFT);
        if (kept) chain.tokenAccount(WSOL_ATA, WSOL_MINT, ME, 5n);
        simulating(chain, {
          ...(kept ? {} : { [ME.toBase58()]: { lamportsDelta: Number(out) } }),
          [ATA.toBase58()]: { tokenAmount: LEFT + extra, mint: MINT, owner: ME },
          [WSOL_ATA.toBase58()]: kept ? { tokenAmount: 5n + out, mint: WSOL_MINT, owner: ME } : { closed: true },
        });
        const r = await preparePoolSwap(W(chain), gate, { owner: ME, mint: MINT, pool: lp, side: 'sell', amountIn: SELL, slippageBps: 100n });
        expect(r.ok, label).toBe(prepares);
        if (r.ok) {
          expect(r.prepared.summary, label).toMatchObject({ kind: 'pool-sell', unwrapsWsol: !kept });
          expect(r.prepared.simulated.tokenDeltas, label).toContainEqual({ mint: MINT, account: ATA, delta: extra - SELL, role: 'token' });
        } else {
          expect(r.outcome, label).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows a different token amount than this screen says.' });
        }
      }
    }
  });
});

// The balance read every kind of transaction passes through used to throw "is not a token
// account" for an address that only holds SOL someone sent it, so dust at a buyer's token
// address stopped the buy. It is no account yet: the buy opens one over it.
describe('the balance read: SOL sent to a watched address before its account exists is no account', () => {
  it('curve buy: it builds, the wallet pays only what is missing from the deposit, and the whole deposit is still allowed for', async () => {
    const { chain, gate, curve } = await setup();
    const sent = rent(0);
    chain.fund(ATA, sent);
    const lamportsIn = 300_000_000n;
    const q = quoteBuyOnCurve(curve.curve, lamportsIn, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(Number(lamportsIn) + TOKEN_RENT - sent) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn, slippageBps: 100n }));
    expect(p.check.pre.tokens.get(ATA.toBase58())).toEqual({ exists: false, amount: 0n, lamports: BigInt(sent), nativeReserve: null });
    expect(p.check.expect.maxSolOut).toBe(lamportsIn + BigInt(TOKEN_RENT));
    expect(p.simulated.tokenDeltas[0]!.delta).toBe(q.value.tokensOut);
  });

  it('an account there that is not a token account still stops the build', async () => {
    const { chain, gate, curve } = await setup();
    chain.set(ATA, { lamports: rent(0), owner: CREATOR, data: new Uint8Array(0) });
    simulating(chain, {});
    const r = await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn: 300_000_000n, slippageBps: 100n });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome).toMatchObject({ stage: 'build', message: expect.stringMatching(/is not a token account/) });
  });
});

// ── version 1 (SIMD-0385) ───────────────────────────────────────────────────────
// A wallet that advertises version 1 gets a version 1 message: the budget lives in its
// config (compute units, loaded-data bytes, the priority fee in lamports) and no
// ComputeBudget instruction rides in the body. Decoded here with kit alone, so a wrong
// byte from our side is caught by someone else's reader.
import { decompileTransactionMessage, getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit';

const decodeV1 = (bytes: Uint8Array) => {
  const tx = getTransactionDecoder().decode(bytes);
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (compiled.version !== 1) throw new Error(`not a version 1 message: ${String(compiled.version)}`);
  return { compiled, message: decompileTransactionMessage(compiled) };
};
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const MIB64 = 64 * 1024 * 1024;

describe('version 1 (SIMD-0385)', () => {
  async function buyV1(o: { loaded?: number | undefined; fees?: number[] } = {}) {
    const { chain, gate, curve } = await setup();
    const lamportsIn = 300_000_000n;
    const q = quoteBuyOnCurve(curve.curve, lamportsIn, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    if (o.fees) chain.fees = o.fees;
    chain.simulate = (_vtx, config) => ({
      err: null,
      logs: ['Program log: ok'],
      unitsConsumed: 60_000,
      ...('loaded' in o ? (o.loaded === undefined ? {} : { loadedAccountsDataSize: o.loaded }) : { loadedAccountsDataSize: 100_000 }),
      ...(config?.accounts
        ? {
            accounts: chain.post(config.accounts.addresses, {
              [ME.toBase58()]: { lamportsDelta: -(Number(lamportsIn) + TOKEN_RENT) },
              [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
            }),
          }
        : {}),
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn, slippageBps: 100n, txVersion: 1 }));
    return { chain, p };
  }

  it('a wallet that signs version 1 gets a version 1 message: the budget in its config, none in the body', async () => {
    const { chain, p } = await buyV1();
    expect(p.wire.version).toBe(1);
    if (p.wire.version !== 1) return;
    expect(p.wire.bytes[0]).toBe(129);
    expect(p.payer.equals(ME)).toBe(true);
    expect(p.sizeBytes).toBe(p.wire.bytes.length);
    const { message } = decodeV1(p.wire.bytes);
    expect(message.feePayer.address).toBe(ME.toBase58());
    expect((message.lifetimeConstraint as { blockhash: string }).blockhash).toBe(p.blockhash);
    // ceil(60,000 x 1.15) units; 100,000 bytes loaded x 1.25, rounded up to a 32 KiB page; 10,000 u-lamports x 69,000 units.
    expect(message.config).toEqual({ computeUnitLimit: 69_000, loadedAccountsDataSizeLimit: 131_072, priorityFeeLamports: 690n });
    expect(p.wire.config).toEqual(message.config);
    expect(p.fees.priorityLamports).toBe(690n);
    expect(p.fees.baseLamports).toBe(5_000n);
    expect(message.instructions.map((i) => i.programAddress)).not.toContain(COMPUTE_BUDGET);
    expect(message.instructions).toHaveLength(2);
    expect(p.steps.map((s) => s.kind)).toEqual(['create-token-account', 'curve-buy']);
    // Two runs, both of version 1 bytes: the first at the ceiling with legacy's default
    // for loaded data and no priority fee, the second of the final bytes.
    expect(chain.simulateCalls).toHaveLength(2);
    const first = decodeV1(chain.simulateCalls[0]!.vtx.serialize());
    expect(first.message.config).toEqual({ computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: MIB64, priorityFeeLamports: 0n });
    expect(Buffer.from(chain.simulateCalls[1]!.vtx.serialize())).toEqual(Buffer.from(p.wire.bytes));
  });

  it('a node that does not say how many bytes it loaded gets the legacy default, never 0', async () => {
    const { p } = await buyV1({ loaded: undefined });
    if (p.wire.version !== 1) throw new Error('legacy');
    expect(p.wire.config.loadedAccountsDataSizeLimit).toBe(MIB64);
  });

  it('the priority fee in the config is the capped lamports the review shows', async () => {
    const { p } = await buyV1({ fees: [20_000_000, 20_000_000, 20_000_000, 20_000_000] });
    if (p.wire.version !== 1) throw new Error('legacy');
    expect(p.wire.config.priorityFeeLamports).toBe(MAX_OWN_PRIORITY_LAMPORTS);
    expect(p.fees.priorityLamports).toBe(MAX_OWN_PRIORITY_LAMPORTS);
  });

  it('without a version the legacy transaction is built as before', async () => {
    const { chain, gate, curve } = await setup();
    const lamportsIn = 300_000_000n;
    const q = quoteBuyOnCurve(curve.curve, lamportsIn, { now: curve.chainNow });
    if (!q.ok) throw new Error('quote');
    simulating(chain, {
      [ME.toBase58()]: { lamportsDelta: -(Number(lamportsIn) + TOKEN_RENT) },
      [ATA.toBase58()]: { tokenAmount: q.value.tokensOut, mint: MINT, owner: ME },
    });
    const p = ok(await prepareCurveBuy(W(chain), gate, { trader: ME, mint: MINT, curve, lamportsIn, slippageBps: 100n }));
    expect(p.wire.version).toBe('legacy');
    if (p.wire.version !== 'legacy') return;
    expect(p.wire.tx.instructions.slice(0, 2).map((i) => i.programId.toBase58())).toEqual([COMPUTE_BUDGET, COMPUTE_BUDGET]);
    expect(p.steps.map((s) => s.kind)).toEqual(['compute-limit', 'compute-price', 'create-token-account', 'curve-buy']);
  });
});
