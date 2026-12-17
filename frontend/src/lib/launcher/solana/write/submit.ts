// Sign, send, and find out, without ever telling someone a transaction failed
// when we only failed to hear back.
//
// The four endings, and the evidence each one needs:
//
//   confirmed  the network reports it confirmed.
//   reverted   the network reports it landed with an error AT 'confirmed' or
//              'finalized'. We read its logs to say which program refused and why.
//              Only the fees were spent (the network fee AND the priority fee: a
//              refused transaction pays both). An error seen only at 'processed'
//              is in a block that can still be dropped, and the same signed bytes
//              can then land and succeed, so it is NOT an ending: we keep watching.
//   expired    the FINALIZED block height has passed the transaction's last valid
//              height and the network has NO record of the signature (history
//              searched, twice, each answer from a server that has caught up to the
//              finalized slot read after that height). A transaction past that
//              height can never land, and every block it could have landed in is
//              final, so trying again is safe, and we say so.
//   unknown    anything short of those proofs, e.g. we could not read the block
//              height, or the watch hit its hard time limit. Said as "sent, not
//              confirmed yet", with the signature, NEVER as "failed": someone told
//              "failed" presses the button again and pays twice.
//
// HOW IT IS SENT: the wallet only SIGNS. A legacy transaction goes to the adapter's
// `signTransaction` as an object; a version 1 message (SIMD-0385) goes to the Wallet
// Standard feature as raw bytes (`signV1`), because web3.js 1.98 cannot carry one. We
// broadcast through our own RPC proxy, because a wallet's own send goes through the
// wallet's RPC and chain choice. The signature is taken from the signed bytes BEFORE
// broadcast, so every ending after signing carries it. The same signed bytes are re-sent
// every couple of seconds until one of the endings above is proven. Same bytes, same
// signature, so a re-send can never make it run twice. Once the signature is known, and
// before the first byte leaves, `deps.onSent` is told it, so the page can keep a note that
// survives a reload while the transaction may still land.
//
// IF THE WALLET CHANGES THE TRANSACTION: we re-check what came back with the same
// rules as before signing, in either format. A wallet may append its own assertion-only
// guard instructions; anything else that differs (a different fee payer, blockhash,
// signer set, or any of our instructions) is refused and nothing is sent. A changed
// message is also simulated again and its balance effect re-checked. The blockhash rule
// holds for version 1 too, although Phantom "may refresh the blockhash during signing":
// a new blockhash has a new last valid height, which would make the expiry proof above
// wrong and could have someone pay twice.
//
// A SPLIT IS TESTED AGAIN EVEN UNCHANGED. Its other part runs through a program outside
// this site, and what a venue there opens for the wallet, from the wallet's SOL, depends on
// the chain when it runs, not only on the signed bytes. So a split signed exactly as built
// is tested once more just before it is sent, against the chain as it is then, and held to
// the same limits as before signing (the deposits pinned to what the review showed). Between
// that test and the network running it, only each part's floor still holds; the review says so.
//
// EVERY TEST AFTER SIGNING STARTS FROM THE WALLET AS IT IS THEN. Its post-state is measured
// against the watched accounts read again just before it, as preparing reads them: SOL the
// wallet spent or received while it was signing belongs to no transaction of ours, and
// counting it would block a good one or hide part of a bad one. The limits stay the ones
// the review showed. They were worked out from the accounts as they were (which existed,
// what wrapped SOL each held above its balance), so if any of that changed, nothing is
// tested against them and nothing is sent: it is built again (`sameFooting`). The read and the
// run must come from the same block (`simulateOnOneBlock`): SOL that reached the wallet between
// two separate calls is not the transaction's either, and when no read and run meet on one
// block there is no measurement, so nothing is sent.

import { signThrowCopy } from '../../../solana/walletThrow';
import { blockhashGone, type NoteBlockhash } from '../../../solana/blockhashWindow';
import { base58 } from '@scure/base';
import { createSolanaRpc, signature as kitSignature } from '@solana/kit';
import { Transaction, type Connection } from '@solana/web3.js';
import { clipDetail } from '../curve/read';
import { explainFailure } from './errors';
import { computeUnitLimit, decodeIntent } from './intent';
import { baseFeeOf, checkEffect, readPreState, serializeBody, simulateOnOneBlock, simulatedEffect } from './prepare';
import { LAMPORTS_PER_SIGNATURE, priorityLamports } from './budget';
import type { NotSent, PreState, PreToken, PreparedCheck, PreparedTx, SolanaChain, SolanaCluster, SubmitDeps, TxConfig, TxKind, TxOutcome, TxSigner, TxVersion, WriteRpc } from './types';
import { decodeV1, signV1WithKeypairs, verifyV1Signatures, type V1Wire } from './v1';
import { keepPreparedCount, settlePreparedCount } from '../../../solana/landedCounts';

