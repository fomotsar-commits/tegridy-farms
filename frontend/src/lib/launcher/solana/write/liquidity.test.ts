// @vitest-environment node
//
// Adding and removing liquidity (spec 3.1-3.10), against a fake chain whose
// simulator runs the pool program's own maths on its accounts. The leave rule is the
// point of half of these: removing liquidity prepares while every fact that refuses
// a deposit holds.
import { describe, it, expect } from 'vitest';
import { Keypair, PublicKey, type VersionedTransaction } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT, ASSOCIATED_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID } from '../curve/program';
import { associatedTokenAddress } from '../curve/ix';
import {
  IX_DEPOSIT,
  IX_WITHDRAW,
  POOL_STATUS_DISABLE_DEPOSIT,
  POOL_STATUS_DISABLE_SWAP,
  POOL_STATUS_DISABLE_WITHDRAW,
  decodePoolState,
  deriveAmmConfig,
} from '../../../solana/cpswap/program';
import { lpTokensToTradingTokens } from '../../../solana/cpswap/math';
import { isqrt, spendableSol } from '../../../solana/lp/liquidityMath';
import { forgetClaimsSent, noteClaimSent } from '../../../solana/lp/claimed';
import { estimatedLoss } from '../../../solana/lp/opening';
import { assessPool } from '../../../solana/lp/poolHealth';
import { BUILDABLE_EXTENSIONS, EXTENSION, classifyToken } from '../../../solana/lp/tokenSafety';
import { observationBytes, steadyRecord } from '../../../solana/lp/testkit.fixture';
import type { OutsidePrice } from '../../../solana/lp/outsidePrice';
import { METAPLEX_TOKEN_METADATA_ID, metadataPda } from './metaplex';
import {
  LP_COPY,
  LP_FEE_RESERVE,
  POOL_READ_FAILED,
  accountCheck,
  depositStepsProblem,
  poolPins,
  prepareLpDeposit,
  prepareLpWithdraw,
  readPoolForWrite,
  tokenAccountSize,
  withdrawStepsProblem,
  type LpClaimBasis,
  type LpPrepareReads,
  type WriteSnapshot,
} from './liquidity';
import { TX_SIZE_LIMIT } from './prepare';
import {
  CPSWAP,
  EXT,
  FakeChain,
  addPool,
  beforeBalanceRun,
  cfgLocal,
  openAccount,
  rent,
  setClock,
  setTransferFee,
  skewTestRun,
  tokenFeeOnChain,
  tokenFeeTaken,
  type PoolFixture,
  type SimHandler,
} from './testkit.fixture';
import { poolInverseFee } from '../../../solana/lp/transferFee';
import type { LpOpenGate, PreparedTx, WriteRpc, LpDepositSummary, LpWithdrawSummary, IntentStep } from './types';
import { SOL_QUOTE, withdrawOnlyRefusal } from '../../../solana/lp/quotes';
import { whileDelisted } from '../../../solana/lp/delisted.fixture';

const W = (c: FakeChain) => c as unknown as WriteRpc;
const ME = Keypair.generate().publicKey;
const STRANGER = Keypair.generate().publicKey;
const NOW = 2_000_000_000n;
const OPEN: LpOpenGate = { kind: 'open', cfg: cfgLocal, mode: 'on' };
const WITHDRAW_ONLY: LpOpenGate = { kind: 'open', cfg: cfgLocal, mode: 'withdraw-only' };
const SOL_RESERVE = 10n * 10n ** 9n;
const TOKEN_RESERVE = 1_000n * 10n ** 6n; // 0.01 SOL per token at 6 decimals
const LP_SUPPLY = 1_000_000_000n;
const METADATA_ONLY: Array<[number, number]> = [[EXT.MetadataPointer, 64], [EXT.TokenMetadata, 76]];

const priced = (solPerToken = 0.01): LpPrepareReads => ({ outsidePrice: async () => ({ kind: 'ok', solPerToken, source: 'Jupiter' }) });
const answering = (o: OutsidePrice): LpPrepareReads => ({ outsidePrice: async () => o });
const NO_ROUTE: OutsidePrice = { kind: 'no-route', detail: 'Jupiter has no route for this token' };

/** The body length each Token-2022 mint extension needs to decode (the two name ones); any other is opaque here. */
// A transfer fee needs its real 108 bytes to decode (zeroes: 0%, nobody can change it).
const extensionOf = (type: number): [number, number] => [
  type,
  type === EXTENSION.MetadataPointer ? 64 : type === EXTENSION.TokenMetadata ? 76 : type === EXTENSION.TransferFeeConfig ? 108 : 8,
];
/** A Token-2022 mint's extra beyond its name and picture. */
const withExtra = (type: number): Array<[number, number]> => [extensionOf(type), ...METADATA_ONLY];

function str(s: string): number[] {
  const b = Buffer.from(s, 'utf8');
  return [b.length & 255, (b.length >> 8) & 255, 0, 0, ...b];
}
/** Gives the token a Metaplex name record (key 4), immutable. */
function nameToken(chain: FakeChain, mint: PublicKey, name: string, symbol: string): void {
  const data = Uint8Array.from([4, ...Keypair.generate().publicKey.toBytes(), ...mint.toBytes(), ...str(name), ...str(symbol), ...str('https://x.test/a.json'), 0, 0, 0, 0, 0]);
  chain.set(metadataPda(mint), { lamports: 1, owner: METAPLEX_TOKEN_METADATA_ID, data });
}

const NO_MARKET_DEPOSIT =
  'Jupiter has no market price for this token, so this pool’s price was not checked against anything. If it is off, whoever trades it back takes part of what you add.';
const COPY_DEPOSIT =
  'It calls itself by a well-known token’s name but has a different mint, so it is not that token. If the copy turns out to be worth nothing, so is your share of this pool.';
const FREEZE_DEPOSIT =
  'Its creator can freeze it inside this pool, and while it is frozen nobody can take liquidity out, you included. They can also freeze your own account for the token.';
const AMOUNTS =
  'The amount a wallet displays for this token changes over time. This site shows and moves raw token units, so check the amounts against your wallet before you sign.';

// ── the simulator: the pool program's own maths on the fake chain ─────────────

function amountAt(c: FakeChain, k: PublicKey): bigint | null {
  const a = c.accounts.get(k.toBase58());
  if (!a || a.data.length < 72) return null;
  return new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigUint64(64, true);
}

const fail = (code: number) => ({ err: { InstructionError: [3, { Custom: code }] }, logs: [`Program ${CPSWAP.toBase58()} failed: custom program error: 0x${code.toString(16)}`], unitsConsumed: 40_000 });

/** Runs cp-swap's deposit / withdraw maths on the chain's accounts and reports the watched post-state. */
const lpSimulator: SimHandler = (vtx: VersionedTransaction, config, chain) => {
  const keys = vtx.message.staticAccountKeys;
  const ixs = vtx.message.compiledInstructions.map((ix) => ({ program: keys[ix.programIdIndex]!, accounts: ix.accountKeyIndexes.map((i) => keys[i]!), data: ix.data }));
  const pool = ixs.find((i) => i.program.equals(CPSWAP));
  if (!pool) return { err: 'no pool instruction', logs: [], unitsConsumed: 1 };
  const d = pool.data;
  const u64 = (o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
  const isDeposit = IX_DEPOSIT.every((b, i) => d[i] === b);
  const isWithdraw = IX_WITHDRAW.every((b, i) => d[i] === b);
  const [lp, b0, b1] = [u64(8), u64(16), u64(24)];
  const poolKey = pool.accounts[2]!;
  const state = decodePoolState(poolKey.toBase58(), chain.accounts.get(poolKey.toBase58())!.data)!;
  const R0 = amountAt(chain, new PublicKey(state.token0Vault))!;
  const R1 = amountAt(chain, new PublicKey(state.token1Vault))!;
  const solIs0 = state.token0Mint === WSOL_MINT.toBase58();
  const wsolAta = associatedTokenAddress(WSOL_MINT, ME);
  const userTok = pool.accounts[solIs0 ? 5 : 4]!;
  const userLp = pool.accounts[3]!;
  // What the signer pays to open accounts: a full deposit each, or only the top-up for an
  // address that already holds SOL someone sent it.
  const paidToOpen = ixs
    .filter((i) => i.program.equals(ASSOCIATED_TOKEN_PROGRAM_ID))
    .reduce((n, i) => n + openAccount(chain, i.accounts[1]!, i.accounts[5]!.equals(TOKEN_2022_PROGRAM_ID) ? 170 : 165).paid, 0);
  const wrapped = ixs.filter((i) => i.program.equals(SYSTEM_PROGRAM_ID)).reduce((n, i) => n + new DataView(i.data.buffer, i.data.byteOffset, i.data.byteLength).getBigUint64(4, true), 0n);
  const closes = ixs.some((i) => i.program.equals(TOKEN_PROGRAM_ID) && i.data[0] === 9);
  // Both kinds open the wrapped-SOL account first. Opened over lamports already there, it
  // starts with those above its deposit as balance.
  const wsolLamports = openAccount(chain, wsolAta).lamports;
  const wsolBefore = amountAt(chain, wsolAta) ?? BigInt(wsolLamports - rent(165));
  const tokBefore = amountAt(chain, userTok) ?? 0n;
  const lpBefore = amountAt(chain, userLp) ?? 0n;

  // The token's transfer fee, as its mint on this chain sets it: a deposit sends it on top
  // of what the pool takes (deposit.rs), a withdrawal pays out less it (withdraw.rs).
  const tokMint = new PublicKey(solIs0 ? state.token1Mint : state.token0Mint);
  let solMoved: bigint;
  let tokMoved: bigint;
  if (isDeposit) {
    const c = lpTokensToTradingTokens(lp, state.lpSupply, R0, R1, 'ceiling');
    if (!c || c.token0Amount === 0n || c.token1Amount === 0n) return fail(6006);
    const tokCost = solIs0 ? c.token1Amount : c.token0Amount;
    const inv = poolInverseFee(tokenFeeOnChain(chain, tokMint), tokCost);
    if (inv === null) return fail(6010);
    const sent = tokCost + inv;
    const [s0, s1] = solIs0 ? [c.token0Amount, sent] : [sent, c.token1Amount];
    if (s0 > b0 || s1 > b1) return fail(6005);
    if (tokBefore < sent) return { err: { InstructionError: [3, { Custom: 1 }] }, logs: [], unitsConsumed: 1 };
    solMoved = -(solIs0 ? c.token0Amount : c.token1Amount);
    tokMoved = -sent;
  } else if (isWithdraw) {
    const o = lpTokensToTradingTokens(lp, state.lpSupply, R0, R1, 'floor');
    if (!o || o.token0Amount === 0n || o.token1Amount === 0n) return fail(6006);
    const tokOut = solIs0 ? o.token1Amount : o.token0Amount;
    const got = tokOut - tokenFeeTaken(chain, tokMint, tokOut);
    const [g0, g1] = solIs0 ? [o.token0Amount, got] : [got, o.token1Amount];
    if (g0 < b0 || g1 < b1) return fail(6005);
    if (lpBefore < lp) return { err: { InstructionError: [3, { Custom: 2506 }] }, logs: [], unitsConsumed: 1 };
    solMoved = solIs0 ? o.token0Amount : o.token1Amount;
    tokMoved = got;
  } else {
    return { err: 'not a liquidity instruction', logs: [], unitsConsumed: 1 };
  }
  if (!config?.accounts) return { err: null, logs: [], unitsConsumed: 60_000 };

  const wsolAfter = wsolBefore + wrapped + solMoved;
  // The close hands back every lamport in the account.
  const signerDelta = -Number(wrapped) - paidToOpen + (closes ? wsolLamports + Number(wrapped + solMoved) : 0);
  const changes: Parameters<FakeChain['post']>[1] = {
    [ME.toBase58()]: { lamportsDelta: signerDelta },
    [userTok.toBase58()]: { tokenAmount: tokBefore + tokMoved, mint: new PublicKey(solIs0 ? state.token1Mint : state.token0Mint), owner: ME },
    [userLp.toBase58()]: { tokenAmount: lpBefore + (isDeposit ? lp : -lp), mint: new PublicKey(state.lpMint), owner: ME },
    [wsolAta.toBase58()]: closes ? { closed: true } : { tokenAmount: wsolAfter, mint: WSOL_MINT, owner: ME },
  };
  return { err: null, logs: [], unitsConsumed: 60_000, accounts: chain.post(config.accounts.addresses, changes) };
};

// ── the world ────────────────────────────────────────────────────────────────

interface World {
  chain: FakeChain;
  mint: PublicKey;
  pool: PoolFixture;
  tokenProgram: PublicKey;
  tokenAta: PublicKey;
  lpAta: PublicKey;
  wsolAta: PublicKey;
}

function world(o: {
  tokenProgram?: PublicKey;
  mintExtensions?: Array<[number, number]>;
  mintDecimals?: number;
  /** The decimals the POOL records for the token (default 6). */
  poolDecimals?: number;
  freezeAuthority?: PublicKey;
  sol?: bigint;
  tokens?: bigint;
  lpSupply?: bigint;
  status?: number;
  openTime?: bigint;
  launch?: boolean;
  enableCreatorFee?: boolean;
  frozenTokenVault?: boolean;
  wallet?: bigint;
  heldTokens?: bigint | null;
  heldLp?: bigint;
  heldWsol?: bigint;
  record?: Parameters<typeof addPool>[2]['record'];
  ammConfig?: PublicKey;
  address?: PublicKey;
} = {}): World {
  const chain = FakeChain.healthy();
  chain.simulate = lpSimulator;
  const mint = Keypair.generate().publicKey;
  const tokenProgram = o.tokenProgram ?? TOKEN_PROGRAM_ID;
  const mintOpts = { decimals: o.mintDecimals ?? 6, freezeAuthority: o.freezeAuthority };
  if (tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) chain.mint2022(mint, o.mintExtensions ?? METADATA_ONLY, mintOpts);
  else chain.mint(mint, mintOpts);
  const pool = addPool(chain, mint, {
    sol: o.sol ?? SOL_RESERVE,
    tokens: o.tokens ?? TOKEN_RESERVE,
    // A launch pool's shares are the ones the pool program opened it with (addPool's default).
    lpSupply: o.lpSupply ?? (o.launch ? undefined : LP_SUPPLY),
    status: o.status,
    openTime: o.openTime,
    launch: o.launch,
    enableCreatorFee: o.enableCreatorFee,
    tokenProgram,
    frozenTokenVault: o.frozenTokenVault,
    record: o.record,
    ammConfig: o.ammConfig,
    address: o.address,
    ...(o.poolDecimals === undefined ? {} : { tokenDecimals: o.poolDecimals }),
  });
  setClock(chain, NOW);
  chain.fund(ME, Number(o.wallet ?? 20n * 10n ** 9n));
  const tokenAta = associatedTokenAddress(mint, ME, tokenProgram);
  const held = o.heldTokens === undefined ? 10_000n * 10n ** 6n : o.heldTokens;
  if (held !== null) {
    if (tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) chain.token2022Account(tokenAta, mint, ME, held);
    else chain.tokenAccount(tokenAta, mint, ME, held);
  }
  const lpAta = associatedTokenAddress(pool.lpMint, ME);
  if (o.heldLp !== undefined) chain.tokenAccount(lpAta, pool.lpMint, ME, o.heldLp);
  const wsolAta = associatedTokenAddress(WSOL_MINT, ME);
  if (o.heldWsol !== undefined) chain.tokenAccount(wsolAta, WSOL_MINT, ME, o.heldWsol);
  return { chain, mint, pool, tokenProgram, tokenAta, lpAta, wsolAta };
}

const depositArgs = (w: World, o: Partial<Parameters<typeof prepareLpDeposit>[3]> = {}) => ({
  owner: ME,
  pool: w.pool.address,
  tokenMint: w.mint,
  quoteMint: WSOL_MINT,
  driving: 'quote' as const,
  maxIn: 100_000_000n,
  slippageBps: 100n,
  shownOtherMax: null,
  ...o,
});

const withdrawArgs = (w: World, o: Partial<Parameters<typeof prepareLpWithdraw>[2]> = {}) => ({
  owner: ME,
  pool: w.pool.address,
  tokenMint: w.mint,
  quoteMint: WSOL_MINT,
  lpAccount: w.lpAta,
  pctBps: 5_000n,
  slippageBps: 100n,
  ...o,
});

async function deposit(w: World, o: Partial<Parameters<typeof prepareLpDeposit>[3]> = {}, reads: LpPrepareReads = priced(), gate: LpOpenGate = OPEN) {
  return prepareLpDeposit(W(w.chain), gate, reads, depositArgs(w, o));
}

async function withdraw(w: World, o: Partial<Parameters<typeof prepareLpWithdraw>[2]> = {}, gate: LpOpenGate = OPEN) {
  return prepareLpWithdraw(W(w.chain), gate, withdrawArgs(w, o));
}

function ok(r: Awaited<ReturnType<typeof deposit>>): PreparedTx {
  if (!r.ok) throw new Error(`expected a prepared transaction, got: ${r.outcome.message}`);
  return r.prepared;
}

function refused(r: Awaited<ReturnType<typeof deposit>>): string {
  if (r.ok) throw new Error('expected a refusal, but it prepared');
  expect(r.outcome).toMatchObject({ status: 'not-sent', stage: 'build' });
  return r.outcome.message;
}

/** A position worth withdrawing: the wallet holds 10% of the pool's shares. */
const holding = (o: Parameters<typeof world>[0] = {}) => world({ heldLp: LP_SUPPLY / 10n, ...o });

// ── the single read ──────────────────────────────────────────────────────────

describe('readPoolForWrite: one read for the maths', () => {
  it('reads the 13 maths keys in ONE call, then only the config account and three rents', async () => {
    const w = world({ heldLp: 5n });
    const asked: string[][] = [];
    const orig = w.chain.getMultipleAccountsInfo;
    w.chain.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
      asked.push(keys.map((k) => k.toBase58()));
      return orig(keys);
    };
    const snap = (await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME })) as WriteSnapshot;
    expect(typeof snap).toBe('object');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(13);
    expect(asked[0]).toEqual(expect.arrayContaining([w.pool.address, w.pool.vault0, w.pool.vault1, w.pool.lpMint, w.pool.observation, w.mint, ME, w.tokenAta, w.wsolAta, w.lpAta].map((k) => k.toBase58())));
    expect(w.chain.calls.filter((c) => c === 'getMultipleAccountsInfo')).toHaveLength(1);
    expect(w.chain.calls.filter((c) => c === 'getAccountInfo')).toHaveLength(1);
    expect(w.chain.calls.filter((c) => c === 'getMinimumBalanceForRentExemption')).toHaveLength(3);
    expect(snap.view.snapshot.reserve0 + snap.view.snapshot.reserve1).toBe(SOL_RESERVE + TOKEN_RESERVE);
    // A SOL pool: the wrapped-SOL account is a classic one, so its rent is the 165 read, with no fourth read.
    expect(snap.rents).toEqual({ walletFloor: BigInt(rent(0)), tokenAccount165: BigInt(rent(165)), tokenAccountForMint: BigInt(rent(165)), quoteAccount: BigInt(rent(165)) });
    expect(snap.quote).toBe(SOL_QUOTE);
    expect(snap.quoteMint).toBeNull();
    expect(snap.quoteAccount.address.equals(w.wsolAta)).toBe(true);
    expect(snap.chainNow).toBe(NOW);
  });

  it('a recorded vault, LP mint or price record that is not the one the address gives is refused (one per field)', async () => {
    for (const field of ['token0Vault', 'token1Vault', 'lpMint', 'observationKey'] as const) {
      const w = world({ record: { [field]: Keypair.generate().publicKey } });
      const r = await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME });
      expect(r, field).toMatch(/no longer matches what the page read/);
    }
  });

  it('a read that fails is said as such, never a pool', async () => {
    const w = world();
    w.chain.getMultipleAccountsInfo = async () => {
      throw new Error('HTTP 502');
    };
    expect(await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME })).toBe(POOL_READ_FAILED);
    expect(refused(await deposit(w))).toBe(LP_COPY.depositPoolUnread);
    expect(refused(await withdraw(w))).toBe(LP_COPY.withdrawPoolUnread);
    // No verdict on the pool: asking again may work.
    const d = await deposit(w);
    const wd = await withdraw(w);
    expect(!d.ok && d.outcome.retry).toBe(true);
    expect(!wd.ok && wd.outcome.retry).toBe(true);
  });

  it('a pool account owned by someone else, or a pool for another token, is refused', async () => {
    const w = world();
    const acc = w.chain.accounts.get(w.pool.address.toBase58())!;
    w.chain.set(w.pool.address, { ...acc, owner: STRANGER });
    expect(await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME })).toMatch(/not owned by the pool program/);
    const v = world();
    expect(await readPoolForWrite(W(v.chain), cfgLocal, { pool: v.pool.address, tokenMint: Keypair.generate().publicKey, quote: SOL_QUOTE, owner: ME })).toBe(LP_COPY.notThisPair('SOL'));
  });
});

