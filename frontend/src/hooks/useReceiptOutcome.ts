import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getTxUrl } from '../lib/explorer';
import {
  receiptOutcome,
  surfaceReplacedTx,
  surfaceUnconfirmedTx,
  withdrawUnconfirmedTx,
  type ReceiptQueryLike,
  type ReceiptReplacement,
} from '../lib/txErrors';

/**
 * `receiptOutcome()` plus the two warnings every receipt wait owes: unread, and replaced. wagmi
 * throws on a reverted receipt, so a revert and an unread receipt both arrive on `isError`
 * (lib/txErrors.ts); the revert's words stay with the caller.
 * A surface that can check the step on the chain passes `reread` (run when the wait ends
 * unread; the warning waits for it) and `landed` (that read shows the step done: no warning).
 * `sender`, the wallet that sent it when another is on screen, is named as the warning goes up.
 */
export function useReceiptOutcome(
  query: ReceiptQueryLike,
  opts: { hash: `0x${string}` | undefined; chainId: number; repeatCost: string; reread?: () => unknown; landed?: boolean; sender?: string | null },
): ReturnType<typeof receiptOutcome> & { isRereading: boolean } {
  const { hash, chainId, repeatCost, reread, landed } = opts;
  // A ref: a wallet switch after the warning is up does not raise it again.
  const sender = useRef(opts.sender);
  useEffect(() => { sender.current = opts.sender; });
  const outcome = receiptOutcome(query, hash);
  const step = useUnreadStep(outcome.isReceiptUnreadable, hash, reread, landed);
  useEffect(() => {
    if (!hash || !step || step === 'reading') return;
    if (step === 'landed') withdrawUnconfirmedTx(hash);
    else surfaceUnconfirmedTx(toast, { hash, explorerUrl: getTxUrl(chainId, hash), repeatCost, sender: sender.current });
  }, [step, hash, chainId, repeatCost]);
  useWithdrawOnAnswer(outcome.isSuccess || outcome.isReverted || outcome.isReplaced, hash);
  useReplacedTxNotice(outcome, hash, chainId);
  return { ...outcome, isRereading: step === 'reading' };
}

/**
 * How long the warning waits for the surface's own read: a node that cannot read a receipt
 * may not answer that either. A read back later still counts.
 */
const REREAD_HOLD_MS = 6_000;

/**
 * Where an unread step stands by the surface's own read of the chain. 'reading' while `reread`
 * runs, for REREAD_HOLD_MS at most; then 'landed' once `landed` has been true for this hash,
 * and it stays so: the same step asked for again later is a new one. Null unless the wait for
 * `hash` ended unread.
 */
export function useUnreadStep(
  unread: boolean,
  hash: string | undefined,
  reread?: () => unknown,
  landed?: boolean,
): 'reading' | 'landed' | 'unseen' | null {
  const latest = useRef(reread);
  useEffect(() => {
    latest.current = reread;
  });
  const [readFor, setReadFor] = useState<string>();
  const [landedFor, setLandedFor] = useState<string>();
  useEffect(() => {
    if (!unread || !hash || !latest.current) return;
    // Only the read this wait started may end it: an earlier step's can be back after this one's.
    let current = true;
    const settle = () => {
      if (current) setReadFor(hash);
    };
    const cap = setTimeout(settle, REREAD_HOLD_MS);
    void (async () => {
      try {
        await latest.current?.();
      } catch {
        // A read that failed proves nothing: the step stays unseen.
      }
      clearTimeout(cap);
      settle();
    })();
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [unread, hash]);
  if (!unread || !hash) return null;
  if (reread && readFor !== hash) return 'reading';
  if (landed && landedFor !== hash) setLandedFor(hash);
  return landed || landedFor === hash ? 'landed' : 'unseen';
}

/**
 * A wallet that sent a step, back on screen after another: `reread` runs again, and
 * `rereading` holds the button until it is back (REREAD_HOLD_MS at most). The app keeps each
 * wallet's reads for 30 s (App.tsx), so a sender back within that showed its WETH from before
 * its step landed, and was offered the step again. `noteSender` when a step is sent.
 */
export function useRereadOnReturn(
  address: string | undefined,
  reread: () => unknown,
): { noteSender: (sender: string) => void; rereading: boolean } {
  const latest = useRef(reread);
  useEffect(() => {
    latest.current = reread;
  });
  const now = address?.toLowerCase();
  const [senders, setSenders] = useState<readonly string[]>([]);
  const [onScreen, setOnScreen] = useState(now);
  const [owed, setOwed] = useState<string>();
  if (now !== onScreen) {
    setOnScreen(now);
    setOwed(now !== undefined && senders.includes(now) ? now : undefined);
  }
  useEffect(() => {
    if (!owed) return;
    let current = true;
    const settle = () => {
      if (current) setOwed(undefined);
    };
    const cap = setTimeout(settle, REREAD_HOLD_MS);
    void (async () => {
      try {
        await latest.current();
      } catch {
        // A read that failed leaves what the page holds; the hold ends.
      }
      clearTimeout(cap);
      settle();
    })();
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [owed]);
  const noteSender = useCallback((sender: string) => {
    const s = sender.toLowerCase();
    setSenders((all) => (all.includes(s) ? all : [...all, s]));
  }, []);
  return { noteSender, rereading: owed !== undefined && owed === now };
}

/**
 * Once the wait for `hash` has its answer, "we can't tell whether it went through" is false:
 * the unread warning comes down. For a surface that says what that answer was;
 * `useReceiptOutcome()` already includes it.
 */
export function useWithdrawOnAnswer(answered: boolean, hash: string | undefined): void {
  useEffect(() => {
    if (answered && hash) withdrawUnconfirmedTx(hash);
  }, [answered, hash]);
}

/**
 * The "cancelled" / "replaced" warning for a receipt wait whose receipt turned out
 * to be another transaction's (see lib/txErrors.ts). For surfaces that call
 * `receiptOutcome()` directly; `useReceiptOutcome()` already includes it.
 */
export function useReplacedTxNotice(
  outcome: { isReplaced: boolean; replacement: ReceiptReplacement | null },
  hash: `0x${string}` | undefined,
  chainId: number,
): void {
  const { isReplaced, replacement } = outcome;
  const replacementHash = replacement?.hash;
  const reason = replacement?.reason;
  useEffect(() => {
    if (!isReplaced || !hash || !replacementHash || !reason) return;
    surfaceReplacedTx(toast, {
      hash,
      replacement: { hash: replacementHash, reason },
      explorerUrl: getTxUrl(chainId, replacementHash),
    });
  }, [isReplaced, hash, replacementHash, reason, chainId]);
}
