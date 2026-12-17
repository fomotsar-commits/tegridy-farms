import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { bungalowByAddress } from '../lib/bungalows';
import { setLastBuy } from '../lib/heat/lastBuy';
import { useReadContract, useWriteContract, useWaitForTransactionReceipt, useAccount, useBalance, useChainId, usePublicClient, useSignTypedData } from 'wagmi';
import { parseUnits, formatUnits } from 'viem';
import { toast } from 'sonner';
import { ERC20_ABI, SWAP_FEE_ROUTER_ABI, UNISWAP_V2_ROUTER_ABI } from '../lib/contracts';
import { CHAIN_ID } from '../lib/constants';
import { type TokenInfo, defaultTokensFor, headlineTokenFor, swapTokensFor } from '../lib/tokenList';
import { swapVenueOn, openingSwapVenue } from '../lib/chains/swapVenue';
import { decodeRevertReason } from '../lib/revertDecoder';
import { trackSwap } from '../lib/analytics';
import { getTxUrl } from '../lib/explorer';
import { surfaceUnconfirmedTx, receiptOutcome, noteReplacement, RECEIPT_WAIT_TIMEOUT_MS, isUserRejection, extractErrorMessage } from '../lib/txErrors';
import { buyWithEth, sellForEth, permit2Domain, PERMIT2, PERMIT2_ALLOWANCE_ABI, PERMIT_SINGLE_TYPES, UNIVERSAL_ROUTER_ABI, type PermitSingle } from '../lib/evm/universalRouter';
import { useReplacedTxNotice } from './useReceiptOutcome';
import { useSwapQuote, QUOTE_MAX_AGE_MS as _QUOTE_MAX_AGE_MS } from './useSwapQuote';
import { useSwapAllowance } from './useSwapAllowance';
import { HELD_SWAP_NOT_SENT, useSwapHold, type SwapSend } from './useSwapHold';
import { nothingWasSent } from '../lib/evm/nothingSent';

// re-export so external consumers can read the constant.
export const QUOTE_MAX_AGE_MS = _QUOTE_MAX_AGE_MS;

// Re-export RouteSource so existing imports from useSwap keep working
export type { RouteSource } from './useSwapQuote';

// Which router function to use based on input/output token types
type SwapType = 'ethForTokens' | 'tokensForEth' | 'tokensForTokens';

function getSwapType(fromToken: TokenInfo, toToken: TokenInfo): SwapType {
  if (fromToken.isNative) return 'ethForTokens';
  if (toToken.isNative) return 'tokensForEth';
  return 'tokensForTokens';
}

/**
 * AUDIT FIX FE-HIGH-6: helper used both at import-time and on every page-load
 * rehydrate to confirm a localStorage entry actually matches the on-chain
 * `symbol()` and `decimals()` for the address. A phisher's localStorage write
 * could otherwise plant `{symbol:"USDC",address:"0xATTACKER",decimals:6}` and
 * the swap UI would route allowance + approve at the attacker contract.
 * Returns true if the token's on-chain shape matches the stored shape.
 */
async function verifyCustomTokenOnChain(
  token: TokenInfo,
  publicClient: ReturnType<typeof usePublicClient>,
): Promise<boolean> {
  if (!publicClient) return false;
  try {
    const [onChainSymbol, onChainDecimals] = await Promise.all([
      publicClient.readContract({
        address: token.address as `0x${string}`,
        abi: ERC20_ABI,
        functionName: 'symbol',
      }) as Promise<string>,
      publicClient.readContract({
        address: token.address as `0x${string}`,
        abi: ERC20_ABI,
        functionName: 'decimals',
      }) as Promise<number>,
    ]);
    // Sanitize symbol the same way TokenSelectModal does at import-time so the
    // comparison is apples-to-apples after non-printable bytes are stripped.
    const sanitized = String(onChainSymbol ?? '').replace(/[^\x20-\x7E]/g, '').slice(0, 12);
    if (sanitized !== token.symbol) return false;
    if (Number(onChainDecimals) !== token.decimals) return false;
    return true;
  } catch {
    // RPC error / non-ERC20 / revert: treat as unverified rather than evict
    // the user's token on every flaky network blip. Caller decides whether
    // to evict or hold.
    return false;
  }
}

/** The pair the form opens on: ETH into the chain's headline token (lib/tokenList.ts). */
function startingPair(chain: number): [TokenInfo | null, TokenInfo | null] {
  const eth = defaultTokensFor(chain).find(t => t.isNative) ?? null;
  return [eth, headlineTokenFor(chain)];
}

// AUDIT FIX D-FE-L1: chain-scope the storage key. Pre-fix, custom tokens
// imported on Sepolia/test would leak into mainnet on next page load and
// vice-versa. Address-only keys also opened a cross-chain typo path where
// a token at the same address on a fork chain (e.g. an L2) impersonated
// the mainnet token in the swap modal.
const customTokensKey = (chain: number) => `tegridy_custom_tokens_v2_${chain}`;

