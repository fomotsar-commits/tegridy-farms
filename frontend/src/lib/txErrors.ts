/**
 * txErrors.ts — Differentiated error surfacing for wagmi / viem transactions.
 *
 * Why this exists:
 *   Before this helper, components swallowed errors with `.catch(() => {})`
 *   or funneled everything to a generic toast. User cancellations looked the
 *   same as on-chain reverts, so users couldn't tell "I rejected" from
 *   "the contract rejected". This helper:
 *
 *   1. Treats `UserRejectedRequestError` as a soft "Cancelled" info message.
 *   2. Surfaces viem's `shortMessage` (human-readable revert reason) first.
 *   3. Falls back to the long message, then a generic string.
 *   4. Logs the full error to console for debugging.
 *
 * Usage:
 *   import { surfaceTxError } from '@/lib/txErrors';
 *   import { toast } from 'sonner';
 *
 *   try { await writeContractAsync(...) }
 *   catch (err) { surfaceTxError(err, toast, { component: 'StakingCard' }); }
 */
import { UserRejectedRequestError, type ReplacementReason } from 'viem';
import { getTxUrl } from './explorer';
import { shortenAddress } from './formatting';

// R080: exported so test mocks can be typed against the same shape. Tests
// pass vitest mocks (a callable + constructor intersection) which match
// this only under `strictFunctionTypes: false` — that flag is now off in
// `tsconfig.test.json` so production code stays strict and tests still
// compile without `as unknown as ToastLike` boilerplate.
export type ToastLike = {
  error: (msg: string) => void;
  info?: (msg: string) => void;
  message?: (msg: string) => void;
};

interface SurfaceOpts {
  /** Optional label prefixed to console.error for component attribution. */
  component?: string;
  /** Override the "cancelled" message shown for UserRejectedRequestError. */
  cancelledMessage?: string;
  /** Treat the error as silent (log only, no toast). */
  silent?: boolean;
}

/**
 * Check whether an error was caused by the user rejecting the wallet prompt.
 * Handles both viem's explicit error class and common string signatures
 * from older wallet providers.
 *
 * AUDIT R074: viem wraps errors so the `UserRejectedRequestError` is usually
 * nested inside a `ContractFunctionExecutionError.cause` (or deeper). The
 * legacy check only looked at the outer error and produced false-negative
 * "real failure" toasts for cancelled wallet prompts. Walk the `.cause`
 * chain (cycle-safe via a depth cap) so any layer surfacing the rejection
 * is detected.
 */
export function isUserRejection(err: unknown): boolean {
  // AUDIT R074: walk the cause chain — viem nests rejection errors several
  // layers deep when the prompt comes from a contract write. 8 hops is
  // plenty (every layer we control is at most 3).
  let current: unknown = err;
  for (let depth = 0; depth < 8 && current; depth++) {
    if (current instanceof UserRejectedRequestError) return true;
    if (typeof current !== 'object' || current === null) break;
    const e = current as { name?: string; code?: number; message?: string; cause?: unknown };
    if (e.code === 4001) return true; // EIP-1193 standard
    if (e.name === 'UserRejectedRequestError') return true;
    const msg = (e.message ?? '').toLowerCase();
    if (msg.includes('user rejected') || msg.includes('user denied')) return true;
    current = e.cause;
  }
  return false;
}

/**
 * Extract the most human-readable message from a viem / wagmi error.
 * Prefers `shortMessage` (e.g. "Insufficient funds for gas"),
 * falls back to `message`, then a generic default.
 */
export function extractErrorMessage(err: unknown, fallback = 'Transaction failed'): string {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  const e = err as { shortMessage?: string; message?: string };
  const said = e.shortMessage?.trim() || e.message?.trim() || fallback;
  // A send names its wallet, and fails if that wallet left. wagmi's words name it in full, with
  // the wallet's internal connector name.
  if ((err as { name?: string }).name === 'ConnectorAccountNotFoundError') {
    const wallet = /Account "(0x[0-9a-fA-F]{40})"/.exec(said)?.[1];
    return wallet
      ? `This was for wallet ${shortenAddress(wallet)}, which is no longer connected. Nothing was sent.`
      : 'This was for a wallet that is no longer connected. Nothing was sent.';
  }
  return said;
}

