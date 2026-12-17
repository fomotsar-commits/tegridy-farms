// The one path every write takes from "instructions" to "ready to sign" (`buildAndSimulate`):
// a fresh blockhash, the signer's balances read first, a simulation at the compute ceiling,
// the final transaction (limit from that run, a capped priority fee) decoded back and checked
// against the shapes this site builds (intent.ts), then a second simulation of the final bytes
// whose effect on the signer's balances must sit inside the review's bounds. The review is
// built from the decoded steps. A read that could not run is `notRead`, never a verdict.
//
// Two formats, one path. A wallet that advertises SIMD-0385 version 1 gets a version 1
// message (v1.ts): the budget is the message's config (units, loaded-data bytes, the whole
// fee in lamports) and the body carries no ComputeBudget instruction. Every other wallet
// gets the legacy transaction with the two ComputeBudget instructions, as before.

import {
  PublicKey,
  Transaction,
  VersionedTransaction,
  type Keypair,
  type TransactionInstruction,
} from '@solana/web3.js';
import { clipDetail, type CurveRpc } from '../curve/read';
import {
  LAMPORTS_PER_SIGNATURE,
  MAX_COMPUTE_UNITS,
  choosePriorityPrice,
  computeBudgetIxs,
  computeLimitFromSimulation,
  priorityLamports,
} from './budget';
import { explainFailure } from './errors';
import { decodeIntent } from './intent';
import type {
  Expectation,
  IntentContext,
  IntentStep,
  NotSent,
  Prepared,
  PreparedCheck,
  PreparedTx,
  PreparedWire,
  PreState,
  PreToken,
  SimulatedEffect,
  TxConfig,
  TxKind,
  TxSummary,
  TxVersion,
  WatchList,
  WriteRpc,
} from './types';
import { MAX_LOADED_ACCOUNTS_DATA_SIZE, V1_TX_SIZE_LIMIT, assembleV1, loadedDataLimitFromSimulation } from './v1';
import { opened } from './wsol';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../curve/program';

/** Account reads at 'confirmed', the level the write path confirms at. */
export function confirmedReads(rpc: WriteRpc): CurveRpc {
  return {
    getAccountInfo: (k) => rpc.getAccountInfo(k, 'confirmed'),
    getMinimumBalanceForRentExemption: (n) => rpc.getMinimumBalanceForRentExemption(n),
  };
}

/** Solana's packet limit for a serialized legacy transaction. A version 1 one may be 4,096 (v1.ts). */
export const TX_SIZE_LIMIT = 1_232;

/** The size limit for a transaction of `version`. */
export function txSizeLimit(version: TxVersion): number {
  return version === 1 ? V1_TX_SIZE_LIMIT : TX_SIZE_LIMIT;
}

/** An SPL token account's size, for its rent. */
export const TOKEN_ACCOUNT_SIZE = 165;

export type { PreState };

export interface Rents {
  tokenAccount: bigint;
}

export interface BuildSpec {
  kind: TxKind;
  /** The format the connected wallet signs (txVersion.ts). Legacy when unset. */
  version?: TxVersion;
  body: TransactionInstruction[];
  extraSigners: Keypair[];
  intent: IntentContext;
  watch: WatchList;
  expect: (pre: PreState, rents: Rents) => Expectation;
  newAccountRent: (pre: PreState, rents: Rents) => bigint;
  /** Migrate: never ask for fewer units than this, whatever the simulation used. */
  computeFloor?: number;
  /** Build the review summary from the decoded steps, or return why they disagree with the intent. */
  summarize: (steps: IntentStep[]) => TxSummary | string;
}

const notSent = (stage: NotSent['stage'], message: string, logs?: string[]): { ok: false; outcome: NotSent } => ({
  ok: false,
  outcome: { status: 'not-sent', stage, message, ...(logs && logs.length ? { logs } : {}) },
});