const notSent = (stage: NotSent['stage'], message: string, logs?: string[]): NotSent => ({
  status: 'not-sent',
  stage,
  message,
  ...(logs && logs.length ? { logs } : {}),
});

// The card around an unknown outcome already says "sent, not confirmed yet, do not
// retry". The message says only what this watch saw, so nothing is read out twice.
const UNKNOWN_COPY = 'The network did not confirm it while this page was watching.';
const EXPIRED_COPY = 'This did not go through, and it can no longer go through. Nothing was charged. It is safe to try again.';

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Every one of our instructions is still there, unchanged and in order (a wallet may add its own between them). */
function bodyIntact(want: PreparedCheck['body'], got: PreparedCheck['body']): boolean {
  let j = 0;
  for (const g of got) {
    const w = want[j];
    if (!w) break;
    if (g.programId === w.programId && g.data === w.data && g.keys.length === w.keys.length && g.keys.every((k, i) => k[0] === w.keys[i]![0])) {
      j++;
    }
  }
  return j === want.length;
}

/**
 * Did nothing the limits were worked out from change? Each watched token account must still
 * exist (or not), and hold, for wrapped SOL, the same SOL above its balance (`syncCredit`; its
 * reserve is fixed when it is opened); for any other token account, or an address that is no
 * account yet, the same SOL. Balances alone may move, and so may the wallet's own SOL: those
 * are measured.
 */
function sameFooting(was: PreState, now: PreState): boolean {
  const footing = (t: PreToken) => `${t.exists}:${t.nativeReserve === null ? t.lamports : t.lamports - t.amount}`;
  for (const [k, t] of was.tokens) {
    const n = now.tokens.get(k);
    if (!n || footing(n) !== footing(t)) return false;
  }
  return true;
}

const FOOTING_MOVED =
  'An account this uses changed after the review (it was opened, closed or topped up), so it cannot be held to what the review showed. Nothing was sent. Start over to build it again.';

/** The words for a test run again after signing: on what a wallet changed, or on a split it did not. */
interface AgainCopy {
  fails: (why: string) => string;
  unread: (why: string) => string;
  blocked: (why: string) => string;
  error: (detail: string) => string;
  /** Said for a blockhash the network no longer knows, in place of `fails`. */
  gone?: string;
}

const WALLET_CHANGED: AgainCopy = {
  fails: (why) => `After your wallet changed it, this transaction no longer works: ${why} Nothing was sent.`,
  unread: (why) => `The safety check could not confirm your wallet’s version: ${why}. Nothing was sent.`,
  blocked: (why) => `Blocked after your wallet changed it: ${why}. Nothing was sent.`,
  error: (detail) => `Could not re-check the transaction your wallet returned (${detail}), so nothing was sent.`,
};

/** A blockhash gone between preparing and sending: nearly always a wallet approval that outlasted it. */
const SIGNED_TOO_LATE = 'It most likely took too long to sign, so it ran out of time. Start over to make a new one.';
const refusedBeforeSending = (why: string) => `The network refused this before sending it: ${why} Nothing was sent.`;

const BEFORE_SENDING: AgainCopy = {
  fails: (why) => `Tested again just before sending, this no longer works: ${why} Nothing was sent.`,
  unread: (why) => `The test just before sending could not confirm this: ${why}. Nothing was sent.`,
  blocked: (why) => `Blocked just before sending: ${why}. Nothing was sent.`,
  error: (detail) => `Could not test this again just before sending (${detail}), so nothing was sent.`,
  gone: refusedBeforeSending(SIGNED_TOO_LATE),
};

/**
 * Simulate the signed transaction against the chain as it is now, measured from the watched
 * accounts as the run found them (the header above, and simulateOnOneBlock), and hold its effect
 * to the limits it was prepared under. Returns a reason to refuse, or null. `fees` is counted
 * inside, so a fee that cannot be counted is a refusal too.
 */
