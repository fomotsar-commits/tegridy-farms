import { useState, useEffect, useCallback, useRef } from 'react';
import { notificationPermission, requestWebNotificationPermission, showNotification } from '../lib/alerts/webNotification';
import { useAccount, useWriteContract, usePublicClient, useChainId } from 'wagmi';
import { parseUnits, formatUnits } from 'viem';
import { toast } from 'sonner';
import { SWAP_FEE_ROUTER_ABI, UNISWAP_V2_ROUTER_ABI, TEGRIDY_ROUTER_ABI, ERC20_ABI } from '../lib/contracts';
import { SWAP_FEE_ROUTER_ADDRESS, UNISWAP_V2_ROUTER, TEGRIDY_FACTORY_ADDRESS, TEGRIDY_ROUTER_ADDRESS, WETH_ADDRESS, CHAIN_ID } from '../lib/constants';
import { readRouteCut } from '../lib/evm/venueCut';
import { isValidAddress as isValidTokenAddress } from '../lib/tokenList';
import { resolveLimitFill } from '../lib/limitOrderMath';
import { readReceiptOutcome, surfaceReceiptNotice, waitForReceiptOutcome, type DirectReceiptOutcome } from '../lib/txErrors';
import { settlePendingSwap, waitOnSwap } from '../lib/evm/pendingSwap';
import { useSwapHold, type SwapHold } from './useSwapHold';

export interface LimitOrder {
  id: string;
  fromToken: { symbol: string; address: string; decimals: number; isNative?: boolean };
  toToken: { symbol: string; address: string; decimals: number; isNative?: boolean };
  amount: string;
  targetPrice: string; // price of toToken in fromToken terms (e.g. TOWELI per ETH)
  createdAt: number;
  expiresAt: number;
  status: 'active' | 'expired' | 'filled' | 'executing';
  /**
   * The swap sent for this order, recorded when the wallet hands back the hash.
   * An 'executing' order is never fired again by the poller; while its receipt
   * cannot be read, the poller re-reads this hash until it settles.
   */
  txHash?: `0x${string}`;
}

interface StoragePayload {
  version: number;
  orders: LimitOrder[];
}

const STORAGE_VERSION = 1;

// AUDIT LIMIT-ORDERS-RPC: wrap readContract in a hard timeout so a hung
// RPC can't wedge the poller indefinitely. 10s is 5× the median mainnet
// getAmountsOut latency and well under the 30s poll interval — a miss
// just drops this tick's check; the next tick retries with fresh state.
async function readWithTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`[${label}] RPC timeout after ${ms}ms`)), ms),
    ),
  ]);
}
const RPC_TIMEOUT_MS = 10_000;
const DEFAULT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const PRICE_POLL_INTERVAL = 15_000;
// AUDIT FIX FE-HIGH-5: lowered from 500 (5%) to 100 (1%). Limit orders
// should be tight — the trigger condition (`currentPrice >= targetPrice`)
// already implies the user is happy at-or-above target, so 5% sandwich
// margin was indefensible. Floor of 1% leaves headroom for one-block
// price drift between poll-tick + sign + broadcast.
const SLIPPAGE_BPS = 100n;
const MAX_FEE_BPS = 100n; // 1% max fee tolerance for SwapFeeRouter
const MAX_ORDERS = 50;
const MAX_AMOUNT = 1e15; // sanity cap for amount string parsing
// AUDIT FIX FE-HIGH-5 (superseded 2026-07-24): the coarse "abort if target > 2×
// the native quote" gate is folded into resolveLimitFill, which now aborts
// whenever the native pool can't deliver the user's target floor at all — a
// strictly tighter, fill-safe condition than the old 100%-drift threshold.

// Multi-tab mutex: prevent duplicate limit order execution across browser tabs.
function claimTabLock(orderId: string): boolean {
  try {
    const key = `tegridy_limit_lock_${orderId}`;
    const now = Date.now();
    const existing = localStorage.getItem(key);
    if (existing) {
      const lockTime = parseInt(existing, 10);
      if (now - lockTime < 60_000) return false;
    }
    localStorage.setItem(key, String(now));
    return true;
  } catch {
    return true;
  }
}

function releaseTabLock(orderId: string) {
  try { localStorage.removeItem(`tegridy_limit_lock_${orderId}`); } catch { /* ignore */ }
}