describe('poolPins', () => {
  async function view() {
    const w = world();
    const snap = (await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME })) as WriteSnapshot;
    return { w, view: snap.view };
  }

  it('pins every account of the pool, from the read', async () => {
    const { w, view: v } = await view();
    const pins = poolPins(cfgLocal, v, { tokenMint: w.mint, lpAccount: w.lpAta });
    expect(typeof pins).toBe('object');
    if (typeof pins === 'string') return;
    expect([pins.vault0, pins.vault1, pins.lpMint, pins.observation, pins.tokenMint, pins.tokenProgram, pins.lpAccount].map((k) => k.toBase58())).toEqual(
      [w.pool.vault0, w.pool.vault1, w.pool.lpMint, w.pool.observation, w.mint, TOKEN_PROGRAM_ID, w.lpAta].map((k) => k.toBase58()),
    );
  });

  it('refuses SOL under the Token-2022 program, the wrong token, and a token under an unknown program', async () => {
    const { w, view: v } = await view();
    const solSide = v.quoteIsToken0 ? 'token0Program' : 'token1Program';
    const tokSide = v.quoteIsToken0 ? 'token1Program' : 'token0Program';
    const withPool = (over: Partial<typeof v.snapshot.pool>) => ({ ...v, snapshot: { ...v.snapshot, pool: { ...v.snapshot.pool, ...over } } });
    expect(poolPins(cfgLocal, withPool({ [solSide]: TOKEN_2022_PROGRAM_ID.toBase58() }), { tokenMint: w.mint, lpAccount: w.lpAta })).toMatch(/SOL side/);
    expect(poolPins(cfgLocal, v, { tokenMint: Keypair.generate().publicKey, lpAccount: w.lpAta })).toBe(LP_COPY.notThisPair('SOL'));
    expect(poolPins(cfgLocal, withPool({ [tokSide]: Keypair.generate().publicKey.toBase58() }), { tokenMint: w.mint, lpAccount: w.lpAta })).toMatch(/program this site does not know/);
  });
});

// ── deposit ──────────────────────────────────────────────────────────────────

// Audit CM-2, 2026-11-03: a pool too empty to hold its price takes no deposit (poolHealth.ts).
// The pool here is the live one everyone had left that day: the locked 100 shares over 5
// lamports and 2,138 token units.
describe('a pool too empty to hold its price', () => {
  const live = (o: Parameters<typeof world>[0] = {}) => world({ sol: 5n, tokens: 2_138n, lpSupply: 100n, ...o });

  it('builds no deposit on the fresh read, even one that fits the wallet at the price the pool agrees with', async () => {
    expect(refused(await deposit(live(), { maxIn: 1_000n }, priced(5 / 1e9 / (2_138 / 1e6))))).toBe(
      'We did not build this deposit: This pool is almost empty, so anyone can move its price for next to nothing, and a deposit would go in at whatever price they set.',
    );
  });

  it('still builds the withdrawal of whoever holds its last shares', async () => {
    // 1,100 shares, the locked 100 among them, over 3,480 lamports and 348 units; the wallet holds the other 1,000.
    const p = ok(await withdraw(world({ sol: 3_480n, tokens: 348n, lpSupply: 1_100n, heldLp: 1_000n })));
    expect(p.kind).toBe('lp-withdraw');
  });
});