async function testAgain(rpc: WriteRpc, p: PreparedTx, tx: Transaction | Uint8Array, fees: () => bigint, copy: AgainCopy): Promise<string | null> {
  try {
    const first = await readPreState(rpc, p.check.watch);
    if (!sameFooting(p.check.pre, first.pre)) return FOOTING_MOVED;
    const run = await simulateOnOneBlock(rpc, tx, p.check.watch, first);
    if (typeof run === 'string') return copy.unread(run);
    // A read taken again for the run's block is held to the review's footing too.
    if (!sameFooting(p.check.pre, run.pre)) return FOOTING_MOVED;
    const { sim, pre: now } = run;
    if (!sim.ok) {
      if (copy.gone && sim.err === 'BlockhashNotFound') return copy.gone;
      return copy.fails(explainFailure(sim.err, sim.logs, p.check.intent.cfg, p.kind).message);
    }
    const effect = simulatedEffect(p.check.watch, now, sim.accounts);
    if (typeof effect === 'string') return copy.unread(effect);
    const mismatch = checkEffect(effect, p.check.expect, fees());
    if (mismatch) return copy.blocked(mismatch);
  } catch (e) {
    return copy.error(clipDetail(e));
  }
  return null;
}

/** What a version 1 message pays the network: its signatures and the priority fee its config carries. */
const v1Fees = (w: V1Wire): bigint => BigInt(w.signers.length) * LAMPORTS_PER_SIGNATURE + w.config.priorityFeeLamports;

/**
 * Check a legacy transaction the wallet handed back that is not byte-identical to the
 * one we gave it. Returns a reason to refuse, or null.
 */
async function checkWalletChanges(rpc: WriteRpc, p: PreparedTx, ours: Transaction, signed: Transaction): Promise<string | null> {
  if (!signed.feePayer || !ours.feePayer || !signed.feePayer.equals(ours.feePayer)) {
    return 'Your wallet changed who pays for this transaction, so nothing was sent.';
  }
  if (signed.recentBlockhash !== ours.recentBlockhash) {
    return 'Your wallet changed this transaction in a way this page cannot check, so nothing was sent.';
  }
  const decoded = decodeIntent(signed.instructions, p.check.intent, { allowWalletGuards: true });
  if (!decoded.ok) return `Your wallet changed this transaction. ${decoded.reason} Nothing was sent.`;
  if (!bodyIntact(p.check.body, serializeBody(signed.instructions))) return 'Your wallet removed or changed part of this transaction, so nothing was sent.';

  // The signer set must not grow: no one else may be asked to sign for this.
  const signersOf = (tx: Transaction) =>
    new Set(tx.compileMessage().accountKeys.slice(0, tx.compileMessage().header.numRequiredSignatures).map((k) => k.toBase58()));
  const before = signersOf(ours);
  const after = signersOf(signed);
  if (before.size !== after.size || [...after].some((k) => !before.has(k))) {
    return 'Your wallet changed who has to sign this transaction, so nothing was sent.';
  }

  // Simulate what the wallet returned and hold it to the same balance limits.
  const payer = signed.feePayer;
  return testAgain(
    rpc,
    p,
    signed,
    () => {
      const price = decoded.steps.find((s) => s.kind === 'compute-price');
      return (
        baseFeeOf(payer, signed.instructions) +
        priorityLamports(price && price.kind === 'compute-price' ? price.microLamports : 0n, computeUnitLimit(signed.instructions, decoded.steps))
      );
    },
    WALLET_CHANGED,
  );
}

/**
 * The same check for a version 1 message the wallet handed back with a different message.
 * The budget is its config: the fee it carries is capped and counted, not read from steps.
 */
async function checkWalletChangesV1(rpc: WriteRpc, p: PreparedTx, ours: V1Wire, signed: V1Wire, returned: Uint8Array): Promise<string | null> {
  if (!signed.payer.equals(ours.payer)) return 'Your wallet changed who pays for this transaction, so nothing was sent.';
  if (signed.blockhash !== ours.blockhash) return 'Your wallet changed this transaction in a way this page cannot check, so nothing was sent.';
  const decoded = decodeIntent(signed.instructions, p.check.intent, { allowWalletGuards: true, config: signed.config });
  if (!decoded.ok) return `Your wallet changed this transaction. ${decoded.reason} Nothing was sent.`;
  if (!bodyIntact(p.check.body, serializeBody(signed.instructions))) return 'Your wallet removed or changed part of this transaction, so nothing was sent.';

  const before = new Set(ours.signers.map((k) => k.toBase58()));
  const after = signed.signers.map((k) => k.toBase58());
  if (before.size !== after.length || after.some((k) => !before.has(k))) {
    return 'Your wallet changed who has to sign this transaction, so nothing was sent.';
  }

  return testAgain(rpc, p, returned, () => v1Fees(signed), WALLET_CHANGED);
}

