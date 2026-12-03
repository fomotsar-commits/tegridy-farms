/**
 * Library-contract pin for `isRevertedReceiptError` / `receiptOutcome`.
 *
 * The classifier in txErrors.ts leans on how @wagmi/core's
 * `waitForTransactionReceipt` fails, which is an implementation detail of the
 * library, not a documented API: on a reverted receipt it THROWS (after replaying
 * the tx with `call`), and on a receipt it cannot read it throws a viem read error.
 * So this suite does not construct those errors by hand. It runs the REAL action
 * against a scripted EIP-1193 provider and classifies whatever comes out. If a wagmi
 * or viem upgrade changes either shape, this goes red before a user is told a
 * revert "may have gone through", or worse, that an unreadable success reverted.
 *
 * The same outcomes were measured end to end on a local anvil (see the table in
 * txErrors.ts); this is the fast copy that runs on every push.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createConfig, WagmiProvider, useWaitForTransactionReceipt } from 'wagmi';
import { waitForTransactionReceipt } from 'wagmi/actions';
import { custom } from 'viem';
import { foundry } from 'viem/chains';
import {
  DIRECT_RECEIPT_TIMEOUT_MS,
  RECEIPT_WAIT_TIMEOUT_MS,
  isRevertedReceiptError,
  noteReplacement,
  receiptOutcome,
  retryUnlessReceiptTimedOut,
} from './txErrors';

const HASH = '0x1111111111111111111111111111111111111111111111111111111111111111';
const BLOCK_HASH = '0x2222222222222222222222222222222222222222222222222222222222222222';
const FROM = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const TO = '0x00000000000000000000000000000000000c0de1';

const tx = {
  hash: HASH, blockHash: BLOCK_HASH, blockNumber: '0x5', transactionIndex: '0x0',
  from: FROM, to: TO, input: '0x', value: '0x0', gas: '0x186a0', nonce: '0x0',
  type: '0x2', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', chainId: '0x7a69',
  v: '0x0', r: '0x1', s: '0x1', accessList: [],
};
const receipt = (status: '0x0' | '0x1') => ({
  transactionHash: HASH, blockHash: BLOCK_HASH, blockNumber: '0x5', transactionIndex: '0x0',
  from: FROM, to: TO, status, logs: [], logsBloom: `0x${'0'.repeat(512)}`, type: '0x2',
  gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', contractAddress: null,
});

type Script = Partial<Record<string, (params: unknown[]) => unknown>>;

/** A wagmi config whose only node answers from `script`; unscripted methods throw. */
function configFor(script: Script, pollingInterval = 20) {
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      const answer = script[method];
      if (!answer) throw Object.assign(new Error(`unscripted ${method}`), { code: -32601 });
      return answer(params ?? []);
    },
  };
  return createConfig({
    chains: [foundry],
    transports: { [foundry.id]: custom(provider, { retryCount: 0 }) },
    pollingInterval,
  });
}

const base: Script = {
  eth_chainId: () => '0x7a69',
  eth_blockNumber: () => '0x6',
  eth_getTransactionByHash: () => tx,
  eth_getBlockByNumber: () => ({
    hash: BLOCK_HASH, number: '0x5', parentHash: BLOCK_HASH, timestamp: '0x1', transactions: [tx],
    baseFeePerGas: '0x1', gasLimit: '0x1c9c380', gasUsed: '0x5208', logsBloom: `0x${'0'.repeat(512)}`,
    miner: FROM, nonce: '0x0000000000000000', difficulty: '0x0', extraData: '0x', size: '0x1',
    stateRoot: BLOCK_HASH, receiptsRoot: BLOCK_HASH, transactionsRoot: BLOCK_HASH,
    sha3Uncles: BLOCK_HASH, uncles: [],
  }),
};

/** `timeout` is wagmi's own parameter; left out, wagmi's default (0, no end) applies. */
async function thrownBy(script: Script, timeout?: number): Promise<unknown> {
  try {
    await waitForTransactionReceipt(configFor(script), { hash: HASH, timeout });
  } catch (err) {
    return err;
  }
  throw new Error('waitForTransactionReceipt resolved; this case needs it to throw');
}