describe('prepareLpDeposit', () => {
  it('a clean pool: one deposit, bounded on both sides, every number from the transaction', async () => {
    const w = world();
    const p = ok(await deposit(w));
    expect(p.kind).toBe('lp-deposit');
    const s = p.summary as LpDepositSummary;
    expect(s.max.quote).toBe(100_000_000n);
    expect(s.quoted.quote <= s.max.quote && s.quoted.token <= s.max.token).toBe(true);
    expect(s.max.token).toBeLessThan(2n ** 64n - 1n);
    expect(s.lpAmount).toBeGreaterThan(0n);
    expect(s.unwrapsWsol).toBe(true);
    expect(s.sharePct.before).toBe(0);
    expect(s.sharePct.after).toBeCloseTo((Number(s.lpAmount) / Number(LP_SUPPLY + s.lpAmount)) * 100, 9);
    expect(p.steps.filter((x) => x.kind === 'pool-deposit')).toHaveLength(1);
    expect(p.check.intent).toMatchObject({ kind: 'lp-deposit' });
    // The pool shares and the wrapped SOL are watched, each in its own decimals.
    expect(p.check.watch.tokenAccounts.map((t) => [t.role, t.decimals])).toEqual([['token', 6], ['lp', 9], ['wsol', 9]]);
    // A clean token at the market price: nothing to warn of, and no price gap.
    expect(s.price).toMatchObject({ state: 'agrees', against: 'outside' });
    expect(s.warnings).toEqual([]);
    expect(s.priceGap).toBeNull();
    expect(s.tokenWarnings.map((x) => x.code)).toEqual(['no-metadata']);
  });

  it('refused while adding is paused (withdraw-only); a withdrawal from the same pool still prepares', async () => {
    const w = holding();
    expect(refused(await deposit(w, {}, priced(), WITHDRAW_ONLY))).toBe(LP_COPY.depositPaused);
    ok(await withdraw(w, {}, WITHDRAW_ONLY));
  });

  // Spec 2026-11-14: a pool priced in a delisted coin is withdraw-only.
  it('a pool priced in a delisted coin takes no deposit; a withdrawal from it still prepares', async () => {
    const w = holding();
    await whileDelisted(SOL_QUOTE, async () => {
      expect(refused(await deposit(w))).toBe(withdrawOnlyRefusal(SOL_QUOTE));
      ok(await withdraw(w));
    });
    ok(await deposit(w));
  });

  // The loss is worked out with the TOKEN's own decimals. Every other loss test here uses
  // a 6-decimal token, so a builder that assumed 6 passed them all (review, 2026-10-04).
  it('a 9-decimal token: the estimated loss uses the token’s own decimals', async () => {
    // 10 SOL against 1,000 whole tokens of 9 decimals: 0.01 SOL a token. The market says 0.0096.
    const w = world({ mintDecimals: 9, poolDecimals: 9, tokens: 1_000n * 10n ** 9n, heldTokens: 10_000n * 10n ** 9n });
    const s = ok(await deposit(w, {}, priced(0.0096))).summary as LpDepositSummary;
    expect(s.tokenDecimals).toBe(9);
    expect(s.price).toMatchObject({ state: 'disagrees', against: 'outside' });
    const loss = estimatedLoss({ quoteAmount: s.quoted.quote, token: s.quoted.token, tokenDecimals: 9, marketPricePerToken: 0.0096, quote: SOL_QUOTE })!;
    expect(s.priceGap!.lossQuote).toBe(loss);
    // Read as 6 decimals the tokens would count a thousand times over, and so would the loss.
    expect(loss).not.toBe(estimatedLoss({ quoteAmount: s.quoted.quote, token: s.quoted.token, tokenDecimals: 6, marketPricePerToken: 0.0096, quote: SOL_QUOTE }));
    expect(loss).toBeGreaterThan(0n);
    expect(loss).toBeLessThan(s.quoted.quote / 1_000n);
  });

  // Owner ruling 2026-10-04: a price that is off is a warning. The gap and the estimated
  // loss come from the builder's own fresh reads, not from what the card showed.
  it('a price pushed after the card read it (the card saw it agree; the fresh read is 4% off) builds, with the gap and the estimated loss from the fresh read', async () => {
    const w = world();
    const first = (await readPoolForWrite(W(w.chain), cfgLocal, { pool: w.pool.address, tokenMint: w.mint, quote: SOL_QUOTE, owner: ME })) as WriteSnapshot;
    const safety = classifyToken(w.mint.toBase58(), first.mint, first.metaplex);
    const card = assessPool({ view: first.view, tokenDecimals: 6, chainNow: NOW, outside: { kind: 'ok', solPerToken: 0.01, source: 'Jupiter' }, safety });
    expect(card.deposits).toEqual({ verdict: 'allowed', reasons: [], warnings: [] });
    // Someone pushes the pool's SOL side up 4% before Review.
    w.chain.tokenAccount(w.pool.solVault, WSOL_MINT, new PublicKey(w.chain.accounts.get(w.pool.solVault.toBase58())!.data.subarray(32, 64)), (SOL_RESERVE * 104n) / 100n);
    const s = ok(await deposit(w)).summary as LpDepositSummary;
    expect(s.price).toMatchObject({ state: 'disagrees', against: 'outside' });
    expect(s.priceGap!.diff).toBeCloseTo(0.04, 9);
    // The loss is worked out from the amounts that go in, against the price just read, rounded up.
    const loss = estimatedLoss({ quoteAmount: s.quoted.quote, token: s.quoted.token, tokenDecimals: 6, marketPricePerToken: 0.01, quote: SOL_QUOTE })!;
    expect(s.priceGap!.lossQuote).toBe(loss);
    expect(loss).toBeGreaterThan(0n);
    // About 0.1 SOL at 4% off costs about 0.00002 SOL, never more than what goes in.
    expect(loss).toBeLessThan(s.quoted.quote / 1_000n);
    expect(s.warnings).toEqual([
      'Its price is 4.0% above the outside price. If you add now, whoever trades it back takes up to about 0.02% of what you add (about $0.02 per $100).',
      `At these amounts, a move back to the outside price would take up to about ${(Number(loss) / 1e9).toFixed(9).replace(/0+$/, '')} SOL of what you put in. That is an estimate.`,
    ]);
  });

  // The card's check may have read the edge's 30-second copy of Jupiter's answer
  // (outsidePrice.ts). Review's says "fresh reads" (PoolCard.tsx), so it asks Jupiter itself.
  it('the outside price at Review is asked fresh, never the copy the edge shares', async () => {
    const w = world();
    const asked: [string, number, { fresh?: boolean } | undefined][] = [];
    const reads: LpPrepareReads = {
      outsidePrice: async (mint, decimals, opts) => {
        asked.push([mint, decimals, opts]);
        return { kind: 'ok', solPerToken: 0.01, source: 'Jupiter' };
      },
    };
    ok(await deposit(w, {}, reads));
    expect(asked).toEqual([[w.mint.toBase58(), 6, { fresh: true }]]);
  });

  it('the estimated loss never decides anything: a pool 50% off still builds, and the transaction is the one a pool at the market gets', async () => {
    const at = async (reads: LpPrepareReads) => ok(await deposit(world(), {}, reads));
    const fair = await at(priced(0.01));
    const off = await at(priced(0.02));
    const [f, o] = [fair.summary as LpDepositSummary, off.summary as LpDepositSummary];
    expect(o.priceGap!.diff).toBeCloseTo(-0.5, 9);
    expect(o.priceGap!.lossQuote).toBeGreaterThan(0n);
    expect(f.priceGap).toBeNull();
    // The same shares, the same limits, the same bounds on what may leave.
    expect([o.lpAmount, o.max, o.quoted]).toEqual([f.lpAmount, f.max, f.quoted]);
    expect(off.check.expect.maxSolOut).toBe(fair.check.expect.maxSolOut);
  });

  it('a loss that cannot be worked out is said as such, never as 0', async () => {
    // A market price no number can be multiplied by: the gap is real, its cost is not known.
    const s = ok(await deposit(world(), {}, priced(1e300))).summary as LpDepositSummary;
    expect(s.price.state).toBe('disagrees');
    expect(s.priceGap).toMatchObject({ lossQuote: null });
    expect(s.warnings[s.warnings.length - 1]).toBe('What a move back to the outside price would cost you at these amounts could not be worked out.');
    expect(s.warnings.join(' ')).not.toMatch(/about 0 SOL/);
  });

  // Answer twenty-seven withdrew twenty-four's hold: the pool's own price is the truth of a
  // deposit, and an outside price not read is one row, never a gate and never a warning.
  it('builds when the outside price cannot be read at prepare, or the read throws: one row, never a gate, never a warning', async () => {
    const s = ok(await deposit(world(), {}, answering({ kind: 'unread', detail: 'Jupiter did not give a price (HTTP 502)' }))).summary as LpDepositSummary;
    expect(s.price).toMatchObject({ state: 'unread', detail: 'Outside price not read yet', outside: true });
    expect(s.warnings).toEqual([]);
    expect(s.priceGap).toBeNull();
    const throwing: LpPrepareReads = { outsidePrice: async () => { throw new Error('offline'); } };
    expect((ok(await deposit(world(), {}, throwing)).summary as LpDepositSummary).price).toMatchObject({ state: 'unread', outside: true });
  });

  // Owner ruling 2026-10-04. Jupiter ANSWERING "no route" for a pool anyone could open is
  // "no market": it builds, and says the price was checked against nothing.
  it('Jupiter answers "no route" for a pool anyone could open: it builds as "no market", with the warning and no price gap', async () => {
    const s = ok(await deposit(world(), {}, answering(NO_ROUTE))).summary as LpDepositSummary;
    expect(s.origin).toBe('standard');
    expect(s.price).toMatchObject({ state: 'no-market', detail: 'Jupiter has no route for this token' });
    expect(s.warnings).toEqual([NO_MARKET_DEPOSIT]);
    expect(s.priceGap).toBeNull();
  });

  // Owner, 2026-10-29: a token with a transfer fee is added to. deposit.rs sends the pool's
  // cost PLUS the fee on top, and refuses it above the maximum; this chain's pool program
  // does the same, so a maximum set without the fee is refused at the test run.
  it('a token with a transfer fee is added to: its fee rides on top of what the pool takes, inside the maximum, and the review says it', async () => {
    for (const driving of ['quote', 'token'] as const) {
      const w = world({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: [[EXT.TransferFeeConfig, 108], ...METADATA_ONLY] });
      setTransferFee(w.chain, w.mint, { basisPoints: 500 });
      const p = ok(await deposit(w, { driving, maxIn: driving === 'quote' ? 100_000_000n : 1_000_000n }));
      const s = p.summary as LpDepositSummary;
      expect(s.transferFee?.rate, driving).toBe('5%');
      const kept = s.transferFee!.kept;
      // What leaves is the pool's cost and the fee on top: the pool gets exactly its cost.
      const poolCost = s.quoted.token - kept;
      expect(kept, driving).toBe(poolInverseFee({ epoch: 0n, maximumFee: (1n << 64n) - 1n, basisPoints: 500 }, poolCost));
      expect(s.quoted.token, driving).toBeLessThanOrEqual(s.max.token);
      const tok = p.simulated.tokenDeltas.find((d) => d.account.equals(w.tokenAta))!;
      expect(tok.delta, driving).toBe(-s.quoted.token);
      expect(s.tokenWarnings.map((x) => x.code), driving).toContain('transfer-fee');
    }
  });

  it('a fee change pending and the clock unread: nothing is built, a deposit or a withdrawal', async () => {
    const w = world({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: [[EXT.TransferFeeConfig, 108], ...METADATA_ONLY], heldLp: LP_SUPPLY / 10n });
    setTransferFee(w.chain, w.mint, { basisPoints: 100, newer: { epoch: 9n, basisPoints: 400 } });
    setClock(w.chain, null);
    expect(refused(await deposit(w))).toBe(LP_COPY.noEpoch);
    expect(refused(await withdraw(w))).toBe(LP_COPY.noEpoch);
    // With the clock, the epoch picks: before 9 the older 1%, from 9 the newer 4%.
    setClock(w.chain, NOW, 8n);
    expect((ok(await deposit(w)).summary as LpDepositSummary).transferFee?.rate).toBe('1%');
    setClock(w.chain, NOW, 9n);
    expect((ok(await withdraw(w)).summary as LpWithdrawSummary).transferFee?.rate).toBe('4%');
  });

  it('what still refuses a deposit, each in its own words: a mint under another program than the pool’s, other decimals, an extension the pool program rejects', async () => {
    // The pool says classic; the mint is Token-2022.
    const w = world();
    w.chain.mint2022(w.mint, METADATA_ONLY, { decimals: 6 });
    expect(refused(await deposit(w))).toBe(LP_COPY.poolChanged("the token's program"));
    expect(refused(await deposit(world({ mintDecimals: 9 })))).toBe(LP_COPY.poolChanged("the token's decimals"));
    const hook = world({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: withExtra(EXTENSION.TransferHook) });
    expect(refused(await deposit(hook))).toBe(
      LP_COPY.tokenBlocked('It uses a transfer hook, a program that runs on every transfer and can refuse or redirect it. The pool program does not accept tokens with it.'),
    );
    // The token gone, or no longer a mint.
    const gone = world();
    gone.chain.accounts.delete(gone.mint.toBase58());
    expect(refused(await deposit(gone))).toBe(LP_COPY.poolChanged('its token mint is missing'));
    const broken = world();
    const m = broken.chain.accounts.get(broken.mint.toBase58())!;
    broken.chain.set(broken.mint, { ...m, data: m.data.subarray(0, 81) });
    expect(refused(await deposit(broken))).toMatch(/^This site does not add to pools for this token: This address is not a token this site can use/);
  });

  // Owner ruling 2026-10-07: a refusal says what this site does not do, and why. It never
  // says the TOKEN is "blocked": the token is not accused of anything.
  it('the builder’s two sentences about a token it will not add to: what this site does not do, never "blocked"', () => {
    expect(LP_COPY.tokenBlocked('It uses a transfer hook.')).toBe('This site does not add to pools for this token: It uses a transfer hook.');
    expect(LP_COPY.tokenBlockedInform('It uses a transfer hook.')).toBe(
      'This site does not take new deposits of this token (It uses a transfer hook.). You can still take your liquidity out.',
    );
    for (const s of [LP_COPY.tokenBlocked('x'), LP_COPY.tokenBlockedInform('x')]) expect(s).not.toMatch(/blocked/i);
  });

  // Owner ruling 2026-10-04: a token its creator can freeze takes deposits, with the warning.
  it('a token whose creator can freeze accounts builds, and the summary says what a freeze means for this pool and for the holder', async () => {
    const s = ok(await deposit(world({ freezeAuthority: STRANGER }))).summary as LpDepositSummary;
    expect(s.warnings).toEqual([FREEZE_DEPOSIT]);
    expect(s.priceGap).toBeNull();
    const own = s.tokenWarnings.find((x) => x.code === 'freeze-authority')!;
    expect(own.text).toContain(STRANGER.toBase58());
    expect(own.text).toMatch(/While a pool’s account for it is frozen, nobody can take liquidity out of that pool\./);
  });

  it('a freezable token whose pool vault IS frozen right now is still refused: the warning lifts nothing about the pool', async () => {
    const msg = refused(await deposit(world({ freezeAuthority: STRANGER, frozenTokenVault: true })));
    expect(msg).toMatch(/^We did not build this deposit: This pool’s own account for one of its coins is frozen by the token’s issuer/);
  });

  it('a copy of a well-known name builds, and the copy warning is on the summary', async () => {
    const w = world();
    nameToken(w.chain, w.mint, 'USD Coin', 'USDC');
    const s = ok(await deposit(w)).summary as LpDepositSummary;
    expect(s.warnings).toEqual([COPY_DEPOSIT]);
    expect(s.tokenWarnings.map((x) => x.code)).toEqual(['copies-known-name']);
  });

  it('every warning that applies is carried together: a freezable copy in a pool with no market price', async () => {
    const w = world({ freezeAuthority: STRANGER });
    nameToken(w.chain, w.mint, 'BAYLA', 'BAYLA');
    const s = ok(await deposit(w, {}, answering(NO_ROUTE))).summary as LpDepositSummary;
    expect(s.warnings).toEqual([COPY_DEPOSIT, FREEZE_DEPOSIT, NO_MARKET_DEPOSIT]);
  });

  it.each([
    ['interest-bearing', EXTENSION.InterestBearingConfig],
    ['scaled-amount', EXTENSION.ScaledUiAmountConfig],
  ] as const)('a Token-2022 token with %s amounts builds, with the line about what a wallet displays, and its withdrawal builds too', async (code, type) => {
    const w = world({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: withExtra(type), heldLp: LP_SUPPLY / 10n });
    const s = ok(await deposit(w)).summary as LpDepositSummary;
    expect(s.warnings).toEqual([AMOUNTS]);
    expect(s.tokenWarnings.map((x) => x.code)).toContain(code);
    // The leave rule: what went in can come out.
    expect((ok(await withdraw(w)).summary as LpWithdrawSummary).lpAmount).toBe(LP_SUPPLY / 20n);
  });

  // The leave rule as code, with the real verdict: this site adds to a pool for exactly
  // the extensions it can also build a withdrawal for, and for no other.
  it('for each Token-2022 extension: a deposit builds only if a withdrawal builds, and only for the one set this site builds for', async () => {
    const letIn: number[] = [];
    const letOut: number[] = [];
    for (const type of [...Object.values(EXTENSION), 99]) {
      const w = world({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: [extensionOf(type)], heldLp: LP_SUPPLY / 10n });
      if ((await deposit(w)).ok) letIn.push(type);
      if ((await withdraw(w)).ok) letOut.push(type);
    }
    const sorted = (xs: Iterable<number>) => [...xs].sort((a, b) => a - b);
    expect(sorted(letIn)).toEqual(sorted(BUILDABLE_EXTENSIONS));
    expect(sorted(letOut)).toEqual(sorted(BUILDABLE_EXTENSIONS));
    for (const type of letIn) expect(letOut, String(type)).toContain(type);
  });

  it('refused for a token account a stranger owns (naming the owner), a frozen source, and CPI Guard', async () => {
    const w = world();
    w.chain.tokenAccount(w.tokenAta, w.mint, STRANGER, 10n ** 12n);
    expect(refused(await deposit(w))).toBe(LP_COPY.foreignOwner(w.tokenAta.toBase58(), STRANGER.toBase58()));
    const f = world();
    f.chain.tokenAccount(f.tokenAta, f.mint, ME, 10n ** 12n, { state: 2 });
    expect(refused(await deposit(f))).toBe(LP_COPY.frozenSource('token'));
    const g = world({ tokenProgram: TOKEN_2022_PROGRAM_ID });
    g.chain.token2022Account(g.tokenAta, g.mint, ME, 10n ** 12n, { cpiGuard: true });
    expect(refused(await deposit(g))).toBe(LP_COPY.cpiGuard);
    // CPI Guard present but off is fine.
    g.chain.token2022Account(g.tokenAta, g.mint, ME, 10n ** 12n, { cpiGuard: false });
    ok(await deposit(g));
  });

  it('refused when the pool-share or wrapped-SOL account it would use belongs to a stranger, or is frozen', async () => {
    const w = world();
    w.chain.tokenAccount(w.lpAta, w.pool.lpMint, STRANGER, 0n);
    expect(refused(await deposit(w))).toBe(LP_COPY.foreignOwner(w.lpAta.toBase58(), STRANGER.toBase58()));
    const f = world();
    f.chain.tokenAccount(f.lpAta, f.pool.lpMint, ME, 0n, { state: 2 });
    expect(refused(await deposit(f))).toBe(LP_COPY.frozenDestination('pool-share'));
    const s = world();
    s.chain.tokenAccount(s.wsolAta, WSOL_MINT, STRANGER, 0n);
    expect(refused(await deposit(s))).toBe(LP_COPY.foreignOwner(s.wsolAta.toBase58(), STRANGER.toBase58()));
  });

  it('refused with no token account at all, naming where it looked', async () => {
    const w = world({ heldTokens: null });
    expect(refused(await deposit(w))).toBe(LP_COPY.noTokenAccount(w.tokenAta.toBase58()));
  });

  // Whole-change review 2026-10-04 (L4). A withdrawal is refused while the token account
  // it pays into has an approved spender. A deposit spends from that same account and
  // built in silence, so the wallet was let in and then refused on the way out.
  it('an approved spender on the token account: the deposit builds, and its review says a withdrawal into that account is off until it is revoked', async () => {
    const w = world({ heldLp: LP_SUPPLY / 10n });
    w.chain.tokenAccount(w.tokenAta, w.mint, ME, 10n ** 12n, { delegate: STRANGER, delegatedAmount: 1_000_000n });
    expect((ok(await deposit(w)).summary as LpDepositSummary).notices).toEqual([
      `An approved spender (${STRANGER.toBase58()}) can move up to 1 out of your token account (${w.tokenAta.toBase58()}). This site will not pay a withdrawal into that account until you revoke that approval.`,
    ]);
    // The way out for the same wallet: refused, as it always was.
    expect(refused(await withdraw(w))).toBe(LP_COPY.delegatedDestination(STRANGER.toBase58(), '1', 'token', w.tokenAta.toBase58()));
    // No approval: the review says nothing more than it did.
    expect((ok(await deposit(world())).summary as LpDepositSummary).notices).toEqual([]);
  });

  it('refused above the most this wallet can put in, saying that number (the rent band)', async () => {
    const wallet = 1_000_000_000n;
    const w = world({ wallet });
    const most = spendableSol({ lamports: wallet, walletFloor: BigInt(rent(0)), feeReserve: LP_FEE_RESERVE, lpAccountRent: BigInt(rent(165)), wsolCreateRent: BigInt(rent(165)) });
    expect(refused(await deposit(w, { maxIn: most + 1n }))).toBe(LP_COPY.rentBand(`${(Number(most) / 1e9).toFixed(9).replace(/0+$/, '')} SOL`));
    ok(await deposit(w, { maxIn: most }));
  });

  // The SOL limit is spendableSol, never the wallet's balance. Typing tokens whose SOL
  // cost is over it must not say "your wallet has {spendable}": the wallet app shows more.
  it('typing tokens that cost more SOL than this wallet can put in names the most it can add, not a false balance', async () => {
    const wallet = 1_000_000_000n;
    const w = world({ wallet });
    const most = spendableSol({ lamports: wallet, walletFloor: BigInt(rent(0)), feeReserve: LP_FEE_RESERVE, lpAccountRent: BigInt(rent(165)), wsolCreateRent: BigInt(rent(165)) });
    // 200 tokens cost about 2 SOL at this pool's price.
    const msg = refused(await deposit(w, { driving: 'token', maxIn: 200n * 10n ** 6n }));
    expect(msg).toBe(LP_COPY.rentBand(`${(Number(most) / 1e9).toFixed(9).replace(/0+$/, '')} SOL`));
    expect(msg).not.toMatch(/your wallet has/);
  });

  it('refused when the other side moved beyond the maximum shown; within the tolerance it prepares', async () => {
    const w = world();
    const shown = (ok(await deposit(w)).summary as LpDepositSummary).max.token;
    // The token halved in price since the preview: the same SOL now needs twice the tokens.
    const w2 = world({ tokens: TOKEN_RESERVE * 2n });
    const fresh = (ok(await deposit(w2, {}, priced(0.005))).summary as LpDepositSummary).max.token;
    expect(refused(await deposit(w2, { shownOtherMax: shown }, priced(0.005)))).toBe(
      LP_COPY.moved(`${(Number(fresh) / 1e6).toString()} tokens`, `${(Number(shown) / 1e6).toString()} tokens`),
    );
    // Moved, but within the tolerance of what was shown: it prepares.
    ok(await deposit(w, { shownOtherMax: shown }));
    ok(await deposit(w, { shownOtherMax: shown - shown / 200n }));
  });

  // The review's "traders pay" is the pool's own cost: the trade fee, plus the tier's
  // creator fee when the POOL's switch is on. The switch comes from the same fresh read.
  it("carries the pool's own creator-fee switch into the summary, read fresh", async () => {
    const launch = ok(await deposit(world({ launch: true, enableCreatorFee: true }), {}, answering({ kind: 'no-route', detail: 'Jupiter has no route for this token' })));
    expect((launch.summary as LpDepositSummary).enableCreatorFee).toBe(true);
    const plain = ok(await deposit(world()));
    expect((plain.summary as LpDepositSummary).enableCreatorFee).toBe(false);
  });

  it('a never-traded launch pool prepares when Jupiter answers no route, and when Jupiter is down (answer twenty-seven)', async () => {
    const w = world({ launch: true });
    const p = ok(await deposit(w, {}, answering({ kind: 'no-route', detail: 'Jupiter has no route for this token' })));
    expect((p.summary as LpDepositSummary).origin).toBe('launch-pool');
    expect((p.summary as LpDepositSummary).price.state).toBe('no-trades-yet');
    // At prepare Jupiter is down: the outside price is one row, never a gate.
    const down = ok(await deposit(world({ launch: true }), {}, answering({ kind: 'unread', detail: 'Jupiter did not give a price (HTTP 502)' })));
    expect((down.summary as LpDepositSummary).price).toMatchObject({ state: 'unread', outside: true });
  });

  // A launch pool with no route keeps its own-average check. Off that average it builds
  // too, and the review is told which price it is off: its own, not the market's.
  it('a launch pool pushed to double its own half-hour average builds, and the gap and the loss are said against its own average', async () => {
    const w = world({ launch: true });
    // One hour of trading at half today's price, last written ten seconds ago.
    const Q32 = 1n << 32n;
    const [first, last] = [NOW - 3_610n, NOW - 10n];
    const own = 5n * Q32 * (last - first);
    const other = ((Q32 * Q32) / (5n * Q32)) * (last - first);
    const [c0, c1] = w.pool.quoteIsToken0 ? [other, own] : [own, other];
    w.chain.set(w.pool.observation, {
      lamports: rent(4075),
      owner: CPSWAP,
      data: observationBytes({ pool: w.pool.address, index: 1, lastUpdate: last, obs: [[0, first, 0n, 0n], [1, last, c0, c1]] }),
    });
    const s = ok(await deposit(w, {}, answering(NO_ROUTE))).summary as LpDepositSummary;
    expect(s.price).toMatchObject({ state: 'disagrees', against: 'own-average' });
    expect(s.priceGap!.diff).toBeCloseTo(0.994, 2);
    const reference = s.price.state === 'disagrees' ? s.price.reference : 0;
    const loss = estimatedLoss({ quoteAmount: s.quoted.quote, token: s.quoted.token, tokenDecimals: 6, marketPricePerToken: reference, quote: SOL_QUOTE })!;
    expect(s.priceGap!.lossQuote).toBe(loss);
    expect(loss).toBeGreaterThan(0n);
    expect(s.warnings).toEqual([
      'Its price is 99.4% above its own average over the last half hour. Someone may have just pushed it; if you add now, whoever trades it back takes up to about 5.7% of what you add (about $5.68 per $100).',
      `At these amounts, a move back to its own average would take up to about ${(Number(loss) / 1e9).toFixed(9).replace(/0+$/, '')} SOL of what you put in. That is an estimate.`,
    ]);
    // Nothing here names a market this token does not have.
    expect(s.warnings.join(' ')).not.toMatch(/outside price|market price/);
  });

  // Review, 2026-10-04 (leave/L2). With no route, a pool a stranger opened for a token
  // that has a launch pool was "no market" at any price. The builder reads the launch
  // pool itself, so the review says the gap and its cost from fresh reads.
  describe('a pool anyone could open, for a token with a launch pool and no route', () => {
    /** The launch pool (10 SOL, 1,000 tokens: 0.01 SOL a token, never traded) beside a stranger's pool at the standard address. */
    function besideLaunch(o: { sol?: bigint; tokens?: bigint; launch?: Partial<Parameters<typeof addPool>[2]> } = {}) {
      const w = world({ sol: o.sol ?? 10n ** 9n, tokens: o.tokens ?? 10n * 10n ** 6n });
      const launch = addPool(w.chain, w.mint, { sol: SOL_RESERVE, tokens: TOKEN_RESERVE, launch: true, ...o.launch });
      return { w, launch };
    }
    /** An hour of steady trading on `pool` at `perBase` lamports a token base unit, last written ten seconds ago. */
    function traded(chain: FakeChain, pool: PoolFixture, perBase: bigint) {
      const data = steadyRecord({ pool: pool.address, quoteIsToken0: pool.quoteIsToken0, perBaseX32: perBase << 32n, first: NOW - 3_610n, last: NOW - 10n });
      chain.set(pool.observation, { lamports: rent(4075), owner: CPSWAP, data });
    }
    /** Every address each account read asked for, in order. */
    function reads(w: World): string[][] {
      const asked: string[][] = [];
      const orig = w.chain.getMultipleAccountsInfo;
      w.chain.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
        asked.push(keys.map((k) => k.toBase58()));
        return orig(keys);
      };
      return asked;
    }
    const GAP = 'Its price is 900.0% above the launch pool’s price. If you add now, whoever trades it back takes up to about 42.5% of what you add (about $42.50 per $100).';
    const summaryOf = async (w: World, r: LpPrepareReads = answering(NO_ROUTE)) => ok(await deposit(w, {}, r)).summary as LpDepositSummary;

    it('at ten times the launch price it builds as off-price: the gap and the estimated loss, against the launch pool read just now', async () => {
      // The stranger's pool: 1 SOL against 10 tokens, 0.1 SOL a token.
      for (const history of ['never traded', 'traded at its price for an hour'] as const) {
        const { w, launch } = besideLaunch();
        if (history !== 'never traded') traded(w.chain, launch, 10n);
        const s = await summaryOf(w);
        expect(s.origin, history).toBe('standard');
        expect(s.price, history).toMatchObject({ state: 'disagrees', against: 'launch-pool' });
        if (s.price.state !== 'disagrees') throw new Error('unreachable');
        expect(s.price.reference).toBeCloseTo(0.01, 12);
        expect(s.priceGap!.diff).toBeCloseTo(9, 9);
        const loss = estimatedLoss({ quoteAmount: s.quoted.quote, token: s.quoted.token, tokenDecimals: 6, marketPricePerToken: s.price.reference, quote: SOL_QUOTE })!;
        expect(loss).toBeGreaterThan(0n);
        expect(s.priceGap!.lossQuote).toBe(loss);
        expect(s.warnings).toEqual([
          GAP,
          `At these amounts, a move back to the launch pool’s price would take up to about ${(Number(loss) / 1e9).toFixed(9).replace(/0+$/, '')} SOL of what you put in. That is an estimate.`,
        ]);
        // Nothing says the price was compared with nothing, and nothing names Jupiter's price.
        expect(s.warnings.join(' ')).not.toMatch(/not checked against anything|outside price/);
      }
    });

    // A never-traded launch pool's price moves only by a transfer into a vault (M-1009-6),
    // and a pool whose price moved that way is no reference: the review says so.
    it('the launch pool is read fresh: tokens sent into it after the page read it take it away as a reference, and the review follows', async () => {
      // The stranger's pool sits at 0.02 SOL a token. The page saw the launch pool there too.
      const { w, launch } = besideLaunch({ sol: 2n * 10n ** 9n, tokens: 100n * 10n ** 6n, launch: { sol: 2n * SOL_RESERVE } });
      expect((await summaryOf(w)).price).toMatchObject({ state: 'agrees', against: 'launch-pool' });
      // Before Review, as many tokens again are sent straight into the launch pool's token vault: 0.01 a token, its shares unchanged.
      w.chain.tokenAccount(launch.tokenVault, w.mint, new PublicKey(w.chain.accounts.get(launch.tokenVault.toBase58())!.data.subarray(32, 64)), 2n * TOKEN_RESERVE);
      const s = await summaryOf(w);
      expect(s.price).toMatchObject({ state: 'no-market', detail: 'Jupiter has no route for this token' });
      expect(s.warnings).toEqual([NO_MARKET_DEPOSIT]);
    });

    it('at the launch price it agrees with the launch pool: nothing to warn of, and no price gap', async () => {
      const { w } = besideLaunch({ sol: SOL_RESERVE / 2n, tokens: TOKEN_RESERVE / 2n });
      const s = await summaryOf(w);
      expect(s.price).toMatchObject({ state: 'agrees', against: 'launch-pool' });
      expect(s.warnings).toEqual([]);
      expect(s.priceGap).toBeNull();
    });

    // Unread stays unread: no reference, so the deposit is "no market", as it was.
    it('no reference is "no market", never a refusal: the launch read fails, the launch pool is off its own average, or its accounts are not the ones its address gives', async () => {
      const failing = besideLaunch();
      const orig = failing.w.chain.getMultipleAccountsInfo;
      failing.w.chain.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
        if (keys.some((k) => k.equals(failing.launch.address))) throw new Error('HTTP 502');
        return orig(keys);
      };
      const pushed = besideLaunch();
      traded(pushed.w.chain, pushed.launch, 5n);
      const wrongVault = besideLaunch({ launch: { record: { token0Vault: Keypair.generate().publicKey } } });
      for (const [name, w] of [['the read fails', failing.w], ['pushed', pushed.w], ['a vault that is not its own', wrongVault.w]] as const) {
        const s = await summaryOf(w);
        expect(s.price, name).toMatchObject({ state: 'no-market', detail: 'Jupiter has no route for this token' });
        expect(s.warnings, name).toEqual([NO_MARKET_DEPOSIT]);
        expect(s.priceGap, name).toBeNull();
      }
    });

    it('the launch pool is read once, in one call with its vaults, its price record and the clock, and only when it decides something', async () => {
      const { w, launch } = besideLaunch();
      const noRoute = reads(w);
      await summaryOf(w);
      const launchReads = noRoute.filter((keys) => keys.includes(launch.address.toBase58()));
      expect(launchReads).toEqual([[launch.address, launch.vault0, launch.vault1, launch.observation, new PublicKey('SysvarC1ock11111111111111111111111111111111')].map((k) => k.toBase58())]);

      // Jupiter has a price: that is the reference, and the launch pool is not read at all.
      const withPrice = besideLaunch();
      const priced1 = reads(withPrice.w);
      expect((await summaryOf(withPrice.w, priced(0.1))).price).toMatchObject({ state: 'agrees', against: 'outside' });
      expect(priced1.flat()).not.toContain(withPrice.launch.address.toBase58());

      // Jupiter is down: one row (answer twenty-seven), and the launch pool does not stand in.
      const down = besideLaunch();
      const downReads = reads(down.w);
      expect((await summaryOf(down.w, answering({ kind: 'unread', detail: 'Jupiter did not give a price (HTTP 502)' }))).price).toMatchObject({ state: 'unread', outside: true });
      expect(downReads.flat()).not.toContain(down.launch.address.toBase58());

      // A deposit into the launch pool itself reads it once, as the pool it writes to.
      const own = world({ launch: true });
      const ownReads = reads(own);
      expect((await summaryOf(own)).price.state).toBe('no-trades-yet');
      expect(ownReads.filter((keys) => keys.includes(own.pool.address.toBase58()))).toHaveLength(1);
    });

    it('removing liquidity never reads the launch pool, and prepares whatever it holds', async () => {
      const w = holding({ sol: 10n ** 9n, tokens: 10n * 10n ** 6n });
      const launch = addPool(w.chain, w.mint, { sol: SOL_RESERVE, tokens: TOKEN_RESERVE, launch: true });
      const asked = reads(w);
      ok(await withdraw(w));
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.flat()).not.toContain(launch.address.toBase58());
    });
  });

  // Owner ruling 2026-10-07: a brand-new launch pool (no route, too short a record) takes
  // deposits. Its record proves nothing yet, so the price was checked against nothing: the
  // builder builds, and the warning reaches the review the person signs. "Too short" is
  // under 24 minutes since M-1009-6 (ownPrice.ts TRUSTED_HISTORY_SECS).
  describe('a launch pool with no route and under 24 minutes of trading', () => {
    const TOO_NEW =
      'This pool has traded for under 24 minutes and Jupiter has no price for this token, so its price was checked against nothing. If someone has just pushed it, a deposit now pays for that.';
    /** A launch pool that has traded steadily at today's price since `age` seconds ago, last written ten seconds ago. */
    const tradedFor = (age: bigint, o: Parameters<typeof world>[0] = {}) => {
      const w = world({ launch: true, ...o });
      const data = steadyRecord({ pool: w.pool.address, quoteIsToken0: w.pool.quoteIsToken0, perBaseX32: 10n << 32n, first: NOW - age, last: NOW - 10n });
      w.chain.set(w.pool.observation, { lamports: rent(4075), owner: CPSWAP, data });
      return w;
    };

    it('it builds as "too new": the warning is on the summary, with no price gap, and the transaction is the one an older pool gets', async () => {
      const young = ok(await deposit(tradedFor(120n), {}, answering(NO_ROUTE)));
      const s = young.summary as LpDepositSummary;
      expect(s.origin).toBe('launch-pool');
      expect(s.price).toEqual({ state: 'too-new', pool: expect.closeTo(0.01, 12), historySecs: 120n });
      expect(s.warnings).toEqual([TOO_NEW]);
      expect(s.priceGap).toBeNull();
      // The warning decides nothing: the same shares, limits and bounds as a pool an hour old.
      const old = ok(await deposit(tradedFor(3_610n), {}, answering(NO_ROUTE)));
      const o = old.summary as LpDepositSummary;
      expect(o.price).toMatchObject({ state: 'agrees', against: 'own-average' });
      expect(o.warnings).toEqual([]);
      expect([s.lpAmount, s.max, s.quoted]).toEqual([o.lpAmount, o.max, o.quoted]);
      expect(young.check.expect.maxSolOut).toBe(old.check.expect.maxSolOut);
    });

    it('one second short of 24 minutes is "too new"; at 24 minutes it is checked against its own average', async () => {
      expect((ok(await deposit(tradedFor(1_439n), {}, answering(NO_ROUTE))).summary as LpDepositSummary).price.state).toBe('too-new');
      expect((ok(await deposit(tradedFor(1_440n), {}, answering(NO_ROUTE))).summary as LpDepositSummary).price.state).toBe('agrees');
    });

    // UNREAD IS STILL REFUSED for the pool's own reads: the same brand-new pool builds nothing
    // when its clock or its price record was not read. Jupiter not answering is one row (answer twenty-seven).
    it('nothing is built when the clock was not read, or when its price record is missing; Jupiter failing to answer is no gate', async () => {
      expect((ok(await deposit(tradedFor(120n), {}, answering({ kind: 'unread', detail: 'Jupiter did not give a price (HTTP 502)' }))).summary as LpDepositSummary).price).toMatchObject({ state: 'unread', outside: true });
      const noClock = tradedFor(120n);
      setClock(noClock.chain, null);
      expect(refused(await deposit(noClock, {}, answering(NO_ROUTE)))).toMatch(/^We did not build this deposit: .*network clock/);
      const noRecord = tradedFor(120n);
      noRecord.chain.accounts.delete(noRecord.pool.observation.toBase58());
      expect(refused(await deposit(noRecord, {}, answering(NO_ROUTE)))).toMatch(/^We did not build this deposit: .*its price record account is missing/);
    });

    it('it lifts nothing else: the same pool with withdrawals switched off is still refused', async () => {
      expect(refused(await deposit(tradedFor(120n, { status: POOL_STATUS_DISABLE_WITHDRAW }), {}, answering(NO_ROUTE)))).toMatch(/^We did not build this deposit: Withdrawals are switched off/);
    });
  });

  // M-1009-6 at prepare time, on the fresh read: the same rule as the card (assessPool). A
  // launch pool whose price may have moved without a trade builds, and its warning reaches
  // the review the person signs (warn, not refuse). Removing never reads any of it.
  describe('a launch pool with no route whose price may have moved without a trade', () => {
    const RESERVES_MOVED =
      'Nobody has traded in this pool, yet it holds more than its shares account for, and Jupiter has no price for this token. Someone may have moved its price by sending tokens or SOL straight into it; if so, a deposit now pays for that.';
    const TOO_QUIET =
      'This pool has had long gaps between trades over the last half hour, and Jupiter has no price for this token, so its own average cannot show its price is honest. If someone moved it between trades, a deposit now pays for that.';
    /** The launch pool as the pool program opened it (10 SOL, 1,000 tokens), holding `tokens` now; the wallet holds a tenth of its shares. */
    const opened = (tokens = TOKEN_RESERVE) => world({ launch: true, tokens, lpSupply: isqrt(SOL_RESERVE * TOKEN_RESERVE), heldLp: isqrt(SOL_RESERVE * TOKEN_RESERVE) / 10n });
    /** A price record at `perBase` lamports a token base unit, a slot every `step` seconds for an hour, ending `endedAgo` seconds ago. */
    const record = (w: World, perBase: bigint, step: bigint, endedAgo = 10n) => {
      const data = steadyRecord({ pool: w.pool.address, quoteIsToken0: w.pool.quoteIsToken0, perBaseX32: perBase << 32n, first: NOW - endedAgo - 3_600n, last: NOW - endedAgo, step });
      w.chain.set(w.pool.observation, { lamports: rent(4075), owner: CPSWAP, data });
    };

    it('never traded, tokens sent straight into its vault: it builds, with the warning on the summary; Remove still prepares', async () => {
      const w = opened(2n * TOKEN_RESERVE);
      const s = ok(await deposit(w, {}, answering(NO_ROUTE))).summary as LpDepositSummary;
      expect(s.price.state).toBe('reserves-moved');
      expect(s.warnings).toEqual([RESERVES_MOVED]);
      expect(s.priceGap).toBeNull();
      expect((await withdraw(w)).ok).toBe(true);
    });

    it('a transfer, then one dust swap (two slots an hour apart, both at the moved price): it builds, warned; Remove still prepares', async () => {
      const w = opened(2n * TOKEN_RESERVE);
      record(w, 5n, 3_600n);
      const s = ok(await deposit(w, {}, answering(NO_ROUTE))).summary as LpDepositSummary;
      expect(s.price.state).toBe('too-quiet');
      expect(s.warnings).toEqual([TOO_QUIET]);
      expect((await withdraw(w)).ok).toBe(true);
    });

    it('steady trading that stopped an hour ago: warned the same way', async () => {
      const w = opened();
      record(w, 10n, 60n, 3_600n);
      expect((ok(await deposit(w, {}, answering(NO_ROUTE))).summary as LpDepositSummary).warnings).toEqual([TOO_QUIET]);
    });

    it('the warning decides nothing: the same shares, limits and bounds as the same pool trading steadily up to now, which has nothing to warn of', async () => {
      const quiet = opened();
      record(quiet, 10n, 60n, 3_600n);
      const steady = opened();
      record(steady, 10n, 60n);
      const q = ok(await deposit(quiet, {}, answering(NO_ROUTE)));
      const s = ok(await deposit(steady, {}, answering(NO_ROUTE)));
      expect((s.summary as LpDepositSummary).price).toMatchObject({ state: 'agrees', against: 'own-average' });
      expect((s.summary as LpDepositSummary).warnings).toEqual([]);
      const [qs, ss] = [q.summary as LpDepositSummary, s.summary as LpDepositSummary];
      expect([qs.lpAmount, qs.max, qs.quoted]).toEqual([ss.lpAmount, ss.max, ss.quoted]);
      expect(q.check.expect.maxSolOut).toBe(s.check.expect.maxSolOut);
    });

    it('two sides below what its shares account for (a state the pool program never makes): unread, so nothing is built', async () => {
      expect(refused(await deposit(opened(TOKEN_RESERVE / 2n), {}, answering(NO_ROUTE)))).toMatch(/^We did not build this deposit: .*below what its shares account for/);
    });
  });

  it('existing wrapped SOL is never closed, and only what the pool did not use may stay in it', async () => {
    const w = world({ heldWsol: 500_000_000n });
    const p = ok(await deposit(w));
    expect(p.steps.some((s) => s.kind === 'close-wsol')).toBe(false);
    expect((p.summary as LpDepositSummary).unwrapsWsol).toBe(false);
    expect((p.summary as LpDepositSummary).wsolHeldBefore).toBe(500_000_000n);
    const row = p.check.expect.tokens.find((t) => t.account.equals(w.wsolAta))!;
    expect([row.minDelta, row.maxDelta]).toEqual([0n, 100_000_000n - 1n]);
  });

  // Mainnet, 2026-10-02: the wrap's sync also credits a kept account set up under the old
  // rent with its old reserve's surplus (550,840), so the upper bound carries it too.
  it('kept wrapped SOL in an account set up under the old rent: both bounds move up by exactly that surplus', async () => {
    const SURPLUS = 550_840n;
    const w = world({ heldWsol: 500_000_000n });
    w.chain.tokenAccount(w.wsolAta, WSOL_MINT, ME, 500_000_000n, { native: { reserve: BigInt(rent(165)) + SURPLUS } });
    const p = ok(await deposit(w));
    const row = p.check.expect.tokens.find((t) => t.account.equals(w.wsolAta))!;
    expect([row.minDelta, row.maxDelta]).toEqual([SURPLUS, 100_000_000n - 1n + SURPLUS]);
  });

  it('wrapped SOL that reaches an empty account between the builder’s read and the balance read is BLOCKED, not unwrapped', async () => {
    const w = world();
    const orig = w.chain.getMultipleAccountsInfo;
    let n = 0;
    w.chain.getMultipleAccountsInfo = async (keys: PublicKey[]) => {
      // The pipeline's balance read is the second account read.
      if (++n === 2) w.chain.tokenAccount(w.wsolAta, WSOL_MINT, ME, 250_000_000n);
      return orig(keys);
    };
    const r = await deposit(w);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.outcome).toMatchObject({ stage: 'simulate', message: expect.stringMatching(/^Blocked: the simulation shows a different token amount/) });
  });

  // A spender approved on the account the new shares land in can move them out: the
  // shares would not be only yours. A drainer's usual approval is exactly this.
  it('a pool-share account an approved spender can still draw from is refused, naming the spender; one with nothing left to spend is not', async () => {
    const w = world();
    w.chain.tokenAccount(w.lpAta, w.pool.lpMint, ME, 0n, { delegate: STRANGER, delegatedAmount: 5n });
    expect(refused(await deposit(w))).toBe(LP_COPY.delegatedDestination(STRANGER.toBase58(), '0.000000005', 'pool-share', w.lpAta.toBase58()));
    const spent = world();
    spent.chain.tokenAccount(spent.lpAta, spent.pool.lpMint, ME, 0n, { delegate: STRANGER, delegatedAmount: 0n });
    expect((ok(await deposit(spent)).summary as LpDepositSummary).notices).toEqual([]);
  });

  it('a pool-share account a stranger can close once it is empty is a notice, not a refusal', async () => {
    const w = world();
    w.chain.tokenAccount(w.lpAta, w.pool.lpMint, ME, 0n, { closeAuthority: STRANGER });
    expect((ok(await deposit(w)).summary as LpDepositSummary).notices).toEqual([LP_COPY.closeAuthorityNotice(STRANGER.toBase58(), 'pool-share')]);
  });

  // Wrapped SOL is native: its close authority can close it with SOL inside and keep
  // every lamport. Kept, the unused SOL would sit there; empty, our close would fail.
  it('a wrapped-SOL account a stranger can close is refused, kept or empty, and so is a kept one a spender can draw from', async () => {
    const kept = world({ heldWsol: 10_000_000n });
    kept.chain.tokenAccount(kept.wsolAta, WSOL_MINT, ME, 10_000_000n, { closeAuthority: STRANGER });
    expect(refused(await deposit(kept))).toMatch(new RegExp(`^${STRANGER.toBase58()} can close your wrapped-SOL account .* and take what is in it`));
    const empty = world({ heldWsol: 0n });
    empty.chain.tokenAccount(empty.wsolAta, WSOL_MINT, ME, 0n, { closeAuthority: STRANGER });
    expect(refused(await deposit(empty))).toMatch(new RegExp(`^${STRANGER.toBase58()} can close your wrapped-SOL account`));
    const spender = world({ heldWsol: 10_000_000n });
    spender.chain.tokenAccount(spender.wsolAta, WSOL_MINT, ME, 10_000_000n, { delegate: STRANGER, delegatedAmount: 10_000_000n });
    expect(refused(await deposit(spender))).toBe(
      `An approved spender (${STRANGER.toBase58()}) can move up to 0.01 wrapped SOL out of your wrapped-SOL account, and this would leave SOL in it. Revoke that approval in your wallet, then try again.`,
    );
    // Empty: it is filled, used and closed in this one transaction, so a spender can take nothing.
    const closed = world({ heldWsol: 0n });
    closed.chain.tokenAccount(closed.wsolAta, WSOL_MINT, ME, 0n, { delegate: STRANGER, delegatedAmount: 10_000_000n });
    expect(ok(await deposit(closed)).steps.some((s) => s.kind === 'close-wsol')).toBe(true);
  });
});