/**
 * A landed transaction's logs, asked for at version 1. web3.js 1.98 refuses a version 1
 * answer, so a transaction known to be version 1 is read through kit at the same endpoint,
 * and so is one web3.js refused (Check again does not know the version). Empty when no
 * read could run: the reason then stays general rather than wrong.
 */
async function readLogs(rpc: WriteRpc, signature: string, version: TxVersion | null): Promise<string[]> {
  if (version !== 1) {
    try {
      const t = await rpc.getTransaction(signature, { maxSupportedTransactionVersion: 1, commitment: 'confirmed' });
      return [...(t?.meta?.logMessages ?? [])];
    } catch {
      /* a version 1 answer: read again below */
    }
  }
  try {
    if (typeof rpc.rpcEndpoint !== 'string') return [];
    const t = await createSolanaRpc(rpc.rpcEndpoint)
      .getTransaction(kitSignature(signature), { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 1 })
      .send();
    return [...(t?.meta?.logMessages ?? [])];
  } catch {
    return [];
  }
}

/** Read the reason out of a landed-and-reverted transaction's logs. */
async function revertedOutcome(rpc: WriteRpc, p: PreparedTx, signature: string, err: unknown): Promise<TxOutcome> {
  const logs = await readLogs(rpc, signature, p.wire.version);
  const why = explainFailure(err, logs, p.check.intent.cfg, p.kind);
  return {
    status: 'reverted',
    signature,
    program: why.program,
    code: why.code,
    // The card around this message says what it cost (the fees). Saying it here as
    // well made a screen reader read the same sentence twice.
    message: why.message,
  };
}

type Status = { err: unknown; confirmationStatus?: string | null; slot?: number } | null;

/** A status the network will not take back: in a confirmed or finalized block. */
function settled(st: NonNullable<Status>): boolean {
  return st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized';
}

/** The FINALIZED block height, or null. Past it, every block the transaction could land in is final. */
async function finalizedHeight(rpc: WriteRpc): Promise<number | null> {
  try {
    const h = await rpc.getBlockHeight('finalized');
    return typeof h === 'number' && Number.isFinite(h) ? h : null;
  } catch {
    return null;
  }
}

/** The FINALIZED slot, or null. Read AFTER the finalized height, so it is at or past that height's block. */
async function finalizedSlot(rpc: WriteRpc): Promise<number | null> {
  try {
    const s = await rpc.getSlot('finalized');
    return typeof s === 'number' && Number.isFinite(s) ? s : null;
  } catch {
    return null;
  }
}

/** One status answer, with the slot of the server that gave it (`null` = it did not say). */
type StatusRead = { status: Status; slot: number | null } | 'unread';

/**
 * Past the last valid height: is there really no record? Two history reads, both
 * empty, before "nothing happened". And an empty answer counts only from a server
 * that has caught up to `minSlot`, the finalized slot read after the height: every
 * block the transaction could have landed in is at or before it. A read through a
 * proxy can reach a server that is behind the one that saw the block. Its "no
 * record" proves nothing, so it is 'unread', never "nothing happened".
 */
async function recordAfterExpiry(rpc: WriteRpc, signature: string, minSlot: number | null): Promise<Status | 'unread'> {
  let proven = true;
  for (let i = 0; i < 2; i++) {
    const r = await readStatus(rpc, signature, true);
    // A record, from any server, is the answer.
    if (r !== 'unread' && r.status !== null) return r.status;
    if (r === 'unread' || minSlot === null || r.slot === null || r.slot < minSlot) proven = false;
  }
  return proven ? null : 'unread';
}