function loadCustomTokens(chain: number): TokenInfo[] {
  try {
    const stored = localStorage.getItem(customTokensKey(chain));
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    // AUDIT FIX D-FE-L2: validate every rehydrated entry against the
    // symbol-spoofing rule already enforced at import time in
    // TokenSelectModal. Without this, a malicious browser extension or a
    // separate tab could write `[{symbol:"ETH",address:"0xATTACKER",isNative:true}]`
    // and the next page load would route swap allowance + approval at the
    // attacker address. Drop any entry whose symbol collides with a
    // verified default token at a different address, or that fails basic
    // shape validation.
    const defaults = swapTokensFor(chain);
    const filtered: TokenInfo[] = [];
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as Record<string, unknown>;
      if (typeof t.symbol !== 'string' || typeof t.decimals !== 'number') continue;
      if (t.decimals < 0 || t.decimals > 18) continue;
      const sym = (t.symbol as string).toUpperCase();
      const addr = typeof t.address === 'string' ? (t.address as string).toLowerCase() : '';
      const isNative = t.isNative === true;
      // Reject native impostors entirely (only ETH is native and is in the defaults).
      if (isNative) continue;
      if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) continue;
      // A token the list now carries is no longer custom (or it would be listed twice).
      if (defaults.some(d => d.address.toLowerCase() === addr)) continue;
      // Drop any entry whose symbol collides with a verified token at a
      // DIFFERENT address. Mirrors TokenSelectModal.tsx isSpoofedSymbol.
      const collides = defaults.some(d =>
        d.symbol.toUpperCase() === sym && d.address.toLowerCase() !== addr
      );
      if (collides) continue;
      filtered.push(raw as TokenInfo);
    }
    return filtered;
  } catch {
    return [];
  }
}

/**
 * At or above this price impact the swap refuses to sign. Uniswap's interface
 * blocks at the same line (BLOCKED_PRICE_IMPACT_NON_EXPERT, 15%); its 3% and 5%
 * tiers are the red figure and the banner TradePage already shows.
 *
 * Read live 2026-11-01: Base's Uniswap V2 BNKR/WETH pair held 7 BNKR and
 * 0.0000011 ETH, so 1.75M BNKR (~0.22 ETH at market) quoted 0.0000011 ETH and the
 * Swap button stayed live - a 99.99% impact behind one red line of text.
 */
export const BLOCKED_PRICE_IMPACT_PCT = 15;

/**
 * `opts.chainId` is the chain the form trades on (TradePage passes useSwapChainId()).
 * Omitted, the swap is Ethereum's, as it always was; the terminal's quick-buy panel
 * relies on that.
 */