// ── withdraw ─────────────────────────────────────────────────────────────────

describe('a pool opened on the launch tier (fee tier 0) without a launch', () => {
  const tier0 = deriveAmmConfig(CPSWAP, 0);

  it('takes no deposit from this site, at the standard address or at its own', async () => {
    for (const address of [undefined, Keypair.generate().publicKey]) {
      expect(refused(await deposit(world({ ammConfig: tier0, address })))).toBe(LP_COPY.launchTier);
    }
  });

  it('still lets a holder take their liquidity out', async () => {
    const p = ok(await withdraw(holding({ ammConfig: tier0, address: Keypair.generate().publicKey })));
    expect(p.steps.map((s) => s.kind)).toContain('pool-withdraw');
  });

  it('the launch pool on the same tier still takes a deposit', async () => {
    ok(await deposit(world({ ammConfig: tier0, launch: true })));
  });
});

describe('prepareLpWithdraw: the leave rule', () => {
  it('a clean withdrawal: one withdrawal, a minimum of at least 1 on each side, and it all comes to you', async () => {
    const w = holding();
    const p = ok(await withdraw(w));
    const s = p.summary as LpWithdrawSummary;
    expect(s.lpAmount).toBe(LP_SUPPLY / 20n);
    expect(s.min.quote >= 1n && s.min.token >= 1n).toBe(true);
    expect(s.min.quote <= s.quoted.quote && s.min.token <= s.quoted.token).toBe(true);
    expect(s.keep).toBe(LP_SUPPLY / 20n);
    expect(s.tokenAccountRent).toBe(0n);
    expect(p.steps.filter((x) => x.kind === 'pool-withdraw')).toHaveLength(1);
    // Everything arriving has no upper bound: a donation to the pool never blocks leaving.
    expect(p.check.expect.tokens.find((t) => t.account.equals(w.tokenAta))!.maxDelta).toBe(2n ** 64n);
    const all = ok(await withdraw(w, { pctBps: 10_000n })).summary as LpWithdrawSummary;
    expect([all.all, all.lpAmount, all.keep]).toEqual([true, LP_SUPPLY / 10n, 0n]);
  });

  it('prepares while every fact that refuses a deposit holds', async () => {
    const cases: Array<[string, Parameters<typeof world>[0], ((w: World) => void)?]> = [
      ['the deposit switch is off', { status: POOL_STATUS_DISABLE_DEPOSIT }],
      ['swaps are switched off', { status: POOL_STATUS_DISABLE_SWAP }],
      ['the pool opens in 10 years', { openTime: NOW + 10n * 365n * 24n * 3600n }],
      // A token blocked for new deposits: its mint reads as never set up.
      ['the token is blocked (a mint that was never set up)', {}, (w) => { w.chain.accounts.get(w.mint.toBase58())!.data[45] = 0; }],
    ];
    for (const [why, o, change] of cases) {
      const w = holding(o);
      change?.(w);
      // Each of these does refuse a deposit ...
      expect((await deposit(w)).ok, why).toBe(false);
      // ... and none of them stops the way out.
      expect((await withdraw(w)).ok, why).toBe(true);
    }
  });

  it('prepares while every fact that only WARNS a deposit holds, and says nothing about them: leaving never depends on a warning', async () => {
    const freezable = holding({ freezeAuthority: STRANGER });
    const copy = holding();
    nameToken(copy.chain, copy.mint, 'USD Coin', 'USDC');
    for (const w of [freezable, copy]) {
      const s = ok(await withdraw(w)).summary as LpWithdrawSummary;
      expect(s.notices).toEqual([]);
    }
  });

  it('prepares while the price disagrees by 50%: no outside price is read at all', async () => {
    // A 2x push on the SOL side. prepareLpWithdraw takes no price reader.
    const r = await withdraw(holding({ sol: SOL_RESERVE * 2n }));
    expect(r.ok).toBe(true);
    expect(prepareLpWithdraw.length).toBe(3);
  });

  it('prepares while the token cannot be classified and the fee settings cannot be read', async () => {
    const w = holding();
    // A mint that no longer decodes as one (blocked as "not a token") ...
    const m = w.chain.accounts.get(w.mint.toBase58())!;
    w.chain.set(w.mint, { ...m, data: m.data.subarray(0, 81) });
    // ... and the pool's config account gone.
    w.chain.accounts.delete(decodePoolState(w.pool.address.toBase58(), w.chain.accounts.get(w.pool.address.toBase58())!.data)!.ammConfig);
    const p = ok(await withdraw(w));
    expect((p.summary as LpWithdrawSummary).config).toBeNull();
    expect((p.summary as LpWithdrawSummary).notices.join(' ')).toMatch(/This site does not take new deposits of this token \(/);
  });

  it('says what would stop a deposit, without refusing: swaps off, a far open time, a blocked token', async () => {
    const off = ok(await withdraw(holding({ status: POOL_STATUS_DISABLE_SWAP }))).summary as LpWithdrawSummary;
    expect(off.notices).toContain(LP_COPY.swapsOff);
    const later = ok(await withdraw(holding({ openTime: NOW + 3600n }))).summary as LpWithdrawSummary;
    expect(later.notices.join(' ')).toMatch(/^Swaps on this pool are blocked until .*That does not stop you taking your liquidity out\.$/);
    const never = holding();
    never.chain.accounts.get(never.mint.toBase58())!.data[45] = 0;
    const blocked = ok(await withdraw(never)).summary as LpWithdrawSummary;
    expect(blocked.notices).toEqual([LP_COPY.tokenBlockedInform('This token mint was never set up.')]);
  });
});

describe('prepareLpWithdraw: what may refuse it', () => {
  it('the pool program’s withdraw switch, and a frozen vault, each with its own words', async () => {
    expect(refused(await withdraw(holding({ status: POOL_STATUS_DISABLE_WITHDRAW })))).toBe(LP_COPY.withdrawBit);
    // A SOL pool has one vault anyone can freeze, the token's: the words are as they were.
    expect(refused(await withdraw(holding({ frozenTokenVault: true })))).toBe(
      "The token's issuer has frozen this pool's own account for one of its coins, so nothing can move in or out, for anyone. That is the issuer's doing, not the pool program's.",
    );
    // On a pool paired with a coin whose issuer can freeze, the frozen vault may be the coin's.
    expect(LP_COPY.vaultFrozen("The token's issuer, or USDC's,")).toBe(
      "The token's issuer, or USDC's, has frozen this pool's own account for one of its coins, so nothing can move in or out, for anyone. That is the issuer's doing, not the pool program's.",
    );
  });

  // The row still offers Remove in this state, so the "Leaving without this site" block
  // is not on screen: the refusal must stand on its own and point at nothing.
  it('a token this site cannot build for: says the program still allows it, and points at no section that is not shown', async () => {
    const w = holding({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: withExtra(EXTENSION.TransferHook) });
    const msg = refused(await withdraw(w));
    expect(msg).toMatch(/^This site cannot build a withdrawal for this token yet \(it uses a transfer hook[^)]*\)\. The pool program still lets you withdraw/);
    expect(msg).not.toMatch(/Leaving without this site|\bsee\b/i);
  });

  // Owner, 2026-10-29: a token with a transfer fee can be taken back out. withdraw.rs pays
  // the floor share less the fee and holds the minimum to what is left; this chain's pool
  // program does the same, so a minimum set before the fee is refused at the test run.
  it('a token with a transfer fee is withdrawn: what reaches the wallet is the payout less the fee, and the minimum is held to that', async () => {
    const w = holding({ tokenProgram: TOKEN_2022_PROGRAM_ID, mintExtensions: [[EXT.TransferFeeConfig, 108], ...METADATA_ONLY] });
    setTransferFee(w.chain, w.mint, { basisPoints: 500 });
    const p = ok(await withdraw(w));
    const s = p.summary as LpWithdrawSummary;
    const tokOut = s.quoted.token + s.transferFee!.kept;
    expect(s.transferFee).toEqual({ rate: '5%', kept: (tokOut * 500n + 9_999n) / 10_000n });
    expect(s.min.token).toBeLessThanOrEqual(s.quoted.token);
    const tok = p.simulated.tokenDeltas.find((d) => d.account.equals(s.tokenAccount))!;
    expect(tok.delta).toBe(s.quoted.token);
  });

  it('a payout account a stranger owns is refused, naming the owner; required memos are refused; so is a spender who could take the payout', async () => {
    const w = holding();
    w.chain.tokenAccount(w.tokenAta, w.mint, STRANGER, 0n);
    expect(refused(await withdraw(w))).toBe(LP_COPY.foreignOwner(w.tokenAta.toBase58(), STRANGER.toBase58()));
    const x = holding();
    x.chain.tokenAccount(x.wsolAta, WSOL_MINT, STRANGER, 0n);
    expect(refused(await withdraw(x))).toBe(LP_COPY.foreignOwner(x.wsolAta.toBase58(), STRANGER.toBase58()));
    const m = holding({ tokenProgram: TOKEN_2022_PROGRAM_ID });
    m.chain.token2022Account(m.tokenAta, m.mint, ME, 0n, { memoRequired: true });
    expect(refused(await withdraw(m))).toBe(LP_COPY.memosRequired);
    const d = holding();
    d.chain.tokenAccount(d.tokenAta, d.mint, ME, 0n, { delegate: STRANGER, delegatedAmount: 1_000_000n });
    expect(refused(await withdraw(d))).toBe(LP_COPY.delegatedDestination(STRANGER.toBase58(), '1', 'token', d.tokenAta.toBase58()));
  });

  // The withdrawal's SOL lands in the signer's wrapped-SOL account. Kept, a stranger
  // who can close it takes the payout in the next slot; empty, the close we plan is
  // refused on chain (only that authority may sign it), so it is said here instead.
  it('a wrapped-SOL account a stranger can close is refused, kept or empty; a kept one a spender can draw from too', async () => {
    const kept = holding({ heldWsol: 10_000_000n });
    kept.chain.tokenAccount(kept.wsolAta, WSOL_MINT, ME, 10_000_000n, { closeAuthority: STRANGER });
    expect(refused(await withdraw(kept))).toMatch(new RegExp(`^${STRANGER.toBase58()} can close your wrapped-SOL account \\(${kept.wsolAta.toBase58()}\\) and take what is in it`));
    const empty = holding({ heldWsol: 0n });
    empty.chain.tokenAccount(empty.wsolAta, WSOL_MINT, ME, 0n, { closeAuthority: STRANGER });
    expect(refused(await withdraw(empty))).toMatch(new RegExp(`^${STRANGER.toBase58()} can close your wrapped-SOL account`));
    const spender = holding({ heldWsol: 10_000_000n });
    spender.chain.tokenAccount(spender.wsolAta, WSOL_MINT, ME, 10_000_000n, { delegate: STRANGER, delegatedAmount: 1n });
    expect(refused(await withdraw(spender))).toMatch(/^An approved spender .* wrapped-SOL account, and this would leave SOL in it\./);
    // The signer as its own close authority is fine.
    const own = holding({ heldWsol: 10_000_000n });
    own.chain.tokenAccount(own.wsolAta, WSOL_MINT, ME, 10_000_000n, { closeAuthority: ME });
    ok(await withdraw(own));
  });

  it('a payout token account a stranger can close once it is empty is a notice, not a refusal', async () => {
    const w = holding();
    w.chain.tokenAccount(w.tokenAta, w.mint, ME, 0n, { closeAuthority: STRANGER });
    expect((ok(await withdraw(w)).summary as LpWithdrawSummary).notices).toContain(LP_COPY.closeAuthorityNotice(STRANGER.toBase58(), 'token'));
  });

  it('a pool-share account that is not the signer’s, not this pool’s share, or holds none is refused', async () => {
    const w = holding();
    w.chain.tokenAccount(w.lpAta, w.pool.lpMint, STRANGER, 5n);
    expect(refused(await withdraw(w))).toBe(LP_COPY.shareChanged);
    const x = holding();
    x.chain.tokenAccount(x.lpAta, Keypair.generate().publicKey, ME, 5n);
    expect(refused(await withdraw(x))).toBe(LP_COPY.shareChanged);
    const z = holding({ heldLp: 0n });
    expect(refused(await withdraw(z))).toBe(LP_COPY.shareChanged);
  });

  it('too small, a dust remainder, and a bad percent each say so', async () => {
    // 1,000 lamports over 10^9 shares: one side needs 10^6 shares.
    const thin = world({ sol: 1_000n, tokens: 10n ** 12n, heldLp: 1_500_000n });
    expect(refused(await withdraw(thin, { pctBps: 5_000n }))).toBe(LP_COPY.tooSmallWithdraw);
    expect(refused(await withdraw(thin, { pctBps: 7_000n }))).toBe(LP_COPY.dustRemainder('0.00045'));
    expect(refused(await withdraw(thin, { pctBps: 0n }))).toBe(LP_COPY.badPercent);
    ok(await withdraw(thin, { pctBps: 10_000n }));
  });
});

