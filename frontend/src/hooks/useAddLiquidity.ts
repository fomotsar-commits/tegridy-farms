import { useEffect, useMemo, useRef } from 'react';
import { useAccount, useWriteContract, useWaitForTransactionReceipt, useReadContract, useReadContracts, useChainId } from 'wagmi';
import { parseUnits, formatUnits } from 'viem';
import { toast } from 'sonner';
import { TEGRIDY_ROUTER_ABI, TEGRIDY_FACTORY_ABI, ERC20_ABI, UNISWAP_V2_PAIR_ABI } from '../lib/contracts';
import { liquidityVenueOn, openingVenueOn, type LiquidityVenue } from '../lib/chains/liquidityVenue';
import { type TokenInfo } from '../lib/tokenList';
import { venueCutOf } from '../lib/evm/venueCut';
import { getTxUrl } from '../lib/explorer';
import { surfaceTxError, surfaceUnconfirmedTx, receiptOutcome, noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../lib/txErrors';
import { useReplacedTxNotice } from './useReceiptOutcome';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000' as const;
const PLACEHOLDER_ADDR = '0x0000000000000000000000000000000000000001' as const;

export function useAddLiquidity(tokenA: TokenInfo | null, tokenB: TokenInfo | null, chainIdOverride?: number) {
  const { address } = useAccount();
  const walletChainId = useChainId();
  // The page's chain (useLiquidityChainId): the network picked, else the wallet's. Every write
  // below names it (`chainId`), so wagmi refuses one while the wallet is on another network.
  const chainId = chainIdOverride ?? walletChainId;
  /**
   * Router + factory + WETH for the CONNECTED chain, resolved together so an
   * address and a chainId can never come from different chains. Null where we
   * cannot serve a venue — never a fallback to mainnet, because falling back is
   * how a wallet on Robinhood signs a mainnet-addressed approval.
   */
  const baseVenue = useMemo(() => liquidityVenueOn(chainId), [chainId]);
  /**
   * Where NEW pools open once the 0.006 ETH opening-fee factory is deployed (owner ruling
   * 2026-10-25); null until then, which keeps everything on `baseVenue` as before. The venue
   * this hook reads and signs against is chosen per pair, below.
   */
  const openingVenue = useMemo(() => openingVenueOn(chainId), [chainId]);
  const userAddr = address ?? PLACEHOLDER_ADDR;

  const { writeContract, data: hash, isPending, reset, error: writeError } = useWriteContract();
  const receiptQuery = useWaitForTransactionReceipt({ hash, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  const { data: receipt, isLoading: isConfirming } = receiptQuery;
  // AUDIT (receipt-status, 2026-08-24): wagmi's raw `isSuccess` only means "the
  // receipt was FETCHED". Only receipt.status === 'success' is a real success.
  //
  // 2026-09-17: and wagmi's `isError` is TWO facts. A real revert arrives there
  // (wagmi throws on a reverted receipt, so the old `isSuccess`-keyed revert
  // branch never fired), and so does "we could not READ the receipt", which was
  // toasted "Transaction failed" about adds that had landed. receiptOutcome
  // splits them by error type — see lib/txErrors.ts for the measurements.
  // And a receipt is only proof of its OWN transaction: an add the wallet
  // cancelled resolves with the cancel's success receipt (see lib/txErrors.ts).
  const outcome = receiptOutcome(receiptQuery, hash);
  const { isSuccess, isReverted, isReceiptUnreadable, isReplaced } = outcome;
  useReplacedTxNotice(outcome, hash, chainId);
  // 2026-07-26: an approval is a prerequisite, not the liquidity op. Track which
  // is in flight (set in every write fn below) so the toast can say "approved —
  // one more step" instead of "Liquidity operation confirmed!" after a mere approval.
  const lastActionRef = useRef<'approve' | 'liquidity'>('liquidity');

  // … AND THE SAME CALL, APPLIED TO THE RECEIPT. That 2026-07-26 fix reached the
  // TOAST only. The "Confirmed! View on Explorer" line on the card kept rendering for
  // ANY confirmed write, so approving TOWELI put an explorer link under the form that
  // reads exactly like the add already landed — "looks finished but it's only an
  // approval". FarmPage settled this for staking in the same pass ("an approval is a
  // prerequisite, not a completion, so it now gets NO receipt", FarmPage.tsx:313); this
  // is that decision reaching liquidity.
  //
  // Derived from the RECEIPT's own `to`, not from lastActionRef, on purpose: the ref is
  // a claim about what we meant to send at click time, while the receipt is the chain's
  // answer about what was actually sent. Every liquidity action goes to the router;
  // every approval goes to a token or to the pair.
  //
  // It errs toward saying less, never more: a smart-contract wallet whose transaction
  // reaches the router through a bundler has the EntryPoint as its `to`, so a real add
  // confirms with no line on the card (the toast still reports it).
  // (isLiquidityReceipt is derived below, once the pair's venue is known.)

  // Resolve addresses (substitute WETH for native ETH). Both venues share the chain's WETH.
  const addrA = useMemo(() => {
    if (!tokenA) return ZERO_ADDR;
    return (tokenA.isNative ? (baseVenue?.weth ?? ZERO_ADDR) : tokenA.address) as `0x${string}`;
  }, [tokenA, baseVenue]);

  const addrB = useMemo(() => {
    if (!tokenB) return ZERO_ADDR;
    return (tokenB.isNative ? (baseVenue?.weth ?? ZERO_ADDR) : tokenB.address) as `0x${string}`;
  }, [tokenB, baseVenue]);

  const decimalsA = tokenA?.decimals ?? 18;
  const decimalsB = tokenB?.decimals ?? 18;
  const involvesETH = !!tokenA?.isNative || !!tokenB?.isNative;

  // Which token is the ERC20 and which is ETH (for ETH-pair calls)
  const ethSide: 'A' | 'B' | null = tokenA?.isNative ? 'A' : tokenB?.isNative ? 'B' : null;

  // Get pair address from Tegridy Factory
  const tokensSelected = !!tokenA && !!tokenB && addrA.toLowerCase() !== addrB.toLowerCase();

  // F201: reads are pinned to the RESOLVED venue's chain. Without a pin, a
  // wrong-network wallet queried the mainnet factory address on whatever chain it
  // was on — and on Base that address is a live swapFeeRouter, so getPair did not
  // revert, it returned nothing and the tab showed "No pool exists … plant one".
  //
  // "Right chain" now means "we resolved a venue here", not "this is mainnet" —
  // which is what lets Base and Robinhood add liquidity at all. Their factories
  // hold ZERO pairs today (measured: allPairsLength() == 0, allPairs(0) reverts,
  // factory nonce 0x1), and addLiquidity is the call that creates the first one.
  const onRightChain = !!baseVenue;

  const { data: basePairAddress, refetch: refetchPair, isError: basePairFailed } = useReadContract({
    address: baseVenue?.factory ?? ZERO_ADDR,
    abi: TEGRIDY_FACTORY_ABI,
    functionName: 'getPair',
    args: [addrA, addrB],
    chainId: baseVenue?.chainId ?? 0,
    query: { enabled: onRightChain && tokensSelected },
  });
  const { data: openingPairAddress, refetch: refetchOpeningPair, isError: openingPairFailed } = useReadContract({
    address: openingVenue?.factory ?? ZERO_ADDR,
    abi: TEGRIDY_FACTORY_ABI,
    functionName: 'getPair',
    args: [addrA, addrB],
    chainId: openingVenue?.chainId ?? 0,
    query: { enabled: !!openingVenue && tokensSelected },
  });
  // Read from the factory, not copied: the wallet must be asked for exactly what it charges.
  const openingFeeRead = useReadContract({
    address: openingVenue?.factory ?? ZERO_ADDR,
    abi: TEGRIDY_FACTORY_ABI,
    functionName: 'POOL_OPENING_FEE',
    chainId: openingVenue?.chainId ?? 0,
    query: { enabled: !!openingVenue },
  });

  // A pool already on the old factory stays there (its LP, its swaps). Every other pair
  // belongs to the opening venue once it is deployed: found there, or opened there.
  const basePairExists = !!basePairAddress && basePairAddress !== ZERO_ADDR;
  const onOpeningVenue = !!openingVenue && basePairAddress !== undefined && !basePairExists;
  const venue = onOpeningVenue ? openingVenue : baseVenue;
  const pairAddress = onOpeningVenue ? openingPairAddress : basePairAddress;
  // With an opening venue, which router to approve or call is known only once the factories
  // have answered. Without one there is a single venue, as before.
  const venueKnown = !openingVenue
    || (basePairAddress !== undefined && (basePairExists || openingPairAddress !== undefined));

  const isLiquidityReceipt =
    !!receipt && !!venue && receipt.to?.toLowerCase() === venue.router.toLowerCase();

  const pairExists = !!pairAddress && pairAddress !== ZERO_ADDR;
  // The factory has not answered yet, or could not: neither "no pool" nor "100% of it" may be said, and nothing is sent.
  const pairPending = onRightChain && tokensSelected && pairAddress === undefined;
  const pairUnread = pairPending && (onOpeningVenue ? openingPairFailed : basePairFailed);
  /**
   * The ETH this add pays to OPEN the pool, on top of the liquidity: the opening factory's
   * POOL_OPENING_FEE when this add creates the pair there, 0n otherwise (an existing pair, or
   * no opening factory on this chain). Undefined while that fee is unread: no add is built.
   */
  const opensPoolWithFee = onOpeningVenue && openingPairAddress !== undefined && !pairExists;
  const openingFeeWei: bigint | undefined = !opensPoolWithFee
    ? 0n
    : openingFeeRead.data !== undefined ? openingFeeRead.data as bigint : undefined;
  const openingFeeUnread = opensPoolWithFee && openingFeeRead.isError;
  const pairAddr = pairExists ? pairAddress as `0x${string}` : PLACEHOLDER_ADDR;

  // Fetch pair reserves + token0 + LP info + user balances + allowances
  const { data, refetch, isLoading: isLoadingPool } = useReadContracts({
    // chainId is pinned per-contract (useReadContracts has no top-level chainId
    // in this wagmi version) so every read targets mainnet regardless of the
    // wallet's network. [T9 read-layer pin]
    contracts: [
      // Pair info
      { address: pairAddr, abi: UNISWAP_V2_PAIR_ABI, functionName: 'getReserves', chainId: venue?.chainId ?? 0 },
      { address: pairAddr, abi: UNISWAP_V2_PAIR_ABI, functionName: 'token0', chainId: venue?.chainId ?? 0 },
      { address: pairAddr, abi: UNISWAP_V2_PAIR_ABI, functionName: 'totalSupply', chainId: venue?.chainId ?? 0 },
      // LP balance + allowance
      { address: pairAddr, abi: ERC20_ABI, functionName: 'balanceOf', args: [userAddr], chainId: venue?.chainId ?? 0 },
      { address: pairAddr, abi: ERC20_ABI, functionName: 'allowance', args: [userAddr, venue?.router ?? ZERO_ADDR], chainId: venue?.chainId ?? 0 },
      // Token A balance + allowance (only for ERC20, not native ETH)
      { address: addrA, abi: ERC20_ABI, functionName: 'balanceOf', args: [userAddr], chainId: venue?.chainId ?? 0 },
      { address: addrA, abi: ERC20_ABI, functionName: 'allowance', args: [userAddr, venue?.router ?? ZERO_ADDR], chainId: venue?.chainId ?? 0 },
      // Token B balance + allowance (only for ERC20, not native ETH)
      { address: addrB, abi: ERC20_ABI, functionName: 'balanceOf', args: [userAddr], chainId: venue?.chainId ?? 0 },
      { address: addrB, abi: ERC20_ABI, functionName: 'allowance', args: [userAddr, venue?.router ?? ZERO_ADDR], chainId: venue?.chainId ?? 0 },
      // Whether the venue's one-sixth cut is on for this pool (lib/evm/venueCut.ts). A figure only: it gates nothing here.
      { address: pairAddr, abi: UNISWAP_V2_PAIR_ABI, functionName: 'kLast', chainId: venue?.chainId ?? 0 },
    ],
    // With no wallet the pool itself is still read, so the form can price an amount before anyone connects. The wallet's
    // own answers ([3] to [8]) are then for a placeholder address and are never used (`mine`, below).
    query: { enabled: onRightChain && (!!address || pairExists), refetchInterval: 30_000, refetchOnWindowFocus: true },
  });

  /** A read of the connected wallet's own: absent with no wallet, whatever the placeholder address answered. */
  const mine = (i: 3 | 4 | 5 | 6 | 7 | 8) => (address && data?.[i]?.status === 'success' ? (data[i].result as bigint) : undefined);
  const reserves = data?.[0]?.status === 'success' ? data[0].result as readonly [bigint, bigint, number] : undefined;
  const token0 = data?.[1]?.status === 'success' ? (data[1].result as string).toLowerCase() : undefined;
  const lpTotalSupply = data?.[2]?.status === 'success' ? data[2].result as bigint : 0n;
  const lpBalance = mine(3) ?? 0n;
  const lpAllowance = mine(4) ?? 0n;
  const tokenABalance = mine(5) ?? 0n;
  const tokenAAllowance = mine(6) ?? 0n;
  const tokenBBalance = mine(7) ?? 0n;
  const tokenBAllowance = mine(8) ?? 0n;
  const venueCut = venueCutOf(data?.[9]?.status === 'success' ? data[9].result : undefined);

  // The wallet balances [5]/[7] feed CLAIMS in LiquidityTab: "Balance: 0.0000"
  // and, once an amount is typed, "Not enough TOWELI". A failed read collapses to
  // 0n and made both claims about a wallet nobody read. `…ReadOk` needs a
  // POSITIVE read, so a pending one claims nothing either; `…Unread` is the
  // attempted-and-failed half the UI names. For a native side these read WETH
  // and mean nothing - the tab reads native ETH with useBalance instead.
  const tokenABalanceReadOk = mine(5) !== undefined;
  const tokenBBalanceReadOk = mine(7) !== undefined;
  const tokenABalanceUnread = !!address && !!data && data[5]?.status !== 'success';
  const tokenBBalanceUnread = !!address && !!data && data[7]?.status !== 'success';
  // The allowances [4]/[6]/[8] stay collapsed ON PURPOSE (adjudicated
  // 2026-09-10). An unread allowance reads 0n, "not approved", which can only
  // put an Approve in front of the user: it never skips a needed approval and
  // never arms the add or the remove itself. It is not free - while the read
  // keeps failing, Approve re-arms after every approval - but its worst case is
  // a redundant approval, not a signature on a number nobody read.

  // Determine which reserve is tokenA and which is tokenB
  // A pair always keeps the lower address as token0, so an unanswered token0() is still known and never flips the price.
  const isToken0A = token0 === undefined ? addrA.toLowerCase() < addrB.toLowerCase() : token0 === addrA.toLowerCase();
  const reserveA = reserves ? (isToken0A ? reserves[0] : reserves[1]) : 0n;
  const reserveB = reserves ? (isToken0A ? reserves[1] : reserves[0]) : 0n;

  // A failed getReserves used to land on reserveA/reserveB === 0n, which is
  // indistinguishable from a genuinely empty pool — and "empty" drives the
  // UI to tell the user they set the initial price and own 100% of an
  // existing pool. Note the read legitimately fails when there is no pair at
  // all (pairAddr is a placeholder then), so this is scoped to pairExists.
  const reservesUnread = pairExists && !!data && data[0]?.status !== 'success';

  // lpTotalSupply and lpBalance feed CLAIMS, not just figures: "You don't
  // hold any LP for this pair", and the "Your liquidity is safe / it didn't
  // disappear" panel whose entire job is to tell people their position is
  // still there. Both collapse to 0n on a failed read, so an outage made the
  // UI assert precisely what that panel exists to deny, and disabled the
  // remove controls of someone who does hold LP. Same gating as reserves:
  // with no pair, pairAddr is a placeholder and these fail legitimately.
  const lpUnread = pairExists && !!address && !!data
    && (data[2]?.status !== 'success' || data[3]?.status !== 'success');
  const isEmptyPool = !pairExists || (!reservesUnread && reserveA === 0n && reserveB === 0n);
  // The same fact, only once it was READ: the factory answered (no pair), or the pair's
  // reserves answered 0 and 0. isEmptyPool is also true while those reads are still out,
  // which is fine for a banner but not for offering to set the pool's price.
  const knownNewPool = pairAddress !== undefined
    && (!pairExists || (reserves !== undefined && reserveA === 0n && reserveB === 0n));

  // Calculate price ratio (B per A)
  const priceRatio = useMemo(() => {
    if (reserveA === 0n || reserveB === 0n) return 0;
    return Number(formatUnits(reserveB, decimalsB)) / Number(formatUnits(reserveA, decimalsA));
  }, [reserveA, reserveB, decimalsA, decimalsB]);

  // Calculate optimal paired amounts
  function getAmountB(amountA: string): string {
    if (!amountA || reserveA === 0n || reserveB === 0n) return '';
    try {
      const amt = parseUnits(amountA, decimalsA);
      const bNeeded = (amt * reserveB) / reserveA;
      return formatUnits(bNeeded, decimalsB);
    } catch {
      // Pair contract may not exist yet — return empty to show "enter amount" state
      return '';
    }
  }

  function getAmountA(amountB: string): string {
    if (!amountB || reserveA === 0n || reserveB === 0n) return '';
    try {
      const amt = parseUnits(amountB, decimalsB);
      const aNeeded = (amt * reserveA) / reserveB;
      return formatUnits(aNeeded, decimalsA);
    } catch {
      // Pair contract may not exist yet — return empty to show "enter amount" state
      return '';
    }
  }

  // Calculate pool share
  function getPoolShare(amountA: string): number {
    if (!amountA) return 0;
    // First LP to an empty pool owns 100%
    if (lpTotalSupply === 0n || reserveA === 0n) {
      try {
        const amt = parseUnits(amountA, decimalsA);
        return amt > 0n ? 100 : 0;
      } catch { return 0; }
    }
    try {
      const amt = parseUnits(amountA, decimalsA);
      const newLp = (amt * lpTotalSupply) / reserveA;
      return Number(newLp * 10000n / (lpTotalSupply + newLp)) / 100;
    } catch { return 0; }
  }

  // Toasts. F484: capture each reset() timer and clear it on cleanup so an
  // unmount mid-window doesn't leak a pending timer (mirrors useSwap's pattern).
  useEffect(() => {
    if (isSuccess && hash) {
      if (lastActionRef.current === 'approve') {
        toast.success('Token approved — one more step', {
          id: hash,
          description: 'That was just the approval — confirm the liquidity transaction to finish.',
          action: { label: 'Explorer', onClick: () => window.open(getTxUrl(chainId, hash), '_blank') },
        });
      } else {
        toast.success('Liquidity operation confirmed!', {
          id: hash,
          action: { label: 'Explorer', onClick: () => window.open(getTxUrl(chainId, hash), '_blank') },
        });
      }
      refetch();
      const t = setTimeout(() => reset(), 4000);
      return () => clearTimeout(t);
    }
  }, [isSuccess, hash]);

  // The receipt read failed, which says nothing about the transaction. Do NOT
  // fold this into the revert branch below: a revert is a receipt we read, this
  // is one we didn't, and telling someone an add "failed" when it landed is how
  // they deposit the pair a second time.
  //
  // A cancelled or replaced tx resets the same way; its warning is
  // useReplacedTxNotice's, above.
  useEffect(() => {
    if ((isReceiptUnreadable || isReplaced) && hash) {
      if (isReceiptUnreadable) {
        surfaceUnconfirmedTx(toast, {
          hash,
          explorerUrl: getTxUrl(chainId, hash),
          repeatCost: lastActionRef.current === 'approve'
            ? 'your allowance is already set and a second approval just costs gas.'
            : 'sending it again adds or removes liquidity a second time.',
        });
      }
      // Re-read the pool anyway: if the add did land, the LP balance moved, and
      // the position panel is the one surface that can show it without a receipt.
      refetch();
      const t = setTimeout(() => reset(), 4000);
      return () => clearTimeout(t);
    }
  }, [isReceiptUnreadable, isReplaced, hash, chainId]);

  // On-chain revert: we read the receipt and it says the tx failed. Honest error
  // instead of the success toast. Unreachable until 2026-09-17 (see above).
  useEffect(() => {
    if (isReverted && hash) {
      toast.error('Transaction reverted on-chain', {
        id: `err-${hash}`,
        description: 'It was mined but the contract rejected it — no tokens moved and no approval changed.',
      });
      const t = setTimeout(() => reset(), 4000);
      return () => clearTimeout(t);
    }
  }, [isReverted, hash]);

  useEffect(() => {
    if (writeError) {
      // F474: soft "Cancelled" for wallet rejections; classified message otherwise.
      surfaceTxError(writeError, toast, { component: 'useAddLiquidity' });
      const t = setTimeout(() => reset(), 4000);
      return () => clearTimeout(t);
    }
  }, [writeError]);

  // ─── Actions ──────────────────────────────────────────────────

  // AUDIT FIX M-8: every action below short-circuits on wrong chain so the
  // user can't burn ETH approving / adding liquidity on a non-mainnet chain
  // where the router/factory addresses are unallocated or colliding.
  function _ensureVenue(): LiquidityVenue | null {
    if (!venue) {
      toast.error('No liquidity venue on this network — switch to a supported chain');
      return null;
    }
    if (!venueKnown) {
      toast.error('Still finding this pool. Try again in a moment.');
      return null;
    }
    return venue;
  }

  function approveTokenA(amount: string) {
    const v = _ensureVenue();
    if (!v) return;
    if (!tokenA || tokenA.isNative) return;
    lastActionRef.current = 'approve';
    try {
      writeContract({
        chainId: v.chainId,
        address: addrA,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [v.router, parseUnits(amount, decimalsA)],
      });
    } catch {
      toast.error('Invalid amount for token A approval');
    }
  }

  function approveTokenB(amount: string) {
    const v = _ensureVenue();
    if (!v) return;
    if (!tokenB || tokenB.isNative) return;
    lastActionRef.current = 'approve';
    try {
      writeContract({
        chainId: v.chainId,
        address: addrB,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [v.router, parseUnits(amount, decimalsB)],
      });
    } catch {
      toast.error('Invalid amount for token B approval');
    }
  }

  function approveLP(amount: string) {
    const v = _ensureVenue();
    if (!v) return;
    if (!pairExists) return;
    lastActionRef.current = 'approve';
    try {
      writeContract({
        chainId: v.chainId,
        address: pairAddr,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [v.router, parseUnits(amount, 18)],
      });
    } catch {
      toast.error('Invalid LP amount for approval');
    }
  }

  // Add liquidity — dispatches to correct variant based on ETH involvement
  function addLiquidity(amountAStr: string, amountBStr: string, slippageBps = 50) {
    const v = _ensureVenue();
    if (!v) return;
    if (!address || !tokenA || !tokenB) return;
    if (openingFeeWei === undefined) {
      toast.error('Could not read the pool-opening fee. Reload before opening this pool.');
      return;
    }
    lastActionRef.current = 'liquidity';
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800); // 30min
    const slippageFactor = BigInt(10000 - slippageBps);

    try {
      if (involvesETH) {
        // One token is ETH — use addLiquidityETH
        const isAEth = ethSide === 'A';
        const tokenAddr = isAEth ? addrB : addrA;
        const tokenAmount = isAEth ? parseUnits(amountBStr, decimalsB) : parseUnits(amountAStr, decimalsA);
        const ethAmount = isAEth ? parseUnits(amountAStr, 18) : parseUnits(amountBStr, 18);
        const tokenMin = (tokenAmount * slippageFactor) / 10000n;
        const ethMin = (ethAmount * slippageFactor) / 10000n;

        writeContract({
          chainId: v.chainId,
          address: v.router,
          abi: TEGRIDY_ROUTER_ABI,
          functionName: 'addLiquidityETH',
          args: [tokenAddr, tokenAmount, tokenMin, ethMin, address, deadline],
          // The router keeps the opening fee for the factory and pools only the rest.
          value: ethAmount + openingFeeWei,
        });
      } else {
        // Both are ERC20 tokens — use addLiquidity
        const amountAWei = parseUnits(amountAStr, decimalsA);
        const amountBWei = parseUnits(amountBStr, decimalsB);
        const amountAMin = (amountAWei * slippageFactor) / 10000n;
        const amountBMin = (amountBWei * slippageFactor) / 10000n;

        writeContract({
          chainId: v.chainId,
          address: v.router,
          abi: TEGRIDY_ROUTER_ABI,
          functionName: 'addLiquidity',
          args: [addrA, addrB, amountAWei, amountBWei, amountAMin, amountBMin, address, deadline],
          // Exactly the opening fee when this add opens the pool, nothing otherwise.
          value: openingFeeWei,
        });
      }
    } catch {
      toast.error('Invalid amount entered');
    }
  }

  // Remove liquidity — dispatches to correct variant
  function removeLiquidity(lpAmount: string, slippageBps = 50) {
    const v = _ensureVenue();
    if (!v) return;
    if (!address || !tokenA || !tokenB || !pairExists) return;
    // The least this take-out may pay is worked out from these reads. Unread, it would be 0 of both coins: no protection.
    if (reserves === undefined || lpTotalSupply === 0n) {
      toast.error('This pool was not read. Reload, then try again.');
      return;
    }
    lastActionRef.current = 'liquidity';
    try {
      const lpWei = parseUnits(lpAmount, 18);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
      const slippageFactor = BigInt(10000 - slippageBps);

      // Calculate expected outputs from pool share
      const expectedA = lpTotalSupply > 0n ? (lpWei * reserveA) / lpTotalSupply : 0n;
      const expectedB = lpTotalSupply > 0n ? (lpWei * reserveB) / lpTotalSupply : 0n;

      if (involvesETH) {
        const isAEth = ethSide === 'A';
        const tokenAddr = isAEth ? addrB : addrA;
        const tokenOut = isAEth ? expectedB : expectedA;
        const ethOut = isAEth ? expectedA : expectedB;

        writeContract({
          chainId: v.chainId,
          address: v.router,
          abi: TEGRIDY_ROUTER_ABI,
          functionName: 'removeLiquidityETH',
          args: [
            tokenAddr,
            lpWei,
            (tokenOut * slippageFactor) / 10000n,
            (ethOut * slippageFactor) / 10000n,
            address, deadline,
          ],
        });
      } else {
        writeContract({
          chainId: v.chainId,
          address: v.router,
          abi: TEGRIDY_ROUTER_ABI,
          functionName: 'removeLiquidity',
          args: [
            addrA, addrB,
            lpWei,
            (expectedA * slippageFactor) / 10000n,
            (expectedB * slippageFactor) / 10000n,
            address, deadline,
          ],
        });
      }
    } catch {
      toast.error('Invalid LP amount entered');
    }
  }

  return {
    // F201: surface chain state so LiquidityTab can show a "switch network"
    // banner instead of the misleading "No pool exists" empty state.
    onRightChain,
    // Pair info
    pairAddress: pairExists ? pairAddress : null,
    pairPending,
    pairUnread,
    pairExists,
    // Opening fee (owner ruling 2026-10-25): see openingFeeWei above.
    opensPoolWithFee,
    openingFeeWei,
    openingFeeUnread,
    isEmptyPool,
    knownNewPool,
    reservesUnread,
    lpUnread,
    /** The venue's cut on this pool: 'unread' until it answers, and for a pair with no pool. */
    venueCut,
    involvesETH,
    // Balances
    tokenABalance,
    tokenABalanceFormatted: formatUnits(tokenABalance, decimalsA),
    tokenBBalance,
    tokenBBalanceFormatted: formatUnits(tokenBBalance, decimalsB),
    tokenABalanceReadOk,
    tokenABalanceUnread,
    tokenBBalanceReadOk,
    tokenBBalanceUnread,
    // Allowances
    tokenAAllowance,
    tokenBAllowance,
    lpBalance,
    lpBalanceFormatted: formatUnits(lpBalance, 18),
    lpAllowance,
    lpTotalSupply,
    // Reserves
    reserveA,
    reserveB,
    priceRatio,
    // Helpers
    getAmountB,
    getAmountA,
    getPoolShare,
    // Actions
    approveTokenA,
    approveTokenB,
    approveLP,
    addLiquidity,
    removeLiquidity,
    // State
    isPending,
    isConfirming,
    isSuccess,
    isLiquidityReceipt,
    isLoadingPool,
    hash,
    reset,
    refetch: () => { refetch(); refetchPair(); refetchOpeningPair(); },
  };
}