/** A node that did not know the blockhash just read from it is behind, not a verdict. */
const lagged = (sim: { err?: unknown }): boolean => sim.err === 'BlockhashNotFound';

/** Not sent because a read or a check could not run: no verdict on the transaction. */
const notRead = (stage: NotSent['stage'], message: string): { ok: false; outcome: NotSent } => ({
  ok: false,
  outcome: { status: 'not-sent', stage, message, retry: true },
});

function tokenAmount(data: Uint8Array | null | undefined): bigint | null {
  if (!data || data.length < 72) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

/** A native (wrapped-SOL) account's stored rent reserve: `is_native`, bytes 109-120. Null when it is not native. */
export function nativeReserve(data: Uint8Array | null | undefined): bigint | null {
  if (!data || data.length < 121) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return v.getUint32(109, true) === 1 ? v.getBigUint64(113, true) : null;
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Every account watched for its SOL alone, in the order the reads return them: the wallets, then those a step may open. */
const solWatched = (watch: WatchList): PublicKey[] => [...(watch.solAccounts ?? []), ...(watch.mayOpen ?? [])];

/** A read of the watched accounts, and the confirmed block the node read them on (null when it did not say). */
export interface BlockRead {
  pre: PreState;
  slot: number | null;
}

/** The node's block for an answer, or null when it named none. */
function slotOf(r: unknown): number | null {
  const slot = (r as { context?: { slot?: unknown } } | null)?.context?.slot;
  return typeof slot === 'number' ? slot : null;
}

/** The watched accounts as they are now: the baseline a simulation's post-state is measured from. */
export async function readPreState(rpc: WriteRpc, watch: WatchList): Promise<BlockRead> {
  const sols = solWatched(watch);
  const keys = [watch.signer, ...watch.tokenAccounts.map((t) => t.account), ...sols];
  const read = await rpc.getMultipleAccountsInfoAndContext(keys, 'confirmed');
  const infos = read?.value;
  if (!Array.isArray(infos) || infos.length !== keys.length) {
    throw new Error('the balance read returned the wrong number of accounts');
  }
  const tokens = new Map<string, PreToken>();
  watch.tokenAccounts.forEach((t, i) => {
    // An address that only holds SOL someone sent it is no token account yet (`opened`):
    // it has no balance, and `lamports` says what already sits there.
    const info = opened(infos[i + 1]);
    if (!info) {
      tokens.set(t.account.toBase58(), { exists: false, amount: 0n, lamports: BigInt(infos[i + 1]?.lamports ?? 0), nativeReserve: null });
      return;
    }
    const amt = tokenAmount(info.data);
    if (amt === null) throw new Error(`${t.account.toBase58()} is not a token account`);
    tokens.set(t.account.toBase58(), { exists: true, amount: amt, lamports: BigInt(info.lamports), nativeReserve: nativeReserve(info.data) });
  });
  const sol = new Map(sols.map((k, i) => [k.toBase58(), BigInt(infos[1 + watch.tokenAccounts.length + i]?.lamports ?? 0)]));
  return { pre: { signerLamports: BigInt(infos[0]?.lamports ?? 0), tokens, ...(sols.length ? { sol } : {}) }, slot: slotOf(read) };
}

interface SimOutcome {
  ok: boolean;
  err: unknown;
  logs: string[];
  unitsConsumed: number | undefined;
  /** How many bytes of account data the run loaded; a version 1 message's limit is sized from it. */
  loadedAccountsDataSize: number | undefined;
  /** Each asked-for account after the run; `owner` is its program, as the node reports it. */
  accounts: Array<{ lamports: number; data: string[]; owner?: string } | null> | null;
  /** The confirmed block the run started from, or null when the node did not say. */
  slot: number | null;
}

/**
 * Version 1 bytes in the shape web3.js's `simulateTransaction` takes: off anything with a
 * `message` it reads only `serialize()` and sends those bytes base64, as it does ours.
 * web3.js 1.98 cannot parse a version 1 message itself, so it is never asked to.
 */
function asWire(bytes: Uint8Array): VersionedTransaction {
  return { message: null, serialize: () => bytes } as unknown as VersionedTransaction;
}

/**
 * Simulate with signature checks off and the blockhash as given. Returns post-state for
 * `watch`. Takes the legacy transaction, or a version 1 message's wire bytes.
 */
export async function simulate(rpc: WriteRpc, tx: Transaction | Uint8Array, watch: WatchList | null): Promise<SimOutcome> {
  const vtx = tx instanceof Uint8Array ? asWire(tx) : new VersionedTransaction(tx.compileMessage());
  const addresses = watch ? [watch.signer, ...watch.tokenAccounts.map((t) => t.account), ...solWatched(watch)].map((k) => k.toBase58()) : [];
  const r = await rpc.simulateTransaction(vtx, {
    sigVerify: false,
    replaceRecentBlockhash: false,
    commitment: 'confirmed',
    ...(watch ? { accounts: { encoding: 'base64' as const, addresses } } : {}),
  });
  const v = r?.value;
  if (!v || typeof v !== 'object') throw new Error('the simulation returned nothing');
  const logs = Array.isArray(v.logs) ? v.logs : [];
  const loaded = (v as { loadedAccountsDataSize?: unknown }).loadedAccountsDataSize;
  return {
    ok: v.err === null || v.err === undefined,
    err: v.err ?? null,
    logs,
    unitsConsumed: typeof v.unitsConsumed === 'number' ? v.unitsConsumed : undefined,
    loadedAccountsDataSize: typeof loaded === 'number' ? loaded : undefined,
    accounts: Array.isArray(v.accounts) ? (v.accounts as SimOutcome['accounts']) : null,
    slot: slotOf(r),
  };
}

/** How many runs a read is matched against before giving up on one block. */
const ONE_BLOCK_TRIES = 4;

/** Why a run was not measured: no read and run ever came from the same block. */
export const NEVER_ONE_BLOCK = 'the network kept moving between reading your wallet and testing this';

/**
 * Run `tx` and measure it against the watched accounts AS THE RUN FOUND THEM. The read and the
 * run are two calls, and the chain can move on between them: SOL that reached the wallet in
 * between would count as the transaction's. Each answer names the confirmed block it came from,
 * and a confirmed block's state no longer changes, so a read and a run on the same block saw the
 * same wallet. When they differ, whichever is older is done again, until a pair meets or the
 * tries run out: then there is no measurement (a string). A run that fails needs none.
 */
export async function simulateOnOneBlock(rpc: WriteRpc, tx: Transaction | Uint8Array, watch: WatchList, first: BlockRead): Promise<{ sim: SimOutcome; pre: PreState } | string> {
  const same = (a: number | null, b: number | null) => a !== null && a === b;
  let read = first;
  let sim = await simulate(rpc, tx, watch);
  for (let tries = 1; ; tries++) {
    if (!sim.ok || same(read.slot, sim.slot)) return { sim, pre: read.pre };
    if (tries === ONE_BLOCK_TRIES) return NEVER_ONE_BLOCK;
    read = await readPreState(rpc, watch);
    if (same(read.slot, sim.slot)) return { sim, pre: read.pre };
    sim = await simulate(rpc, tx, watch);
  }
}

/** The signer's balance changes, from pre-state and simulated post-state. */
export function simulatedEffect(watch: WatchList, pre: PreState, post: SimOutcome['accounts']): SimulatedEffect | string {
  const sols = watch.solAccounts ?? [];
  const mayOpen = watch.mayOpen ?? [];
  if (!post || post.length !== 1 + watch.tokenAccounts.length + sols.length + mayOpen.length) {
    return 'the simulation did not report the balances it was asked for';
  }
  const signerPost = post[0];
  const signerLamportsDelta = BigInt(signerPost?.lamports ?? 0) - pre.signerLamports;
  const tokenDeltas: SimulatedEffect['tokenDeltas'] = [];
  for (let i = 0; i < watch.tokenAccounts.length; i++) {
    const t = watch.tokenAccounts[i]!;
    const p = post[i + 1];
    let after = 0n;
    if (p && p.lamports > 0) {
      const raw = Array.isArray(p.data) ? p.data[0] : undefined;
      if (typeof raw !== 'string') return 'the simulation returned a token account with no data';
      const amt = tokenAmount(b64ToBytes(raw));
      if (amt === null) return 'the simulation returned a token account that does not decode';
      after = amt;
    }
    const before = pre.tokens.get(t.account.toBase58())?.amount ?? 0n;
    tokenDeltas.push({
      mint: t.mint,
      account: t.account,
      delta: after - before,
      ...(t.role ? { role: t.role } : {}),
      ...(t.decimals !== undefined ? { decimals: t.decimals } : {}),
    });
  }
  // A watched wallet is read for its SOL only: an account the run left empty or closed has none.
  const solDeltas = sols.map((account, i) => ({
    account,
    delta: BigInt(post[1 + watch.tokenAccounts.length + i]?.lamports ?? 0) - (pre.sol?.get(account.toBase58()) ?? 0n),
  }));
  // A deposit only where there was no account: SOL reaching one that already existed is a
  // payment, not an opening. And only into an account opened for the signer (notOpenedFor):
  // SOL reaching any other new account is said as such, and refused (checkEffect).
  const openings = mayOpen.map((account, i): NonNullable<SimulatedEffect['opened']>[number] => {
    const p = post[1 + watch.tokenAccounts.length + sols.length + i];
    const lamports = BigInt(p?.lamports ?? 0);
    if (!p || lamports === 0n || (pre.sol?.get(account.toBase58()) ?? 0n) !== 0n) return { account, deposit: 0n };
    const raw = Array.isArray(p.data) ? p.data[0] : undefined;
    const data = typeof raw === 'string' ? b64ToBytes(raw) : new Uint8Array(0);
    const why = notOpenedFor(watch.signer, account, p.owner, data);
    return why ? { account, deposit: 0n, notOpened: why } : { account, deposit: lamports, size: data.length };
  });
  return { signerLamportsDelta, tokenDeltas, ...(sols.length ? { solDeltas } : {}), ...(mayOpen.length ? { opened: openings } : {}) };
}

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAMS: ReadonlySet<string> = new Set([TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);

/** Pump.fun's AMM (keeper/directLegs.ts PUMP_AMM): on a wallet's first buy there it opens the wallet's volume account. */
const PUMP_AMM = new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA');
/**
 * The programs known to open an account for the wallet inside an aggregator's swap, and the
 * one address each opens it at for that wallet. Any other program's new account is refused:
 * this site cannot tell whose it is.
 */
const OPENS_FOR_WALLET: ReadonlyMap<string, (signer: PublicKey) => PublicKey> = new Map([
  [PUMP_AMM.toBase58(), (signer: PublicKey) => PublicKey.findProgramAddressSync([new TextEncoder().encode('user_volume_accumulator'), signer.toBytes()], PUMP_AMM)[0]],
]);

/**
 * Why a new account that SOL reached was not opened for `signer`, or null when it was: an
 * account a program opened (owned by a program, holding its data), at an address only that
 * program signs for (off the curve: no one holds a key to it), and then either a token
 * account that is the signer's alone (tokenAccountNotYours), or the account a known program
 * (OPENS_FOR_WALLET) opens for the signer, at the very address it opens it at.
 */
function notOpenedFor(signer: PublicKey, account: PublicKey, owner: string | undefined, data: Uint8Array): string | null {
  if (owner === undefined) return 'the network did not say what it is';
  if (owner === SYSTEM_PROGRAM || data.length === 0) return 'it is a plain wallet';
  if (PublicKey.isOnCurve(account.toBytes())) return 'someone holds a key to it';
  if (TOKEN_PROGRAMS.has(owner)) return tokenAccountNotYours(signer, data);
  const opensAt = OPENS_FOR_WALLET.get(owner);
  if (!opensAt) return 'this site does not know whose account that program keeps';
  return opensAt(signer).equals(account) ? null : 'it is not your account at that program';
}

/**
 * Why a token account is not the signer's alone, or null when it is, read from the base
 * layout both token programs share: the signer holds it, no one else may move what it holds
 * (no delegate), and no one else can close it and take its SOL (no close authority, or the
 * signer). An account opened for a wallet in a swap has neither.
 */
function tokenAccountNotYours(signer: PublicKey, data: Uint8Array): string | null {
  if (data.length < TOKEN_ACCOUNT_SIZE || !new PublicKey(data.subarray(32, 64)).equals(signer)) return 'it is a token account someone else holds';
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(72, true) !== 0) return 'someone else may move what it holds';
  if (view.getUint32(129, true) !== 0 && !new PublicKey(data.subarray(133, 165)).equals(signer)) return 'someone else can close it and take its SOL';
  return null;
}

/** An account's header, which rent counts as bytes (the network's ACCOUNT_STORAGE_OVERHEAD). */
export const ACCOUNT_HEADER_BYTES = 128n;
/** The network's rent per byte, header counted, from a token account's rent as read. */
export const rentPerByteOf = (rents: Rents): bigint => rents.tokenAccount / (ACCOUNT_HEADER_BYTES + BigInt(TOKEN_ACCOUNT_SIZE));

/** What the `mayOpen` accounts took together as opening deposits. */
export const openedLamports = (effect: SimulatedEffect): bigint => (effect.opened ?? []).reduce((n, o) => n + o.deposit, 0n);

/** Does the simulated effect fall inside the expectation? `null` = yes, else the reason. */
export function checkEffect(effect: SimulatedEffect, expect: Expectation, networkFees: bigint): string | null {
  // Deposits for accounts a step this site did not write opened: held under their own
  // ceiling, then allowed on top of what the screen says, and not a lamport more.
  const notOpened = effect.opened?.find((o) => o.notOpened);
  if (notOpened) return `the simulation shows SOL going to a new account that was not opened for your wallet (${notOpened.notOpened})`;
  const deposits = openedLamports(effect);
  if (deposits > (expect.maxOpened ?? 0n)) return 'the simulation shows new accounts taking more SOL than this screen says';
  // Each deposit is its account's rent and no more: a lamport past it is SOL paid away.
  const perByte = expect.rentPerByte;
  if (perByte !== undefined && effect.opened?.some((o) => o.deposit > perByte * (ACCOUNT_HEADER_BYTES + BigInt(o.size ?? 0)))) {
    return 'the simulation shows a new account taking more SOL than its rent';
  }
  const loss = -effect.signerLamportsDelta;
  if (loss > expect.maxSolOut + deposits + networkFees) {
    return 'the simulation shows more SOL leaving your wallet than this screen says';
  }
  if (expect.minSolIn !== undefined && effect.signerLamportsDelta + deposits + networkFees < expect.minSolIn) {
    return 'the simulation shows less SOL arriving than this screen says';
  }
  for (const t of expect.tokens) {
    const got = effect.tokenDeltas.find((d) => d.account.equals(t.account));
    // An account the simulation was never asked about has no known change. Counting
    // it as 0 would pass any band that holds 0, so it is refused instead.
    if (!got) return 'the check was asked about an account it did not watch';
    const delta = got.delta;
    if (delta < t.minDelta || delta > t.maxDelta) {
      return 'the simulation shows a different token amount than this screen says';
    }
  }
  for (const t of expect.solIn ?? []) {
    const got = effect.solDeltas?.find((d) => d.account.equals(t.account));
    if (!got) return 'the check was asked about an account it did not watch';
    if (got.delta < t.min || got.delta > t.max) return t.refuse;
  }
  return null;
}

/** Base fee: 5,000 lamports for each required signature (the payer and every signer the instructions name). */
export function baseFeeOf(payer: PublicKey, ixs: readonly TransactionInstruction[]): bigint {
  const signers = new Set<string>([payer.toBase58()]);
  for (const ix of ixs) for (const k of ix.keys) if (k.isSigner) signers.add(k.pubkey.toBase58());
  return BigInt(signers.size) * LAMPORTS_PER_SIGNATURE;
}

function writableKeys(ixs: TransactionInstruction[]): PublicKey[] {
  const seen = new Map<string, PublicKey>();
  for (const ix of ixs) for (const k of ix.keys) if (k.isWritable) seen.set(k.pubkey.toBase58(), k.pubkey);
  return [...seen.values()];
}

export function serializeBody(body: readonly TransactionInstruction[]): PreparedCheck['body'] {
  return body.map((ix) => ({
    programId: ix.programId.toBase58(),
    keys: ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable] as [string, boolean, boolean]),
    data: Array.from(ix.data, (b) => b.toString(16).padStart(2, '0')).join(''),
  }));
}