describe('prepareLpWithdraw: from the exact account found', () => {
  it('a pool-share account that is not the associated one: it prepares, and the transaction pins THAT account', async () => {
    const w = world();
    const other = Keypair.generate().publicKey;
    w.chain.tokenAccount(other, w.pool.lpMint, ME, LP_SUPPLY / 10n);
    const p = ok(await withdraw(w, { lpAccount: other }));
    const step = p.steps.find((s) => s.kind === 'pool-withdraw');
    expect(step?.kind === 'pool-withdraw' && step.lpAccount.equals(other)).toBe(true);
    expect(p.check.intent.kind === 'lp-withdraw' && 'pins' in p.check.intent && p.check.intent.pins.lpAccount.equals(other)).toBe(true);
  });
});

describe('Token-2022 account size (D20)', () => {
  it('a token account is 170 bytes for a metadata-only mint AND for a Token-2022 mint with no extensions (getAccountLenForMint says 165)', () => {
    const acc = (data: Uint8Array, owner: PublicKey) => ({ address: 'x', data, owner: owner.toBase58(), lamports: 1 });
    const c = new FakeChain();
    const a = Keypair.generate().publicKey;
    const b = Keypair.generate().publicKey;
    const k = Keypair.generate().publicKey;
    c.mint2022(a, METADATA_ONLY).mint2022(b, []).mint(k);
    expect(tokenAccountSize(acc(c.accounts.get(a.toBase58())!.data, TOKEN_2022_PROGRAM_ID))).toBe(170);
    expect(tokenAccountSize(acc(c.accounts.get(b.toBase58())!.data, TOKEN_2022_PROGRAM_ID))).toBe(170);
    expect(tokenAccountSize(acc(c.accounts.get(k.toBase58())!.data, TOKEN_PROGRAM_ID))).toBe(165);
    // A transfer-fee mint's accounts carry the fee amount too.
    c.mint2022(a, [[EXT.TransferFeeConfig, 108]]);
    expect(tokenAccountSize(acc(c.accounts.get(a.toBase58())!.data, TOKEN_2022_PROGRAM_ID))).toBe(182);
    expect(tokenAccountSize(acc(new Uint8Array(82), STRANGER))).toMatch(/not owned by a token program/);
  });

  it('a withdrawal into a missing Token-2022 account opens it at the Token-2022 address, and its rent is rent(170)', async () => {
    const w = holding({ tokenProgram: TOKEN_2022_PROGRAM_ID, heldTokens: null });
    const p = ok(await withdraw(w));
    const s = p.summary as LpWithdrawSummary;
    expect(s.tokenAccount.equals(associatedTokenAddress(w.mint, ME, TOKEN_2022_PROGRAM_ID))).toBe(true);
    expect(s.tokenAccountRent).toBe(BigInt(rent(170)));
    expect(p.fees.newAccountRentLamports).toBe(BigInt(rent(170)));
  });
});