/**
 * Surface a transaction error to the user via toast, differentiating
 * user-rejections from real failures. Always logs to console.
 */
export function surfaceTxError(err: unknown, toast: ToastLike, opts: SurfaceOpts = {}): void {
  const tag = opts.component ? `[${opts.component}]` : '[tx]';
  // Always log — silent mode suppresses only the toast, not the log.
   
  console.error(tag, err);

  if (opts.silent) return;

  if (isUserRejection(err)) {
    const msg = opts.cancelledMessage ?? 'Cancelled';
    if (toast.info) toast.info(msg);
    else if (toast.message) toast.message(msg);
    else toast.error(msg);
    return;
  }

  toast.error(extractErrorMessage(err));
}

// A FAILED RECEIPT WAIT IS TWO FACTS. A REVERT: wagmi THROWS a reverted receipt (after replaying
// the tx with `call`), so it is `isError`, never `isSuccess`: nothing moved, fix it and retry. AN
// UNREADABLE RECEIPT: nothing is known, so look before you resend; if it landed, a resend pays
// twice. Mined with no receipt ends at lib/minedUnread.ts, a node refusing every call only at the
// wait's `timeout`; a receipt answered late is a success. Pinned by txErrors.receipt.test.ts.

// EVERY RECEIPT WAIT HAS AN END. viem 2.58 keeps polling when a node shows a transaction
// mined and answers no receipt, and wagmi's `timeout` defaults to 0. A hook's wait, on
// screen, runs thirty minutes so a slow transaction that lands is still shown. A direct
// wait, which a handler is awaiting, keeps three: viem's own default.
export const RECEIPT_WAIT_TIMEOUT_MS = 30 * 60_000;
export const DIRECT_RECEIPT_TIMEOUT_MS = 180_000;

// The app's query client retries a failed query twice, and a retried wait starts its
// whole timeout again. A wait that ran out is not retried: the bound is then the bound.
export function retryUnlessReceiptTimedOut(failureCount: number, error: unknown): boolean {
  return failureCount < 2 && (error as { name?: unknown } | null)?.name !== 'WaitForTransactionReceiptTimeoutError';
}

/**
 * True only on POSITIVE evidence that the receipt was read and said `reverted`.
 *
 * Anything else is "we could not read it". That default is deliberate: calling an
 * unreadable success a revert says "nothing moved, try again", and the retry pays
 * twice. Calling a revert unreadable says "check the explorer first", which costs a
 * click. Pinned against the real library by txErrors.receipt.test.ts.
 */
export function isRevertedReceiptError(error: unknown): boolean {
  // wagmi's revert replay goes through viem's `call`, which wraps EVERY failure
  // (a revert, or the replay's own transport error) in CallExecutionError and
  // wagmi throws it as-is. viem's receipt waiter never calls `call`, so this
  // error means a receipt was read with status 'reverted'. Matched by `name`,
  // which viem sets explicitly, so a second bundled copy of viem still matches.
  //
  // wagmi's revert branch has two other exits, a bare `new Error(reason)` and a
  // bare `new Error('unknown reason')` when the replay outlasts 10s. They are NOT
  // counted: a bare Error is a shape anything can throw, and the cost of being
  // wrong about it is a user told "try again" about a transaction that landed.
  return (error as { name?: unknown } | null)?.name === 'CallExecutionError';
}

