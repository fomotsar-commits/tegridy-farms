/**
 * Shared wagmi mock scaffolding for hook unit tests.
 *
 * Why this exists:
 *   Hook-level tests don't want to stand up a real WagmiConfig provider +
 *   viem transport for every spec. Instead we `vi.mock('wagmi', ...)` with
 *   a controllable surface, set per-test responses, and assert on what the
 *   hook does with them.
 *
 * Usage:
 *   // At the top of your test file — just import this module. The vi.mock
 *   // for `wagmi` is installed as a side effect at the top level (required
 *   // for Vitest hoisting to recognise it).
 *   import { wagmiMock } from '@/test-utils/wagmi-mocks';
 *   import { describe, it, expect, beforeEach } from 'vitest';
 *   import { useMyHook } from './useMyHook';
 *
 *   describe('useMyHook', () => {
 *     beforeEach(() => wagmiMock.reset());
 *     it('does the thing', () => {
 *       wagmiMock.setAccount({ address: '0xabc…', isConnected: true });
 *       wagmiMock.setReadResult({ functionName: 'balanceOf', result: 1000n });
 *       // render / call hook ...
 *     });
 *   });
 *
 * Design:
 *   - All state lives on `wagmiMock` so tests can manipulate between renders.
 *   - `useReadContract` / `useReadContracts` match by functionName and/or
 *     address; `addReadPredicate` supports fully custom matchers.
 *   - `useReadContracts` returns `status: 'failure'` when no stub matches so
 *     consuming hooks cleanly fall back to their defaults.
 *   - A read passed `query: { enabled: false }` is NOT answered, exactly as
 *     real wagmi does not answer it: `data` undefined, `isLoading` false. The
 *     mock used to answer it anyway, so no test could see an `enabled` gate.
 *   - `usePublicClient` returns what `setPublicClient` was given: undefined by
 *     default, the "no client" every hook already handles.
 *   - `useWriteContract` exposes a Vitest mock fn you can assert against to
 *     verify the hook's action functions actually call the right args.
 *   - `useWaitForTransactionReceipt` returns flags the test sets via
 *     `setWriteStatus`.
 */
import { useRef } from 'react';
import { vi } from 'vitest';

export type Address = `0x${string}`;

interface ReadStub {
  /** `args` is passed for useReadContract, so a predicate can answer one call's arguments. */
  match: (spec: { functionName?: string; address?: string; args?: readonly unknown[] }) => boolean;
  result: unknown;
  status?: 'success' | 'failure';
}

interface AccountState {
  address?: Address;
  isConnected: boolean;
}

interface WriteStatus {
  isPending: boolean;
  isConfirming: boolean;
  isSuccess: boolean;
  isTxError: boolean;
  hash?: Address;
  // Optional receipt details consumed by useTrackedTransactionReceipt (R044 H3).
  // At runtime wagmi attaches these via the receipt object; tests set them via
  // setWriteStatus and useWaitForTransactionReceipt passes them through.
  receiptStatus?: 'success' | 'reverted';
  blockNumber?: bigint;
  errorName?: string;
  /**
   * The receipt belongs to THIS hash, not `hash`: the wallet replaced the tx at
   * its nonce, and viem resolves the wait with the replacement's receipt.
   */
  receiptHash?: Address;
  /**
   * The RECEIPT wait failed with exactly this error, and the write did not. wagmi
   * throws a viem CallExecutionError for a reverted receipt and a viem read error
   * (TransactionReceiptNotFoundError, HttpRequestError…) when the receipt could not
   * be read; `isTxError` above cannot say which, and also fails the write.
   */
  receiptError?: unknown;
}

interface WagmiMockState {
  account: AccountState;
  reads: ReadStub[];
  writeStatus: WriteStatus;
  writeContractMock: ReturnType<typeof vi.fn>;
  chainId: number;
  answerDisabledReads: boolean;
  publicClient: unknown;
  /** What useBalance() reports as the native balance (wei), or undefined (unread). */
  nativeBalance: bigint | undefined;
  signTypedDataMock: ReturnType<typeof vi.fn>;
  /** The functionName of every useReadContract answer whose refetch() was called. */
  refetched: string[];
  /** The same refetches with the arguments each read was made with: whose balance was read again. */
  refetchedWith: { functionName: string; args?: readonly unknown[] }[];
  /** When set, refetch() waits on it: a re-read the test settles itself. `only` holds one functionName's. */
  refetchHold: { until: Promise<void>; only?: string } | null;
  /** When set, `isPending` and `data` are the last-pressed write hook's alone, as in wagmi; else every hook's. */
  pendingPerHook: boolean;
  lastWriter: object | null;
  /** When set, receipts are found on this chain alone. */
  receiptChain: number | undefined;
  /** Receipts set for one transaction, apart from the write's. */
  receipts: Map<string, Partial<WriteStatus>>;
  /** What the next `writeContractAsync` returns; unset, a promise its wallet settles (`writeSends`). */
  writeHold: Promise<Address> | null;
  /** The unheld `writeContractAsync` still open: the wallet sends it when a test gives the write its hash. */
  writeSends: ((hash: Address) => void) | null;
  /** When set, refetch() answers that its read did not come back. */
  refetchFails: boolean;
}