describe('the balance check is sized to the plan (spec 3.4)', () => {
  const row = (p: PreparedTx, k: PublicKey) => {
    const r = p.check.expect.tokens.find((t) => t.account.equals(k))!;
    return [r.minDelta, r.maxDelta];
  };

  it('deposit: at least the shares, at most the token maximum and at least 1, the wrapped SOL back where it was, and SOL out = the maximum plus the new account', async () => {
    const w = world();
    const p = ok(await deposit(w));
    const s = p.summary as LpDepositSummary;
    expect(row(p, w.lpAta)).toEqual([s.lpAmount, 2n ** 64n]);
    expect(row(p, w.tokenAta)).toEqual([-s.max.token, -1n]);
    expect(row(p, w.wsolAta)).toEqual([0n, 0n]);
    expect(p.check.expect.maxSolOut).toBe(s.max.quote + BigInt(rent(165)));
    expect(p.check.expect.minSolIn).toBeUndefined();
    expect(p.fees.newAccountRentLamports).toBe(BigInt(rent(165)));
    // With the pool-share account already there, no new account is paid for.
    const v = world({ heldLp: 1n });
    const q = ok(await deposit(v));
    expect(q.check.expect.maxSolOut).toBe((q.summary as LpDepositSummary).max.quote);
    expect(q.fees.newAccountRentLamports).toBe(0n);
  });

  it('withdraw: at most the shares out, at least the minimum in with no upper bound, and SOL at least the minimum less a new account', async () => {
    const w = holding({ heldTokens: null });
    const p = ok(await withdraw(w));
    const s = p.summary as LpWithdrawSummary;
    expect(row(p, w.lpAta)).toEqual([-s.lpAmount, 2n ** 64n]);
    expect(row(p, w.tokenAta)).toEqual([s.min.token, 2n ** 64n]);
    expect(row(p, w.wsolAta)).toEqual([0n, 0n]);
    expect(p.check.expect.maxSolOut).toBe(BigInt(rent(165)));
    expect(p.check.expect.minSolIn).toBe(s.min.quote - BigInt(rent(165)));
    expect(s.tokenAccountRent).toBe(BigInt(rent(165)));
  });

  it('withdraw into wrapped SOL the wallet already holds: kept, never closed, and at least the minimum arrives in it', async () => {
    const w = holding({ heldWsol: 7n });
    const p = ok(await withdraw(w));
    const s = p.summary as LpWithdrawSummary;
    expect(p.steps.some((x) => x.kind === 'close-wsol')).toBe(false);
    expect(s.unwrapsWsol).toBe(false);
    expect(row(p, w.wsolAta)).toEqual([s.min.quote, 2n ** 64n]);
    expect(p.check.expect.minSolIn).toBeUndefined();
  });
});