// ─────────────────────────────────────────────────────────────────────────
// A RECEIPT IS ONLY PROOF OF ITS OWN TRANSACTION.
//
// When a wallet replaces a pending transaction (same sender, same nonce), viem's
// waitForTransactionReceipt does not fail. It finds the replacement in a block
// and RESOLVES with the replacement's receipt, whatever the reason. The only
// signs are its `onReplaced` callback and a `data.transactionHash` that is not
// the hash we submitted. A wallet "cancel" is a 0-value send to yourself, so its
// receipt says `status: 'success'`, and `isSuccess` fired every surface's success
// path for an action that never ran.
//
// Measured 2026-09-17 against @wagmi/core 3.6.5 / viem 2.56.5, the original's
// receipt missing and the next block holding a same-nonce tx whose receipt is
// success (pinned by txErrors.receipt.test.ts):
//
//   cancel: 0-value self-send       -> resolves, the cancel's receipt,   reason 'cancelled'
//   speed-up: same to/value/input   -> resolves, the speed-up's receipt, reason 'repriced'
//   any other tx at that nonce      -> resolves, that tx's receipt,      reason 'replaced'
//
// Nothing throws. viem 2 does not define TransactionReplacedError at all.
//
// A speed-up IS the action: the same call with more gas. So the check cannot be a
// bare hash comparison, which would tell a sped-up user their swap did not happen
// and invite a second one that pays twice. A receipt cannot tell a speed-up from
// a different call to the same contract, so the reason is viem's own: every
// receipt wait passes `onReplaced: noteReplacement`. A foreign receipt with no
// recorded reason is never a success, and is not called a cancel either.
// ─────────────────────────────────────────────────────────────────────────

/** viem's verdict, per submitted hash. A hash is replaced at most once. */
const replacementReasons = new Map<string, ReplacementReason>();

/**
 * Pass as `onReplaced` to every `useWaitForTransactionReceipt`. viem says WHY a
 * transaction was replaced only here, and calls it just before it resolves with
 * the replacement's receipt, so the reason is on record before any render sees
 * that receipt.
 */
export function noteReplacement(r: { reason: ReplacementReason; replacedTransaction: { hash: string } }): void {
  replacementReasons.set(r.replacedTransaction.hash.toLowerCase(), r.reason);
}

export type ReceiptReplacement = {
  /** The transaction that confirmed in place of the one submitted. */
  hash: `0x${string}`;
  /** viem's reason, or 'unknown' when no receipt wait recorded one. */
  reason: ReplacementReason | 'unknown';
};

/**
 * The transaction that confirmed in place of `submitted`, or null when `data` is
 * `submitted`'s own receipt (or there is no receipt yet).
 */
export function receiptReplacement(
  data: { transactionHash: string } | undefined,
  submitted: string | undefined,
): ReceiptReplacement | null {
  // wagmi's receipt always carries its hash. A shape without one names no other
  // transaction either, so it is not called a replacement (nor crashes a render).
  if (!data || typeof data.transactionHash !== 'string') return null;
  if (submitted && data.transactionHash.toLowerCase() === submitted.toLowerCase()) return null;
  return {
    hash: data.transactionHash as `0x${string}`,
    reason: (submitted && replacementReasons.get(submitted.toLowerCase())) || 'unknown',
  };
}

/** The subset of `useWaitForTransactionReceipt()` the outcome is derived from. */
export type ReceiptQueryLike = {
  data?: { status: string; transactionHash: string } | undefined;
  isSuccess: boolean;
  isError: boolean;
  error?: unknown;
};

/**
 * Split a receipt wait into the outcomes that need different words.
 *
 * `hash` is the hash the surface SUBMITTED, the one it passed to the wait. The
 * receipt only counts for the surface if it is that transaction's own.
 *
 * `isSuccess` — `hash`'s receipt came back and says success (or a speed-up of it did).
 * `isReverted` — the transaction reverted (thrown by wagmi, or a reverted receipt
 *   delivered as data, which wagmi 3 never does but costs nothing to honour).
 * `isReceiptUnreadable` — nothing is known. Never call this a failure.
 * `isReplaced` — another transaction confirmed at `hash`'s nonce: a cancel, a
 *   different call, or one whose reason was never recorded. What was sent did not
 *   run as sent. Terminal, like the other two.
 * `replacement` — set whenever the receipt is not `hash`'s own, a speed-up included.
 */