describe('a genuine REVERT, as wagmi actually delivers it', () => {
  it('replay reverts -> thrown, and classified as a revert', async () => {
    const err = await thrownBy({
      ...base,
      eth_getTransactionReceipt: () => receipt('0x0'),
      eth_call: () => { throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' }); },
    });
    expect((err as Error).name).toBe('CallExecutionError');
    expect(isRevertedReceiptError(err)).toBe(true);
    expect(receiptOutcome({ data: undefined, isSuccess: false, isError: true, error: err }, HASH)).toEqual({
      isSuccess: false, isReverted: true, isReceiptUnreadable: false, isReplaced: false, replacement: null,
    });
  });

  it('replay does not reproduce the revert -> a bare Error, deliberately NOT called a revert', async () => {
    // wagmi's other exit from its revert branch. A bare Error is a shape anything can
    // throw, so it stays on the "check before you resend" side: telling a user
    // "reverted, try again" on weak evidence is the expensive mistake.
    const err = await thrownBy({
      ...base,
      eth_getTransactionReceipt: () => receipt('0x0'),
      eth_call: () => '0x',
    });
    expect(Object.getPrototypeOf(err)).toBe(Error.prototype);
    expect(isRevertedReceiptError(err)).toBe(false);
    expect(receiptOutcome({ isSuccess: false, isError: true, error: err }, HASH).isReceiptUnreadable).toBe(true);
  });

  it('the replay itself hits a transport error -> still a revert (the receipt WAS read)', async () => {
    const err = await thrownBy({
      ...base,
      eth_getTransactionReceipt: () => receipt('0x0'),
      eth_call: () => { throw Object.assign(new Error('limit exceeded'), { code: -32005 }); },
    });
    expect(isRevertedReceiptError(err)).toBe(true);
  });
});

describe('a receipt we could NOT read is never classified as a revert', () => {
  it('node answers {result: null} for the receipt and the wait runs out its timeout -> unreadable', async () => {
    // viem 2.58 keeps polling when the node shows the transaction in a block
    // and answers no receipt. Before, the same script threw TransactionReceiptNotFoundError
    // after three reads. The library's only end left is the timeout (the app adds lib/minedUnread.ts).
    const err = await thrownBy({ ...base, eth_getTransactionReceipt: () => null }, 150);
    expect((err as Error).name).toBe('WaitForTransactionReceiptTimeoutError');
    expect(isRevertedReceiptError(err)).toBe(false);
    expect(receiptOutcome({ data: undefined, isSuccess: false, isError: true, error: err }, HASH)).toEqual({
      isSuccess: false, isReverted: false, isReceiptUnreadable: true, isReplaced: false, replacement: null,
    });
  });

  it('node errors on the receipt read -> unreadable', async () => {
    const err = await thrownBy({
      ...base,
      eth_getTransactionReceipt: () => { throw Object.assign(new Error('limit exceeded'), { code: -32005 }); },
    });
    expect(err).toBeInstanceOf(Error);
    expect(isRevertedReceiptError(err)).toBe(false);
  });

  it('node refuses every call (down, or rate-limited) -> the wait still ends at its timeout, unreadable', async () => {
    const refused = () => { throw Object.assign(new Error('limit exceeded'), { code: -32005 }); };
    const err = await thrownBy({
      eth_chainId: () => '0x7a69',
      eth_blockNumber: refused,
      eth_getTransactionByHash: refused,
      eth_getTransactionReceipt: refused,
    }, 200);
    expect((err as Error).name).toBe('WaitForTransactionReceiptTimeoutError');
    expect(isRevertedReceiptError(err)).toBe(false);
  });
});

// ─── A MINED transaction whose receipt the node cannot answer yet ────────────
// A fallback roster can do this: one host has the block, the next is a block behind.
// viem 2.58 waits for it; 2.56.8 threw.
describe('a mined transaction whose receipt is not indexed yet', () => {
  // viem re-reads the receipt when the head moves, so the scripted node makes progress, as a live one does.
  const growing = (script: Script): Script => {
    let head = 6;
    return { ...script, eth_blockNumber: () => `0x${(head++).toString(16)}` };
  };
  const sleep = (ms: number) => new Promise<string>((resolve) => setTimeout(() => resolve('still pending'), ms));

  it('is waited for, and resolves as a success once the node has it', async () => {
    let reads = 0;
    const data = await waitForTransactionReceipt(
      configFor(growing({ ...base, eth_getTransactionReceipt: () => (++reads < 8 ? null : receipt('0x1')) })),
      { hash: HASH, timeout: 5_000 },
    );
    expect(reads).toBeGreaterThanOrEqual(8);
    expect(receiptOutcome({ data, isSuccess: true, isError: false }, HASH)).toMatchObject({
      isSuccess: true, isReverted: false, isReceiptUnreadable: false, isReplaced: false,
    });
  });

  it("has no end of its own through wagmi, whose timeout defaults to 0: that is why every wait passes one", async () => {
    let reads = 0;
    const stop = new AbortController();
    const settled = waitForTransactionReceipt(
      configFor(growing({ ...base, eth_getTransactionReceipt: () => { reads += 1; return null; } })),
      { hash: HASH, signal: stop.signal },
    ).then(
      () => 'resolved',
      (err: unknown) => `ended: ${(err as Error).name}`,
    );
    const outcome = await Promise.race([settled, sleep(600)]);
    stop.abort();
    expect(outcome).toBe('still pending');
    expect(reads).toBeGreaterThan(10);
  });

  it('ends at the timeout, once, when a wait is given one', async () => {
    const started = Date.now();
    const err = await thrownBy({ ...base, eth_getTransactionReceipt: () => null }, 200);
    expect((err as Error).name).toBe('WaitForTransactionReceiptTimeoutError');
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

// ─── The hook, built the way the app builds its query client ────────────────
// wagmi's hook is a TanStack query, and the app's client retries a failed query. A wait
// that ran its whole timeout and is retried runs it again, so the timeout would be
// three waits long. retryUnlessReceiptTimedOut is the app's rule for that.
describe('a receipt wait that ran its whole timeout is not run again', () => {
  function waitThrough(retry: boolean | number | ((count: number, error: Error) => boolean)) {
    let head = 6;
    const config = configFor({ ...base, eth_blockNumber: () => `0x${(head++).toString(16)}`, eth_getTransactionReceipt: () => null });
    const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 1 } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(WagmiProvider, { config }, createElement(QueryClientProvider, { client }, children));
    return renderHook(
      () => useWaitForTransactionReceipt({ hash: HASH, chainId: foundry.id, timeout: 150, onReplaced: noteReplacement }),
      { wrapper },
    );
  }

  it('the app rule: one attempt, then unreadable', async () => {
    const { result } = waitThrough(retryUnlessReceiptTimedOut);
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3_000 });
    expect(result.current.failureCount).toBe(1);
    expect(result.current.error?.name).toBe('WaitForTransactionReceiptTimeoutError');
    expect(receiptOutcome(result.current, HASH)).toMatchObject({ isReceiptUnreadable: true, isReverted: false, isSuccess: false });
  });

  it('control, the rule the app had (retry: 2): the same wait is run three times', async () => {
    const { result } = waitThrough(2);
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3_000 });
    expect(result.current.failureCount).toBe(3);
  });

  it('every other failure keeps its two retries', () => {
    const http = Object.assign(new Error('boom'), { name: 'HttpRequestError' });
    const timedOut = Object.assign(new Error('gave up'), { name: 'WaitForTransactionReceiptTimeoutError' });
    expect([0, 1, 2, 3].map((n) => retryUnlessReceiptTimedOut(n, http))).toEqual([true, true, false, false]);
    expect([0, 1, 2].map((n) => retryUnlessReceiptTimedOut(n, timedOut))).toEqual([false, false, false]);
    expect(retryUnlessReceiptTimedOut(0, null)).toBe(true);
  });

  it('a wait on screen runs for thirty minutes', () => {
    expect(RECEIPT_WAIT_TIMEOUT_MS).toBe(30 * 60_000);
  });

  it('a direct wait keeps three minutes: what viem gives one', () => {
    expect(DIRECT_RECEIPT_TIMEOUT_MS).toBe(180_000);
  });
});