describe('the summary must be the plan', () => {
  const pool = Keypair.generate().publicKey;
  const wsolAta = associatedTokenAddress(WSOL_MINT, ME);
  const lpAta = Keypair.generate().publicKey;
  const tokenAta = Keypair.generate().publicKey;
  const lpAccount = Keypair.generate().publicKey;
  const depositSteps = (over: Partial<Extract<IntentStep, { kind: 'pool-deposit' }>> = {}, close = true): IntentStep[] => [
    { kind: 'create-token-account', owner: ME, mint: WSOL_MINT, address: wsolAta },
    { kind: 'wrap-sol', lamports: 100n },
    { kind: 'sync-wsol' },
    { kind: 'create-token-account', owner: ME, mint: WSOL_MINT, address: lpAta },
    { kind: 'pool-deposit', pool, lpAmount: 5n, max0: 100n, max1: 7n, ...over },
    ...(close ? [{ kind: 'close-wsol' } as IntentStep] : []),
  ];
  const want = { pool, lp: 5n, max0: 100n, max1: 7n, maxSol: 100n, closeAfter: true, wsolAta, lpAta };

  it('a deposit step that differs from the plan is refused', () => {
    expect(depositStepsProblem(depositSteps(), want)).toBeNull();
    expect(depositStepsProblem(depositSteps({ lpAmount: 6n }), want)).toMatch(/does not match/);
    expect(depositStepsProblem(depositSteps({ max1: 8n }), want)).toMatch(/does not match/);
    expect(depositStepsProblem(depositSteps({ pool: Keypair.generate().publicKey }), want)).toMatch(/does not match/);
    expect(depositStepsProblem(depositSteps({}, false), want)).toMatch(/closes your wrapped-SOL/);
    expect(depositStepsProblem(depositSteps(), { ...want, maxSol: 99n })).toMatch(/wrapped/);
  });

  it('a withdrawal step that differs from the plan is refused', () => {
    const steps = (over: Partial<Extract<IntentStep, { kind: 'pool-withdraw' }>> = {}): IntentStep[] => [
      { kind: 'create-token-account', owner: ME, mint: WSOL_MINT, address: tokenAta },
      { kind: 'create-token-account', owner: ME, mint: WSOL_MINT, address: wsolAta },
      { kind: 'pool-withdraw', pool, lpAccount, lpAmount: 5n, min0: 1n, min1: 2n, ...over },
      { kind: 'close-wsol' },
    ];
    const wantW = { pool, lpAccount, lp: 5n, min0: 1n, min1: 2n, closeAfter: true, wsolAta, tokenAta };
    expect(withdrawStepsProblem(steps(), wantW)).toBeNull();
    expect(withdrawStepsProblem(steps({ min0: 0n }), wantW)).toMatch(/does not match/);
    expect(withdrawStepsProblem(steps({ lpAccount: Keypair.generate().publicKey }), wantW)).toMatch(/does not match/);
    expect(withdrawStepsProblem(steps().slice(1), wantW)).toMatch(/does not open exactly/);
  });
});

describe('size', () => {
  it('the worst case (both opens, a wrap, a close, a Token-2022 side) leaves 150 bytes for wallet guards', async () => {
    const limit = TX_SIZE_LIMIT - 150;
    const dep = ok(await deposit(world({ tokenProgram: TOKEN_2022_PROGRAM_ID })));
    const out = ok(await withdraw(holding({ tokenProgram: TOKEN_2022_PROGRAM_ID, heldTokens: null })));
    process.stdout.write(`[size] worst-case liquidity: deposit ${dep.sizeBytes}, withdrawal ${out.sizeBytes} of ${TX_SIZE_LIMIT} bytes\n`);
    expect(dep.steps.filter((s) => s.kind === 'create-token-account')).toHaveLength(2);
    expect(dep.steps.some((s) => s.kind === 'close-wsol')).toBe(true);
    expect(dep.sizeBytes).toBeLessThanOrEqual(limit);
    expect(out.sizeBytes).toBeLessThanOrEqual(limit);
  });
});

// ── SOL sent to an address before its account exists ─────────────────────────
//
// Anyone can send SOL to a wallet's associated address before an account is opened
// there. The address then reads as owned by the System program, with no data. That is
// no account yet: create-if-missing adopts it, and the signer pays only what is missing
// from its deposit. It must never refuse a withdrawal or a deposit, or a stranger could
// close the way out of a pool with dust.