async function readStatus(rpc: WriteRpc, signature: string, history: boolean): Promise<StatusRead> {
  try {
    const r = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: history });
    const v = r?.value;
    if (!Array.isArray(v)) return 'unread';
    const slot = (r as { context?: { slot?: unknown } }).context?.slot;
    return { status: (v[0] as Status) ?? null, slot: typeof slot === 'number' && Number.isFinite(slot) ? slot : null };
  } catch {
    return 'unread';
  }
}

/** The signed bytes ready to send and their signature, or why nothing may be sent. */
type Signed = { signature: string; raw: Uint8Array } | { refusal: string };

/** 1. The wallet signs the legacy transaction as an object. 2. Changes are held to the rules. 3. Our extra signers sign after it. */
async function signLegacy(rpc: WriteRpc, signer: TxSigner, p: PreparedTx, ours: Transaction): Promise<Signed> {
  const expected = ours.serializeMessage();
  let signed: Transaction;
  try {
    signed = await signer.signTransaction(ours);
  } catch (e) {
    // Signing alone: whatever the wallet says, nothing left the page (lib/solana/walletThrow.ts).
    return { refusal: signThrowCopy(e) };
  }
  if (!(signed instanceof Transaction)) {
    // A wallet library bundling its own copy of web3.js returns a lookalike class.
    // Re-read it from its bytes so every check below runs on a real Transaction.
    try {
      const bytes = (signed as unknown as { serialize(c: object): Uint8Array }).serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });
      signed = Transaction.from(bytes);
    } catch {
      return { refusal: 'Your wallet returned something this page cannot check. Nothing was sent.' };
    }
  }
  if (!sameBytes(signed.serializeMessage(), expected)) {
    const refusal = await checkWalletChanges(rpc, p, ours, signed);
    if (refusal) return { refusal };
  }
  // Our extra signers sign AFTER the wallet (Phantom's rule for multi-signer transactions).
  try {
    if (p.extraSigners.length) signed.partialSign(...p.extraSigners);
  } catch (e) {
    return { refusal: `The transaction could not be completed (${clipDetail(e)}). Nothing was sent.` };
  }
  if (!signed.verifySignatures()) return { refusal: 'A signature on this transaction does not check out. Nothing was sent.' };
  const sigBytes = signed.signature;
  if (!sigBytes) return { refusal: 'The transaction has no signature. Nothing was sent.' };
  try {
    return { signature: base58.encode(sigBytes), raw: signed.serialize() };
  } catch (e) {
    return { refusal: `The signed transaction could not be put together (${clipDetail(e)}). Nothing was sent.` };
  }
}

/** The Wallet Standard name of a cluster: what a wallet is told it signs on. */
const chainOf = (cluster: SolanaCluster): SolanaChain => `solana:${cluster}`;

/** The same three steps for a version 1 message, as bytes through the Wallet Standard feature. */
async function signV1(rpc: WriteRpc, signer: TxSigner, p: PreparedTx, ours: { bytes: Uint8Array; config: TxConfig }): Promise<Signed> {
  if (!signer.signV1) {
    return { refusal: 'This transaction was prepared for a wallet that signs version 1 transactions, and the connected wallet does not. Prepare it again.' };
  }
  const expected = decodeV1(ours.bytes);
  let returned: Uint8Array;
  try {
    returned = await signer.signV1(ours.bytes, chainOf(p.check.intent.cfg.cluster));
  } catch (e) {
    return { refusal: signThrowCopy(e) };
  }
  let signed: V1Wire;
  try {
    signed = decodeV1(returned);
  } catch {
    return { refusal: 'Your wallet returned something this page cannot check. Nothing was sent.' };
  }
  if (!sameBytes(signed.messageBytes, expected.messageBytes)) {
    const refusal = await checkWalletChangesV1(rpc, p, expected, signed, returned);
    if (refusal) return { refusal };
  } else if (p.kind === 'split-swap') {
    // Signed as built, and still tested once more: what the route opens hangs on the chain
    // as it is now (the header above). A split is only ever version 1 (venueSwap.ts needsV1).
    const refusal = await testAgain(rpc, p, returned, () => v1Fees(signed), BEFORE_SENDING);
    if (refusal) return { refusal };
  }
  // Our extra signers sign AFTER the wallet (Phantom's rule for multi-signer transactions).
  let raw: Uint8Array;
  try {
    raw = signV1WithKeypairs(returned, p.extraSigners);
    signed = decodeV1(raw);
  } catch (e) {
    return { refusal: `The transaction could not be completed (${clipDetail(e)}). Nothing was sent.` };
  }
  if (!verifyV1Signatures(signed)) return { refusal: 'A signature on this transaction does not check out. Nothing was sent.' };
  const sigBytes = signed.signatures.get(p.payer.toBase58());
  if (!sigBytes) return { refusal: 'The transaction has no signature. Nothing was sent.' };
  return { signature: base58.encode(sigBytes), raw };
}