export function useSwap(opts?: { chainId?: number }) {
  const chainId = useChainId();
  const { address } = useAccount();
  // ONE venue: every read and write below takes its chain and addresses from it.
  const venue = swapVenueOn(opts?.chainId ?? CHAIN_ID);
  // A chain with no venue (a wallet on a network we do not swap on) reads nothing
  // and signs nothing; its balances fall back to Ethereum's, as before.
  const swapChain = venue?.chainId ?? CHAIN_ID;
  const switchMessage = `Please switch to ${swapChain === CHAIN_ID ? 'Ethereum Mainnet' : venue!.name}`;
  const publicClient = usePublicClient({ chainId: swapChain });
  const [fromToken, setFromToken] = useState<TokenInfo | null>(() => startingPair(swapChain)[0]);
  const [toToken, setToToken] = useState<TokenInfo | null>(() => startingPair(swapChain)[1]);
  const [inputAmount, setInputAmount] = useState('');
  const [slippageRaw, setSlippageRaw] = useState(1.0);
  // SECURITY FIX: Reduced max slippage from 49% to 20%.
  const slippage = Math.min(Math.max(slippageRaw, 0), 20);
  const setSlippage = useCallback((val: number) => {
    setSlippageRaw(Math.min(Math.max(val, 0), 20));
  }, []);
  const [deadline, setDeadline] = useState(5);
  const [supportsFeeOnTransfer, setSupportsFeeOnTransfer] = useState(false);
  // Custom tokens belong to ONE chain. `tokensChain` is the chain they were loaded
  // for; when the form moves to another chain, the pair, the amount and the custom
  // list are reset together during render, so no effect can ever see one chain's
  // tokens beside another chain's id (and persist them under the wrong key).
  const [customTokens, setCustomTokens] = useState<TokenInfo[]>(() => loadCustomTokens(swapChain));
  const [tokensChain, setTokensChain] = useState(swapChain);
  if (tokensChain !== swapChain) {
    const [eth, headline] = startingPair(swapChain);
    setTokensChain(swapChain);
    setCustomTokens(loadCustomTokens(swapChain));
    setFromToken(eth);
    setToToken(headline);
    setInputAmount('');
  }
  // Persist custom tokens to localStorage, under the chain they belong to.
  useEffect(() => {
    try {
      localStorage.setItem(customTokensKey(tokensChain), JSON.stringify(customTokens));
    } catch {
      // Storage full or unavailable -- ignore
    }
  }, [customTokens, tokensChain]);

  // AUDIT FIX FE-HIGH-6: re-verify every rehydrated custom token's symbol+decimals
  // against the on-chain ERC20 once we have a publicClient. The synchronous
  // localStorage filter above only catches obvious shape errors and known-
  // verified-symbol collisions; this catches an attacker that planted a
  // bespoke symbol like "USDCv2" pointing at their own contract. Any token
  // whose on-chain shape doesn't match its stored shape is dropped here so
  // the swap UI never lets the user approve against it. We only run this
  // once per chain so users don't get tokens evicted on every flaky RPC tick.
  const verifiedChainRef = useRef<number | null>(null);
  useEffect(() => {
    if (verifiedChainRef.current === tokensChain) return;
    if (!publicClient || customTokens.length === 0) return;
    if (chainId !== tokensChain) return;
    verifiedChainRef.current = tokensChain;
    let cancelled = false;
    (async () => {
      const verified: TokenInfo[] = [];
      const evicted: string[] = [];
      for (const token of customTokens) {
        const ok = await verifyCustomTokenOnChain(token, publicClient);
        if (cancelled) return;
        if (ok) verified.push(token);
        else evicted.push(token.symbol);
      }
      if (cancelled) return;
      if (evicted.length > 0) {
        // Only mutate if the count actually changed to avoid effect loops.
        setCustomTokens(verified);
        toast.warning(`Removed ${evicted.length} unverified token${evicted.length === 1 ? '' : 's'}`, {
          description: `On-chain symbol/decimals didn't match the stored entry for: ${evicted.join(', ')}. This can happen after a malicious browser extension or another tab tampers with storage.`,
          duration: 10_000,
        });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicClient, chainId, tokensChain]);

  const { data: ethBalance, refetch: refetchCoinBalance } = useBalance({ address, chainId: swapChain, query: { refetchInterval: 30_000 } });

  // Derived values
  const swapType = fromToken && toToken ? getSwapType(fromToken, toToken) : null;
  const fromDecimals = fromToken?.decimals ?? 18;

  const parsedAmount = useMemo(() => {
    try {
      const val = parseFloat(inputAmount);
      if (isNaN(val) || val <= 0) return 0n;
      return parseUnits(inputAmount, fromDecimals);
    } catch {
      return 0n;
    }
  }, [inputAmount, fromDecimals]);

  // ---- Quote & Routing (delegated to useSwapQuote) ----
  // Our pools on both factories: the old one, and the one that charges 0.006 ETH to open a
  // pool. `quote.ownPools` names the winner, and every approval and write below follows it.
  const quote = useSwapQuote(fromToken, toToken, parsedAmount, slippage, address, opts?.chainId, { includeOpeningPools: true });
  // The venue that executes: the same as `venue` except, when the winning own pool is on the
  // new factory, its router and SwapFeeRouter (same venue fee). Uniswap V2 is the same in both.
  const execVenue = quote.ownPools === 'opening' ? (openingSwapVenue(venue) ?? venue) : venue;

  // ---- Transaction writing ----
  /** Set at a swap's press (useSwapHold's `sender`): marks the ask, then notes the hash it produces. */
  const noteSentRef = useRef<SwapSend | null>(null);
  /** A swap went out for the press that set the latch below. */
  const sentSwapRef = useRef(false);
  const { writeContract, data: hash, isPending, reset, error: writeError, variables: lastWrite } = useWriteContract({
    mutation: {
      // The options' callbacks run even when the page was left while the wallet was asking.
      // onMutate is awaited before the wallet is asked: the mark is in storage by then.
      onMutate: (vars) => {
        if (vars.functionName !== 'approve') noteSentRef.current?.asking();
      },
      onSuccess: (sent, vars) => {
        if (vars.functionName === 'approve') return;
        sentSwapRef.current = true;
        noteSentRef.current?.(sent);
      },
      onError: (e, vars) => {
        if (vars.functionName === 'approve') return;
        // A wallet can still send after an error that does not say it will not.
        if (nothingWasSent(e)) noteSentRef.current?.refused();
        else noteSentRef.current?.unclear();
      },
    },
  });
  const { signTypedDataAsync } = useSignTypedData();

  // ---- Allowance (delegated to useSwapAllowance) ----
  const allowance = useSwapAllowance(fromToken, parsedAmount, quote.selectedRoute, quote.selectedOnChainRoute.source, address, writeContract, execVenue);

  const lastActionRef = useRef<'approve' | 'swap' | null>(null);
  // F465: guard the receipt-success effect so it handles each confirmed hash
  // exactly once. The effect re-runs every ~1s while isSuccess is latched (the
  // quote hook's staleness ticker forces re-renders), which otherwise re-fired
  // the swap toast + trackSwap repeatedly. Canonical pattern from useLPFarming.
  const lastHandledHashRef = useRef<string | null>(null);
  // R033 H-04: in-flight ref guard prevents double-tap from firing two writeContracts.
  const isPendingRef = useRef(false);
  // R042 HIGH-1: snapshot input + route at submit so analytics doesn't read
  // the post-edit value if the user types between submit and confirm.
  const submittedInputAmountRef = useRef<string>('');
  const submittedRouteRef = useRef<string>('');

  const approveAndTag = useCallback(() => {
    if (isPendingRef.current) return;
    if (chainId !== swapChain) { toast.error(switchMessage); return; }
    lastActionRef.current = 'approve';
    isPendingRef.current = true;
    sentSwapRef.current = false;
    allowance.approve();
  }, [allowance, chainId, swapChain, switchMessage]);

  // Refetch allowance and balances after successful tx + toast + auto-reset
  const NO_TOKEN = '0x0000000000000000000000000000000000000000' as const;
  const { data: fromTokenBalance, refetch: refetchFromBalance } = useReadContract({
    address: (fromToken && !fromToken.isNative ? fromToken.address : NO_TOKEN) as `0x${string}`,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [address!],
    chainId: swapChain,
    query: { enabled: !!address && !!fromToken && !fromToken.isNative, refetchInterval: 30_000 },
  });

  const { data: toTokenBalance, refetch: refetchToBalance } = useReadContract({
    address: (toToken && !toToken.isNative ? toToken.address : NO_TOKEN) as `0x${string}`,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [address!],
    chainId: swapChain,
    query: { enabled: !!address && !!toToken && !toToken.isNative, refetchInterval: 30_000 },
  });

  const receiptQuery = useWaitForTransactionReceipt({ chainId: swapChain, hash, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  const { isLoading: isConfirming } = receiptQuery;
  // AUDIT (receipt-status): wagmi's `isSuccess` only means "the receipt was
  // FETCHED", so on its own it fired "WAGMI! Swap confirmed" + trackSwap for
  // trades that never executed. `receipt.status === 'success'` is the only
  // real success.
  //
  // 2026-09-17: and `isError` is TWO facts. wagmi THROWS on a reverted receipt,
  // so a real revert lands in `isError` and the revert effect below, keyed off
  // `isSuccess`, never fired; and "we could not READ the receipt" lands there
  // too. Neither had a handler, which is what left the latch stuck below.
  // receiptOutcome splits them by error type; see lib/txErrors.ts.
  //
  // And a receipt is only proof of its OWN transaction: a swap the wallet
  // cancelled resolves with the cancel's success receipt (see lib/txErrors.ts).
  const outcome = receiptOutcome(receiptQuery, hash);
  const { isSuccess, isReverted, isReceiptUnreadable, isReplaced } = outcome;
  useReplacedTxNotice(outcome, hash, chainId);
  /** Not a confirmed success: it reverted, we never found out, or it was replaced. */
  const isTxError = isReceiptUnreadable || isReverted || isReplaced;
  // `isSuccess` is any confirmed send, an approval too, and the hash stays on the approval until
  // the next send. `lastWrite` is what that send was: the swap's own line reads this instead.
  const isSwapConfirmed = isSuccess && !!hash && !!lastWrite && lastWrite.functionName !== 'approve';

  // A swap sent and not answered holds Swap: here, after leaving and coming back, and in
  // other tabs. This page's own wait answers for its hash until it ends without one.
  const pendingSwap = useSwapHold({
    chainId: swapChain,
    wallet: address,
    waitingOn: hash && !isReceiptUnreadable ? hash : null,
    // The allowance has no timer: left stale, a spent approval still reads as Swap.
    onCleared: () => {
      allowance.refetchAllowance();
      refetchFromBalance();
      refetchToBalance();
      refetchCoinBalance();
    },
  });
  const { held: swapHeld, answered, holdsNow, sender } = pendingSwap;
  // Turning the pair round mid-swap drops this page's wait, so nothing below frees the latch.
  // It goes once no note holds Swap, whoever ended it: this page, another tab or the button.
  useEffect(() => {
    if (!sentSwapRef.current || swapHeld || hash || isPending) return;
    sentSwapRef.current = false;
    isPendingRef.current = false;
    lastActionRef.current = null;
  }, [swapHeld, hash, isPending]);
  useEffect(() => {
    if (hash && (isSuccess || isReverted || isReplaced)) answered(hash);
  }, [hash, isSuccess, isReverted, isReplaced, answered]);

  const [fotRetryAttempted, setFotRetryAttempted] = useState(false);

  useEffect(() => {
    if (!isSuccess || !hash) return;
    // F465: handle each confirmed hash exactly once. Without this the effect
    // re-ran every ~1s (quote staleness ticker) while isSuccess stayed latched,
    // re-firing the swap toast + trackSwap and even toasting a phantom swap
    // after a plain approve (lastActionRef was already nulled by the first run).
    if (lastHandledHashRef.current === hash) return;
    lastHandledHashRef.current = hash;
    allowance.refetchAllowance();
    refetchFromBalance();
    const action = lastActionRef.current;
    if (action === 'approve') {
      // R033 M-02: if a multi-step approve is in flight, the zero-write just
      // landed — kick off the second target-amount write. Keep lastActionRef
      // == 'approve' and isPendingRef == true through the second tx.
      const dispatched = allowance.continueMultiStepApprove();
      if (dispatched) {
        toast.info('Allowance reset — confirm the target approval in your wallet');
        return;
      }
      toast.success('Token approved', {
        description: `${fromToken?.symbol ?? 'Token'} ready — tap Swap when you're set.`,
      });
      lastActionRef.current = null;
      isPendingRef.current = false;
      return;
    }
    // Swap path.
    toast.success('WAGMI! Swap confirmed', {
      // F465: id keyed on the hash so sonner de-dupes (defence in depth on top
      // of the lastHandledHashRef guard above).
      id: hash,
      description: `${fromToken?.symbol} → ${toToken?.symbol}`,
      action: {
        label: 'View on Explorer',
        onClick: () => window.open(getTxUrl(chainId, hash), '_blank'),
      },
    });
    // R042 HIGH-1: read snapshots first, fall back to live closures defensively.
    const submittedInput = submittedInputAmountRef.current || inputAmount;
    const submittedRoute = submittedRouteRef.current || quote.selectedRoute;
    trackSwap(fromToken?.symbol ?? '', toToken?.symbol ?? '', submittedInput, submittedRoute);
    // WAVE SEVEN, element O: latch a buy that landed in a resident's token, so
    // the room can say one true sentence about this buyer's own clock. Here
    // rather than in a page, so the terminal's quick-buy panel is served too.
    // Rooms live on Ethereum (and Solana), so only an Ethereum fill can be a
    // room's token; an L2 address must not be looked up in Ethereum's book. No
    // network call is added: the line peeks at a reading the venue already holds.
    const boughtAddress = swapChain === CHAIN_ID ? toToken?.address : undefined;
    const room = boughtAddress ? bungalowByAddress('ethereum', boughtAddress) : null;
    if (room && address) {
      setLastBuy({
        hash,
        symbol: room.symbol,
        tokenAddress: boughtAddress as string,
        chain: room.chain,
        buyer: address,
        atUnix: Math.floor(Date.now() / 1000),
      });
    }
    submittedInputAmountRef.current = '';
    submittedRouteRef.current = '';
    lastActionRef.current = null;
    isPendingRef.current = false;
    setFotRetryAttempted(false);
    const t = setTimeout(() => { reset(); setInputAmount(''); }, 4000);
    return () => clearTimeout(t);
  }, [isSuccess, hash, allowance, refetchFromBalance, fromToken, toToken, reset, chainId, inputAmount, quote.selectedRoute, address, swapChain]);

  // AUDIT (receipt-status): terminal handler for a receipt that came back
  // REVERTED. Shares `lastHandledHashRef` with the success effect so exactly
  // one of the two ever claims a given hash.
  useEffect(() => {
    if (!isReverted || !hash) return;
    if (lastHandledHashRef.current === hash) return;
    lastHandledHashRef.current = hash;
    const wasApprove = lastActionRef.current === 'approve';
    // The tx is terminal — release the in-flight latch so the user can retry,
    // and drop the submit-time snapshots so a later swap can't be tracked with
    // this dead trade's input/route.
    lastActionRef.current = null;
    isPendingRef.current = false;
    submittedInputAmountRef.current = '';
    submittedRouteRef.current = '';
    if (wasApprove) allowance.resetMultiStepApprove?.();
    // Allowance/balances may have moved even though this tx failed — re-read so
    // the CTA isn't left offering a stale next step.
    allowance.refetchAllowance();
    refetchFromBalance();
    toast.error(wasApprove ? 'Approval reverted on-chain' : 'Swap reverted on-chain', {
      id: `revert-${hash}`,
      description: wasApprove
        ? 'Your allowance was NOT changed (gas was still spent). Some tokens require resetting the allowance to 0 first — open it on the explorer for the reason, then try again.'
        : 'No tokens were swapped (gas was still spent). Usually the price moved past your slippage — raise slippage or refresh the quote and try again.',
      action: {
        label: 'View on Explorer',
        onClick: () => window.open(getTxUrl(chainId, hash), '_blank'),
      },
      duration: 10_000,
    });
  }, [isReverted, hash, allowance, refetchFromBalance, chainId]);

  // THE RECEIPT WE COULD NOT READ — until 2026-09-17, a terminal state with no
  // handler at all (and, through wagmi's throw, so was every real revert). Two
  // things went wrong on it:
  //
  //   1. Silence. wagmi's `isError` fed the returned `isTxError` and nothing
  //      else, so a swap whose receipt never came back simply stopped, with no
  //      toast and no receipt line — see surfaceUnconfirmedTx in lib/txErrors.ts
  //      for the fault-injection measurement.
  //   2. A DEAD SWAP BUTTON. `isPendingRef` is only released by the success and
  //      revert effects, so it stayed latched true forever, and every later
  //      `executeSwap` / `approveAndTag` returned at its first line for the rest
  //      of the session. Silent, and only a reload cleared it.
  //
  // Shares `lastHandledHashRef` with the other two so exactly one of the three
  // ever claims a given hash.
  //
  // A swap the wallet CANCELLED or replaced takes the same path: it is terminal,
  // it did not happen, and it would otherwise have fired the success effect. Its
  // warning is useReplacedTxNotice's, above.
  useEffect(() => {
    if (!(isReceiptUnreadable || isReplaced) || !hash) return;
    if (lastHandledHashRef.current === hash) return;
    lastHandledHashRef.current = hash;
    const wasApprove = lastActionRef.current === 'approve';
    // Release the in-flight latch — see (2). The tx is out of our hands either
    // way, and a stuck CTA is worse than a retryable one now that the toast
    // below tells the user to look before they use it.
    lastActionRef.current = null;
    isPendingRef.current = false;
    // Drop the submit-time snapshots: we cannot attribute this swap, so it must
    // not be attributed to whatever tx confirms next.
    submittedInputAmountRef.current = '';
    submittedRouteRef.current = '';
    if (wasApprove) allowance.resetMultiStepApprove?.();
    // The state may well have moved — re-read rather than leave the CTA offering
    // a next step computed from before the transaction.
    allowance.refetchAllowance();
    refetchFromBalance();
    if (isReplaced) return;
    surfaceUnconfirmedTx(toast, {
      hash,
      explorerUrl: getTxUrl(chainId, hash),
      repeatCost: wasApprove
        ? 'your allowance is already set and a second approval just costs gas.'
        : 'a second swap trades your tokens all over again.',
    });
  }, [isReceiptUnreadable, isReplaced, hash, allowance, refetchFromBalance, chainId]);

  useEffect(() => {
    if (!writeError) return;
    // R033 H-04: clear in-flight on any write error (wallet reject / revert).
    isPendingRef.current = false;
    // R033 M-02: any failed approve (including rejected zero-write) clears
    // the multi-step machine.
    if (lastActionRef.current === 'approve') {
      allowance.resetMultiStepApprove();
    }
    const msg = decodeRevertReason(writeError);
    const raw = (writeError as { message?: string })?.message ?? String(writeError);
    const looksLikeFoT =
      !supportsFeeOnTransfer &&
      !fotRetryAttempted &&
      (raw.includes('InsufficientOutput') || raw.includes('INSUFFICIENT_OUTPUT_AMOUNT'));
    if (looksLikeFoT) {
      setFotRetryAttempted(true);
      setSupportsFeeOnTransfer(true);
      toast.info('Looks like a fee-on-transfer token', {
        description: 'Enabled FoT mode — tap Swap again to retry with the matching router path.',
        duration: 7000,
      });
      return;
    }
    // viem's own words can say "reverted" here, which nobody knows.
    if (lastActionRef.current === 'swap' && !nothingWasSent(writeError)) {
      toast.error('Your wallet did not give a clear answer', {
        id: 'swap-unclear',
        description: 'That swap may still go through. Check your wallet before you swap again.',
        duration: 10_000,
      });
      return;
    }
    toast.error(msg);
  }, [writeError, supportsFeeOnTransfer, fotRetryAttempted, allowance]);

  // ---- Balances ----
  const fromBalance = useMemo(() => {
    if (!fromToken) return '0';
    if (fromToken.isNative) return ethBalance ? formatUnits(ethBalance.value, 18) : '0';
    return formatUnits(fromTokenBalance ?? 0n, fromToken.decimals);
  }, [fromToken, ethBalance, fromTokenBalance]);

  const toBalance = useMemo(() => {
    if (!toToken) return '0';
    if (toToken.isNative) return ethBalance ? formatUnits(ethBalance.value, 18) : '0';
    return formatUnits(toTokenBalance ?? 0n, toToken.decimals);
  }, [toToken, ethBalance, toTokenBalance]);

  const insufficientBalance = useMemo(() => {
    if (parsedAmount === 0n || !fromToken) return false;
    if (fromToken.isNative) {
      return parsedAmount > (ethBalance?.value ?? 0n);
    }
    return parsedAmount > (fromTokenBalance ?? 0n);
  }, [parsedAmount, fromToken, ethBalance, fromTokenBalance]);

  const impactBlocked = quote.priceImpact !== null && quote.priceImpact >= BLOCKED_PRICE_IMPACT_PCT;

  // ---- Actions ----
  const executeSwap = useCallback(() => {
    if (isPendingRef.current) return; // R033 H-04
    if (holdsNow()) return; // a swap this wallet sent here is not answered yet
    if (!address || !fromToken || !toToken || parsedAmount === 0n || insufficientBalance || !swapType) return;
    if (!venue) { toast.error('Swaps are not available on this network'); return; }
    if (chainId !== swapChain) { toast.error(switchMessage); return; }
    if (allowance.needsApproval) { toast.error('Please approve the token first'); return; }
    if (impactBlocked) { toast.error(`Price impact is ${quote.priceImpact!.toFixed(2)}%: this pool is too thin for this trade`); return; }
    // R033 H-02: if the displayed quote is stale, force a refresh and bail.
    if (quote.isQuoteStale) {
      toast.error('Quote is stale — refreshing now');
      quote.refreshQuote();
      return;
    }
    // Tag the current tx as a swap so the receipt effect knows to fire the swap toast + analytics.
    lastActionRef.current = 'swap';
    isPendingRef.current = true;
    // R042 HIGH-1: snapshot at submit, BEFORE writeContract.
    submittedInputAmountRef.current = inputAmount;
    submittedRouteRef.current = quote.selectedRoute;
    // Prevent swapping a token for itself
    const fromAddr = fromToken.isNative ? venue.weth : fromToken.address;
    const toAddr = toToken.isNative ? venue.weth : toToken.address;
    if (fromAddr.toLowerCase() === toAddr.toLowerCase()) {
      toast.error('Both sides are the same token. Pick a different one to receive.');
      isPendingRef.current = false;
      return;
    }
    if (quote.outputAmount === 0n) {
      toast.error('No output quote available — try a different amount or pair');
      isPendingRef.current = false;
      return;
    }
    sentSwapRef.current = false;
    noteSentRef.current = sender(`${inputAmount} ${fromToken.symbol} for ${toToken.symbol}`);
    const deadlineTs = BigInt(Math.floor(Date.now() / 1000) + deadline * 60);
    const { path, selectedRoute, minimumReceived } = quote;
    // The SwapFeeRouter bound to the router whose pool the quote picked (see execVenue).
    const ownSwapFeeRouter = (execVenue ?? venue).swapFeeRouter;
    // R033 H-01 (amended 2026-06-09): the floor must come from the venue that
    // EXECUTES. Aggregator-selected quotes still execute on the on-chain
    // fallback (SFR / Uniswap), and holding that leg to the aggregator-priced
    // minimum made the revert guaranteed-by-construction whenever the spread
    // exceeded slippage — wasted gas, never a fill. The submitted min is now
    // recomputed from the on-chain route's own output with the user's
    // slippage, and useSwapQuote displays the SAME on-chain-derived floor in
    // the "Min. Received" row, so R033's display==submit invariant holds.
    const minReceivedRaw = minimumReceived;

    if (quote.v3) {
      // ISLAND COIN, ITS OWN V3 POOL: Uniswap's Universal Router swaps and pays the venue
      // its fee in the same transaction (lib/evm/universalRouter.ts, proven on a Base fork
      // 2026-11-01). The floor is the quote's own Min. Received, net of that fee.
      const { leg, feeBips, feeRecipient } = quote.v3;
      if (leg.side === 'buy') {
        const call = buyWithEth({ chainId: swapChain, coin: leg.coin, weth: venue.weth, poolFee: leg.poolFee, minOut: minReceivedRaw, feeBips, feeRecipient });
        writeContract({ chainId: swapChain, address: leg.router, abi: UNIVERSAL_ROUTER_ABI, functionName: 'execute', args: [call.commands, call.inputs, deadlineTs], value: parsedAmount });
        return;
      }
      // A sale: the router pulls the coin through Permit2. Unless a Permit2 allowance to
      // the router already covers it, the seller signs one for exactly this amount, for
      // thirty minutes, and the router spends it in the same transaction.
      // Nothing was sent: release the latch and the snapshots, as a write error does.
      const unsent = () => {
        isPendingRef.current = false;
        lastActionRef.current = null;
        submittedInputAmountRef.current = '';
        submittedRouteRef.current = '';
      };
      void (async () => {
        try {
          if (!publicClient) throw new Error(`No connection to ${venue.name}`);
          const [allowed, expiration, nonce] = await publicClient.readContract({
            address: PERMIT2, abi: PERMIT2_ALLOWANCE_ABI, functionName: 'allowance', args: [address, leg.coin, leg.router],
          });
          const now = Math.floor(Date.now() / 1000);
          let permit: { permit: PermitSingle; signature: `0x${string}` } | undefined;
          if (allowed < parsedAmount || BigInt(expiration) <= deadlineTs) {
            const message: PermitSingle = {
              details: { token: leg.coin, amount: parsedAmount, expiration: now + 30 * 60, nonce },
              spender: leg.router,
              sigDeadline: BigInt(now + 30 * 60),
            };
            const signature = await signTypedDataAsync({ domain: permit2Domain(swapChain), types: PERMIT_SINGLE_TYPES, primaryType: 'PermitSingle', message });
            permit = { permit: message, signature };
          }
          const call = sellForEth({ chainId: swapChain, coin: leg.coin, weth: venue.weth, poolFee: leg.poolFee, amountIn: parsedAmount, minOut: minReceivedRaw, feeBips, feeRecipient, permit });
          // The signature can take its time: asked again before the sale goes to the wallet.
          if (holdsNow()) {
            unsent();
            toast.error(HELD_SWAP_NOT_SENT);
            return;
          }
          writeContract({ chainId: swapChain, address: leg.router, abi: UNIVERSAL_ROUTER_ABI, functionName: 'execute', args: [call.commands, call.inputs, deadlineTs] });
        } catch (e) {
          unsent();
          if (isUserRejection(e)) toast.error('Signature cancelled. Nothing was sold.');
          else toast.error('Could not prepare the sale. Nothing was sold.', { description: extractErrorMessage(e) });
        }
      })();
      return;
    }

    if (selectedRoute === 'aggregator') {
      const { selectedOnChainRoute } = quote;
      const slippageBps = BigInt(Math.round(slippage * 100));
      const onChainMin =
        selectedOnChainRoute.output - (selectedOnChainRoute.output * slippageBps) / 10000n;
      if (selectedOnChainRoute.source === 'tegridy') {
        // FEE CAPTURE: the aggregator's on-chain fallback is the native pool — route it
        // through SwapFeeRouter so the protocol earns its fee on native execution.
        const maxFeeBps = 100n;
        if (swapType === 'ethForTokens') {
          writeContract({ chainId: swapChain, address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactETHForTokens', args: [onChainMin, path, address, deadlineTs, maxFeeBps], value: parsedAmount });
        } else if (swapType === 'tokensForEth') {
          writeContract({ chainId: swapChain, address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactTokensForETH', args: [parsedAmount, onChainMin, path, address, deadlineTs, maxFeeBps] });
        } else {
          writeContract({ chainId: swapChain, address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [parsedAmount, onChainMin, path, address, deadlineTs, maxFeeBps] });
        }
      } else {
        // AUDIT FIX (deep-pool routing): the on-chain fallback for an aggregator
        // quote is the real Uniswap V2 pool, so execute on the REAL Uniswap router.
        // Routing this leg through SWAP_FEE_ROUTER was wrong — SFR is wired to the
        // native TegridyRouter (our deep-POL venue), so a Uniswap-priced minOut sent
        // through it executes on the (currently thin) native pool and reverts.
        if (swapType === 'ethForTokens') {
          writeContract({ chainId: swapChain, address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactETHForTokens', args: [onChainMin, path, address, deadlineTs], value: parsedAmount });
        } else if (swapType === 'tokensForEth') {
          writeContract({ chainId: swapChain, address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactTokensForETH', args: [parsedAmount, onChainMin, path, address, deadlineTs] });
        } else {
          writeContract({ chainId: swapChain, address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [parsedAmount, onChainMin, path, address, deadlineTs] });
        }
      }
    } else if (selectedRoute === 'tegridy') {
      // FEE CAPTURE: native-pool trades execute through SwapFeeRouter, which deducts
      // the protocol fee (SWAP_FEE_BPS) from the input before swapping on the native
      // pool. The quote already nets this fee (useSwapQuote), so minReceivedRaw is the
      // post-fee minimum and the route was only selected when it beats Uniswap net of
      // the fee — the user is never worse off than market.
      const maxFeeBps = 100n;
      if (swapType === 'ethForTokens') {
        writeContract({
          chainId: swapChain,
          address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactETHForTokens',
          args: [minReceivedRaw, path, address, deadlineTs, maxFeeBps], value: parsedAmount,
        });
      } else if (swapType === 'tokensForEth') {
        writeContract({
          chainId: swapChain,
          address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactTokensForETH',
          args: [parsedAmount, minReceivedRaw, path, address, deadlineTs, maxFeeBps],
        });
      } else {
        writeContract({
          chainId: swapChain,
          address: ownSwapFeeRouter, abi: SWAP_FEE_ROUTER_ABI, functionName: 'swapExactTokensForTokens',
          args: [parsedAmount, minReceivedRaw, path, address, deadlineTs, maxFeeBps],
        });
      }
    } else {
      // AUDIT FIX (deep-pool routing): a 'uniswap'-selected route means the real
      // Uniswap V2 pool gave the best price, so execute on the REAL Uniswap router.
      // Previously this routed through SWAP_FEE_ROUTER, which is wired to the native
      // TegridyRouter (our deep-POL venue) — so a Uniswap-priced minOut executed on
      // the thin native pool and reverted. Genuine-Uniswap trades carry no protocol
      // fee (you can't fee a trade you don't host); the protocol fee is captured on
      // native-pool ('tegridy') volume once the deep POL makes it the best venue.
      if (supportsFeeOnTransfer) {
        if (swapType === 'ethForTokens') {
          writeContract({
            chainId: swapChain,
            address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI,
            functionName: 'swapExactETHForTokensSupportingFeeOnTransferTokens',
            args: [minReceivedRaw, path, address, deadlineTs], value: parsedAmount,
          });
        } else if (swapType === 'tokensForEth') {
          writeContract({
            chainId: swapChain,
            address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI,
            functionName: 'swapExactTokensForETHSupportingFeeOnTransferTokens',
            args: [parsedAmount, minReceivedRaw, path, address, deadlineTs],
          });
        } else {
          writeContract({
            chainId: swapChain,
            address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI,
            functionName: 'swapExactTokensForTokensSupportingFeeOnTransferTokens',
            args: [parsedAmount, minReceivedRaw, path, address, deadlineTs],
          });
        }
      } else if (swapType === 'ethForTokens') {
        writeContract({
          chainId: swapChain,
          address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactETHForTokens',
          args: [minReceivedRaw, path, address, deadlineTs], value: parsedAmount,
        });
      } else if (swapType === 'tokensForEth') {
        writeContract({
          chainId: swapChain,
          address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactTokensForETH',
          args: [parsedAmount, minReceivedRaw, path, address, deadlineTs],
        });
      } else {
        writeContract({
          chainId: swapChain,
          address: venue.uniswapV2Router, abi: UNISWAP_V2_ROUTER_ABI, functionName: 'swapExactTokensForTokens',
          args: [parsedAmount, minReceivedRaw, path, address, deadlineTs],
        });
      }
    }
  }, [address, chainId, fromToken, toToken, parsedAmount, insufficientBalance, impactBlocked, swapType, deadline, quote, writeContract, signTypedDataAsync, publicClient, supportsFeeOnTransfer, allowance.needsApproval, inputAmount, venue, execVenue, swapChain, switchMessage, slippage, holdsNow, sender]);

  // Turning the pair drops this page's wait (reset below). Not while the wallet is asking, an
  // approval confirms, or between the two steps of a two-step approval: the answer would
  // never be heard, and the button would stay latched.
  const turnLocked = isPending || allowance.isApprovingMultiStep || (isConfirming && lastWrite?.functionName === 'approve');

  const flipDirection = useCallback(() => {
    if (turnLocked) return;
    const prev = fromToken;
    setFromToken(toToken);
    setToToken(prev);
    // F240: carry the entered amount across the flip (Uniswap transposes it)
    // instead of clearing to placeholder. A fresh quote loads for the reversed
    // pair from the unchanged input. We still reset() the tx state.
    reset();
  }, [fromToken, toToken, reset, turnLocked]);

  const addCustomToken = useCallback(async (token: TokenInfo) => {
    // F198: refuse import on the wrong chain. The custom-token store is
    // chain-scoped and on-chain verification reads the form's chain, so a
    // wrong-chain import would slip an unverified entry into another list.
    if (chainId !== swapChain) {
      toast.error(`Switch to ${swapChain === CHAIN_ID ? 'Ethereum Mainnet' : venue?.name ?? 'Ethereum Mainnet'} to import tokens`);
      return;
    }
    toast.warning('Unverified token', {
      description: `${token.symbol} is not on the default token list. Only import tokens you trust — scam tokens may steal your funds.`,
      duration: 8000,
    });
    // AUDIT FIX FE-HIGH-6: re-verify the token's symbol+decimals against the
    // on-chain ERC20 BEFORE we add it to state. TokenSelectModal already does
    // its own read via useReadContract, but a programmatic caller could skip
    // that path. Defensive double-check; mismatches are silently rejected
    // (TokenSelectModal already surfaced its own error UI in that case).
    if (publicClient) {
      const ok = await verifyCustomTokenOnChain(token, publicClient);
      if (!ok) {
        toast.error('Token verification failed', {
          description: `On-chain symbol/decimals don't match the import data for ${token.symbol}. Import refused.`,
          duration: 8000,
        });
        return;
      }
    }
    setCustomTokens(prev => {
      if (prev.find(t => t.address.toLowerCase() === token.address.toLowerCase())) return prev;
      return [...prev, token];
    });
  }, [publicClient, chainId, swapChain, venue]);

  return {
    fromToken,
    toToken,
    setFromToken,
    setToToken,
    inputAmount,
    setInputAmount,
    slippage,
    setSlippage,
    deadline,
    setDeadline,
    outputFormatted: quote.outputFormatted,
    outputAmount: quote.outputAmount,
    priceImpact: quote.priceImpact,
    // Travels WITH the number it qualifies: a consumer branching on a null impact
    // still needs to know whether it is unpriceable or simply unread.
    priceImpactUnread: quote.priceImpactUnread,
    impactBlocked,
    minimumReceived: quote.minimumReceivedFormatted,
    needsApproval: allowance.needsApproval,
    insufficientBalance,
    approve: approveAndTag,
    executeSwap,
    flipDirection,
    turnLocked,
    isPending,
    isConfirming,
    isSuccess,
    isSwapConfirmed,
    isTxError,
    writeError,
    reset,
    fromBalance,
    toBalance,
    refetchAllowance: allowance.refetchAllowance,
    isQuoteLoading: quote.isQuoteLoading,
    routeDescription: quote.routeDescription,
    routeLabel: quote.routeLabel,
    path: quote.path,
    hasDirectPair: quote.hasDirectPair,
    intermediateAmount: quote.intermediateAmount,
    customTokens,
    addCustomToken,
    swapType,
    // AUDIT FIX FE-HIGH-6: surface the custom-ness of the active from/to so
    // TradePage can render a permanent "unverified token" banner. Cheaper to
    // compute here once than to re-derive in the consumer.
    isFromTokenCustom: !!fromToken && !swapTokensFor(swapChain).some(d => d.address.toLowerCase() === fromToken.address.toLowerCase()),
    isToTokenCustom: !!toToken && !swapTokensFor(swapChain).some(d => d.address.toLowerCase() === toToken.address.toLowerCase()),
    unlimitedApproval: allowance.unlimitedApproval,
    toggleUnlimitedApproval: allowance.toggleUnlimitedApproval,
    isApprovingMultiStep: allowance.isApprovingMultiStep,
    selectedRoute: quote.selectedRoute,
    hasTegridyPair: quote.hasTegridyPair,
    tegridyOutputFormatted: quote.tegridyOutputFormatted,
    uniOutputFormatted: quote.uniOutputFormatted,
    aggBetter: quote.aggBetter,
    aggOutputFormatted: quote.aggOutputFormatted,
    bestAggregatorName: quote.bestAggregatorName,
    allAggQuotes: quote.allAggQuotes,
    txHash: hash,
    /** A sent swap that is not answered: Swap is off while `held`, and PendingSwapNotice draws it. */
    pendingSwap,
    /** The chain this form quotes and signs on, and its venue (null: no swap here). */
    swapChainId: swapChain,
    venue,
    supportsFeeOnTransfer,
    setSupportsFeeOnTransfer,
    // R033 H-02: quote freshness surface
    isQuoteStale: quote.isQuoteStale,
    quoteFetchedAt: quote.quoteFetchedAt,
    refreshQuote: quote.refreshQuote,
  };
}