describe('SOL sent to an address before its account exists is no account', () => {
  /** The least a bare address can hold, and more than a token account's deposit. */
  const SENT = [rent(0), rent(165) + 12_345];
  const row = (p: PreparedTx, k: PublicKey) => {
    const r = p.check.expect.tokens.find((t) => t.account.equals(k))!;
    return [r.minDelta, r.maxDelta];
  };
  const moved = (p: PreparedTx, k: PublicKey) => p.simulated.tokenDeltas.find((d) => d.account.equals(k))!.delta;

  it('withdraw, at the wrapped-SOL address: it prepares, and those lamports come back with the payout', async () => {
    for (const sent of SENT) {
      const w = holding();
      w.chain.fund(w.wsolAta, sent);
      const p = ok(await withdraw(w));
      const s = p.summary as LpWithdrawSummary;
      expect(s.unwrapsWsol, String(sent)).toBe(true);
      expect(row(p, w.wsolAta), String(sent)).toEqual([0n, 0n]);
      expect(moved(p, w.wsolAta), String(sent)).toBe(0n);
      expect(p.simulated.signerLamportsDelta, String(sent)).toBe(s.quoted.quote + BigInt(sent));
    }
  });

  it('withdraw, at the token address (classic and Token-2022): it prepares, and the wallet pays only what is missing from the deposit', async () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const deposit = rent(tokenProgram.equals(TOKEN_2022_PROGRAM_ID) ? 170 : 165);
      for (const sent of SENT) {
        const label = `${tokenProgram.toBase58()} ${sent}`;
        const w = holding({ tokenProgram, heldTokens: null });
        w.chain.fund(w.tokenAta, sent);
        const p = ok(await withdraw(w));
        const s = p.summary as LpWithdrawSummary;
        // The review states the whole deposit, and the check allows at most that.
        expect(s.tokenAccountRent, label).toBe(BigInt(deposit));
        expect(p.check.expect.maxSolOut, label).toBe(BigInt(deposit));
        expect(moved(p, w.tokenAta), label).toBe(s.quoted.token);
        expect(p.simulated.signerLamportsDelta, label).toBe(s.quoted.quote - BigInt(Math.max(0, deposit - sent)));
      }
    }
  });

  it('deposit, at the wrapped-SOL address: it prepares, and those lamports come back at the close', async () => {
    for (const sent of SENT) {
      const w = world();
      w.chain.fund(w.wsolAta, sent);
      const p = ok(await deposit(w));
      const s = p.summary as LpDepositSummary;
      expect(s.unwrapsWsol, String(sent)).toBe(true);
      expect(s.wsolHeldBefore, String(sent)).toBe(0n);
      expect(row(p, w.wsolAta), String(sent)).toEqual([0n, 0n]);
      // Out: the cost and the new pool-share account. Back: what was sent to the address.
      expect(p.simulated.signerLamportsDelta, String(sent)).toBe(-s.quoted.quote - BigInt(rent(165)) + BigInt(sent));
    }
  });

  it('deposit, at the pool-share address: it prepares, exactly the shares arrive, and the wallet pays only what is missing from the deposit', async () => {
    for (const sent of SENT) {
      const w = world();
      w.chain.fund(w.lpAta, sent);
      const p = ok(await deposit(w));
      const s = p.summary as LpDepositSummary;
      expect(moved(p, w.lpAta), String(sent)).toBe(s.lpAmount);
      expect(s.sharePct.before, String(sent)).toBe(0);
      expect(p.check.expect.maxSolOut, String(sent)).toBe(s.max.quote + BigInt(rent(165)));
      expect(p.fees.newAccountRentLamports, String(sent)).toBe(BigInt(rent(165)));
      expect(p.simulated.signerLamportsDelta, String(sent)).toBe(-s.quoted.quote - BigInt(Math.max(0, rent(165) - sent)));
    }
  });

  it('deposit: the most this wallet can put in still sets aside a full deposit for each such address', async () => {
    const wallet = 1_000_000_000n;
    const w = world({ wallet });
    w.chain.fund(w.wsolAta, rent(0));
    w.chain.fund(w.lpAta, rent(0));
    const most = spendableSol({ lamports: wallet, walletFloor: BigInt(rent(0)), feeReserve: LP_FEE_RESERVE, lpAccountRent: BigInt(rent(165)), wsolCreateRent: BigInt(rent(165)) });
    expect(refused(await deposit(w, { maxIn: most + 1n }))).toBe(LP_COPY.rentBand(`${(Number(most) / 1e9).toFixed(9).replace(/0+$/, '')} SOL`));
    ok(await deposit(w, { maxIn: most }));
  });

  it('deposit: a token address that only holds SOL is said as holding none of the token', async () => {
    const w = world({ heldTokens: null });
    w.chain.fund(w.tokenAta, rent(0));
    expect(refused(await deposit(w))).toBe(LP_COPY.noTokenAccount(w.tokenAta.toBase58()));
  });

  it('accountCheck itself reads it as absent, whoever calls it', () => {
    const bare = { address: STRANGER.toBase58(), owner: SYSTEM_PROGRAM_ID.toBase58(), data: new Uint8Array(0), lamports: rent(0) };
    for (const use of ['source', 'destination'] as const) {
      expect(accountCheck(bare, { owner: ME, mint: WSOL_MINT, program: TOKEN_PROGRAM_ID, use, what: 'wrapped SOL' })).toEqual({ notices: [] });
    }
  });

  it('anything else at the address is still refused: another owner, or data that is not a token account', async () => {
    const cases: Array<[string, { owner: PublicKey; data: Uint8Array }]> = [
      ['owned by the System program, with data', { owner: SYSTEM_PROGRAM_ID, data: new Uint8Array(80) }],
      ['no data, owned by another program', { owner: STRANGER, data: new Uint8Array(0) }],
      ['owned by the token program, too short to be a token account', { owner: TOKEN_PROGRAM_ID, data: new Uint8Array(0) }],
    ];
    for (const [label, a] of cases) {
      const out = holding();
      out.chain.set(out.wsolAta, { lamports: rent(0), ...a });
      expect(refused(await withdraw(out)), label).toBe(LP_COPY.notUsable('wrapped SOL', out.wsolAta.toBase58()));
      const tok = holding({ heldTokens: null });
      tok.chain.set(tok.tokenAta, { lamports: rent(0), ...a });
      expect(refused(await withdraw(tok)), label).toBe(LP_COPY.notUsable('token', tok.tokenAta.toBase58()));
      const into = world();
      into.chain.set(into.lpAta, { lamports: rent(0), ...a });
      expect(refused(await deposit(into)), label).toBe(LP_COPY.notUsable('pool-share', into.lpAta.toBase58()));
    }
    // A pool-share address that only holds SOL has no shares to take out.
    const none = world();
    none.chain.fund(none.lpAta, rent(0));
    expect(refused(await withdraw(none))).toBe(LP_COPY.shareChanged);
  });
});

// ── a credit between the balance read and the test run ───────────────────────
//
// The balances are read a slot or more before the test run, so whatever a stranger sends
// in between shows up as a larger change. A row that allowed only the exact change let
// one unit of dust a slot block every Review. What protects the signer stays: no more
// may leave than the review says, and no less may arrive.

describe('a credit between the balance read and the test run does not block; a shortfall still does', () => {
  const BLOCKED = { status: 'not-sent', stage: 'simulate', message: 'Blocked: the simulation shows a different token amount than this screen says.' };
  const outcome = (r: Awaited<ReturnType<typeof withdraw>>) => (r.ok ? 'prepared' : r.outcome);
  const moved = (p: PreparedTx, k: PublicKey) => p.simulated.tokenDeltas.find((d) => d.account.equals(k))!.delta;

  it('withdraw: a pool share a stranger sends to your account in between does not block it', async () => {
    const w = holding();
    beforeBalanceRun(w.chain, () => w.chain.tokenAccount(w.lpAta, w.pool.lpMint, ME, LP_SUPPLY / 10n + 1n));
    const p = ok(await withdraw(w));
    expect(moved(p, w.lpAta)).toBe(1n - (p.summary as LpWithdrawSummary).lpAmount);
  });

  it('withdraw: one share more than the review says leaving your account is still blocked', async () => {
    const w = holding();
    skewTestRun(w.chain, w.lpAta, -1n);
    expect(outcome(await withdraw(w))).toMatchObject(BLOCKED);
  });

  it('withdraw: exactly the minimum arriving passes; one token, or one lamport, less is still blocked', async () => {
    const clean = ok(await withdraw(holding()));
    const s = clean.summary as LpWithdrawSummary;
    const fees = clean.fees.baseLamports + clean.fees.priorityLamports;
    const tokenShort = s.quoted.token - s.min.token;
    const solShort = s.quoted.quote - s.min.quote + fees;

    const atMin = holding();
    skewTestRun(atMin.chain, atMin.tokenAta, -tokenShort);
    skewTestRun(atMin.chain, ME, -solShort);
    ok(await withdraw(atMin));

    const fewerTokens = holding();
    skewTestRun(fewerTokens.chain, fewerTokens.tokenAta, -tokenShort - 1n);
    expect(outcome(await withdraw(fewerTokens))).toMatchObject(BLOCKED);

    const lessSol = holding();
    skewTestRun(lessSol.chain, ME, -solShort - 1n);
    expect(outcome(await withdraw(lessSol))).toMatchObject({ stage: 'simulate', message: 'Blocked: the simulation shows less SOL arriving than this screen says.' });
  });

  it('deposit: a pool share a stranger sends in between does not block it; one share fewer than the review says still does', async () => {
    const w = world({ heldLp: 5n });
    beforeBalanceRun(w.chain, () => w.chain.tokenAccount(w.lpAta, w.pool.lpMint, ME, 6n));
    const p = ok(await deposit(w));
    expect(moved(p, w.lpAta)).toBe((p.summary as LpDepositSummary).lpAmount + 1n);

    const short = world();
    skewTestRun(short.chain, short.lpAta, -1n);
    expect(outcome(await deposit(short))).toMatchObject(BLOCKED);
  });
});

describe('prepareLpWithdraw: a claim (Claim fees)', () => {
  // The test pool's liquidity, isqrt(SOL_RESERVE x TOKEN_RESERVE), over its LP_SUPPLY shares.
  const L = isqrt(SOL_RESERVE * TOKEN_RESERVE);
  const HELD = LP_SUPPLY / 10n;
  /** The liquidity `shares` hold, rounded down. */
  const liq = (shares: bigint) => (shares * L) / LP_SUPPLY;
  // Deposits that bought 99% of the liquidity the shares hold now: 1% of the shares are growth.
  const basisOf = (o: Partial<LpClaimBasis> = {}): LpClaimBasis => ({ basis: (liq(HELD) * 99n) / 100n, provenShares: HELD, heldAtRead: HELD, ...o });

  it('a pool priced in a delisted coin (withdraw-only): its fees are still claimed', async () => {
    await whileDelisted(SOL_QUOTE, async () => {
      expect((ok(await withdraw(holding(), { pctBps: undefined, claim: basisOf() })).summary as LpWithdrawSummary).claim).toBe(true);
    });
  });

  it('takes out exactly the shares that are growth at the fresh read, and what was put in stays', async () => {
    const w = holding();
    const p = ok(await withdraw(w, { pctBps: undefined, claim: basisOf() }));
    const s = p.summary as LpWithdrawSummary;
    expect(s.claim).toBe(true);
    expect(s.lpAmount + s.keep).toBe(HELD);
    expect(s.lpAmount >= HELD / 100n - 1n && s.lpAmount <= HELD / 100n).toBe(true);
    expect(s.all).toBe(false);
    // The shares kept hold at least the liquidity the deposits bought, and one share fewer would not.
    expect((s.keep * L) / LP_SUPPLY + 1n > basisOf().basis && ((s.keep - 1n) * L) / LP_SUPPLY < basisOf().basis).toBe(true);
    expect(s.keep * L >= basisOf().basis * LP_SUPPLY).toBe(true);
    expect(p.steps.filter((x) => x.kind === 'pool-withdraw')).toHaveLength(1);
    // Remove's percent is not read on a claim.
    const withPct = ok(await withdraw(holding(), { pctBps: 10_000n, claim: basisOf() })).summary as LpWithdrawSummary;
    expect(withPct.lpAmount).toBe(s.lpAmount);
    // Remove is not a claim.
    expect((ok(await withdraw(holding())).summary as LpWithdrawSummary).claim).toBeUndefined();
  });

  it('refuses a claim on a balance a claim was already sent on: once it lands, a node behind it still answers that balance', async () => {
    const w = holding();
    noteClaimSent(w.lpAta.toBase58(), HELD);
    try {
      expect(refused(await withdraw(w, { claim: basisOf() }))).toBe(LP_COPY.claimSharesChanged);
    } finally {
      forgetClaimsSent();
    }
    // Remove is not a claim, and another balance is not the one it landed on.
    ok(await withdraw(holding()));
  });

  it('refuses shares that changed since the figures were worked out, either way', async () => {
    expect(refused(await withdraw(holding(), { claim: basisOf({ heldAtRead: HELD + 1n }) }))).toBe(LP_COPY.claimSharesChanged);
    expect(refused(await withdraw(holding({ heldLp: HELD + 1n }), { claim: basisOf() }))).toBe(LP_COPY.claimSharesChanged);
    expect(refused(await withdraw(holding(), { claim: basisOf({ provenShares: HELD + 1n, heldAtRead: HELD }) }))).toBe(LP_COPY.claimSharesChanged);
  });

  it('says there is nothing to take out when the shares hold no more than what was put in', async () => {
    // The basis exactly what the shares hold (rounded up to whole liquidity).
    expect(refused(await withdraw(holding(), { claim: basisOf({ basis: (HELD * L + LP_SUPPLY - 1n) / LP_SUPPLY }) }))).toBe(LP_COPY.nothingToClaim);
    // Deposits round a few units in the pool's favour: a basis just above the shares is nothing, never a negative claim.
    expect(refused(await withdraw(holding(), { claim: basisOf({ basis: liq(HELD) + 7n }) }))).toBe(LP_COPY.nothingToClaim);
  });

  it('growth too small to pay both sides says so in its own words', async () => {
    // 1,000 lamports over 10^9 shares: a side pays 1 only from 10^6 shares, and the claim here is ten.
    const thinHeld = 1_500_000n;
    const thin = world({ sol: 1_000n, tokens: 10n ** 12n, heldLp: thinHeld });
    const thinL = isqrt(1_000n * 10n ** 12n);
    const basis = ((thinHeld - 10n) * thinL) / LP_SUPPLY;
    expect(refused(await withdraw(thin, { claim: { basis, provenShares: thinHeld, heldAtRead: thinHeld } }))).toBe(LP_COPY.claimTooSmall);
  });
});