function defaultWriteStatus(): WriteStatus {
  return { isPending: false, isConfirming: false, isSuccess: false, isTxError: false };
}

function defaultState(): WagmiMockState {
  return {
    account: { isConnected: false },
    reads: [],
    writeStatus: defaultWriteStatus(),
    writeContractMock: vi.fn(),
    chainId: 1,
    answerDisabledReads: false,
    publicClient: undefined,
    nativeBalance: undefined,
    signTypedDataMock: vi.fn(),
    refetched: [],
    refetchedWith: [],
    refetchHold: null,
    pendingPerHook: false,
    lastWriter: null,
    receiptChain: undefined,
    receipts: new Map(),
    writeHold: null,
    writeSends: null,
    refetchFails: false,
  };
}

const state: WagmiMockState = defaultState();

export const wagmiMock = {
  reset() {
    const next = defaultState();
    state.account = next.account;
    state.reads = next.reads;
    state.writeStatus = next.writeStatus;
    state.writeContractMock.mockReset();
    state.chainId = next.chainId;
    state.answerDisabledReads = next.answerDisabledReads;
    state.publicClient = next.publicClient;
    state.nativeBalance = next.nativeBalance;
    state.signTypedDataMock.mockReset();
    state.refetched = next.refetched;
    state.refetchedWith = next.refetchedWith;
    state.refetchHold = next.refetchHold;
    state.pendingPerHook = next.pendingPerHook;
    state.lastWriter = next.lastWriter;
    state.receiptChain = next.receiptChain;
    state.receipts = next.receipts;
    state.writeHold = next.writeHold;
    state.writeSends = next.writeSends;
    state.refetchFails = next.refetchFails;
  },
  /** Receipts are found on `chainId` alone. A wait that names no chain asks the wallet's, as in wagmi. */
  onlyReceiptsOn(chainId: number) {
    state.receiptChain = chainId;
  },
  /** The receipt of `hash` alone, apart from the write's: a wait for that hash reads it. */
  setReceiptFor(hash: Address, partial: Partial<WriteStatus>) {
    state.receipts.set(hash.toLowerCase(), partial);
  },
  /** The next `writeContractAsync` settles when the test says: its wallet sends (`send`) or refuses. */
  holdWrite(): { send: (hash: Address) => void; refuse: (error: unknown) => void } {
    let send: (hash: Address) => void = () => {};
    let refuse: (error: unknown) => void = () => {};
    state.writeHold = new Promise<Address>((resolve, reject) => {
      send = resolve;
      refuse = reject;
    });
    return { send, refuse };
  },
  /** `isPending` and `data` follow the write hook last pressed, not every write hook on the page. */
  pendingPerHook() {
    state.pendingPerHook = true;
  },
  /** Which reads were asked for again, by functionName. */
  refetched: () => state.refetched,
  /** Which reads were asked for again, with their arguments. */
  refetchedWith: () => state.refetchedWith,
  /** Makes refetch() wait until the returned function is called: every read's, or only `functionName`'s. */
  holdRefetches(functionName?: string): () => void {
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.refetchHold = { until, only: functionName };
    return release;
  },
  setAccount(partial: Partial<AccountState>) {
    state.account = { ...state.account, ...partial };
  },
  setChainId(id: number) {
    state.chainId = id;
  },
  /**
   * LEGACY ESCAPE HATCH: answer reads even when `query.enabled` is false, as
   * this mock did before it honoured the flag. A suite that needs it is
   * asserting on reads production never issues in that state. It exists for
   * useBribes.test.ts (the reason is there), not as a pattern to copy.
   */
  setAnswerDisabledReads(on: boolean) {
    state.answerDisabledReads = on;
  },
  /**
   * What `usePublicClient()` returns. Keep ONE object for a whole test: wagmi
   * memoises its client, and a fresh one per render re-fires every effect that
   * lists it as a dependency. Like `usePublicClient({ chainId })` in wagmi, it
   * does not follow the wallet's chain.
   */
  setPublicClient(client: unknown) {
    state.publicClient = client;
  },
  setReadResult(stub: { functionName?: string; address?: string; result: unknown; status?: 'success' | 'failure' }) {
    state.reads.push({
      match: (spec) => {
        if (stub.functionName && spec.functionName !== stub.functionName) return false;
        if (stub.address && spec.address?.toLowerCase() !== stub.address.toLowerCase()) return false;
        return true;
      },
      result: stub.result,
      status: stub.status ?? 'success',
    });
  },
  addReadPredicate(predicate: ReadStub) {
    state.reads.push(predicate);
  },
  /** A hash is the wallet sending: an open `writeContractAsync` resolves with it, as wagmi's does with its `data`. */
  setWriteStatus(partial: Partial<WriteStatus>) {
    state.writeStatus = { ...state.writeStatus, ...partial };
    const sends = state.writeSends;
    if (partial.hash && sends) {
      state.writeSends = null;
      sends(partial.hash);
    }
  },
  /** Every refetch() answers that its read did not come back (TanStack's `isError`), until set back. */
  failRefetches(on: boolean) {
    state.refetchFails = on;
  },
  /** What useBalance() reports (wei); undefined reads as not loaded. */
  setNativeBalance(wei: bigint | undefined) {
    state.nativeBalance = wei;
  },
  /** The Vitest mock behind useSignTypedData().signTypedDataAsync. */
  signTypedData: () => state.signTypedDataMock,
  /** Get the Vitest mock for the `writeContract` callback — assert args against it. */
  writeContract: () => state.writeContractMock,
};

