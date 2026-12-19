import { useState, useEffect, useCallback, useRef } from 'react';
import { notificationPermission, requestWebNotificationPermission, showNotification } from '../lib/alerts/webNotification';
import { useAccount, useWriteContract, usePublicClient, useChainId } from 'wagmi';
import { parseUnits } from 'viem';
import { toast } from 'sonner';
import { SWAP_FEE_ROUTER_ABI, TEGRIDY_ROUTER_ABI, UNISWAP_V2_ROUTER_ABI, ERC20_ABI } from '../lib/contracts';
import { SWAP_FEE_ROUTER_ADDRESS, TEGRIDY_FACTORY_ADDRESS, TEGRIDY_ROUTER_ADDRESS, UNISWAP_V2_ROUTER, WETH_ADDRESS, CHAIN_ID } from '../lib/constants';
import { readRouteCut } from '../lib/evm/venueCut';
import { selectOnChainVenue } from '../lib/venueSelect';
import { isValidAddress as isValidTokenAddress } from '../lib/tokenList';
import { readReceiptOutcome, surfaceReceiptNotice, waitForReceiptOutcome, type DirectReceiptOutcome } from '../lib/txErrors';
import { settlePendingSwap, waitOnSwap } from '../lib/evm/pendingSwap';
import { useSwapHold, type SwapHold } from './useSwapHold';

const DCA_CHANNEL = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('tegridy_dca_sync') : null;

// R042 MED-6: dedicated cross-tab lock channel. The localStorage TTL alone
// is racey under hardware-wallet sign latency >20s; broadcasting claim/release
// closes the window between "lock expired in localStorage" and "another tab
// claimed but hasn't yet hit setItem".
const DCA_LOCK_CHANNEL = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('tegridy-dca-lock')
  : null;
const TAB_ID = (typeof crypto !== 'undefined' && crypto.randomUUID)
  ? crypto.randomUUID()
  : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const REMOTE_CLAIM_WINDOW_MS = 20_000;

export interface DCASchedule {
  id: string;
  fromToken: { symbol: string; address: string; decimals: number; isNative?: boolean };
  toToken: { symbol: string; address: string; decimals: number; isNative?: boolean };
  amountPerSwap: string;
  interval: 'daily' | 'weekly' | 'biweekly' | 'monthly';
  totalSwaps: number;
  completedSwaps: number;
  createdAt: number;
  lastSwapAt: number;
  status: 'active' | 'paused' | 'completed';
  /**
   * AUDIT FIX FE-HIGH-4: per-schedule slippage tolerance in basis points,
   * bounded to [MIN_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS]. Pre-fix this was a
   * hard-coded 5% (500 bps) — every scheduled swap was a sandwich-attack
   * sitting duck with no user knob to tighten it. Persisted alongside the
   * schedule so each user choice survives reloads. Optional in the type so
   * pre-fix payloads still validate; runtime falls back to DEFAULT_SLIPPAGE_BPS.
   */
  slippageBps?: number;
  /**
   * The swap this schedule sent whose receipt has not been read yet. Set when the
   * wallet hands back the hash, cleared only when a receipt is read. While it is
   * set the schedule never runs on its own: if we could not read the receipt,
   * nothing is known about the swap, and running again could swap twice for one
   * interval. The poller keeps re-reading it until it settles.
   */
  pendingTx?: `0x${string}`;
}

interface StoragePayload {
  version: number;
  schedules: DCASchedule[];
}

const STORAGE_VERSION = 1;
const POLL_INTERVAL = 30_000;
// AUDIT FIX FE-HIGH-4: legacy hard-coded 5% replaced with per-schedule
// slippage validated at create-time and clamped at execute-time. 50 bps
// (0.5%) default is the same number the swap UI defaults to; 300 bps (3%)
// upper bound stops accidental "20% slippage" foot-guns and is well above
// the practical sandwich envelope for any token a DCA flow would touch.
export const DEFAULT_SLIPPAGE_BPS = 50;
export const MIN_SLIPPAGE_BPS = 10;   // 0.1%
export const MAX_SLIPPAGE_BPS = 300;  // 3.0%
const MAX_FEE_BPS = 100n; // 1% max fee tolerance for SwapFeeRouter
const MAX_SCHEDULES = 20;
const MAX_AMOUNT_ETH = 100; // sanity cap per-swap
const MAX_TOTAL_SWAPS = 365;