// ─── How long a screen waits ────────────────────────────────────────────────
// A pending transaction (low gas, a busy chain) is not an unread receipt. A screen that
// gives up early says "couldn't confirm", frees its button, and may never show the landing.
describe("a screen's wait outlasts a slow transaction", () => {
  afterEach(() => { vi.useRealTimers(); });

  /** Pending and in no block until `land()`. The head advances, as a live chain's does. */
  function startScreenWait() {
    vi.useFakeTimers();
    let head = 6;
    let landed = false;
    let state = 'still pending';
    const config = configFor({
      ...base,
      eth_blockNumber: () => `0x${(head++).toString(16)}`,
      eth_getTransactionByHash: () => ({ ...tx, blockHash: null, blockNumber: null, transactionIndex: null }),
      eth_getBlockByNumber: () => ({ ...(base.eth_getBlockByNumber!([]) as object), transactions: [] }),
      eth_getTransactionReceipt: () => (landed ? receipt('0x1') : null),
    }, 10_000);
    void waitForTransactionReceipt(config, { hash: HASH, timeout: RECEIPT_WAIT_TIMEOUT_MS }).then(
      (data) => { state = data.status; },
      (err: unknown) => { state = (err as Error).name; },
    );
    return { land: () => { landed = true; }, state: () => state };
  }

  it('a transaction still pending at ten minutes, then mined, is a success', async () => {
    const wait = startScreenWait();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(wait.state()).toBe('still pending');
    wait.land();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wait.state()).toBe('success');
  });

  it('and it still ends: no receipt after thirty minutes is a timeout', async () => {
    const wait = startScreenWait();
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(wait.state()).toBe('still pending');
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(wait.state()).toBe('WaitForTransactionReceiptTimeoutError');
  });
});

