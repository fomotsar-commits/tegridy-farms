import { useEffect, useState } from 'react';
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContracts, useChainId } from 'wagmi';
import { decodeEventLog } from 'viem';
import { toast } from 'sonner';
import { PREMIUM_ACCESS_ABI } from '../lib/contracts';
import { PREMIUM_ACCESS_ADDRESS, CHAIN_ID, isDeployed } from '../lib/constants';
import { formatWei } from '../lib/formatting';
import { getTxUrl } from '../lib/explorer';
import { surfaceTxError, surfaceUnconfirmedTx, receiptOutcome, noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../lib/txErrors';
import { useReplacedTxNotice } from './useReceiptOutcome';

/** PremiumAccess.MIN_HOLDING_PERIOD: a paid term can be ended only this long after it starts. */
export const MIN_HOLDING_SECONDS = 86_400n;

/**
 * What cancelSubscription() pays back (PremiumAccess.sol): the escrowed TOWELI in proportion
 * to the time left, never more than the escrow. The contract also caps it at its own balance
 * and records any gap as a shortfall owed. That cap cannot fire: the only other ways TOWELI
 * leaves are claimShortfall() and withdrawToTreasury(), which keeps every escrow
 * (totalRefundEscrow) in the contract. So the page does not read the balance.
 */
export function refundEstimate(escrow: bigint, startedAt: bigint, expiresAt: bigint, now: bigint): bigint {
  if (expiresAt <= now) return 0n;
  const term = expiresAt - startedAt;
  if (term <= 0n) return escrow;
  const r = (escrow * (expiresAt - now)) / term;
  return r > escrow ? escrow : r;
}

/** A simulated cancel the contract refused, in words: its two custom errors, else viem's own line. */
export function cancelErrorMessage(err: unknown): string | null {
  const text = String((err as { message?: string })?.message ?? err ?? '');
  if (/NoActiveSubscription/.test(text)) return 'This term has already ended.';
  if (/MinHoldingNotMet/.test(text)) return 'A term can be ended 24 hours after it starts.';
  return null;
}

/**
 * The Gold Card, retired 2026-11-28: nothing is sold here any more. This reads the wallet's
 * status and paid term and ends that term for the TOWELI its time left is worth.
 */
export function usePremiumAccess() {
  const chainId = useChainId();
  const { address } = useAccount();
  const userAddr = address ?? '0x0000000000000000000000000000000000000000';

  const { writeContract: writeAction, data: actionHash, isPending, reset: resetAction, error: actionError } = useWriteContract();
  const actionQuery = useWaitForTransactionReceipt({ chainId: CHAIN_ID, hash: actionHash, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });

  // wagmi's `isSuccess` only means a receipt was fetched; receiptOutcome splits a real
  // success, a revert, an unreadable receipt and a replacement (lib/txErrors.ts).
  const actionOutcome = receiptOutcome(actionQuery, actionHash);
  const { isSuccess, isReverted, isReceiptUnreadable, isReplaced } = actionOutcome;
  useReplacedTxNotice(actionOutcome, actionHash, chainId);
  const isConfirming = actionQuery.isLoading;

  const { data, refetch, isLoading: isDataLoading, isError: isDataError, error: dataError } = useReadContracts({
    contracts: [
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'hasPremium', args: [userAddr], chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'getSubscription', args: [userAddr], chainId: CHAIN_ID },
      // The paid term itself: when it started, and the TOWELI held for it.
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'subscriptions', args: [userAddr], chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'userEscrow', args: [userAddr], chainId: CHAIN_ID },
    ],
    query: { enabled: !!address && isDeployed(PREMIUM_ACCESS_ADDRESS), refetchInterval: 30_000, refetchOnWindowFocus: true },
  });

  // One failed entry still resolves the batch (allowFailure), so each entry is judged alone;
  // a visitor with no wallet asked nothing, and an unasked read is not a failed one.
  const batchRan = !!address && isDeployed(PREMIUM_ACCESS_ADDRESS) && !isDataLoading;
  const entryUnread = (i: number) => batchRan && data?.[i]?.status !== 'success';
  /** Membership status unread. NOT the same fact as "you have no membership". */
  const premiumUnread = entryUnread(0);
  /** getSubscription unread: whether the wallet is a lifetime holder is not known. */
  const subscriptionUnread = entryUnread(1);
  /** The paid term or its escrow unread: the refund cannot be stated, so it is not offered. */
  const termUnread = entryUnread(2) || entryUnread(3);

  const hasPremium = data?.[0]?.status === 'success' ? (data[0].result as boolean) : false;
  const subscription = data?.[1]?.status === 'success' ? (data[1].result as readonly [bigint, boolean, boolean]) : null;
  const isLifetime = subscription ? subscription[1] : false;
  const term = data?.[2]?.status === 'success' ? (data[2].result as readonly [bigint, boolean, bigint]) : null;
  const escrow = data?.[3]?.status === 'success' ? (data[3].result as bigint) : null;

  // The paid term is `subscriptions(user).expiresAt`, also for a wallet whose JBAC made it a
  // lifetime holder: that wallet may still have TOWELI in escrow, and ending the term returns it.
  // The clock moves with the reads (every 30 s): the refund falls about 333 TOWELI a day, and a
  // clock read once at mount showed a tab left open more than the contract would send.
  const [now, setNow] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  useEffect(() => {
    const tick = setInterval(() => setNow(BigInt(Math.floor(Date.now() / 1000))), 30_000);
    return () => clearInterval(tick);
  }, []);
  const termExpiresAt = term ? term[0] : 0n;
  const termStartedAt = term ? term[2] : 0n;
  const paidTermActive = !!term && termExpiresAt > now;
  const paidDaysRemaining = paidTermActive ? Number((termExpiresAt - now + 86_399n) / 86_400n) : 0;
  const canEndYet = paidTermActive && now >= termStartedAt + MIN_HOLDING_SECONDS;
  // Stated as of the next tick. The refund only falls, so a cancel that lands before that tick
  // gets at least this much back.
  const refund = paidTermActive && escrow !== null ? refundEstimate(escrow, termStartedAt, termExpiresAt, now + 30n) : null;

  /** End the paid term: the contract sends the TOWELI for the time left to this wallet. */
  function cancelSubscription() {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    writeAction({
      chainId: CHAIN_ID,
      address: PREMIUM_ACCESS_ADDRESS,
      abi: PREMIUM_ACCESS_ABI,
      functionName: 'cancelSubscription',
    });
  }

  // Success: what the contract actually sent, read from its own event in the receipt.
  useEffect(() => {
    if (!isSuccess || !actionHash) return;
    let sent: bigint | null = null;
    for (const log of actionQuery.data?.logs ?? []) {
      if (log.address?.toLowerCase() !== PREMIUM_ACCESS_ADDRESS.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: PREMIUM_ACCESS_ABI, data: log.data, topics: log.topics });
        if (ev.eventName === 'SubscriptionCancelled') sent = (ev.args as { refundAmount: bigint }).refundAmount;
      } catch { /* another event of this contract */ }
    }
    const url = getTxUrl(chainId, actionHash);
    toast.success('Your paid Gold Card term has ended.', {
      description: sent === null
        ? 'The TOWELI for its time left went back to your wallet in the same transaction.'
        : `${Number(formatWei(sent, 18, 2)).toLocaleString()} TOWELI went back to your wallet.`,
      action: { label: 'View', onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
    });
    refetch();
    const t = setTimeout(() => { resetAction(); }, 0);
    return () => clearTimeout(t);
  }, [isSuccess, actionHash, actionQuery.data, chainId, refetch, resetAction]);

  useEffect(() => {
    if ((isReceiptUnreadable || isReplaced) && actionHash) {
      if (isReceiptUnreadable) {
        surfaceUnconfirmedTx(toast, {
          hash: actionHash,
          explorerUrl: getTxUrl(chainId, actionHash),
          repeatCost: 'if it landed, your paid term has ended and its TOWELI is in your wallet; a second one only fails.',
        });
      }
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isReceiptUnreadable, isReplaced, actionHash, chainId, resetAction]);

  useEffect(() => {
    if (isReverted && actionHash) {
      const url = getTxUrl(chainId, actionHash);
      toast.error('Ending your Gold Card reverted on-chain', {
        description: 'Nothing changed: your Gold Card is still on and no TOWELI moved.',
        action: { label: 'View', onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
      });
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isReverted, actionHash, chainId, resetAction]);

  // A refusal before anything is sent: the wallet said no, or the contract would revert.
  useEffect(() => {
    if (actionError) {
      const known = cancelErrorMessage(actionError);
      if (known) toast.error(known);
      else surfaceTxError(actionError, toast, { component: 'GoldCard' });
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [actionError, resetAction]);

  return {
    hasPremium,
    premiumUnread,
    subscriptionUnread,
    termUnread,
    isLifetime,
    paidTermActive,
    paidDaysRemaining,
    canEndYet,
    /** The TOWELI ending the term now would send back, or null when it cannot be stated. */
    refund,
    refundFormatted: refund === null ? null : Number(formatWei(refund, 18, 0)),
    cancelSubscription,
    refetch,
    actionHash,
    isPending,
    isConfirming,
    isSuccess,
    isDataLoading,
    isDataError,
    dataError,
  };
}