/**
 * AUDIT FIX FE-HIGH-4: clamp helper used both at validation (createSchedule)
 * and at execution (executeDCASwap → minOut). Backward-compat: a missing or
 * 0 `slippageBps` on a pre-fix schedule resolves to DEFAULT_SLIPPAGE_BPS.
 */
function clampSlippageBps(raw: number | undefined): number {
  if (raw === undefined || raw === 0 || !Number.isFinite(raw)) return DEFAULT_SLIPPAGE_BPS;
  return Math.max(MIN_SLIPPAGE_BPS, Math.min(MAX_SLIPPAGE_BPS, Math.floor(raw)));
}

// Multi-tab mutex: prevent duplicate DCA execution across browser tabs.
// Uses BroadcastChannel to claim a lock before executing — if another tab
// already claimed it, this tab skips the execution.
// BroadcastChannel mutex name — used by claimTabLock below
// const DCA_CHANNEL_NAME = 'tegridy_dca_mutex';

// AUDIT DCA-LOCK: shortened from 60s → 20s. A crashed tab used to leave
// the lock orphaned for a full minute; 20s is still well above any
// realistic tx-signing round-trip (wallet sign → broadcast → first
// confirmation on a fast block) and refreshed inline during long ops
// via `refreshTabLock` below. Explicit tab-close also releases via the
// window-level beforeunload hook in the main hook body.
const LOCK_TTL_MS = 20_000;

function claimTabLock(scheduleId: string): boolean {
  try {
    const key = `tegridy_dca_lock_${scheduleId}`;
    const now = Date.now();
    const existing = localStorage.getItem(key);
    if (existing) {
      const lockTime = parseInt(existing, 10);
      if (now - lockTime < LOCK_TTL_MS) return false;
    }
    localStorage.setItem(key, String(now));
    return true;
  } catch {
    return true; // If localStorage fails, allow execution
  }
}

/** Bump the lock timestamp during a long operation so it doesn't expire
 *  mid-tx while the wallet is waiting for user signature. */
function refreshTabLock(scheduleId: string) {
  try {
    localStorage.setItem(`tegridy_dca_lock_${scheduleId}`, String(Date.now()));
  } catch { /* ignore */ }
}

function releaseTabLock(scheduleId: string) {
  try { localStorage.removeItem(`tegridy_dca_lock_${scheduleId}`); } catch { /* ignore */ }
}

// R042 MED-6: broadcast lock claim/release across tabs.
type LockMsg = { type: 'lock_claim' | 'lock_release'; scheduleId: string; tabId: string; ts: number };
function broadcastLockMsg(msg: LockMsg) {
  try { DCA_LOCK_CHANNEL?.postMessage(msg); } catch { /* ignore */ }
}

const INTERVAL_MS: Record<string, number> = {
  daily: 86400000,
  weekly: 604800000,
  biweekly: 1209600000,
  monthly: 2592000000,
};

// AUDIT FIX D-FE-L1: chain-scope storage so a DCA schedule defined on Sepolia/test
// can't be read on mainnet (and vice-versa). Pre-fix, schedules survived a chain
// switch — the per-execute `chainId !== CHAIN_ID` guard prevented the writeContract
// from firing, but the schedule itself remained interpretable on whatever chain
// the user later landed on.
function getStorageKey(address: string) {
  return `tegridy_dca_v${STORAGE_VERSION}_${CHAIN_ID}_${address.toLowerCase()}`;
}

const VALID_INTERVALS = new Set(['daily', 'weekly', 'biweekly', 'monthly']);
const VALID_STATUSES = new Set(['active', 'paused', 'completed']);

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