// AUDIT FIX D-FE-L1: chain-scope storage — see useDCA.getStorageKey for full
// rationale. Limit orders persist user intent across sessions; chain isolation
// prevents a Sepolia-defined order from being interpretable on mainnet's UI.
function getStorageKey(address: string) {
  return `tegridy_limit_v${STORAGE_VERSION}_${CHAIN_ID}_${address.toLowerCase()}`;
}

const VALID_ORDER_STATUSES = new Set(['active', 'expired', 'filled', 'executing']);

function isValidAddress(addr: unknown): boolean {
  return typeof addr === 'string' && isValidTokenAddress(addr);
}

function isValidTokenObj(t: unknown): boolean {
  if (!t || typeof t !== 'object') return false;
  const tok = t as Record<string, unknown>;
  return (
    typeof tok.symbol === 'string' && tok.symbol.length > 0 && tok.symbol.length <= 20 &&
    typeof tok.decimals === 'number' && tok.decimals >= 0 && tok.decimals <= 18 &&
    (tok.isNative === true || isValidAddress(tok.address))
  );
}

function isValidOrder(o: unknown): o is LimitOrder {
  if (!o || typeof o !== 'object') return false;
  const r = o as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id.length === 0 || r.id.length > 100) return false;
  if (typeof r.amount !== 'string') return false;
  const amt = parseFloat(r.amount as string);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_AMOUNT) return false;
  if (typeof r.targetPrice !== 'string') return false;
  const tp = parseFloat(r.targetPrice as string);
  if (!Number.isFinite(tp) || tp <= 0) return false;
  if (typeof r.createdAt !== 'number' || r.createdAt <= 0) return false;
  if (typeof r.expiresAt !== 'number' || r.expiresAt <= 0) return false;
  if (typeof r.status !== 'string' || !VALID_ORDER_STATUSES.has(r.status as string)) return false;
  if (!isValidTokenObj(r.fromToken) || !isValidTokenObj(r.toToken)) return false;
  if (r.txHash !== undefined && (typeof r.txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r.txHash))) return false;
  return true;
}

function loadOrders(address: string): LimitOrder[] {
  try {
    const raw = localStorage.getItem(getStorageKey(address));
    if (!raw) return [];
    const parsed: StoragePayload = JSON.parse(raw);
    if (parsed.version !== STORAGE_VERSION || !Array.isArray(parsed.orders)) return [];
    const now = Date.now();
    return parsed.orders.filter(isValidOrder).map(o => ({
      ...o,
      status: o.status === 'active' && o.expiresAt <= now ? 'expired' as const : o.status,
    }));
  } catch {
    return [];
  }
}

/** What to say about sending an order's swap again, if the one we could not read landed. */
/** One line, however many polls find it held. */
const HELD_OPTIONS = { id: 'limit-order-held', description: 'It sends once that one is confirmed or failed.' } as const;
/** Once per hold, not on every poll, in the same word the notice uses. */
function sayHeld(hold: SwapHold): void {
  if (hold.tellOnce()) toast.info(`A limit order is waiting for your earlier ${hold.nounNow()}`, HELD_OPTIONS);
}
const REPEAT_COST = 'placing the order again swaps a second time. This order waits until it can read the result.';

