import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getTxUrl } from '../lib/explorer';
import {
  receiptOutcome,
  replacedStillShown,
  surfaceReplacedTx,
  surfaceUnconfirmedTx,
  unconfirmedClosed,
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
 * `sender` names the wallet that sent it while another is on screen. `waitEnded`: see useWaitEnded.
 */
export function useReceiptOutcome(
  query: ReceiptQueryLike,
  opts: { hash: `0x${string}` | undefined; chainId: number; repeatCost: string; reread?: () => unknown; landed?: boolean; sender?: string | null },
): ReturnType<typeof receiptOutcome> & { isRereading: boolean; waitEnded: boolean } {
  const { hash, chainId, repeatCost, reread, landed, sender } = opts;
  const outcome = receiptOutcome(query, hash);
  const step = useUnreadStep(outcome.isReceiptUnreadable, hash, reread, landed);
  useEffect(() => {
    if (!hash || !step || step === 'reading') return;
    if (step === 'landed') return withdrawUnconfirmedTx(hash);
    // A wallet switch re-words the warning in place (same id) while it is up. One the visitor
    // closed, or that timed out, stays down: through a wait begun again and another wait for it.
    if (unconfirmedClosed(hash)) return;
    surfaceUnconfirmedTx(toast, { hash, explorerUrl: getTxUrl(chainId, hash), repeatCost, sender });
  }, [step, hash, chainId, repeatCost, sender]);
  const answered = outcome.isSuccess || outcome.isReverted || outcome.isReplaced;
  useWithdrawOnAnswer(answered, hash);
  useReplacedTxNotice(outcome, hash, chainId, sender);
  const waitEnded = useWaitEnded(answered || step === 'unseen' || step === 'landed', hash);
  return { ...outcome, isRereading: step === 'reading', waitEnded };
}

/**
 * Whether the wait for `hash` has had its answer: `answered` has been true for it. A tab back in
 * front starts a receipt wait that ended unread over again, for up to 30 minutes; that is the
 * same step, so it holds no other wallet's press again.
 */
export function useWaitEnded(answered: boolean, hash: string | undefined): boolean {
  const [endedFor, setEndedFor] = useState<string>();
  if (answered && hash && endedFor !== hash) setEndedFor(hash);
  return !!hash && (answered || endedFor === hash);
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

/** For useRereadOnReturn: reads again, and fails unless every read came back. */
export function readAgain(...reads: Array<() => Promise<{ isError?: boolean } | void>>): () => Promise<void> {
  return async () => {
    const back = await Promise.all(reads.map((read) => read()));
    if (back.some((r) => r?.isError)) throw new Error('A read did not come back');
  };
}

/**
 * A wallet that sent a step, back on screen after another, or one `arrives` names (at mount
 * too): `reread` runs again, and `rereading` holds the button until it is back. The app keeps
 * each wallet's reads for 30 s (App.tsx), so such a wallet was offered its step again from its
 * WETH before the step landed. A read that fails, or is not back in REREAD_HOLD_MS, leaves
 * `unread`: the button offers `retry`, never the step.
 */
export function useRereadOnReturn(
  address: string | undefined,
  reread: () => unknown,
  arrives?: (wallet: string) => boolean,
): { noteSender: (sender: string) => void; rereading: boolean; unread: boolean; retry: () => void } {
  const latest = useRef(reread);
  useEffect(() => {
    latest.current = reread;
  });
  const now = address?.toLowerCase();
  const [senders, setSenders] = useState<readonly string[]>([]);
  const [onScreen, setOnScreen] = useState(now);
  const [owed, setOwed] = useState<string | undefined>(() => (now !== undefined && arrives?.(now) ? now : undefined));
  // The wallet whose read did not come back: what the page holds for it is from before its step.
  const [unread, setUnread] = useState<string>();
  if (now !== onScreen) {
    setOnScreen(now);
    setOwed(now !== undefined && (senders.includes(now) || arrives?.(now)) ? now : undefined);
  }
  useEffect(() => {
    if (!owed) return;
    let current = true;
    const settle = (back: boolean) => {
      if (!current) return;
      current = false;
      setUnread(back ? undefined : owed);
      setOwed(undefined);
    };
    const cap = setTimeout(() => settle(false), REREAD_HOLD_MS);
    void (async () => {
      let back = true;
      try {
        await latest.current();
      } catch {
        back = false;
      }
      clearTimeout(cap);
      settle(back);
    })();
    return () => {
      current = false;
      clearTimeout(cap);
    };
  }, [owed]);
  const retry = useCallback(() => setOwed(now), [now]);
  const noteSender = useCallback((sender: string) => {
    const s = sender.toLowerCase();
    setSenders((all) => (all.includes(s) ? all : [...all, s]));
  }, []);
  return { noteSender, rereading: owed !== undefined && owed === now, unread: !owed && unread !== undefined && unread === now, retry };
}

/**
 * Which wallets sent a step from each card, by card. Held by the list, which outlives its cards:
 * a card listed per wallet leaves the screen on a switch, and is new when it comes back.
 */
export function useStepSenders(): { note: (card: string, wallet: string) => void; sent: (card: string, wallet: string) => boolean } {
  const [senders] = useState(() => {
    const all = new Map<string, Set<string>>();
    return {
      note: (card: string, wallet: string) => {
        const set = all.get(card) ?? new Set<string>();
        set.add(wallet.toLowerCase());
        all.set(card, set);
      },
      sent: (card: string, wallet: string) => all.get(card)?.has(wallet.toLowerCase()) ?? false,
    };
  });
  return senders;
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
 * `receiptOutcome()` directly; `useReceiptOutcome()` already includes it. `sender` names the
 * wallet that sent it while another is on screen: a switch re-words the warning in place (same
 * id) while it is up, and never raises one the visitor closed or that timed out.
 */
export function useReplacedTxNotice(
  outcome: { isReplaced: boolean; replacement: ReceiptReplacement | null },
  hash: `0x${string}` | undefined,
  chainId: number,
  sender?: string | null,
): void {
  const { isReplaced, replacement } = outcome;
  const replacementHash = replacement?.hash;
  const reason = replacement?.reason;
  const raisedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isReplaced || !hash || !replacementHash || !reason) return;
    if (raisedFor.current === hash && !replacedStillShown(hash)) return;
    raisedFor.current = hash;
    surfaceReplacedTx(toast, {
      hash,
      replacement: { hash: replacementHash, reason },
      explorerUrl: getTxUrl(chainId, replacementHash),
      sender,
    });
  }, [isReplaced, hash, replacementHash, reason, chainId, sender]);
}
