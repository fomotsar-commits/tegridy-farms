import { useEffect } from 'react';
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContracts, useReadContract, useChainId } from 'wagmi';
import { toast } from 'sonner';
import { PREMIUM_ACCESS_ABI, ERC20_ABI } from '../lib/contracts';
import { PREMIUM_ACCESS_ADDRESS, TOWELI_ADDRESS, JBAC_NFT_ADDRESS, CHAIN_ID, isDeployed } from '../lib/constants';
import { formatWei } from '../lib/formatting';
import { getTxUrl } from '../lib/explorer';
import { surfaceUnconfirmedTx, receiptOutcome, noteReplacement } from '../lib/txErrors';
import { useReplacedTxNotice } from './useReceiptOutcome';

export function usePremiumAccess() {
  const chainId = useChainId();
  const { address } = useAccount();
  const userAddr = address ?? '0x0000000000000000000000000000000000000000';

  const { writeContract: writeApprove, data: approveHash, isPending: isApprovePending, reset: resetApprove, error: approveError } = useWriteContract();
  const { writeContract: writeAction, data: actionHash, isPending: isActionPending, reset: resetAction, error: actionError } = useWriteContract();

  const isPending = isApprovePending || isActionPending;

  // Track each tx independently so approve doesn't shadow the subsequent action tx
  const approveQuery = useWaitForTransactionReceipt({ chainId: CHAIN_ID, hash: approveHash, onReplaced: noteReplacement });
  const actionQuery = useWaitForTransactionReceipt({ chainId: CHAIN_ID, hash: actionHash, onReplaced: noteReplacement });

  // AUDIT (receipt-status, 2026-08-24): wagmi's `isSuccess` only means the receipt
  // was FETCHED, which fired the "confirmed!" toasts for a reverted approve/subscribe.
  // Only `receipt.status === 'success'` is a real success.
  //
  // 2026-09-17: and wagmi's `isError` is TWO facts. A real revert arrives there
  // (wagmi THROWS on a reverted receipt, so the revert effects below never fired)
  // and so does "we could not READ the receipt", which was toasted "failed
  // on-chain". receiptOutcome splits them by error type; see lib/txErrors.ts.
  //
  // And a receipt is only proof of its OWN transaction: a subscribe the wallet
  // cancelled resolves with the cancel's success receipt (see lib/txErrors.ts).
  const approveOutcome = receiptOutcome(approveQuery, approveHash);
  const actionOutcome = receiptOutcome(actionQuery, actionHash);
  const {
    isSuccess: isApproveSuccess, isReverted: isApproveReverted, isReceiptUnreadable: isApproveUnreadable,
    isReplaced: isApproveReplaced,
  } = approveOutcome;
  const {
    isSuccess: isActionSuccess, isReverted: isActionReverted, isReceiptUnreadable: isActionUnreadable,
    isReplaced: isActionReplaced,
  } = actionOutcome;
  useReplacedTxNotice(approveOutcome, approveHash, chainId);
  useReplacedTxNotice(actionOutcome, actionHash, chainId);

  const isConfirming = approveQuery.isLoading || actionQuery.isLoading;
  const isSuccess = isApproveSuccess || isActionSuccess;
  const hash = actionHash ?? approveHash;

  // Check if user holds a JBAC NFT
  const { data: jbacBalance, isError: isJbacError, isLoading: isJbacLoading } = useReadContract({
    address: JBAC_NFT_ADDRESS,
    abi: ERC20_ABI,
    chainId: CHAIN_ID,
    functionName: 'balanceOf',
    args: [userAddr],
    query: { enabled: !!address },
  });
  const holdsJBAC = jbacBalance != null && (jbacBalance as bigint) > 0n;

  /** The JBAC entitlement check did not land.
   *
   *  THIS IS A SEPARATE useReadContract, not part of the seven-entry batch, and
   *  it originally destructured only `data` — so a failed read was
   *  indistinguishable from "owns zero apes". It LOOKS fail-closed, because the
   *  collapse HIDES the "Activate NFT Premium" button (PremiumPage.tsx:513).
   *  Judged at the wallet it is fail-OPEN: the card's own copy two lines above
   *  still reads "You get lifetime Gold Card access for free ... just claim your
   *  access", while the paid plan grid is gated on `!hasPremium &&
   *  !premiumUnread` — both false here — so Subscribe is fully armed at a
   *  correct price. A JBAC holder is told the access is free, given no way to
   *  take it, and handed a working purchase flow for what they already own. */
  const jbacUnread = !!address && !isJbacLoading && isJbacError;

  const { data, refetch, isLoading: isDataLoading, isError: isDataError, error: dataError } = useReadContracts({
    contracts: [
      // User subscription
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'hasPremium', args: [userAddr], chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'getSubscription', args: [userAddr], chainId: CHAIN_ID },
      // Global stats
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'monthlyFeeToweli', chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'totalSubscribers', chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'totalRevenue', chainId: CHAIN_ID },
      // User TOWELI balance + allowance
      { address: TOWELI_ADDRESS, abi: ERC20_ABI, functionName: 'balanceOf', args: [userAddr], chainId: CHAIN_ID },
      { address: TOWELI_ADDRESS, abi: ERC20_ABI, functionName: 'allowance', args: [userAddr, PREMIUM_ACCESS_ADDRESS], chainId: CHAIN_ID },
    ],
    // Gate on deployment too: PremiumAccess was zeroed for the relaunch, so
    // without this the reads fire against 0x0 and trip the page error banner.
    query: { enabled: !!address && isDeployed(PREMIUM_ACCESS_ADDRESS), refetchInterval: 30_000, refetchOnWindowFocus: true },
  });

  // Parse results
  const hasPremium = data?.[0]?.status === 'success' ? (data[0].result as boolean) : false;

  const subscription = data?.[1]?.status === 'success'
    ? (data[1].result as [bigint, boolean, boolean])
    : null;
  const expiresAt = subscription ? Number(subscription[0]) : 0;
  const isLifetime = subscription ? subscription[1] : false;
  const isActive = subscription ? subscription[2] : false;

  const monthlyFee = data?.[2]?.status === 'success' ? (data[2].result as bigint) : 0n;
  const totalSubscribers = data?.[3]?.status === 'success' ? Number(data[3].result as bigint) : 0;
  const totalRevenue = data?.[4]?.status === 'success' ? (data[4].result as bigint) : 0n;
  const userBalance = data?.[5]?.status === 'success' ? (data[5].result as bigint) : 0n;
  const allowance = data?.[6]?.status === 'success' ? (data[6].result as bigint) : 0n;

  // WHICH ENTRIES DID NOT LAND.
  //
  // `useReadContracts` defaults allowFailure to TRUE and this call does not
  // override it, so ONE failed entry out of the seven still resolves the query
  // SUCCESSFULLY: `isDataError` stays false and `isDataLoading` stays false.
  // PremiumPage's red "Error Loading Data" banner (:167, gated on
  // `premium.isDataError`) and every loading skeleton therefore stay hidden, and
  // the page renders as if fully and confidently loaded while carrying a value
  // nobody read. Per-entry is the only honest granularity here.
  //
  // Scoped to a batch that actually ran: a disconnected visitor and an
  // undeployed contract never asked, and a not-attempted read must not be
  // reported as a failed one.
  const batchRan = !!address && isDeployed(PREMIUM_ACCESS_ADDRESS) && !isDataLoading;
  const entryUnread = (i: number) => batchRan && data?.[i]?.status !== 'success';

  /** Membership status unread. NOT the same fact as "you have no membership". */
  const premiumUnread = entryUnread(0);

  /** The purchase cannot be priced or afford-checked. Any one of these is fatal
   *  to the quote: monthlyFee prices it, userBalance gates it, allowance routes
   *  Approve vs Subscribe. They are collapsed into one flag because they arm the
   *  SAME control and a partial answer is not a cheaper kind of wrong. */
  const quoteUnread = entryUnread(2) || entryUnread(5) || entryUnread(6);

  /** Display-only: the subscriber and revenue tiles. */
  const statsUnread = entryUnread(3) || entryUnread(4);
  /** The global stats were read and landed. A visitor with no wallet never asks, so has no figure to show. */
  const statsKnown = batchRan && !statsUnread;

  /** getSubscription did not land, so `isLifetime`, `expiresAt` and
   *  `daysRemaining` are not facts. Entry [1] was the one entry of the seven
   *  covered by nothing.
   *
   *  It only renders behind `hasPremium`, so the reach is narrower than the
   *  others — but inside that window the collapse SILENTLY DOWNGRADES a
   *  LIFETIME holder to a plain one (PremiumPage.tsx:199) and deletes the
   *  renewal countdown at :201, which is the only thing on screen telling a
   *  monthly subscriber to renew before their access lapses. */
  const subscriptionUnread = entryUnread(1);

  const monthlyFeeFormatted = Number(formatWei(monthlyFee, 18, 8));
  const totalRevenueFormatted = Number(formatWei(totalRevenue, 18, 4));
  const userBalanceFormatted = Number(formatWei(userBalance, 18, 4));

  // Days remaining
  const now = Math.floor(Date.now() / 1000);
  const daysRemaining = isLifetime ? Infinity : (expiresAt > now ? Math.ceil((expiresAt - now) / 86400) : 0);

  function needsApproval(months: number): boolean {
    const totalCost = monthlyFee * BigInt(months);
    return allowance < totalCost;
  }

  function approveToweli(months: number) {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    const totalCost = monthlyFee * BigInt(months);
    writeApprove({
      chainId: CHAIN_ID,
      address: TOWELI_ADDRESS,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [PREMIUM_ACCESS_ADDRESS, totalCost],
    });
  }

  function subscribe(months: number) {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    // AUDIT FIX H-02: Include maxCost to protect against fee frontrunning
    const maxCost = monthlyFee * BigInt(months);
    writeAction({
      chainId: CHAIN_ID,
      address: PREMIUM_ACCESS_ADDRESS,
      abi: PREMIUM_ACCESS_ABI,
      functionName: 'subscribe',
      args: [BigInt(months), maxCost],
    });
  }

  /** The Gold Card is no longer sold: a holder of a paid term ends it for the TOWELI left in escrow, pro rata. */
  function cancelSubscription() {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    writeAction({
      chainId: CHAIN_ID,
      address: PREMIUM_ACCESS_ADDRESS,
      abi: PREMIUM_ACCESS_ABI,
      functionName: 'cancelSubscription',
    });
  }

  function activateNFTPremium() {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    writeAction({
      chainId: CHAIN_ID,
      address: PREMIUM_ACCESS_ADDRESS,
      abi: PREMIUM_ACCESS_ABI,
      functionName: 'activateNFTPremium',
    });
  }

  // Toast feedback — defer reset to next tick so isSuccess is readable by consumers this render
  useEffect(() => {
    if (isApproveSuccess) {
      toast.success('Approval confirmed!');
      refetch();
      const t = setTimeout(() => { resetApprove(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isApproveSuccess, refetch, resetApprove]);

  useEffect(() => {
    if (isActionSuccess) {
      toast.success('Transaction confirmed!');
      refetch();
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isActionSuccess, refetch, resetAction]);

  // The receipt READ failed. Both of these said "failed on-chain", a claim about a
  // transaction nobody looked at. See surfaceUnconfirmedTx in lib/txErrors.ts.
  // A cancelled or replaced tx resets the same way; its warning is
  // useReplacedTxNotice's, above.
  useEffect(() => {
    if ((isApproveUnreadable || isApproveReplaced) && approveHash) {
      if (isApproveUnreadable) {
        surfaceUnconfirmedTx(toast, {
          hash: approveHash,
          explorerUrl: getTxUrl(chainId, approveHash),
          repeatCost: 'your allowance is already set and a second approval just costs gas.',
        });
      }
      const t = setTimeout(() => { resetApprove(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isApproveUnreadable, isApproveReplaced, approveHash, chainId, resetApprove]);

  useEffect(() => {
    if ((isActionUnreadable || isActionReplaced) && actionHash) {
      if (isActionUnreadable) {
        surfaceUnconfirmedTx(toast, {
          hash: actionHash,
          explorerUrl: getTxUrl(chainId, actionHash),
          repeatCost: 'a second subscribe pays for the months again, and a second activation just costs gas.',
        });
      }
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isActionUnreadable, isActionReplaced, actionHash, chainId, resetAction]);

  useEffect(() => {
    if (isApproveReverted) {
      toast.error('Approval reverted on-chain — your allowance is unchanged and no TOWELI moved.');
      const t = setTimeout(() => { resetApprove(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isApproveReverted, resetApprove]);

  useEffect(() => {
    if (isActionReverted) {
      toast.error('Transaction reverted on-chain — nothing changed: no TOWELI moved and no premium was activated.');
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [isActionReverted, resetAction]);

  // Surface wallet/write errors (user rejection, gas estimation, etc.)
  useEffect(() => {
    if (approveError) {
      const msg = (approveError as Error)?.message?.split('\n')[0] ?? 'Approval failed';
      toast.error(msg);
      const t = setTimeout(() => { resetApprove(); }, 0);
      return () => clearTimeout(t);
    }
  }, [approveError, resetApprove]);

  useEffect(() => {
    if (actionError) {
      const msg = (actionError as Error)?.message?.split('\n')[0] ?? 'Transaction failed';
      toast.error(msg);
      const t = setTimeout(() => { resetAction(); }, 0);
      return () => clearTimeout(t);
    }
  }, [actionError, resetAction]);

  return {
    // Subscription status
    hasPremium,
    premiumUnread,
    jbacUnread,
    subscriptionUnread,
    quoteUnread,
    statsUnread,
    statsKnown,
    isActive,
    isLifetime,
    expiresAt,
    daysRemaining,
    // Global stats
    monthlyFee,
    monthlyFeeFormatted,
    totalSubscribers,
    totalRevenueFormatted,
    // User
    userBalance,
    userBalanceFormatted,
    allowance,
    needsApproval,
    // Actions
    approveToweli,
    subscribe,
    activateNFTPremium,
    cancelSubscription,
    holdsJBAC,
    refetch,
    // TX state
    hash,
    approveHash,
    actionHash,
    isPending,
    isConfirming,
    isSuccess,
    isApproveSuccess,
    isActionSuccess,
    // Data loading / error
    isDataLoading,
    isDataError,
    dataError,
    reset: () => { resetApprove(); resetAction(); },
  };
}