/**
 * Sign with the wallet, add the extra signers, check, broadcast, and watch.
 * Never throws. A swap or range opening that lands is counted here (lib/solana/landedCounts.ts),
 * so every screen that sends one through this is counted; `deps.count` names its route. A swap
 * is kept from its signature on, so a later check that reads it landed still counts it.
 */
export async function submitPrepared(
  rpc: WriteRpc,
  signer: TxSigner,
  p: PreparedTx,
  deps: SubmitDeps = {},
): Promise<TxOutcome> {
  const onSent: SubmitDeps['onSent'] = (signature, lastValid) => {
    keepPreparedCount(signature, p, deps.count);
    deps.onSent?.(signature, lastValid);
  };
  const outcome = await signSendWatch(rpc, signer, p, { ...deps, onSent });
  settlePreparedCount(outcome, p, deps.count);
  return outcome;
}

async function signSendWatch(
  rpc: WriteRpc,
  signer: TxSigner,
  p: PreparedTx,
  deps: SubmitDeps,
): Promise<TxOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const intervalMs = deps.intervalMs ?? 2_000;

  if (!signer.publicKey || !p.payer || !signer.publicKey.equals(p.payer)) {
    return notSent('sign', 'The connected wallet is not the one this transaction was prepared for. Prepare it again.');
  }

  // 1 to 3. The wallet signs (it never broadcasts), anything it changed is held to the
  // same rules, and our extra signers sign after it: in the format it was prepared in.
  const signed = p.wire.version === 1 ? await signV1(rpc, signer, p, p.wire) : await signLegacy(rpc, signer, p, p.wire.tx);
  if ('refusal' in signed) return notSent('sign', signed.refusal);
  const { signature, raw } = signed;

  // 4. The signature is known before anything leaves the browser. From here on the
  // transaction may land even if this tab closes, so the page's note of it must exist
  // before the first send.
  try {
    deps.onSent?.(signature, p.lastValidBlockHeight);
  } catch {
    /* a note that could not be written does not stop the send */
  }

  // 5. First send WITH preflight: a rejection here provably never reached the network.
  try {
    await rpc.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 });
  } catch (e) {
    const logs = extractLogs(e);
    const msg = e instanceof Error ? e.message : String(e ?? '');
    if (/simulation failed|preflight|Blockhash not found|already been processed/i.test(msg) || logs) {
      if (/already been processed/i.test(msg)) {
        // It is already on chain: fall through to the watch.
      } else {
        // "Blockhash not found" comes with no logs to read a reason from. It is nearly
        // always a wallet approval that outlasted the blockhash, so that is what is said.
        const why = /Blockhash not found/i.test(msg) ? SIGNED_TOO_LATE : explainFailure(null, logs ?? [], p.check.intent.cfg, p.kind).message;
        return notSent('send', refusedBeforeSending(why), logs ?? undefined);
      }
    }
    // Any other error (a dropped connection, a timeout) may have happened after the
    // RPC forwarded it. Fall through and watch; never report it as not sent.
  }

  // 6. Watch, re-sending the same bytes, until a proven ending.
  const start = now();
  for (;;) {
    const read = await readStatus(rpc, signature, false);
    const st = read === 'unread' ? null : read.status;
    if (st && settled(st)) {
      if (st.err) return revertedOutcome(rpc, p, signature, st.err);
      return { status: 'confirmed', signature, slot: typeof st.slot === 'number' ? st.slot : null };
    }
    // Seen only at 'processed' (with or without an error): not an ending yet.

    const height = await finalizedHeight(rpc);
    if (height !== null && height > p.lastValidBlockHeight) {
      // Past its last valid height, by the FINALIZED chain: it can never land, and
      // any block it did land in is final. Did it land before that?
      const final = await recordAfterExpiry(rpc, signature, await finalizedSlot(rpc));
      if (final === 'unread') return { status: 'unknown', signature, message: UNKNOWN_COPY };
      if (final === null) return { status: 'expired', signature, message: EXPIRED_COPY };
      if (!settled(final)) return { status: 'unknown', signature, message: UNKNOWN_COPY };
      if (final.err) return revertedOutcome(rpc, p, signature, final.err);
      return { status: 'confirmed', signature, slot: typeof final.slot === 'number' ? final.slot : null };
    }

    if (now() - start >= timeoutMs) return { status: 'unknown', signature, message: UNKNOWN_COPY };

    try {
      await rpc.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
    } catch {
      /* a failed re-send is not a failed transaction */
    }
    await sleep(intervalMs);
  }
}