export function receiptOutcome(q: ReceiptQueryLike, hash: string | undefined): {
  isSuccess: boolean;
  isReverted: boolean;
  isReceiptUnreadable: boolean;
  isReplaced: boolean;
  replacement: ReceiptReplacement | null;
} {
  const thrownRevert = q.isError && isRevertedReceiptError(q.error);
  const isReverted = thrownRevert || (q.isSuccess && !!q.data && q.data.status !== 'success');
  const replacement = q.isSuccess ? receiptReplacement(q.data, hash) : null;
  const isReplaced = !isReverted && !!replacement && replacement.reason !== 'repriced';
  return {
    isSuccess: q.isSuccess && !isReverted && !isReplaced,
    isReverted,
    isReceiptUnreadable: q.isError && !thrownRevert,
    isReplaced,
    replacement,
  };
}

/** Toast surface this helper needs: sonner's `warning(title, opts)`, and `dismiss(id)` to take one down. */
export type UnconfirmedToastLike = {
  dismiss?: (id?: string) => unknown;
  warning: (msg: string, opts?: {
    id?: string;
    description?: string;
    duration?: number;
    action?: { label: string; onClick: (press?: { preventDefault: () => void }) => void };
    onDismiss?: () => void;
    onAutoClose?: () => void;
  }) => void;
};

/** The explorer button. sonner closes a toast on its action unless the press says not to, and
 *  the visitor comes back from the explorer needing the advice and the hash. */
function checkOnExplorer(url: string) {
  return {
    label: 'Check on Explorer',
    onClick: (press?: { preventDefault: () => void }) => {
      press?.preventDefault();
      window.open(url, '_blank');
    },
  };
}

/** `0x1234abcd…9876fedc` — enough to match against an explorer, short enough for a toast. */
export function shortHash(hash: string): string {
  return hash.length > 22 ? `${hash.slice(0, 10)}…${hash.slice(-8)}` : hash;
}

// An unread receipt may belong to a transaction no block holds yet, with the screen's button
// usable again. A speed-up or a cancel reuses its nonce, so neither sends it twice. The wallet
// is named first: an explorer never shows a private-RPC send or a Safe's queue as pending. EVM only.
export const STILL_PENDING_ADVICE =
  "If your wallet or the explorer still shows it pending, don't send it again: speed it up or cancel it in your wallet.";

/**
 * Warn that a sent transaction could not be confirmed. Never "failed": that is an instruction
 * to resend, and a resent add, stake or swap pays twice. A warning, not an error, and long-lived
 * so it can be read. `repeatCost` completes "if it landed, ___", written per call site.
 * A Solana signature is base58, never "0x": that chain has no speed-up or cancel to advise.
 * `sender` names the wallet that sent it, when another is on screen.
 */
export function surfaceUnconfirmedTx(
  toast: UnconfirmedToastLike,
  opts: { hash: string; explorerUrl: string; repeatCost: string; sender?: string | null },
): void {
  const pending = opts.hash.startsWith('0x') ? ` ${STILL_PENDING_ADVICE}` : '';
  const from = opts.sender ? ` from wallet ${opts.sender}` : '';
  const id = `unconfirmed-${opts.hash}`;
  unconfirmedShown.set(opts.hash, () => toast.dismiss?.(id));
  unconfirmedRaised.add(opts.hash);
  const gone = () => unconfirmedShown.delete(opts.hash);
  toast.warning("We couldn't confirm this transaction", {
    id,
    description:
      `${shortHash(opts.hash)} was sent${from}, but we couldn't read its result, so we can't tell ` +
      `whether it went through. Check it on the explorer before you send it again: if it ` +
      `landed, ${opts.repeatCost}${pending}`,
    action: checkOnExplorer(opts.explorerUrl),
    duration: 60_000,
    onDismiss: gone,
    onAutoClose: gone,
  });
}

/** The unconfirmed warnings on screen, by transaction: how to take each one down. */
const unconfirmedShown = new Map<string, () => void>();

/** Whether the warning for `hash` is still up: not withdrawn, closed or timed out. */
export function unconfirmedStillShown(hash: string): boolean {
  return unconfirmedShown.has(hash);
}

/** Each transaction warned about on this page load, until its answer is known. */
const unconfirmedRaised = new Set<string>();

/**
 * Whether the warning for `hash` was raised and then closed or timed out. A wait begun again (a
 * tab back in front) or another wait for the same transaction never raises it again.
 */
export function unconfirmedClosed(hash: string): boolean {
  return unconfirmedRaised.has(hash) && !unconfirmedShown.has(hash);
}

