import { useEffect, useMemo, useRef } from 'react';
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContracts, useChainId } from 'wagmi';
import { formatEther } from 'viem';
import { toast } from 'sonner';
import { LP_FARMING_ABI, ERC20_ABI } from '../lib/contracts';
import { LP_FARMING_ADDRESS, TEGRIDY_LP_ADDRESS, CHAIN_ID, isDeployed as checkDeployed } from '../lib/constants';
import { getTxUrl } from '../lib/explorer';
import { safeParseEtherPositive } from '../lib/safeParseEther';
import { lpFarmDeposit } from '../lib/lpEmissions';
import { surfaceTxError, surfaceUnconfirmedTx, receiptOutcome, noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../lib/txErrors';
import { useReplacedTxNotice } from './useReceiptOutcome';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000' as const;

export function useLPFarming() {
  const { address } = useAccount();
  const chainId = useChainId();
  const userAddr = address ?? ZERO_ADDR;
  const isDeployed = checkDeployed(LP_FARMING_ADDRESS);

  const { writeContract, data: hash, isPending, reset, error: writeError } = useWriteContract();
  // AUDIT FIX FE-LOW-04: pin receipt resolution to CHAIN_ID. Without `chainId`,
  // the underlying viem call listens on the wallet's CURRENT chain — if the user
  // switched mid-flight (or clicked "switch network" right after submitting),
  // confirmation listens on the wrong chain and silently never fires.
  const receiptQuery = useWaitForTransactionReceipt({ hash, chainId: CHAIN_ID, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  const { isLoading: isConfirming } = receiptQuery;
  // AUDIT (receipt-status): wagmi's `isSuccess` only means "the receipt was
  // FETCHED", so it can never alone mean a stake/withdraw/claim succeeded.
  //
  // 2026-09-17: and `isError` is TWO facts needing opposite advice: wagmi THROWS on
  // a reverted receipt, so a real revert lands there (the old `isSuccess`-keyed
  // revert branch never fired), and so does "we could not READ the receipt", which
  // was toasted "Transaction failed". receiptOutcome splits them by error type; see
  // lib/txErrors.ts. No `isTxError` aggregate: merging the two back into one flag
  // is how they came to share one wrong message.
  //
  // And a receipt is only proof of its OWN transaction: a stake the wallet
  // cancelled resolves with the cancel's success receipt (see lib/txErrors.ts).
  const outcome = receiptOutcome(receiptQuery, hash);
  const { isSuccess, isReverted, isReceiptUnreadable, isReplaced } = outcome;
  useReplacedTxNotice(outcome, hash, chainId);

  // R034 H2: address-snapshot + last-handled-hash refs to drop receipt-effect
  // for a wallet that swapped between submit and confirm.
  const txAddressRef = useRef<`0x${string}` | undefined>(undefined);
  const lastHandledHashRef = useRef<`0x${string}` | undefined>(undefined);
  // F105 (T5): track which write is in flight so the section can clear the typed
  // amount only after stake/withdraw — not after an approve (where the user still
  // wants to stake next).
  const lastActionRef = useRef<'approve' | 'stake' | 'withdraw' | 'claim' | 'exit' | 'emergencyWithdraw' | 'refreshBoost' | null>(null);

  // R034 H2: account-switch reset block.
  useEffect(() => {
    txAddressRef.current = undefined;
    lastHandledHashRef.current = undefined;
  }, [address]);

  // Batch read: global stats + user data
  // R043 H-062-02 + H-062-04: chainId pin on every contract entry, 60s poll
  // (was 30s — TVL/rewards don't move per-block).
  //
  // NOT gated on the wallet's chain, and it must not be. R043 also gated
  // `enabled` on `useChainId() === CHAIN_ID`, written when wagmi served mainnet
  // alone and that could not be false. Since the multichain config useChainId()
  // follows the wallet, and wagmi persists it through a disconnect, so a
  // logged-out visitor last on Base had this batch DISABLED: a disabled query is
  // neither loading nor failed, every value below collapsed to 0, and
  // LPFarmingSection printed an empty, ended farm as fact. The pins already send
  // every read to mainnet (F198); the writes keep their own `chainId !==
  // CHAIN_ID` guards. Pinned by farmReadsWalletChain.test.ts.
  const { data, refetch, isLoading: isReadLoading } = useReadContracts({
    contracts: [
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'totalRawSupply', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'rewardRate', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'periodFinish', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'rewardsDuration', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'totalRewardsFunded', chainId: CHAIN_ID },
      // User-specific
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'rawBalanceOf', args: [userAddr], chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'earned', args: [userAddr], chainId: CHAIN_ID },
      { address: TEGRIDY_LP_ADDRESS, abi: ERC20_ABI, functionName: 'balanceOf', args: [userAddr], chainId: CHAIN_ID },
      { address: TEGRIDY_LP_ADDRESS, abi: ERC20_ABI, functionName: 'allowance', args: [userAddr, LP_FARMING_ADDRESS], chainId: CHAIN_ID },
      { address: TEGRIDY_LP_ADDRESS, abi: ERC20_ABI, functionName: 'totalSupply', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'MIN_STAKE', chainId: CHAIN_ID },
    ],
    query: { enabled: isDeployed, refetchInterval: 60_000, refetchOnWindowFocus: true },
  });

  const totalStaked = data?.[0]?.status === 'success' ? data[0].result as bigint : 0n;
  const rewardRate = data?.[1]?.status === 'success' ? data[1].result as bigint : 0n;
  const periodFinish = data?.[2]?.status === 'success' ? Number(data[2].result) : 0;
  const rewardsDuration = data?.[3]?.status === 'success' ? Number(data[3].result) : 0;
  const totalRewardsFunded = data?.[4]?.status === 'success' ? data[4].result as bigint : 0n;
  const stakedBalance = data?.[5]?.status === 'success' ? data[5].result as bigint : 0n;
  const pendingReward = data?.[6]?.status === 'success' ? data[6].result as bigint : 0n;
  const walletLPBalance = data?.[7]?.status === 'success' ? data[7].result as bigint : 0n;
  const lpAllowance = data?.[8]?.status === 'success' ? data[8].result as bigint : 0n;
  const lpTotalSupply = data?.[9]?.status === 'success' ? data[9].result as bigint : 0n;
  const minStake = data?.[10]?.status === 'success' ? data[10].result as bigint : 0n;

  // OUTAGE-AS-ZERO. rawBalanceOf/earned/balanceOf all collapse to 0n on a failed
  // read, and 0n is also the honest "this wallet has never staked here". The
  // section gates its whole position card - staked LP, pending rewards, Claim and
  // Exit - on `stakedBalance > 0n`, and prints the first-time-staker impermanent-
  // loss panel when it is 0n, so a single unanswered RPC call told an LP staker
  // that their position does not exist and left them no control to reach it.
  // Keep the collapse for display; carry the failure next to it. Scoped to a
  // connected wallet on a deployed farm: an undeployed farm never asked, which
  // is a different fact with its own panel - a not-attempted read must not
  // render as a failed one. A wallet on another chain IS asked (the batch is
  // chain-pinned, not chain-gated), so its failures count.
  // THE SAME SHAPE, FIVE ENTRIES ALONG, and the one nothing caught: MIN_STAKE
  // collapsing to 0n reads as "this pool has no minimum". LPFarmingSection.tsx
  // gates its client-side floor on `minStake > 0n` (:272) and the notice that
  // says a minimum exists on the same test (:299), so an unread MIN_STAKE
  // disarms the guard AND deletes the sentence explaining it -- handing the user
  // the StakeBelowMinimum() revert, and the "scary revert-fallback gas estimate",
  // that the guard's own comment says it was written to prevent.
  //
  // `positionUnread` below does NOT speak for this. It is scoped to entries
  // [5][6][7], correctly, and the guard that walks this file exempts the whole
  // file once it sees one signal word -- so this collapse has been invisible to
  // CI while the file was quoted as an exemplar to copy. See the census in
  // scripts/check-unread-signal.mjs.
  //
  // No `address` in the scope: MIN_STAKE is a pool constant, not a user read.
  const minStakeUnread = isDeployed && !isReadLoading
    && data?.[10]?.status !== 'success';

  // Entry [0], the POOL-WIDE total. Neither flag above speaks for it:
  // `minStakeUnread` is entry [10] and `positionUnread` is [5][6][7], all of
  // them wallet-scoped. LPFarmingSection.tsx:138 tests `totalStaked === 0n` and
  // invites "be the first to stake LP to activate the live APR" — an invitation
  // that is a CLAIM ABOUT THE POOL, and on an unread read it is offered on a
  // farm that may be fully subscribed. No address in the scope, for the same
  // reason as minStakeUnread: this is a fact about the pool, not the visitor.
  //
  // Entry [4] `totalRewardsFunded` rides along: it is the other pool-wide
  // figure on that hero and fails the same way.
  //
  // DELIBERATELY NOT INCLUDED: entry [2] `periodFinish`. Same shape, but the LP
  // reward period genuinely ended 2026-06-15 and the farm is unfunded, so the
  // collapse and the truth render identically today. Fold it in HERE the day
  // someone refunds the farm — until then a flag would fire on a true state.
  const poolStatsUnread = isDeployed && !isReadLoading
    && (data?.[0]?.status !== 'success' || data?.[4]?.status !== 'success');

  const positionUnread = isDeployed && !!address && !isReadLoading
    && (data?.[5]?.status !== 'success'
      || data?.[6]?.status !== 'success'
      || data?.[7]?.status !== 'success');

  // The section's figures are read as a SET - four stat tiles and the APR hero - so
  // they gate on one flag over every farm-wide read: the pool totals and the minimum
  // above, plus the four neither covers ([1] rewardRate, [2] periodFinish,
  // [3] rewardsDuration, [9] LP totalSupply). Deliberately WITHOUT positionUnread's
  // `!!address` term: this batch is enabled on `isDeployed` alone - `userAddr`
  // falls back to the zero address - so these were asked, and could fail, with
  // nobody connected and whatever chain wagmi last saw. FarmPage renders the
  // section at isConnected={false} for the logged-out public surface.
  //
  // [2] is in here although poolStatsUnread leaves it out. "Reward Rate (ended)" and
  // "Period Ended" printed off an unread periodFinish publish a read that never
  // landed as a claim about the schedule; that it happens to match the truth today
  // (the period did end 2026-06-15) is luck, not a read. [1] is the worst of the
  // set: a landed total beside an unread rewardRate gives the APR hero a finite
  // denominator over a zero numerator - a confident "0.00%".
  //
  // How a failure actually arrives (wagmi 3 / viem 2, as installed): the query does
  // NOT reject and `data` does NOT go undefined. Every multicall entry is submitted
  // `allowFailure: true`, so a whole-transport outage resolves as eleven
  // `status: 'failure'` entries, and one reverting sub-call as one 'failure' beside
  // ten 'success' siblings. Partial failure has a second route: wagmi's
  // createConfig defaults `batch: { multicall: true }`, so each entry is queued into
  // a scheduler shared with every other read on the client and cut into aggregate3
  // requests at 1024 bytes of calldata - a rejected request fails only its own
  // entries. Only per-index status checks see any of this; `!data` and `isError`
  // see none of it.
  //
  // `lpTotalSupply` (9) has no consumer today and is in here so a per-index
  // carve-out cannot silently stop covering it the moment someone renders it;
  // over-blanking is the safe direction, publishing an unread zero is not.
  const statsUnread = poolStatsUnread || minStakeUnread
    || (isDeployed && !isReadLoading
      && (data?.[1]?.status !== 'success'      // rewardRate
        || data?.[2]?.status !== 'success'     // periodFinish
        || data?.[3]?.status !== 'success'     // rewardsDuration
        || data?.[9]?.status !== 'success'));  // LP totalSupply

  // Entry [8] (`allowance`) is the one read none of these flags covers. Its zero
  // fails CLOSED: an unread allowance reads as "not approved", so the section offers
  // Approve and `stake()` refuses early - no stake is ever armed on an allowance
  // nobody read. It is not free: each Approve while the read keeps failing is a
  // redundant approval's gas, and Stake stays out of reach until the read lands.
  // If that ever needs signalling it needs its own flag, not one that blanks figures.

  const isActive = periodFinish > Math.floor(Date.now() / 1000);

  // Entry [2] alone. The section closes Stake on an ended period and holds it on
  // an unread one (lib/lpEmissions.ts lpFarmDeposit); statsUnread is too wide for
  // that, since an unread MIN_STAKE must not hold a stake.
  const periodFinishUnread = isDeployed && !isReadLoading && data?.[2]?.status !== 'success';

  // F100: the raw Synthetix-style `rewardRate` storage value stays non-zero
  // after `periodFinish`, but the contract's earned() stops accruing then.
  // Zero the per-day/per-year figures once the period has lapsed so the UI
  // never advertises a live APR/reward-rate on a dead emission schedule.
  const rewardRatePerDay = useMemo(() => {
    if (rewardRate === 0n || !isActive) return 0;
    return parseFloat(formatEther(rewardRate)) * 86400;
  }, [rewardRate, isActive]);

  const rewardRatePerYear = rewardRatePerDay * 365;

  // Toasts — R034 H2 drops on address mismatch.
  useEffect(() => {
    if (!isSuccess || !hash) return;
    if (lastHandledHashRef.current === hash) return;
    if (txAddressRef.current && txAddressRef.current !== address) {
      lastHandledHashRef.current = hash;
      txAddressRef.current = undefined;
      return;
    }
    lastHandledHashRef.current = hash;
    // An approval only lets the farm move your LP tokens — the stake is a second
    // transaction. `lastActionRef` is set in every write fn, so branch on it
    // rather than firing a generic "confirmed" that reads like the stake is done.
    if (lastActionRef.current === 'approve') {
      toast.success('LP token approved — now confirm your stake', {
        id: hash,
        description: 'That was just the approval — confirm the Stake transaction to actually stake your LP.',
        action: { label: 'Explorer', onClick: () => window.open(getTxUrl(chainId, hash), '_blank') },
      });
    } else {
      toast.success('Transaction confirmed!', {
        id: hash,
        action: { label: 'Explorer', onClick: () => window.open(getTxUrl(chainId, hash), '_blank') },
      });
    }
    // F102 (T5): a single targeted refetch on confirmation, gated once-per-hash by
    // the lastHandledHashRef guard above. The 60s poll is the *background* refresh;
    // relying on it alone leaves the approve CTA, balances, and pending rewards
    // stale for up to a minute after a confirmed write. One read is not a poll storm.
    refetch();
    setTimeout(() => reset(), 4000);
  }, [isSuccess, hash, address, chainId, reset, refetch]);

  useEffect(() => {
    if (!isReverted || !hash) return;
    if (lastHandledHashRef.current === hash) return;
    if (txAddressRef.current && txAddressRef.current !== address) {
      lastHandledHashRef.current = hash;
      return;
    }
    lastHandledHashRef.current = hash;
    toast.error('Transaction reverted on-chain', {
      id: `err-${hash}`,
      description:
        'The network rejected it — no LP was staked, withdrawn or claimed (gas was still spent). Open it on the explorer for the revert reason, then check your allowance and balance and try again.',
      action: { label: 'Explorer', onClick: () => window.open(getTxUrl(chainId, hash), '_blank') },
    });
    setTimeout(() => reset(), 4000);
  }, [isReverted, hash, address, chainId, reset]);

  // The receipt read failed. This shared the branch above and said "Transaction
  // failed" with no description — a dead end that reads as
  // "your LP stake is gone" for a transaction that may have been mined fine.
  // Its own effect, because a revert says retry and this says look first.
  //
  // A cancelled or replaced tx ends here too: terminal, and not this stake. Its
  // warning is useReplacedTxNotice's, above.
  useEffect(() => {
    if (!(isReceiptUnreadable || isReplaced) || !hash) return;
    if (lastHandledHashRef.current === hash) return;
    if (txAddressRef.current && txAddressRef.current !== address) {
      lastHandledHashRef.current = hash;
      return;
    }
    lastHandledHashRef.current = hash;
    if (isReceiptUnreadable) {
      surfaceUnconfirmedTx(toast, {
        hash,
        explorerUrl: getTxUrl(chainId, hash),
        repeatCost: 'sending it again stakes, withdraws or claims a second time.',
      });
    }
    // Re-read the farm anyway: if it did land, the staked balance moved, and
    // the position card is the only surface that can show that without a receipt.
    refetch();
    setTimeout(() => reset(), 4000);
  }, [isReceiptUnreadable, isReplaced, hash, address, chainId, reset, refetch]);

  useEffect(() => {
    if (writeError) {
      // F474: soft "Cancelled" for wallet rejections; classified message otherwise.
      surfaceTxError(writeError, toast, { component: 'useLPFarming' });
      setTimeout(() => reset(), 4000);
    }
  }, [writeError, reset]);

  // Actions — R034 H4 safeParseEther replaces raw parseEther.
  function approveLP(amount: string) {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    const wei = safeParseEtherPositive(amount);
    if (wei === null) return;
    txAddressRef.current = address;
    lastActionRef.current = 'approve';
    writeContract({
      chainId: CHAIN_ID,
      address: TEGRIDY_LP_ADDRESS,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [LP_FARMING_ADDRESS, wei],
    });
  }

  function stake(amount: string) {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    const want = safeParseEtherPositive(amount);
    if (want === null) return;
    // No new stake into a farm whose rewards ended, or whose end was not read.
    const deposit = lpFarmDeposit(data?.[2]?.status === 'success' ? Number(data[2].result) : null);
    if (!deposit.open) {
      toast.error(deposit.line);
      return;
    }
    if (lpAllowance < want) {
      toast.error('Approve LP token first (Allowance too low)');
      return;
    }
    txAddressRef.current = address;
    lastActionRef.current = 'stake';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'stake',
      args: [want],
    });
  }

  function withdraw(amount: string) {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    const wei = safeParseEtherPositive(amount);
    if (wei === null) return;
    txAddressRef.current = address;
    lastActionRef.current = 'withdraw';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'withdraw',
      args: [wei],
    });
  }

  function claim() {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    txAddressRef.current = address;
    lastActionRef.current = 'claim';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'getReward',
    });
  }

  function exit() {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    txAddressRef.current = address;
    lastActionRef.current = 'exit';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'exit',
    });
  }

  function emergencyWithdraw() {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    txAddressRef.current = address;
    lastActionRef.current = 'emergencyWithdraw';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'emergencyWithdraw',
    });
  }

  /// AUDIT F-7 (post-Batch-J sweep): refresh effective balance against the
  /// caller's current JBAC ownership. Required when a user acquires a JBAC
  /// NFT AFTER staking — without this their boost stays at the pre-acquisition
  /// rate. Permissionless on the contract side; UI exposes the action so users
  /// can trigger it manually, or `useAutoRefreshBoost` can fire it on detection.
  function refreshBoost(target?: `0x${string}`) {
    if (chainId !== CHAIN_ID) {
      toast.error('Wrong network — switch to Ethereum mainnet');
      return;
    }
    const acct = (target ?? address) as `0x${string}` | undefined;
    if (!acct) return;
    txAddressRef.current = address;
    lastActionRef.current = 'refreshBoost';
    writeContract({
      chainId: CHAIN_ID,
      address: LP_FARMING_ADDRESS,
      abi: LP_FARMING_ABI,
      functionName: 'refreshBoost',
      args: [acct],
    });
  }

  return {
    totalStaked,
    totalStakedFormatted: formatEther(totalStaked),
    rewardRate,
    rewardRatePerDay,
    rewardRatePerYear,
    periodFinish,
    rewardsDuration,
    totalRewardsFunded,
    totalRewardsFundedFormatted: formatEther(totalRewardsFunded),
    isActive,
    lpTotalSupply,
    minStake,
    minStakeUnread,
    poolStatsUnread,
    minStakeFormatted: formatEther(minStake),
    stakedBalance,
    stakedBalanceFormatted: formatEther(stakedBalance),
    /**
     * The user-position reads (staked LP, pending rewards, wallet LP) did not
     * land. `stakedBalance` is 0n either way, so this flag is the only thing
     * separating "you have nothing staked" from "we could not ask" - never
     * render a claim about the user's position, or arm a control on it,
     * without checking this first.
     */
    positionUnread,
    /**
     * Some farm-wide read (total staked, reward rate, period, rewards duration,
     * funding, LP supply, MIN_STAKE) was asked and did not land - the union of
     * `poolStatsUnread`, `minStakeUnread` and the four reads neither covers. Every
     * one of them collapses to 0n/0, and each zero is also a legitimate on-chain
     * value - an empty farm, an unfunded or ended schedule - so this flag is what
     * separates them. Unlike `positionUnread` it does NOT require a connected
     * wallet: the batch runs for logged-out visitors too, on any wallet chain.
     * Gate the stat tiles and the APR hero on this before printing a figure or an
     * invitation derived from one.
     */
    statsUnread,
    /** `periodFinish` was asked and did not land: new stakes wait, no end date is said. */
    periodFinishUnread,
    pendingReward,
    pendingRewardFormatted: formatEther(pendingReward),
    walletLPBalance,
    walletLPBalanceFormatted: formatEther(walletLPBalance),
    lpAllowance,
    approveLP,
    stake,
    withdraw,
    claim,
    exit,
    emergencyWithdraw,
    refreshBoost, // AUDIT F-7
    isDeployed,
    isReadLoading,
    isPending,
    isConfirming,
    isSuccess,
    hash,
    reset,
    refetch,
    // F105: the section reads this in its isSuccess effect to decide whether to
    // clear the typed amount (stake/withdraw) or keep it (approve).
    lastActionRef,
  };
}