function assemble(signer: PublicKey, blockhash: string, lastValidBlockHeight: number, limit: number, price: bigint, body: TransactionInstruction[]): Transaction {
  const tx = new Transaction({ feePayer: signer, blockhash, lastValidBlockHeight });
  tx.add(...computeBudgetIxs(limit, price), ...body);
  return tx;
}

/** The sizing run's budget: the compute ceiling, legacy's default for loaded data, no priority fee. */
const CEILING: TxConfig = { computeUnitLimit: MAX_COMPUTE_UNITS, loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA_SIZE, priorityFeeLamports: 0n };

export async function buildAndSimulate(rpc: WriteRpc, spec: BuildSpec): Promise<Prepared> {
  const signer = spec.intent.signer;
  if (!spec.watch.signer.equals(signer)) return notSent('build', 'Internal check failed: the watched wallet is not the signer.');
  const version: TxVersion = spec.version ?? 'legacy';

  let blockhash: string;
  let lastValidBlockHeight: number;
  let early: BlockRead;
  let rents: Rents;
  try {
    const [bh, preState, tokenRent] = await Promise.all([
      rpc.getLatestBlockhash('confirmed'),
      readPreState(rpc, spec.watch),
      rpc.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE),
    ]);
    blockhash = bh.blockhash;
    lastValidBlockHeight = bh.lastValidBlockHeight;
    early = preState;
    rents = { tokenAccount: BigInt(tokenRent) };
  } catch (e) {
    return notRead('build', `Could not read the network to prepare this: ${clipDetail(e)}`);
  }

  // Pass 1: find the units (and, for version 1, the bytes loaded), at the ceiling and no priority fee.
  let first: SimOutcome;
  try {
    const sizing =
      version === 1
        ? assembleV1(signer, blockhash, lastValidBlockHeight, CEILING, spec.body)
        : assemble(signer, blockhash, lastValidBlockHeight, MAX_COMPUTE_UNITS, 0n, spec.body);
    first = await simulate(rpc, sizing, null);
  } catch (e) {
    return notRead('simulate', `Could not run the safety check: ${clipDetail(e)}`);
  }
  if (!first.ok) {
    const why = explainFailure(first.err, first.logs, spec.intent.cfg, spec.kind);
    return lagged(first) ? notRead('simulate', why.message) : notSent('simulate', why.message, first.logs);
  }

  const limit = computeLimitFromSimulation(first.unitsConsumed, spec.computeFloor ?? 0);
  const priority = await choosePriorityPrice(rpc, writableKeys(spec.body), limit, spec.intent.maxPriorityLamports);
  const priorityFee = priorityLamports(priority.microLamports, limit);

  // The final message. Version 1 carries the budget as config and the body as given;
  // legacy carries it as the two ComputeBudget instructions in front of the body.
  let wire: PreparedWire;
  let instructions: TransactionInstruction[];
  let sizeBytes: number;
  try {
    if (version === 1) {
      const config: TxConfig = {
        computeUnitLimit: limit,
        loadedAccountsDataSizeLimit: loadedDataLimitFromSimulation(first.loadedAccountsDataSize),
        priorityFeeLamports: priorityFee,
      };
      const bytes = assembleV1(signer, blockhash, lastValidBlockHeight, config, spec.body);
      wire = { version: 1, bytes, config };
      instructions = spec.body;
      sizeBytes = bytes.length;
    } else {
      const tx = assemble(signer, blockhash, lastValidBlockHeight, limit, priority.microLamports, spec.body);
      wire = { version: 'legacy', tx };
      instructions = tx.instructions;
      sizeBytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
    }
  } catch (e) {
    return notSent('build', `This transaction could not be put together: ${clipDetail(e)}`);
  }

  const decoded = decodeIntent(instructions, spec.intent, wire.version === 1 ? { config: wire.config } : {});
  if (!decoded.ok) return notSent('build', decoded.reason);

  const sizeLimit = txSizeLimit(version);
  if (sizeBytes > sizeLimit) {
    return notSent('build', `This transaction is too large for Solana (${sizeBytes} of ${sizeLimit} bytes). Try a shorter name or link.`);
  }

  // Pass 2: the FINAL bytes, with the balance read-back, measured against the wallet on the block it ran on.
  let measured: { sim: SimOutcome; pre: PreState } | string;
  try {
    measured = await simulateOnOneBlock(rpc, wire.version === 1 ? wire.bytes : wire.tx, spec.watch, early);
  } catch (e) {
    return notRead('simulate', `Could not run the safety check: ${clipDetail(e)}`);
  }
  if (typeof measured === 'string') return notRead('simulate', `The safety check could not confirm this: ${measured}.`);
  const { sim: second, pre } = measured;
  if (!second.ok) {
    const why = explainFailure(second.err, second.logs, spec.intent.cfg, spec.kind);
    return lagged(second) ? notRead('simulate', why.message) : notSent('simulate', why.message, second.logs);
  }

  const effect = simulatedEffect(spec.watch, pre, second.accounts);
  // The node left out what it was asked for: no verdict on the transaction.
  if (typeof effect === 'string') return notRead('simulate', `The safety check could not confirm this: ${effect}.`);

  const baseLamports = baseFeeOf(signer, spec.body);
  const expect = spec.expect(pre, rents);
  const mismatch = checkEffect(effect, expect, baseLamports + priorityFee);
  if (mismatch) return notSent('simulate', `Blocked: ${mismatch}.`, second.logs);

  const summary = spec.summarize(decoded.steps);
  if (typeof summary === 'string') return notSent('build', summary);

  // The deposits this run showed are the ones on the screen: the check after signing holds to them exactly.
  const deposits = openedLamports(effect);
  const shown = effect.opened ? { ...expect, maxOpened: deposits } : expect;

  const prepared: PreparedTx = {
    kind: spec.kind,
    payer: signer,
    wire,
    extraSigners: spec.extraSigners,
    blockhash,
    lastValidBlockHeight,
    sizeBytes,
    simulation: { unitsConsumed: second.unitsConsumed ?? limit, logs: second.logs },
    fees: {
      baseLamports,
      priorityLamports: priorityFee,
      priorityFeeRead: priority.read,
      newAccountRentLamports: spec.newAccountRent(pre, rents) + deposits,
    },
    steps: decoded.steps,
    simulated: effect,
    summary,
    check: { intent: spec.intent, expect: shown, body: serializeBody(spec.body), watch: spec.watch, pre },
  };
  return { ok: true, prepared };
}

/** Steps without the two compute-budget ones a legacy transaction carries (a version 1 one has none). */
export function bodySteps(steps: IntentStep[]): IntentStep[] {
  return steps.filter((s) => s.kind !== 'compute-limit' && s.kind !== 'compute-price');
}

export { notSent, notRead };