describe('receiptOutcome controls', () => {
  it('a successful receipt is a success and nothing else', async () => {
    const data = await waitForTransactionReceipt(
      configFor({ ...base, eth_getTransactionReceipt: () => receipt('0x1') }),
      { hash: HASH },
    );
    expect(receiptOutcome({ data, isSuccess: true, isError: false }, HASH)).toEqual({
      isSuccess: true, isReverted: false, isReceiptUnreadable: false, isReplaced: false, replacement: null,
    });
  });

  it('a reverted receipt delivered as DATA is still a revert (defensive; wagmi 3 throws instead)', () => {
    expect(receiptOutcome({ data: { status: 'reverted', transactionHash: HASH }, isSuccess: true, isError: false }, HASH)).toEqual({
      isSuccess: false, isReverted: true, isReceiptUnreadable: false, isReplaced: false, replacement: null,
    });
  });

  it('an error with no evidence of a revert defaults to unreadable', () => {
    for (const error of [undefined, null, 'boom', new TypeError('x'), new Error('unknown reason'), { name: 'HttpRequestError' }]) {
      expect(receiptOutcome({ isSuccess: false, isError: true, error }, HASH).isReceiptUnreadable).toBe(true);
    }
  });
});

// ─── A REPLACED transaction ─────────────────────────────────────────────────
// The wallet put another transaction at the submitted one's nonce, and that one
// mined. The node has no receipt for the submitted hash; getTransaction still
// returns it pending (viem needs that to look for a replacement), and the latest
// block holds a same-sender, same-nonce transaction whose receipt is success.
const R_HASH = '0x3333333333333333333333333333333333333333333333333333333333333333';
const REPLACEMENTS = {
  // What a wallet "cancel" sends: 0 value, to yourself, no calldata.
  cancelled: { to: FROM, input: '0x', value: '0x0' },
  // What a wallet "speed up" sends: the same call with more gas.
  repriced: { to: TO, input: '0xa9059cbb', value: '0x0', maxFeePerGas: '0x77359400' },
  // Anything else at that nonce.
  replaced: { to: TO, input: '0xdeadbeef', value: '0x0' },
} as const;
type Kind = keyof typeof REPLACEMENTS;