function extractLogs(e: unknown): string[] | null {
  if (!e || typeof e !== 'object') return null;
  const o = e as { logs?: unknown; transactionLogs?: unknown };
  const l = Array.isArray(o.logs) ? o.logs : Array.isArray(o.transactionLogs) ? o.transactionLogs : null;
  return l ? l.filter((x): x is string => typeof x === 'string') : null;
}

/**
 * Look again. Searches history, so an old signature is still found.
 *
 * With `lastValidBlockHeight`, a signature the network has no record of AND whose
 * height has passed is `expired` (safe to retry). `blockhash` (seen valid) is asked
 * first: gone is the same proof, and still valid means it can land. Without either, or
 * unread, no record is `unknown`, never "failed". With `cfg`, a refusal names
 * the program and its reason; `kind` says it in that kind's own words (liquidity).
 */
export async function recheckOutcome(
  rpc: WriteRpc,
  signature: string,
  opts: { lastValidBlockHeight?: number; blockhash?: NoteBlockhash; cfg?: PreparedTx['check']['intent']['cfg']; kind?: TxKind } = {},
): Promise<TxOutcome> {
  const read = await readStatus(rpc, signature, true);
  if (read === 'unread') return { status: 'unknown', signature, message: 'Could not check right now. Try again in a moment.' };
  const st = read.status;
  if (st) {
    if (!settled(st)) {
      // Only 'processed': a failure there can still be undone, and so can a success.
      return { status: 'unknown', signature, message: 'The network has seen it but has not confirmed it yet.' };
    }
    if (st.err) {
      const logs = await readLogs(rpc, signature, null);
      const why = opts.cfg
        ? explainFailure(st.err, logs, opts.cfg, opts.kind)
        : { program: 'other' as const, code: null, message: 'A program refused this transaction.' };
      return {
        status: 'reverted',
        signature,
        program: why.program,
        code: why.code,
        message: why.message,
      };
    }
    return { status: 'confirmed', signature, slot: typeof st.slot === 'number' ? st.slot : null };
  }
  const noRecord: TxOutcome = { status: 'unknown', signature, message: 'The network has no record of it yet. It may still be landing.' };
  if (opts.blockhash) {
    const bh = await blockhashGone(rpc as WriteRpc & Partial<Pick<Connection, 'isBlockhashValid'>>, opts.blockhash);
    if (bh === 'live') return noRecord;
    if (bh !== null) {
      // Gone at a confirmed slot: two empty history reads from servers caught up to it.
      const again = await recordAfterExpiry(rpc, signature, bh.gone);
      if (again === null) return { status: 'expired', signature, message: EXPIRED_COPY };
      if (again !== 'unread' && settled(again)) return recheckOutcome(rpc, signature, { cfg: opts.cfg, kind: opts.kind });
      if (again !== 'unread') return { status: 'unknown', signature, message: 'The network has seen it but has not confirmed it yet.' };
    }
  }
  if (opts.lastValidBlockHeight !== undefined) {
    const h = await finalizedHeight(rpc);
    if (h !== null && h > opts.lastValidBlockHeight) {
      // Same proof as the watch: finalized past the window, then two empty history
      // reads, each from a server caught up to the finalized slot.
      const again = await recordAfterExpiry(rpc, signature, await finalizedSlot(rpc));
      if (again === null) return { status: 'expired', signature, message: EXPIRED_COPY };
      if (again !== 'unread' && settled(again)) return recheckOutcome(rpc, signature, { cfg: opts.cfg, kind: opts.kind });
      if (again !== 'unread') {
        return { status: 'unknown', signature, message: 'The network has seen it but has not confirmed it yet.' };
      }
    }
  }
  return noRecord;
}