/** Tests share this module: each starts with no warning raised. */
export function __resetUnconfirmedForTests(): void {
  unconfirmedShown.clear();
  unconfirmedRaised.clear();
}

/**
 * Takes down the unconfirmed warning for `hash`, if one was shown. Once the answer is known,
 * "we can't tell whether it went through" is false. Only for a surface that goes on to say what
 * happened, or whose own read of the chain shows the step done: a warning taken down in
 * silence leaves its reader with nothing.
 */
export function withdrawUnconfirmedTx(hash: string): void {
  unconfirmedShown.get(hash)?.();
  unconfirmedShown.delete(hash);
  unconfirmedRaised.delete(hash);
}

/**
 * Tell the user that another transaction from their wallet confirmed in place of
 * the one they sent, so what they sent did not happen.
 *
 * Only for `receiptOutcome().isReplaced`. A speed-up is never passed here: it is
 * the same call, it ran, and saying otherwise invites a second one.
 *
 * `explorerUrl` should point at the REPLACEMENT, the transaction that did confirm.
 * With no recorded reason the copy makes no claim either way: the replacement may
 * be a speed-up, so the only honest advice is to look before sending again.
 * `sender` names the wallet that sent it, when another is on screen.
 */
export function surfaceReplacedTx(
  toast: UnconfirmedToastLike,
  opts: { hash: string; replacement: ReceiptReplacement; explorerUrl: string; sender?: string | null },
): void {
  const sent = shortHash(opts.hash);
  const took = shortHash(opts.replacement.hash);
  const { reason } = opts.replacement;
  const by = opts.sender;
  const title = reason === 'cancelled' ? 'Transaction cancelled' : 'Transaction replaced';
  const description = by
    ? reason === 'cancelled'
      ? `${sent} was cancelled in wallet ${by}: an empty transaction (${took}) confirmed in its place, so what ` +
        `that wallet sent did not happen.`
      : reason === 'replaced'
        ? `Wallet ${by} replaced ${sent} with a different transaction (${took}), which confirmed in its place. ` +
          `What it sent did not happen as sent.`
        : `Another transaction from wallet ${by} (${took}) confirmed in place of ${sent}. If it was sped up, it ` +
          `went through; if it was cancelled or changed, it did not. Check it on the explorer before sending it again.`
    : reason === 'cancelled'
      ? `${sent} was cancelled in your wallet: an empty transaction (${took}) confirmed in its ` +
        `place, so what you sent did not happen.`
      : reason === 'replaced'
        ? `Your wallet replaced ${sent} with a different transaction (${took}), which confirmed ` +
          `in its place. What you sent did not happen as sent.`
        : `Another transaction from your wallet (${took}) confirmed in place of ${sent}. If you ` +
          `sped it up, it went through; if you cancelled or changed it, it did not. Check it on ` +
          `the explorer before you send it again.`;
  replacedShown.add(opts.hash);
  const gone = () => replacedShown.delete(opts.hash);
  toast.warning(title, {
    id: `replaced-${opts.hash}`,
    description,
    action: checkOnExplorer(opts.explorerUrl),
    duration: 30_000,
    onDismiss: gone,
    onAutoClose: gone,
  });
}

/** The replaced warnings on screen, by transaction: not closed and not timed out. */
const replacedShown = new Set<string>();

/** Whether the replaced warning for `hash` is still up. */
export function replacedStillShown(hash: string): boolean {
  return replacedShown.has(hash);
}

// ─────────────────────────────────────────────────────────────────────────
// A DIRECT RECEIPT WAIT NEEDS THE SAME SPLIT AS THE HOOK.
//
// `publicClient.waitForTransactionReceipt` (viem, called directly rather than
// through wagmi's hook) differs from the hook once and matches it once:
//
//   - It RETURNS a reverted receipt, where wagmi's action throws it. So its promise
//     rejects only when no receipt was read (its timeout, a transport error), and
//     then nothing at all is known.
//   - A replaced transaction RESOLVES it with the replacement's receipt, exactly as
//     through the hook, and only `onReplaced` says why. A wallet cancel's receipt
//     says success.
//
// So the two helpers below are the only direct receipt calls in src (pinned by
// hooks/receiptConsumers.guard.test.ts). Both pass the receipt through
// receiptOutcome(), and every caller gets one of four answers.
// ─────────────────────────────────────────────────────────────────────────