let submittedSeq = 0;
/** A fresh submitted hash per case: viem's reason is recorded per submitted hash. */
function replacedBy(kind: Kind): { hash: `0x${string}`; script: Script } {
  submittedSeq += 1;
  const hash = `0x${submittedSeq.toString(16).padStart(64, '9')}` as `0x${string}`;
  const pending = { ...tx, hash, input: '0xa9059cbb', nonce: '0x7', blockHash: null, blockNumber: null, transactionIndex: null };
  const mined = { ...tx, ...REPLACEMENTS[kind], hash: R_HASH, nonce: '0x7', blockNumber: '0x6' };
  return {
    hash,
    script: {
      ...base,
      eth_blockNumber: () => '0x6',
      eth_getTransactionByHash: ([h]) => (h === hash ? pending : mined),
      eth_getBlockByNumber: () => ({ ...(base.eth_getBlockByNumber!([]) as object), number: '0x6', transactions: [mined] }),
      eth_getTransactionReceipt: ([h]) =>
        h === hash ? null : { ...receipt('0x1'), transactionHash: R_HASH, to: mined.to, blockNumber: '0x6' },
    },
  };
}

describe('a REPLACED transaction, as wagmi actually delivers it', () => {
  for (const kind of Object.keys(REPLACEMENTS) as Kind[]) {
    it(`${kind}: the wait RESOLVES with the replacement's success receipt, and only onReplaced says why`, async () => {
      const { hash, script } = replacedBy(kind);
      const reasons: string[] = [];
      const data = await waitForTransactionReceipt(configFor(script), {
        hash,
        onReplaced: (r) => { reasons.push(r.reason); noteReplacement(r); },
      });
      // The measured fact this whole fix rests on. If wagmi or viem start throwing
      // here instead, this goes red and the handling below needs revisiting.
      expect(data.status).toBe('success');
      expect(data.transactionHash).toBe(R_HASH);
      expect(data.transactionHash).not.toBe(hash);
      expect(reasons).toEqual([kind]);

      const outcome = receiptOutcome({ data, isSuccess: true, isError: false }, hash);
      expect(outcome.replacement).toEqual({ hash: R_HASH, reason: kind });
      if (kind === 'repriced') {
        // A speed-up is the same call. It ran.
        expect(outcome).toMatchObject({ isSuccess: true, isReplaced: false });
      } else {
        expect(outcome).toMatchObject({ isSuccess: false, isReplaced: true, isReverted: false, isReceiptUnreadable: false });
      }
    });
  }

  it('without onReplaced the reason is unknown, so even a speed-up is not called a success', async () => {
    const { hash, script } = replacedBy('repriced');
    const data = await waitForTransactionReceipt(configFor(script), { hash });
    expect(receiptOutcome({ data, isSuccess: true, isError: false }, hash)).toMatchObject({
      isSuccess: false, isReplaced: true, replacement: { hash: R_HASH, reason: 'unknown' },
    });
  });

  // The hook is what the surfaces call. This pins that it forwards `onReplaced`
  // to the action: if it stopped, every speed-up would read as "replaced".
  for (const kind of ['cancelled', 'repriced'] as const) {
    it(`${kind}, through the real useWaitForTransactionReceipt hook`, async () => {
      const { hash, script } = replacedBy(kind);
      const config = configFor(script);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(WagmiProvider, { config }, createElement(QueryClientProvider, { client }, children));
      const { result } = renderHook(
        () => useWaitForTransactionReceipt({ hash, chainId: foundry.id, onReplaced: noteReplacement }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      // What every surface read as "my transaction succeeded" before this fix.
      expect(result.current.data?.status).toBe('success');
      expect(result.current.data?.transactionHash).toBe(R_HASH);
      const outcome = receiptOutcome(result.current, hash);
      expect(outcome.replacement?.reason).toBe(kind);
      expect(outcome.isSuccess).toBe(kind === 'repriced');
    });
  }
});