function isValidSchedule(s: unknown): s is DCASchedule {
  if (!s || typeof s !== 'object') return false;
  const o = s as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 100) return false;
  if (typeof o.amountPerSwap !== 'string') return false;
  const amt = parseFloat(o.amountPerSwap as string);
  if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_AMOUNT_ETH) return false;
  if (typeof o.interval !== 'string' || !VALID_INTERVALS.has(o.interval as string)) return false;
  if (typeof o.totalSwaps !== 'number' || !Number.isInteger(o.totalSwaps) || o.totalSwaps < 1 || o.totalSwaps > MAX_TOTAL_SWAPS) return false;
  if (typeof o.completedSwaps !== 'number' || !Number.isInteger(o.completedSwaps) || o.completedSwaps < 0) return false;
  if (typeof o.createdAt !== 'number' || o.createdAt <= 0) return false;
  if (typeof o.lastSwapAt !== 'number' || o.lastSwapAt < 0) return false;
  if (typeof o.status !== 'string' || !VALID_STATUSES.has(o.status as string)) return false;
  if (!isValidTokenObj(o.fromToken) || !isValidTokenObj(o.toToken)) return false;
  // AUDIT FIX FE-HIGH-4: optional slippage. Pre-fix payloads omit this and the
  // execute path falls back to DEFAULT_SLIPPAGE_BPS via clampSlippageBps.
  // If present it must be a finite integer; out-of-range values get clamped at
  // execution rather than rejecting the whole schedule.
  if (o.slippageBps !== undefined &&
      (typeof o.slippageBps !== 'number' || !Number.isInteger(o.slippageBps) || o.slippageBps < 0 || o.slippageBps > 10_000)) {
    return false;
  }
  if (o.pendingTx !== undefined && (typeof o.pendingTx !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(o.pendingTx))) {
    return false;
  }
  return true;
}

function loadSchedules(address: string): DCASchedule[] {
  try {
    const raw = localStorage.getItem(getStorageKey(address));
    if (!raw) return [];
    const parsed: StoragePayload = JSON.parse(raw);
    if (parsed.version !== STORAGE_VERSION || !Array.isArray(parsed.schedules)) return [];
    return parsed.schedules.filter(isValidSchedule);
  } catch {
    return [];
  }
}

/** False when the write did not land (storage full or blocked). */
function saveSchedules(address: string, schedules: DCASchedule[]): boolean {
  try {
    const payload: StoragePayload = { version: STORAGE_VERSION, schedules };
    localStorage.setItem(getStorageKey(address), JSON.stringify(payload));
  } catch {
    return false;
  }
  try { DCA_CHANNEL?.postMessage({ type: 'dca_updated', address }); } catch { /* the write landed; only the nudge to other tabs failed */ }
  return true;
}

/** What to say about sending a schedule's swap again, if the one we could not read landed. */
/** One line, however many polls find it held. */
const HELD_OPTIONS = { id: 'dca-held', description: 'It sends once that one is confirmed or failed.' } as const;
/** Once per hold, not on every poll, in the same word the notice uses. */
function sayHeld(hold: SwapHold): void {
  if (hold.tellOnce()) toast.info(`A DCA swap is waiting for your earlier ${hold.nounNow()}`, HELD_OPTIONS);
}
const REPEAT_COST = 'swapping again buys a second time for this interval. This schedule waits until it can read the result.';

function buildPath(fromToken: DCASchedule['fromToken'], toToken: DCASchedule['toToken']): `0x${string}`[] {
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
  void showNotification(title, body, `dca:${title}`);
}

function requestNotificationPermission() {
  // User-gesture-adjacent and permission-gated inside the helper. Kept here
  // because this hook asks once when a wallet's schedules load, which is a
  // reasonable moment; the alerts surface asks from its own button instead.
  if (notificationPermission() === 'default') void requestWebNotificationPermission();
}