/** What a direct wait or re-read found. */
export type DirectReceiptOutcome<R> =
  /** The sent transaction's own receipt, or a speed-up's (`replacement` set): the call ran. */
  | { kind: 'success'; receipt: R; replacement: ReceiptReplacement | null }
  | { kind: 'reverted'; receipt: R }
  /** Another transaction took its nonce (a cancel, or a different call): what was sent never ran. */
  | { kind: 'replaced'; receipt: R; replacement: ReceiptReplacement }
  /** No receipt was read. Nothing is known: never "failed", never "succeeded". */
  | { kind: 'unreadable'; error: unknown };

type DirectReceipt = { status: string; transactionHash: string };

function directOutcome<R extends DirectReceipt>(receipt: R, hash: `0x${string}`): DirectReceiptOutcome<R> {
  // A receipt was read, and every direct caller says what it found: the warning no longer holds.
  withdrawUnconfirmedTx(hash);
  const o = receiptOutcome({ data: receipt, isSuccess: true, isError: false }, hash);
  if (o.isReverted) return { kind: 'reverted', receipt };
  if (o.isReplaced && o.replacement) return { kind: 'replaced', receipt, replacement: o.replacement };
  return { kind: 'success', receipt, replacement: o.replacement };
}

/** The receipt wait every direct caller uses: with `onReplaced`, and checked against `hash`. */
export async function waitForReceiptOutcome<R extends DirectReceipt>(
  client: {
    waitForTransactionReceipt(args: { hash: `0x${string}`; onReplaced: typeof noteReplacement; timeout: number }): Promise<R>;
  },
  hash: `0x${string}`,
): Promise<DirectReceiptOutcome<R>> {
  let receipt: R;
  try {
    receipt = await client.waitForTransactionReceipt({ hash, onReplaced: noteReplacement, timeout: DIRECT_RECEIPT_TIMEOUT_MS });
  } catch (error) {
    return { kind: 'unreadable', error };
  }
  return directOutcome(receipt, hash);
}

/**
 * Read `hash`'s receipt once more, without waiting. Not mined yet, or a read that
 * failed, is 'unreadable'. This reads only `hash`'s own receipt, so it never finds a
 * replacement: a transaction replaced after the live wait gave up stays unreadable.
 */
export async function readReceiptOutcome<R extends DirectReceipt>(
  client: { getTransactionReceipt(args: { hash: `0x${string}` }): Promise<R | null | undefined> },
  hash: `0x${string}`,
): Promise<DirectReceiptOutcome<R>> {
  let receipt: R | null | undefined;
  try {
    receipt = await client.getTransactionReceipt({ hash });
  } catch (error) {
    return { kind: 'unreadable', error };
  }
  if (!receipt) return { kind: 'unreadable', error: null };
  return directOutcome(receipt, hash);
}

/**
 * The two warnings a direct wait owes, worded as `useReceiptOutcome` words them for the
 * hook: "we couldn't confirm this" for an unread receipt, and "cancelled" or "replaced"
 * for a receipt that was another transaction's. Nothing for a success or a revert:
 * those words belong to the surface.
 */
export function surfaceReceiptNotice(
  toast: UnconfirmedToastLike,
  outcome: DirectReceiptOutcome<unknown>,
  opts: { hash: `0x${string}`; chainId: number; repeatCost: string },
): void {
  if (outcome.kind === 'unreadable') {
    surfaceUnconfirmedTx(toast, {
      hash: opts.hash,
      explorerUrl: getTxUrl(opts.chainId, opts.hash),
      repeatCost: opts.repeatCost,
    });
  } else if (outcome.kind === 'replaced') {
    surfaceReplacedTx(toast, {
      hash: opts.hash,
      replacement: outcome.replacement,
      explorerUrl: getTxUrl(opts.chainId, outcome.replacement.hash),
    });
  }
}