function findRead(spec: { functionName?: string; address?: string; args?: readonly unknown[] }): ReadStub | undefined {
  // Last match wins — tests can stack overrides.
  for (let i = state.reads.length - 1; i >= 0; i--) {
    if (state.reads[i]!.match(spec)) return state.reads[i];
  }
  return undefined;
}

// The vi.mock factory is at module top-level so Vitest hoists it correctly.
// Tests simply `import { wagmiMock } from './test-utils/wagmi-mocks'` at the
// top of their file to activate the mock, then manipulate `wagmiMock` state
// inside their describe blocks.
vi.mock('wagmi', () => {
  const useAccount = () => ({
    address: state.account.address,
    isConnected: state.account.isConnected,
    isConnecting: false,
    isDisconnected: !state.account.isConnected,
    chain: { id: state.chainId },
  });

  const useChainId = () => state.chainId;

  // A DISABLED query never runs. TanStack leaves it `pending` with fetchStatus
  // 'idle', so `isLoading` (isPending && isFetching, query-core
  // queryObserver.js) is false and `data` is undefined -- no loading state, no
  // result, no error. That is the shape an `enabled` gate hands its caller, and
  // answering the read anyway hid every such gate from every test here.
  // (TanStack also accepts `enabled` as a function; no hook in src/ passes one.)
  const disabledRead = () => ({
    data: undefined,
    error: null,
    isLoading: false,
    isPending: true,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  });

  const useReadContract = (opts: { address?: string; functionName?: string; args?: unknown[]; query?: { enabled?: boolean } }) => {
    if (opts?.query?.enabled === false && !state.answerDisabledReads) return disabledRead();
    const stub = findRead({ address: opts?.address, functionName: opts?.functionName, args: opts?.args });
    const refetch = vi.fn(() => {
      const name = opts?.functionName ?? '';
      state.refetched.push(name);
      state.refetchedWith.push({ functionName: name, args: opts?.args });
      const hold = state.refetchHold;
      const answer = () => ({ isError: state.refetchFails });
      return hold && (!hold.only || hold.only === name) ? hold.until.then(answer) : Promise.resolve(answer());
    });
    if (!stub) {
      return { data: undefined, error: undefined, isLoading: false, isError: false, refetch, dataUpdatedAt: Date.now() };
    }
    if (stub.status === 'failure') {
      return { data: undefined, error: new Error('read failed'), isLoading: false, isError: true, refetch };
    }
    return { data: stub.result, error: undefined, isLoading: false, isError: false, refetch, dataUpdatedAt: Date.now() };
  };

  const useReadContracts = (opts: { contracts?: Array<{ address?: string; functionName?: string }>; query?: { enabled?: boolean } }) => {
    if (opts?.query?.enabled === false && !state.answerDisabledReads) return disabledRead();
    const arr = (opts?.contracts ?? []).map((c) => {
      const stub = findRead({ address: c?.address, functionName: c?.functionName });
      // No matching stub => simulate a failed read so consumers fall back
      // to their default values.
      if (!stub) return { status: 'failure' as const, error: new Error('no stub configured') };
      if (stub.status === 'failure') return { status: 'failure' as const, error: new Error('read failed') };
      return { status: 'success' as const, result: stub.result };
    });
    // Read when drawn: `dataUpdatedAt` is now, as for a read that just came back.
    return { data: arr, error: undefined, isLoading: false, isError: false, refetch: vi.fn(), dataUpdatedAt: Date.now() };
  };

  const useWriteContract = () => {
    // Each hook's own press, so `pendingPerHook` can tell which hook a pending prompt is in.
    const self = useRef<{ write: (...args: unknown[]) => unknown } | null>(null);
    if (!self.current) {
      const me = {
        write: (...args: unknown[]) => {
          state.lastWriter = me;
          return (state.writeContractMock as unknown as (...a: unknown[]) => unknown)(...args);
        },
      };
      self.current = me;
    }
    const mine = !state.pendingPerHook || state.lastWriter === self.current;
    const writeContract = state.pendingPerHook ? self.current.write : state.writeContractMock;
    return {
      writeContract,
      // The same press, as a promise of its hash: one the test holds, or one its wallet sends
      // when the test gives the write its hash (setWriteStatus).
      writeContractAsync: (...args: unknown[]) => {
        (writeContract as (...a: unknown[]) => unknown)(...args);
        const hold = state.writeHold;
        state.writeHold = null;
        return (
          hold ??
          new Promise<Address>((resolve) => {
            state.writeSends = resolve;
          })
        );
      },
      data: mine ? state.writeStatus.hash : undefined,
      isPending: state.writeStatus.isPending && mine,
      error: state.writeStatus.isTxError ? new Error('write failed') : undefined,
      reset: vi.fn(),
    };
  };

  const useWaitForTransactionReceipt = (opts?: { hash?: string; chainId?: number }) => {
    // A hook that sent nothing waits for nothing, as in wagmi (its query is disabled).
    if (state.pendingPerHook && !opts?.hash) return { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
    // Asked on a chain that does not hold it: no receipt, ever. Still waiting while there is a hash.
    if (state.receiptChain !== undefined && (opts?.chainId ?? state.chainId) !== state.receiptChain) {
      return { data: undefined, isLoading: !!opts?.hash, isSuccess: false, isError: false, error: null };
    }
    const own = opts?.hash ? state.receipts.get(opts.hash.toLowerCase()) : undefined;
    // Per hook, a wait reads the write's receipt only for the write's own hash: any other hash
    // with no receipt set is still waiting, never another transaction's answer.
    const others = state.pendingPerHook && !!opts?.hash && state.writeStatus.hash?.toLowerCase() !== opts.hash.toLowerCase();
    const ws: WriteStatus = own
      ? { ...defaultWriteStatus(), hash: opts!.hash as Address, ...own }
      : others
        ? { ...defaultWriteStatus(), hash: opts!.hash as Address, isConfirming: true }
        : state.writeStatus;
    return {
      // AUDIT FIX 2026-08-24 — model REAL wagmi, not a fiction: the receipt
      // lives on `data` (`data.status`, `data.blockNumber`) and the error is an
      // Error object on `error` whose `.name` viem sets (TransactionReplacedError
      // etc.). The old shape exposed top-level receiptStatus/blockNumber/errorName
      // fields that exist nowhere in real wagmi — and the R044 reorg-defense hook
      // shipped reading them, so a reverted tx reported 'confirmed' in production
      // while its suite stayed green. `isSuccess` still means "receipt FETCHED"
      // and is deliberately true for reverted receipts, exactly like real wagmi.
      data: ws.isSuccess
        ? {
            status: ws.receiptStatus ?? ('success' as const),
            blockNumber: ws.blockNumber,
            transactionHash: ws.receiptHash ?? ws.hash,
          }
        : undefined,
      isLoading: ws.isConfirming,
      isSuccess: ws.isSuccess,
      isError: ws.isTxError || ws.receiptError !== undefined,
      error: ws.receiptError !== undefined
        ? ws.receiptError
        : ws.isTxError
        ? Object.assign(new Error(ws.errorName ?? 'receipt error'), {
            name: ws.errorName ?? 'Error',
          })
        : null,
    };
  };

  // R075: no-op so hooks using useWatchContractEvent still mount in tests.
  const useWatchContractEvent = (_opts: unknown) => undefined;

  const usePublicClient = (_opts?: unknown) => state.publicClient;

  const useBalance = (_opts?: unknown) => ({
    data: state.nativeBalance === undefined ? undefined : { value: state.nativeBalance, decimals: 18, symbol: 'ETH' },
    isLoading: false,
    refetch: vi.fn(),
  });

  const useSignTypedData = () => ({ signTypedDataAsync: state.signTypedDataMock, isPending: false });

  return {
    useAccount,
    useChainId,
    usePublicClient,
    useReadContract,
    useReadContracts,
    useWriteContract,
    useWaitForTransactionReceipt,
    useWatchContractEvent,
    useBalance,
    useSignTypedData,
  };
});

/**
 * Deprecated no-op — kept so existing imports don't break. The mock is now
 * installed at module import time via the top-level `vi.mock` above.
 * @deprecated Just importing `wagmi-mocks` is enough; remove calls to this.
 */
export function installWagmiMocks(): void {
  /* no-op: vi.mock is hoisted automatically from module top level. */
}