export function useDCA() {
  const chainId = useChainId();
  const { address } = useAccount();
  const publicClient = usePublicClient({ chainId: CHAIN_ID });
  const [schedules, setSchedules] = useState<DCASchedule[]>([]);
  const schedulesRef = useRef<DCASchedule[]>([]);
  const executingRef = useRef<Set<string>>(new Set());
  // False while this tab's writes are not landing (storage full or blocked). Its
  // schedules then live in this tab only, so storage says nothing about them: a
  // swap is settled from this tab's own list, and another tab's write is not taken
  // over it (#629's rule for limit orders).
  const storageHoldsListRef = useRef(true);
  // A swap this wallet sent that is not answered holds every trade it could send next, DCA slices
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

  useEffect(() => {
    if (!address) { setSchedules([]); schedulesRef.current = []; return; }
    const loaded = loadSchedules(address);
    setSchedules(loaded);
    schedulesRef.current = loaded;
    requestNotificationPermission();
  }, [address]);

  // Cross-tab sync: reload schedules when another tab updates them
  useEffect(() => {
    if (!DCA_CHANNEL || !address) return;
    const handler = (e: MessageEvent) => {
      // Not while this tab's own writes fail: storage lacks its swap in flight then,
      // and taking storage's copy would make that schedule due again.
      if (!storageHoldsListRef.current) return;
      if (e.data?.type === 'dca_updated' && e.data?.address?.toLowerCase() === address.toLowerCase()) {
        setSchedules(loadSchedules(address));
      }
    };
    DCA_CHANNEL.addEventListener('message', handler);
    return () => DCA_CHANNEL.removeEventListener('message', handler);
  }, [address]);

  // R042 MED-6: subscribe to peer claim/release messages on the dedicated
  // lock channel; record claims so we can reject our own claim if a peer
  // beat us within the window.
  const remoteClaimsRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!DCA_LOCK_CHANNEL) return;
    const handler = (e: MessageEvent<LockMsg>) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.tabId === TAB_ID) return; // ignore our own broadcasts
      if (msg.type === 'lock_claim') {
        remoteClaimsRef.current.set(msg.scheduleId, msg.ts);
      } else if (msg.type === 'lock_release') {
        remoteClaimsRef.current.delete(msg.scheduleId);
      }
    };
    DCA_LOCK_CHANNEL.addEventListener('message', handler);
    return () => DCA_LOCK_CHANNEL.removeEventListener('message', handler);
  }, []);

  /** Combined claim: rejects if any peer broadcast a claim within the window,
   *  then claimTabLock, then broadcast our claim. */
  const claimWithBroadcast = useCallback((scheduleId: string): boolean => {
    const peerTs = remoteClaimsRef.current.get(scheduleId) ?? 0;
    if (peerTs > 0 && Date.now() - peerTs < REMOTE_CLAIM_WINDOW_MS) {
      return false;
    }
    if (!claimTabLock(scheduleId)) return false;
    broadcastLockMsg({ type: 'lock_claim', scheduleId, tabId: TAB_ID, ts: Date.now() });
    return true;
  }, []);

  const releaseWithBroadcast = useCallback((scheduleId: string) => {
    releaseTabLock(scheduleId);
    broadcastLockMsg({ type: 'lock_release', scheduleId, tabId: TAB_ID, ts: Date.now() });
  }, []);

  // AUDIT DCA-LOCK: release all currently-executing locks on explicit
  // tab close. beforeunload fires reliably for user-initiated navigation
  // + close; it does NOT fire on hard crashes (kill -9, power loss) —
  // for those the 20s TTL is the backstop. Together they collapse the
  // orphan window from "60s always" to "sub-second on close, 20s on crash."
  useEffect(() => {
    const onBeforeUnload = () => {
      executingRef.current.forEach((id) => {
        releaseTabLock(id);
        broadcastLockMsg({ type: 'lock_release', scheduleId: id, tabId: TAB_ID, ts: Date.now() });
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Keep ref in sync with state
  useEffect(() => { schedulesRef.current = schedules; }, [schedules]);

  const persist = useCallback((updated: DCASchedule[]) => {
    setSchedules(updated);
    schedulesRef.current = updated;
    if (address) storageHoldsListRef.current = saveSchedules(address, updated);
  }, [address]);

  const createSchedule = useCallback((schedule: Omit<DCASchedule, 'id' | 'createdAt' | 'lastSwapAt' | 'completedSwaps' | 'status'>) => {
    if (!address) return;
    // Input validation
    const amt = parseFloat(schedule.amountPerSwap);
    if (!Number.isFinite(amt) || amt <= 0 || amt > MAX_AMOUNT_ETH) {
      toast.error(`Amount must be between 0 and ${MAX_AMOUNT_ETH}`);
      return;
    }
    if (!Number.isInteger(schedule.totalSwaps) || schedule.totalSwaps < 1 || schedule.totalSwaps > MAX_TOTAL_SWAPS) {
      toast.error(`Total swaps must be between 1 and ${MAX_TOTAL_SWAPS}`);
      return;
    }
    // AUDIT FIX FE-HIGH-4: validate caller-supplied slippage and reject outright
    // (rather than silently clamping at this layer) when the user explicitly
    // passed a value outside [MIN, MAX]. UI binds the input to the same range,
    // so a reject here is a defensive backstop against a bypass.
    if (schedule.slippageBps !== undefined) {
      const sb = schedule.slippageBps;
      if (!Number.isFinite(sb) || !Number.isInteger(sb) || sb < MIN_SLIPPAGE_BPS || sb > MAX_SLIPPAGE_BPS) {
        toast.error(`Slippage must be between ${MIN_SLIPPAGE_BPS / 100}% and ${MAX_SLIPPAGE_BPS / 100}%`);
        return;
      }
    }
    const activeCount = schedules.filter(s => s.status === 'active' || s.status === 'paused').length;
    if (activeCount >= MAX_SCHEDULES) {
      toast.error(`Maximum ${MAX_SCHEDULES} active schedules allowed.`);
      return;
    }
    const newSchedule: DCASchedule = {
      ...schedule,
      // AUDIT FIX FE-HIGH-4: default into the persisted record so reads don't
      // need to remember to apply the fallback themselves.
      slippageBps: clampSlippageBps(schedule.slippageBps),
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: Date.now(),
      lastSwapAt: 0, // allow first swap to execute immediately
      completedSwaps: 0,
      status: 'active',
    };
    const updated = [newSchedule, ...schedules];
    persist(updated);
  }, [address, schedules, persist]);

  const cancelSchedule = useCallback((id: string) => {
    if (!address) return;
    persist(schedules.filter(s => s.id !== id));
  }, [address, schedules, persist]);

  const pauseSchedule = useCallback((id: string) => {
    if (!address) return;
    persist(schedules.map(s => s.id === id && s.status === 'active' ? { ...s, status: 'paused' as const } : s));
  }, [address, schedules, persist]);

  const resumeSchedule = useCallback((id: string) => {
    if (!address) return;
    persist(schedules.map(s => s.id === id && s.status === 'paused' ? { ...s, status: 'active' as const } : s));
  }, [address, schedules, persist]);

  /**
   * Apply one change to one schedule, in storage first. The receipt waiter can
   * outlive the component (viem waits up to 180s), and a functional setState on
   * an unmounted component never runs, so a write that has to survive leaving
   * the page cannot live only in React state. State gets the same change by id,
   * so a write that lands after the wallet switched accounts changes nothing on
   * screen.
   */
  const patchSchedule = useCallback((id: string, patch: (s: DCASchedule) => DCASchedule) => {
    if (!address) return;
    const apply = (list: DCASchedule[]) => list.map(s => (s.id === id ? patch(s) : s));
    storageHoldsListRef.current = saveSchedules(address, apply(loadSchedules(address)));
    schedulesRef.current = apply(schedulesRef.current);
    setSchedules(apply);
  }, [address]);

  /**
   * Settle a sent swap from a receipt we READ. Keyed on the hash, so the live
   * waiter, a later re-read and another tab reading the same receipt count it once.
   * A swap the wallet replaced (a cancel, or another call at its nonce) never ran,
   * so the schedule is released without counting it. A speed-up is the same swap.
   */
  const settleSwap = useCallback((
    id: string,
    hash: `0x${string}`,
    outcome: Exclude<DirectReceiptOutcome<unknown>, { kind: 'unreadable' }>,
  ) => {
    executingRef.current.delete(id);
    settlePendingSwap(hash);
    endWait(hash);
    // While this tab's writes are not landing, its schedules are not in storage.
    const held = storageHoldsListRef.current && address ? loadSchedules(address) : schedulesRef.current;
    if (held.find(s => s.id === id)?.pendingTx === hash) {
      patchSchedule(id, s => {
        if (outcome.kind !== 'success') return { ...s, pendingTx: undefined };
        const completed = s.completedSwaps + 1;
        return {
          ...s,
          pendingTx: undefined,
          completedSwaps: completed,
          lastSwapAt: Date.now(),
          status: completed >= s.totalSwaps ? 'completed' as const : s.status,
        };
      });
      if (outcome.kind === 'success') toast.success('DCA swap confirmed on-chain!');
      else if (outcome.kind === 'reverted') toast.error('DCA swap transaction reverted on-chain.');
      else surfaceReceiptNotice(toast, outcome, { hash, chainId: CHAIN_ID, repeatCost: REPEAT_COST });
    }
    releaseWithBroadcast(id);
  }, [address, patchSchedule, releaseWithBroadcast, endWait]);

  const waitForReceipt = useCallback(async (hash: `0x${string}`, scheduleId: string) => {
    if (!publicClient) return;
    const outcome = await waitForReceiptOutcome(publicClient, hash);
    if (outcome.kind === 'unreadable') {
      // viem RETURNS a reverted receipt, so this only means we could not read one:
      // nothing is known about the swap. It is not a failure, and the schedule
      // keeps its pendingTx, so it does not run again until a later read settles
      // it. "Failed" here used to release it, and the next poll swapped a second
      // time.
      executingRef.current.delete(scheduleId); releaseWithBroadcast(scheduleId);
      endWait(hash); // the hold keeps looking for it
      surfaceReceiptNotice(toast, outcome, { hash, chainId: CHAIN_ID, repeatCost: REPEAT_COST });
      if (import.meta.env.DEV) console.error('DCA receipt wait error:', outcome.error);
      return;
    }
    settleSwap(scheduleId, hash, outcome);
  }, [publicClient, settleSwap, releaseWithBroadcast, endWait]);

  /** Re-read the receipt of a swap sent earlier. Still unreadable: keep waiting. */
  const recheckPending = useCallback((id: string, hash: `0x${string}`) => {
    if (!publicClient) return;
    void readReceiptOutcome(publicClient, hash).then((outcome) => {
      // Still unreadable: keep waiting; the warning already said so.
      if (outcome.kind !== 'unreadable') settleSwap(id, hash, outcome);
    });
  }, [publicClient, settleSwap]);

  const executeDCASwap = useCallback(async (schedule: DCASchedule) => {
    if (!address || !writeContract || !publicClient) return;
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    if (executingRef.current.has(schedule.id)) return;
    // Another trade this wallet sent is not answered: the schedule stays due and goes on a later poll.
    if (holdRef.current.holdsNow()) { sayHeld(holdRef.current); return; }
    // Multi-tab mutex: skip if a peer broadcast OR localStorage lock claims it.
    if (!claimWithBroadcast(schedule.id)) return;
    executingRef.current.add(schedule.id);

    const path = buildPath(schedule.fromToken, schedule.toToken);
    const parsedAmount = parseUnits(schedule.amountPerSwap, schedule.fromToken.decimals);
    if (parsedAmount === 0n) { executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id); return; }
    const deadlineTs = BigInt(Math.floor(Date.now() / 1000) + 300);

    // Refresh the lock timestamp at each async boundary so a wallet that
    // sits on the signing prompt for >20s doesn't lose the lock to another
    // tab mid-flow. Shorter TTL + refreshes gives us the best of both
    // worlds: fast orphan recovery without accidentally stomping
    // legitimate slow signs.
    refreshTabLock(schedule.id);

    // Fetch on-chain quote and apply slippage tolerance.
    // AUDIT FIX FE-HIGH-4: per-schedule slippage (clamped to [MIN, MAX] bps) —
    // see clampSlippageBps. Pre-fix used a single hard-coded 5% for every
    // scheduled swap with no UI to tighten it.
    // No initialiser ON PURPOSE. Every path below either assigns minOut from a
    // quote or returns, so `0n` was already unreachable — but `0n` means "accept
    // any output", i.e. no slippage protection at all, so it is the worst
    // possible default for a value that reaches a swap. Leaving it undeclared
    // makes TypeScript's definite-assignment check the guard: a future branch
    // that forgets to set it is a compile error, not a silent zero floor.
    let minOut: bigint;
    let venue: 'tegridy' | 'uniswap' = 'tegridy';
    const slippageBps = BigInt(clampSlippageBps(schedule.slippageBps));
    // isFromNative gates both the approval path below AND whether we may shop
    // venues. An ETH-input swap needs NO ERC-20 approval, so it can route to the
    // better of the native pool / Uniswap freely (best-venue, 2026-07-24). A
    // token-input swap stays on the native pool, where the user's approval
    // already points (see the SwapFeeRouter allowance check below) — routing it
    // to Uniswap would need a second, separate approval this keeper can't assume.
    const isFromNative = schedule.fromToken.isNative || schedule.fromToken.address.toLowerCase() === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    try {
      // Native (TegridyRouter) quote — always taken. SwapFeeRouter deducts its
      // fee from the input, so downstream comparison/haircut nets it out by
      // MAX_FEE_BPS (conservative linear haircut — never under-shoots by AMM
      // concavity, the same basis useSwapQuote uses).
      // Our pool only with the venue's cut on along the path (lib/evm/venueCut.ts); else Uniswap or skip.
      const cut = await readRouteCut(publicClient, TEGRIDY_FACTORY_ADDRESS, path);
      const tegridyRes = cut !== 'on' ? null : await publicClient.readContract({
        address: TEGRIDY_ROUTER_ADDRESS, abi: TEGRIDY_ROUTER_ABI,
        functionName: 'getAmountsOut', args: [parsedAmount, path],
      }).catch(() => null);
      const tegridyOut = tegridyRes ? ((tegridyRes as bigint[]).at(-1) ?? 0n) : 0n;

      if (isFromNative) {
        // BEST-VENUE (ETH input only): also quote Uniswap and pick the winner
        // net of the native protocol fee — mirrors the Swap tab's route
        // selection so a scheduled buy is never worse than going direct to
        // Uniswap, and isn't stranded when the thin native pool is empty.
        const uniRes = await publicClient.readContract({
          address: UNISWAP_V2_ROUTER, abi: UNISWAP_V2_ROUTER_ABI,
          functionName: 'getAmountsOut', args: [parsedAmount, path],
        }).catch(() => null);
        const uniOut = uniRes ? ((uniRes as bigint[]).at(-1) ?? 0n) : 0n;
        if (tegridyOut <= 0n && uniOut <= 0n) {
          executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
          toast.error(`DCA: No liquidity to price ${schedule.fromToken.symbol} → ${schedule.toToken.symbol} yet. Swap skipped.`);
          return;
        }
        const choice = selectOnChainVenue(tegridyOut, uniOut, MAX_FEE_BPS, slippageBps);
        venue = choice.source;
        minOut = choice.minOut;
      } else {
        // Token input: native pool only (approval points at SwapFeeRouter).
        if (cut !== 'on') {
          executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
          toast.error(cut === 'off'
            ? `DCA: our ${schedule.fromToken.symbol} → ${schedule.toToken.symbol} pool does not pay the venue its cut yet. Swap skipped.`
            : `DCA: could not read our ${schedule.fromToken.symbol} → ${schedule.toToken.symbol} pool. Swap skipped.`);
          return;
        }
        if (tegridyOut <= 0n) {
          executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
          toast.error(`DCA: No native liquidity to price ${schedule.fromToken.symbol} → ${schedule.toToken.symbol} yet. Swap skipped.`);
          return;
        }
        const expectedAfterFee = (tegridyOut * (10000n - MAX_FEE_BPS)) / 10000n;
        minOut = expectedAfterFee - (expectedAfterFee * slippageBps / 10000n);
      }
    } catch {
      // If quote fails, do not proceed with 0 slippage -- abort
      executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
      toast.error(`DCA: Could not fetch price quote for ${schedule.fromToken.symbol} → ${schedule.toToken.symbol}. Swap skipped.`);
      return;
    }

    sendNotification(
      'DCA Swap Triggered',
      `Swapping ${schedule.amountPerSwap} ${schedule.fromToken.symbol} → ${schedule.toToken.symbol}`
    );
    toast.info(`DCA: Swapping ${schedule.amountPerSwap} ${schedule.fromToken.symbol} → ${schedule.toToken.symbol}`, {
      description: 'Please approve the transaction in your wallet.',
    });

    // Check ERC-20 allowance before attempting swap (non-native tokens only)
    if (!isFromNative) {
      try {
        const allowance = await publicClient.readContract({
          address: schedule.fromToken.address as `0x${string}`,
          abi: ERC20_ABI,
          functionName: 'allowance',
          args: [address, SWAP_FEE_ROUTER_ADDRESS],
        }) as bigint;
        if (allowance < parsedAmount) {
          executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
          toast.error(`DCA: Insufficient ${schedule.fromToken.symbol} approval for SwapFeeRouter. Please approve the token first.`);
          return;
        }
      } catch {
        executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
        toast.error(`DCA: Could not check ${schedule.fromToken.symbol} allowance. Swap skipped.`);
        return;
      }
    }

    // Second refresh before handing off to writeContract — between the
    // allowance read and the wallet popup the user may take a moment.
    refreshTabLock(schedule.id);

    // The quotes and the allowance read take their time: asked again right before the wallet.
    if (holdRef.current.holdsNow()) {
      executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
      sayHeld(holdRef.current);
      return;
    }
    noteSentRef.current = holdRef.current.sender(`DCA: ${schedule.amountPerSwap} ${schedule.fromToken.symbol} for ${schedule.toToken.symbol}`, { other: true });

    const onTxSubmitted = (hash: `0x${string}`) => {
      endWait(hash);
      waitsRef.current.set(hash, waitOnSwap(hash));
      setWaitingOn(hash);
      // Recorded before anything waits on it, so no later path (an unread
      // receipt, a reload, leaving the page) can find this schedule due again
      // while its swap is out.
      patchSchedule(schedule.id, s => ({ ...s, pendingTx: hash }));
      toast.info('DCA swap submitted, waiting for on-chain confirmation...');
      waitForReceipt(hash, schedule.id);
    };
    const onTxError = (err: Error) => {
      executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
      const msg = (err as Error & { shortMessage?: string }).shortMessage || err.message || 'Transaction rejected';
      toast.error(`DCA swap failed: ${msg}`);
    };

    try {
      if (isFromNative && venue === 'uniswap') {
        // Best-venue routing chose Uniswap: no protocol fee, no fee arg, and no
        // ERC-20 approval needed (ETH input). Uniswap's swapExactETHForTokens
        // signature has no maxFeeBps parameter.
        writeContract({
          chainId: CHAIN_ID,
          address: UNISWAP_V2_ROUTER,
          abi: UNISWAP_V2_ROUTER_ABI,
          functionName: 'swapExactETHForTokens',
          args: [minOut, path, address, deadlineTs],
          value: parsedAmount,
        }, {
          onSuccess: onTxSubmitted,
          onError: onTxError,
        });
      } else if (isFromNative) {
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
      } else if (schedule.toToken.isNative) {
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
      executingRef.current.delete(schedule.id); releaseWithBroadcast(schedule.id);
    }
  }, [address, chainId, writeContract, publicClient, patchSchedule, waitForReceipt, claimWithBroadcast, releaseWithBroadcast, endWait]);

  // Polling: check for due schedules and auto-execute
  useEffect(() => {
    if (!address) return;

    const checkDue = () => {
      const current = schedulesRef.current;
      const now = Date.now();
      for (const s of current) {
        if (s.pendingTx) {
          // Its last swap has no receipt yet. Never run it again from here:
          // re-read that receipt instead (the live waiter covers this tab).
          if (!executingRef.current.has(s.id)) recheckPending(s.id, s.pendingTx);
          continue;
        }
        if (s.status !== 'active') continue;
        if (s.completedSwaps >= s.totalSwaps) continue;
        if (executingRef.current.has(s.id)) continue;
        const intervalMs = INTERVAL_MS[s.interval] ?? INTERVAL_MS.daily ?? 86400000;
        if (now - s.lastSwapAt >= intervalMs) {
          executeDCASwap(s);
        }
      }
    };

    checkDue();
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      checkDue();
    }, POLL_INTERVAL);
    return () => {
      clearInterval(timer);
      executingRef.current.clear();
    };
  }, [address, executeDCASwap, recheckPending]);

  const dueSchedules = schedules.filter(s => {
    if (s.pendingTx) return false;
    if (s.status !== 'active') return false;
    if (s.completedSwaps >= s.totalSwaps) return false;
    const intervalMs = INTERVAL_MS[s.interval] ?? INTERVAL_MS.daily ?? 86400000;
    return Date.now() - s.lastSwapAt >= intervalMs;
  });

  const activeSchedules = schedules.filter(s => s.status === 'active' || s.status === 'paused');

  return {
    schedules,
    activeSchedules,
    dueSchedules,
    createSchedule,
    cancelSchedule,
    pauseSchedule,
    resumeSchedule,
    hold,
  };
}