/** False when the write did not land (storage full or blocked). */
function saveOrders(address: string, orders: LimitOrder[]): boolean {
  try {
    const payload: StoragePayload = { version: STORAGE_VERSION, orders };
    localStorage.setItem(getStorageKey(address), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function buildPath(fromToken: LimitOrder['fromToken'], toToken: LimitOrder['toToken']): `0x${string}`[] {
  const fromAddr = (fromToken.isNative ? WETH_ADDRESS : fromToken.address) as `0x${string}`;
  const toAddr = (toToken.isNative ? WETH_ADDRESS : toToken.address) as `0x${string}`;
  if (fromAddr.toLowerCase() === WETH_ADDRESS.toLowerCase() || toAddr.toLowerCase() === WETH_ADDRESS.toLowerCase()) {
    return [fromAddr, toAddr];
  }
  return [fromAddr, WETH_ADDRESS, toAddr];
}

// One shared notification site (lib/alerts/webNotification.ts): `new Notification()`
// is an illegal constructor in page context on Android Chrome, so the private
// copy this used to hold showed nothing there while reporting success.
function sendNotification(title: string, body: string) {
  void showNotification(title, body, `limit-order:${title}`);
}

function requestNotificationPermission() {
  // User-gesture-adjacent and permission-gated inside the helper. Kept here
  // because this hook asks once when a wallet's schedules load, which is a
  // reasonable moment; the alerts surface asks from its own button instead.
  if (notificationPermission() === 'default') void requestWebNotificationPermission();
}


// R042 HIGH-5: track in-flight execution per orderId with txHash + submittedAt.
// `Set<string>.clear()` on poll-effect cleanup used to flush all in-flight tx
// tracking on every re-render (chainId switch, address swap, executeOrder
// regen). Map + 5min TTL fixes that — entries only removed on terminal
// outcomes (markFilled / revertOrderStatus) or TTL expiry.
type ExecutionRecord = { txHash: `0x${string}` | null; submittedAt: number };
const EXECUTION_TTL_MS = 5 * 60_000;

export function useLimitOrders() {
  const chainId = useChainId();
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: CHAIN_ID });
  const [orders, setOrders] = useState<LimitOrder[]>([]);
  const ordersRef = useRef<LimitOrder[]>([]);
  const executingRef = useRef<Map<string, ExecutionRecord>>(new Map());
  // False while this tab's writes are not landing (storage full or blocked).
  // The list then lives in this tab only, and keeps working there, so an order
  // missing from storage says nothing about another tab.
  const storageHoldsListRef = useRef(true);
  // A swap this wallet sent that is not answered holds every trade it could send next, orders
  // included: a poller must not send a second one beside it, and the one it sends holds the rest.
  /** The swap this hook's own wait is on: not shown as an earlier one meanwhile. */
  const [waitingOn, setWaitingOn] = useState<string | null>(null);
  const hold = useSwapHold({ chainId: CHAIN_ID, wallet: address, waitingOn });
  const holdRef = useRef(hold);
  useEffect(() => { holdRef.current = hold; });
  /** Set right before a swap goes to the wallet (useSwapHold's `sender`): notes the hash it returns. */
  const noteSentRef = useRef<((sent: string) => void) | null>(null);
  // At hook level, so the hash is noted even when the page was left while the wallet was asking.
  const { writeContract } = useWriteContract({ mutation: { onSuccess: (sent) => noteSentRef.current?.(sent) } });
  /** The hashes this hook's own receipt waits are on: the hold does not look those up meanwhile. */
  const waitsRef = useRef<Map<string, () => void>>(new Map());
  const endWait = useCallback((hash: string) => {
    waitsRef.current.get(hash)?.();
    waitsRef.current.delete(hash);
    setWaitingOn((on) => (on === hash ? null : on));
  }, []);

  /** Returns true if a non-stale execution record exists for this orderId. */
  const isExecuting = useCallback((orderId: string): boolean => {
    const rec = executingRef.current.get(orderId);
    if (!rec) return false;
    if (Date.now() - rec.submittedAt > EXECUTION_TTL_MS) {
      executingRef.current.delete(orderId);
      return false;
    }
    return true;
  }, []);

  useEffect(() => {
    if (!address) { setOrders([]); ordersRef.current = []; return; }
    const reload = () => {
      const loaded = loadOrders(address);
      setOrders(loaded);
      ordersRef.current = loaded;
    };
    reload();
    requestNotificationPermission();
    // Another tab wrote this wallet's orders: take its copy. The browser fires
    // `storage` in every OTHER tab once the write has landed there, so a reload
    // here reads it. (key null = storage was cleared.) Not while this tab's own
    // writes fail: storage lacks its orders then, and a reload would drop them.
    const key = getStorageKey(address);
    const onStorage = (e: StorageEvent) => {
      if (storageHoldsListRef.current && (e.key === key || e.key === null)) reload();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [address]);

  useEffect(() => { ordersRef.current = orders; }, [orders]);

  /**
   * Every write is a change applied to what storage holds NOW, never this tab's
   * list saved whole. Another tab keeps its own list, and saving a stale copy
   * put an order that tab had already filled back to 'active', where the next
   * poll fired it again, and brought back orders it had cancelled. Storage is
   * also what a write has to reach: the receipt waiter can outlive the
   * component (viem waits up to 180s), and a functional setState on an
   * unmounted component never runs. This tab's list gets the same change rather
   * than storage's copy, so a receipt that lands after the wallet switched
   * accounts changes nothing on screen.
   */
  const updateOrders = useCallback((change: (list: LimitOrder[]) => LimitOrder[]) => {
    if (!address) return;
    storageHoldsListRef.current = saveOrders(address, change(loadOrders(address)));
    ordersRef.current = change(ordersRef.current);
    setOrders(change);
  }, [address]);

  const patchOrder = useCallback((id: string, patch: (o: LimitOrder) => LimitOrder) => {
    updateOrders(list => list.map(o => (o.id === id ? patch(o) : o)));
  }, [updateOrders]);

  const createOrder = useCallback((order: Omit<LimitOrder, 'id' | 'createdAt' | 'status'>) => {
    if (!address) return;
    // Input validation
    const amt = parseFloat(order.amount);
    if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_AMOUNT) {
      toast.error('Invalid order amount.');
      return;
    }
    const tp = parseFloat(order.targetPrice);
    if (!Number.isFinite(tp) || tp <= 0) {
      toast.error('Invalid target price.');
      return;
    }
    const activeCount = orders.filter(o => o.status === 'active' || o.status === 'executing').length;
    if (activeCount >= MAX_ORDERS) {
      toast.error(`Maximum ${MAX_ORDERS} active orders allowed.`);
      return;
    }
    const newOrder: LimitOrder = {
      ...order,
      expiresAt: order.expiresAt || Date.now() + DEFAULT_EXPIRY_MS,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: Date.now(),
      status: 'active',
    };
    updateOrders(list => [newOrder, ...list]);
  }, [address, orders, updateOrders]);

  const cancelOrder = useCallback((id: string) => {
    if (!address) return;
    updateOrders(list => list.filter(o => o.id !== id));
  }, [address, updateOrders]);

  /**
   * Settle a sent order from a receipt we READ. Keyed on the hash, so the live
   * waiter and a later re-read of the same receipt settle it once. A swap the
   * wallet replaced (a cancel, or another call at its nonce) never ran, so the
   * order goes back to active. A speed-up filled it, and the order keeps the hash
   * that mined: the one it was sent with never will.
   */
  const settleOrder = useCallback((
    id: string,
    hash: `0x${string}`,
    outcome: Exclude<DirectReceiptOutcome<unknown>, { kind: 'unreadable' }>,
  ) => {
    executingRef.current.delete(id); // terminal — drop tracking
    settlePendingSwap(hash);
    endWait(hash);
    // While this tab's writes are not landing, its orders are not in storage.
    const held = storageHoldsListRef.current && address ? loadOrders(address) : ordersRef.current;
    const current = held.find(o => o.id === id);
    if (current?.status === 'executing' && current.txHash === hash) {
      const mined = outcome.kind === 'success' ? outcome.replacement?.hash ?? hash : undefined;
      patchOrder(id, o => (mined
        ? { ...o, status: 'filled' as const, txHash: mined }
        : { ...o, status: 'active' as const, txHash: undefined }));
      if (outcome.kind === 'success') toast.success('Limit order confirmed on-chain!');
      else if (outcome.kind === 'reverted') toast.error('Limit order transaction reverted on-chain.');
      else surfaceReceiptNotice(toast, outcome, { hash, chainId: CHAIN_ID, repeatCost: REPEAT_COST });
    }
    releaseTabLock(id);
  }, [address, patchOrder, endWait]);

  const revertOrderStatus = useCallback((orderId: string) => {
    executingRef.current.delete(orderId);
    releaseTabLock(orderId);
    patchOrder(orderId, o => ({ ...o, status: 'active' as const }));
  }, [patchOrder]);

  const waitForReceipt = useCallback(async (hash: `0x${string}`, orderId: string) => {
    if (!publicClient) return;
    const outcome = await waitForReceiptOutcome(publicClient, hash);
    if (outcome.kind === 'unreadable') {
      // viem RETURNS a reverted receipt, so this only means we could not read one:
      // nothing is known about the swap. It is not a failure, and the order stays
      // 'executing' with its txHash, which the poller never fires; it re-reads the
      // hash instead. "Failed" here used to put the order back to 'active', and the
      // next poll swapped a second time.
      executingRef.current.delete(orderId);
      releaseTabLock(orderId);
      endWait(hash); // the hold keeps looking for it
      surfaceReceiptNotice(toast, outcome, { hash, chainId: CHAIN_ID, repeatCost: REPEAT_COST });
      if (import.meta.env.DEV) console.error('Limit order receipt wait error:', outcome.error);
      return;
    }
    settleOrder(orderId, hash, outcome);
  }, [publicClient, settleOrder, endWait]);

  /** Re-read the receipt of an order sent earlier. Still unreadable: keep waiting. */
  const recheckSent = useCallback((id: string, hash: `0x${string}`) => {
    if (!publicClient) return;
    void readReceiptOutcome(publicClient, hash).then((outcome) => {
      // Still unreadable: keep waiting; the warning already said so.
      if (outcome.kind !== 'unreadable') settleOrder(id, hash, outcome);
    });
  }, [publicClient, settleOrder]);

  const executeOrder = useCallback(async (order: LimitOrder) => {
    if (!address || !writeContract || !publicClient) return;
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    if (isExecuting(order.id)) return;
    // Another trade this wallet sent is not answered: the order stays active and goes on a later poll.
    if (holdRef.current.holdsNow()) { sayHeld(holdRef.current); return; }
    // This tab's copy can be stale: another tab may have sent, filled or
    // cancelled the order since, and the lock only covers the moment of sending
    // (it is released on every outcome, and goes stale after 60s in a wallet
    // prompt). Storage is the copy every tab writes, so fire only an order it
    // still holds as active, and otherwise take its copy.
    const stored = loadOrders(address);
    if (storageHoldsListRef.current && stored.find(o => o.id === order.id)?.status !== 'active') {
      ordersRef.current = stored;
      setOrders(stored);
      return;
    }
    if (!claimTabLock(order.id)) return;
    executingRef.current.set(order.id, { txHash: null, submittedAt: Date.now() });
    // Through storage, not a functional update: the txHash written at submission
    // and the settle check both read this status back from storage.
    patchOrder(order.id, o => ({ ...o, status: 'executing' as const }));

    const path = buildPath(order.fromToken, order.toToken);
    const parsedAmount = parseUnits(order.amount, order.fromToken.decimals);
    if (parsedAmount === 0n) { revertOrderStatus(order.id); return; }
    const deadlineTs = BigInt(Math.floor(Date.now() / 1000) + 300);

    // AUDIT FIX FE-HIGH-5: Compute minOut from BOTH the user's target AND the
    // live on-chain price, then take the lesser. Pre-fix only used the target
    // — sandwich got a 5% margin off a stale anchor, and absurd targets
    // produced unsatisfiable minOut that wasted gas on guaranteed reverts.
    const targetPriceNum = parseFloat(order.targetPrice);
    const amountNum = parseFloat(order.amount);
    if (!Number.isFinite(targetPriceNum) || targetPriceNum <= 0 || !Number.isFinite(amountNum) || amountNum <= 0) {
      revertOrderStatus(order.id);
      return;
    }
    // Use BigInt math to avoid floating-point precision loss on large values.
    // Scale both values by 1e12, multiply together with token decimals, then divide by 1e24 once.
    const PRECISION = 1000000000000n; // 1e12
    const targetPriceScaled = BigInt(Math.round(targetPriceNum * 1e12));
    const amountScaled = BigInt(Math.round(amountNum * 1e12));
    const targetExpectedOut = (targetPriceScaled * amountScaled * (10n ** BigInt(order.toToken.decimals))) / (PRECISION * PRECISION);

    // AUDIT FIX FE-HIGH-5: re-quote on-chain immediately before execute so we
    // sign against the price the AMM actually has, not the price we hoped it
    // had at last poll. Mirrors the readContract pattern used in useDCA.ts.
    // It executes only on our pool, so only with the venue's cut on along the path (lib/evm/venueCut.ts).
    const cut = await readRouteCut(publicClient, TEGRIDY_FACTORY_ADDRESS, path);
    if (cut !== 'on') {
      toast.error(cut === 'off'
        ? 'Limit order: our pool for this pair does not pay the venue its cut yet. Not executed.'
        : 'Limit order: could not read our pool for this pair. Will retry next tick.');
      revertOrderStatus(order.id);
      return;
    }
    let onChainOut = 0n;
    try {
      // F188: this swap EXECUTES through SwapFeeRouter on the native Tegridy
      // pool, so the execute-time quote MUST come from the native router
      // (TegridyRouter), not Uniswap. A Uniswap-priced minOut sent to the native
      // pool is mispriced and reverts. (The trigger poller below still tracks the
      // Uniswap/market price for the user's target condition.)
      const result = await readWithTimeout(
        publicClient.readContract({
          address: TEGRIDY_ROUTER_ADDRESS,
          abi: TEGRIDY_ROUTER_ABI,
          functionName: 'getAmountsOut',
          args: [parsedAmount, path],
        }),
        RPC_TIMEOUT_MS,
        `limit-order execute ${order.fromToken.symbol}→${order.toToken.symbol}`,
      );
      const amountsOut = result as bigint[];
      onChainOut = amountsOut[amountsOut.length - 1] ?? 0n;
    } catch {
      toast.error('Limit order: could not refresh on-chain price. Will retry next tick.');
      revertOrderStatus(order.id);
      return;
    }
    if (onChainOut === 0n) {
      toast.error('Limit order: on-chain quote returned zero. Aborting.');
      revertOrderStatus(order.id);
      return;
    }
    // FILL SAFETY (2026-07-24, resolveLimitFill): this order triggered on the
    // Uniswap/market price but executes on the thin native pool. Floor minOut at
    // the user's TARGET (haircut by the same fee + slippage the native pool
    // imposes) and ABORT rather than underfill when the native pool can't honor
    // that floor right now. Replaces the old min(target, nativeQuote) that
    // silently filled below target, and the coarse 2× stale-target gate.
    const { minOut, abort } = resolveLimitFill(targetExpectedOut, onChainOut, MAX_FEE_BPS, SLIPPAGE_BPS);
    if (abort) {
      toast.error('Limit order: the execution pool is below your target right now — refresh and re-create the order.');
      revertOrderStatus(order.id);
      return;
    }

    sendNotification(
      'Limit Order Triggered',
      `Target price reached! Swapping ${order.amount} ${order.fromToken.symbol} → ${order.toToken.symbol}`
    );
    toast.info(`Limit order triggered: ${order.amount} ${order.fromToken.symbol} → ${order.toToken.symbol}`, {
      description: 'Please approve the transaction in your wallet.',
    });

    const isFromNative = order.fromToken.isNative || order.fromToken.address.toLowerCase() === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

    // Check ERC-20 allowance before attempting swap (non-native tokens only)
    if (!isFromNative) {
      try {
        const allowance = await publicClient.readContract({
          address: order.fromToken.address as `0x${string}`,
          abi: ERC20_ABI,
          functionName: 'allowance',
          args: [address, SWAP_FEE_ROUTER_ADDRESS],
        }) as bigint;
        if (allowance < parsedAmount) {
          toast.error(`Limit order: Insufficient ${order.fromToken.symbol} approval. Please approve the token first.`);
          revertOrderStatus(order.id);
          return;
        }
      } catch {
        toast.error(`Limit order: Could not check ${order.fromToken.symbol} allowance.`);
        revertOrderStatus(order.id);
        return;
      }
    }

    // The price reads and the wallet prompt take their time: asked again right before it.
    if (holdRef.current.holdsNow()) {
      revertOrderStatus(order.id);
      sayHeld(holdRef.current);
      return;
    }
    noteSentRef.current = holdRef.current.sender(`Limit order: ${order.amount} ${order.fromToken.symbol} for ${order.toToken.symbol}`, { other: true });

    const onTxSubmitted = (hash: `0x${string}`) => {
      endWait(hash);
      waitsRef.current.set(hash, waitOnSwap(hash));
      setWaitingOn(hash);
      // R042 HIGH-5: back-fill the txHash on the execution record.
      const rec = executingRef.current.get(order.id);
      if (rec) rec.txHash = hash;
      // Recorded before anything waits on it, so an unread receipt, a reload or
      // leaving the page still leaves a hash to settle this order by.
      patchOrder(order.id, o => ({ ...o, txHash: hash }));
      toast.info('Limit order submitted, waiting for on-chain confirmation...');
      waitForReceipt(hash, order.id);
    };
    const onTxError = (err: Error) => {
      revertOrderStatus(order.id);
      const msg = (err as Error & { shortMessage?: string }).shortMessage || err.message || 'Transaction rejected';
      toast.error(`Limit order failed: ${msg}`);
    };

    try {
      if (isFromNative) {
        writeContract({
          chainId: CHAIN_ID,
          address: SWAP_FEE_ROUTER_ADDRESS,
          abi: SWAP_FEE_ROUTER_ABI,
          functionName: 'swapExactETHForTokens',
          args: [minOut, path, address, deadlineTs, MAX_FEE_BPS],
          value: parsedAmount,
        }, {
          onSuccess: onTxSubmitted,
          onError: onTxError,
        });
      } else if (order.toToken.isNative) {
        writeContract({
          chainId: CHAIN_ID,
          address: SWAP_FEE_ROUTER_ADDRESS,
          abi: SWAP_FEE_ROUTER_ABI,
          functionName: 'swapExactTokensForETH',
          args: [parsedAmount, minOut, path, address, deadlineTs, MAX_FEE_BPS],
        }, {
          onSuccess: onTxSubmitted,
          onError: onTxError,
        });
      } else {
        writeContract({
          chainId: CHAIN_ID,
          address: SWAP_FEE_ROUTER_ADDRESS,
          abi: SWAP_FEE_ROUTER_ABI,
          functionName: 'swapExactTokensForTokens',
          args: [parsedAmount, minOut, path, address, deadlineTs, MAX_FEE_BPS],
        }, {
          onSuccess: onTxSubmitted,
          onError: onTxError,
        });
      }
    } catch {
      revertOrderStatus(order.id);
    }
  }, [address, chainId, writeContract, publicClient, patchOrder, revertOrderStatus, waitForReceipt, isExecuting, endWait]);

  // Price polling: check active orders against on-chain price
  useEffect(() => {
    if (!address || !publicClient) return;

    let isChecking = false;

    const checkPrices = async () => {
      if (isChecking) return; // prevent overlapping async calls
      isChecking = true;

      try {
        const currentOrders = ordersRef.current;
        const now = Date.now();

        // Expire stale orders
        const isDue = (o: LimitOrder) => o.status === 'active' && o.expiresAt < now;
        if (currentOrders.some(isDue)) {
          updateOrders(list => list.map(o => (isDue(o) ? { ...o, status: 'expired' as const } : o)));
        }

        // An order already sent is never fired again from here. If its live
        // waiter gave up, re-read its receipt instead.
        for (const o of currentOrders) {
          if (o.status === 'executing' && o.txHash && !isExecuting(o.id)) recheckSent(o.id, o.txHash);
        }

        const activeList = currentOrders.filter(
          o => o.status === 'active' && o.expiresAt > now
        );
        if (activeList.length === 0) return;

        for (const order of activeList) {
          if (isExecuting(order.id)) continue;

          const path = buildPath(order.fromToken, order.toToken);
          const parsedAmount = parseUnits(order.amount, order.fromToken.decimals);
          if (parsedAmount === 0n) continue;

          try {
            const result = await readWithTimeout(
              publicClient.readContract({
                address: UNISWAP_V2_ROUTER,
                abi: UNISWAP_V2_ROUTER_ABI,
                functionName: 'getAmountsOut',
                args: [parsedAmount, path],
              }),
              RPC_TIMEOUT_MS,
              `limit-order ${order.fromToken.symbol}→${order.toToken.symbol}`,
            );
            const amountsOut = result as bigint[];
            const outputAmount = amountsOut[amountsOut.length - 1] ?? 0n;
            // NOTE: Number() precision risk for very large values (>2^53); acceptable for price comparison heuristic
            const currentPrice = Number(formatUnits(outputAmount, order.toToken.decimals)) / Number(order.amount);
            const targetPriceNum = parseFloat(order.targetPrice);

            if (targetPriceNum > 0 && currentPrice >= targetPriceNum) {
              executeOrder(order);
            }
          } catch (err) {
            console.error(`Limit order price poll failed for ${order.fromToken.symbol} → ${order.toToken.symbol}:`, err);
          }
        }
      } finally {
        isChecking = false;
      }
    };

    checkPrices();
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      checkPrices();
    }, PRICE_POLL_INTERVAL);
    return () => {
      clearInterval(timer);
      // R042 HIGH-5: do NOT clear() — that would flush in-flight tx tracking
      // on every re-render (chainId switch, address swap, executeOrder
      // regen) and let the next 15s tick re-fire writeContract for the
      // same order. Entries are removed only on terminal outcomes
      // (markFilled / revertOrderStatus) or 5-minute TTL expiry.
    };
  }, [address, publicClient, updateOrders, executeOrder, isExecuting, recheckSent]);

  const activeOrders = orders.filter(o => o.status === 'active' || o.status === 'executing');
  const pastOrders = orders.filter(o => o.status === 'expired' || o.status === 'filled');

  return { orders, activeOrders, pastOrders, createOrder, cancelOrder, hold };
}
