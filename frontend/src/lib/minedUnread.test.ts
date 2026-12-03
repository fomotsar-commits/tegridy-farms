/**
 * A transaction the node shows in a block, with a receipt it will not give, ends a wait as
 * unread within seconds; viem 2.58.8 alone keeps polling. e2e/{swap,stake,liquidity}.spec.ts
 * pin the warning on a fork. This is the fast copy, on the real library, through
 * watchReceiptWaits as lib/wagmi.ts applies it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from 'wagmi';
import { getPublicClient, waitForTransactionReceipt } from 'wagmi/actions';
import { custom } from 'viem';
import { foundry } from 'viem/chains';
import { MINED_UNREAD_AFTER_MS, watchReceiptWaits } from './minedUnread';
import { RECEIPT_WAIT_TIMEOUT_MS, waitForReceiptOutcome } from './txErrors';

const HASH = '0x1111111111111111111111111111111111111111111111111111111111111111';
const BLOCK_HASH = '0x2222222222222222222222222222222222222222222222222222222222222222';
const FROM = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const TO = '0x00000000000000000000000000000000000c0de1';

const mined = {
  hash: HASH, blockHash: BLOCK_HASH, blockNumber: '0x5', transactionIndex: '0x0',
  from: FROM, to: TO, input: '0x', value: '0x0', gas: '0x186a0', nonce: '0x0',
  type: '0x2', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', chainId: '0x7a69',
  v: '0x0', r: '0x1', s: '0x1', accessList: [],
};
const pending = { ...mined, blockHash: null, blockNumber: null, transactionIndex: null };
const receipt = {
  transactionHash: HASH, blockHash: BLOCK_HASH, blockNumber: '0x5', transactionIndex: '0x0',
  from: FROM, to: TO, status: '0x1', logs: [], logsBloom: `0x${'0'.repeat(512)}`, type: '0x2',
  gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', contractAddress: null,
};

/**
 * A node whose answers the case can change. The head does not move: an automining fork
 * (the e2e job) mines the transaction and then nothing, so no new block restarts viem.
 */
function node() {
  const state = {
    head: '0x6',
    tx: mined as object,
    block: [] as object[],
    receipt: null as object | null,
    receiptFor: undefined as ((hash: string) => object | null) | undefined,
    txReadFails: false,
    asked: 0,
  };
  const config = createConfig({
    chains: [foundry],
    pollingInterval: 1_000,
    transports: {
      [foundry.id]: custom({
        async request({ method, params }: { method: string; params?: unknown[] }) {
          state.asked += 1;
          if (method === 'eth_chainId') return '0x7a69';
          if (method === 'eth_blockNumber') return state.head;
          if (method === 'eth_getTransactionByHash') {
            if (state.txReadFails) throw Object.assign(new Error('limit exceeded'), { code: -32005 });
            return state.tx;
          }
          if (method === 'eth_getTransactionReceipt') return state.receiptFor ? state.receiptFor(params![0] as string) : state.receipt;
          if (method === 'eth_getBlockByNumber') {
            return {
              hash: BLOCK_HASH, number: '0x6', parentHash: BLOCK_HASH, timestamp: '0x1', transactions: state.block,
              baseFeePerGas: '0x1', gasLimit: '0x1c9c380', gasUsed: '0x0', logsBloom: `0x${'0'.repeat(512)}`,
              miner: FROM, nonce: '0x0000000000000000', difficulty: '0x0', extraData: '0x', size: '0x1',
              stateRoot: BLOCK_HASH, receiptsRoot: BLOCK_HASH, transactionsRoot: BLOCK_HASH,
              sha3Uncles: BLOCK_HASH, uncles: [],
            };
          }
          throw Object.assign(new Error(`unscripted ${method}`), { code: -32601 });
        },
      }, { retryCount: 0 }),
    },
  });
  return { config: watchReceiptWaits(config), state };
}

/** How a wait stands: 'waiting', its receipt's status, or the name of what it threw. */
function follow(wait: Promise<{ status: string }>) {
  let now = 'waiting';
  void wait.then(
    (r) => { now = r.status; },
    (e: unknown) => { now = (e as Error).name; },
  );
  return () => now;
}

const screenWait = (config: ReturnType<typeof node>['config'], confirmations?: number) =>
  follow(waitForTransactionReceipt(config, { hash: HASH, confirmations, timeout: RECEIPT_WAIT_TIMEOUT_MS }));

/** A receipt read the node refuses, as a rate limit does: neither a receipt nor an empty answer. */
const refused = () => { throw Object.assign(new Error('limit exceeded'), { code: -32005 }); };

afterEach(() => { vi.useRealTimers(); });

describe('a mined transaction whose receipt reads as nothing', () => {
  // Twenty seconds: a swap quote older than thirty only refreshes on the next press
  // (useSwapQuote's QUOTE_MAX_AGE_MS), and e2e/swap.spec.ts presses again after the warning.
  it("ends a screen's wait within twenty seconds, as the timeout it already reads as unread", async () => {
    vi.useFakeTimers();
    const { config } = node();
    const now = screenWait(config);
    // First seen mined at the look of 5 s, so the ten seconds cannot be over before 15.
    await vi.advanceTimersByTimeAsync(MINED_UNREAD_AFTER_MS + 4_000);
    expect(now()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(20_000 - (MINED_UNREAD_AFTER_MS + 4_000));
    expect(now()).toBe('WaitForTransactionReceiptTimeoutError');
  });

  it('read as pending again, it starts over: the ten seconds count from when it is mined again', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(6_000);
    state.tx = pending;
    await vi.advanceTimersByTimeAsync(5_000); // read as pending at 10 s
    state.tx = mined;
    await vi.advanceTimersByTimeAsync(13_000); // 24 s: seen mined again since the look of 15 s
    expect(now()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(now()).toBe('WaitForTransactionReceiptTimeoutError');
  });

  it('and an empty answer from before it was pending again does not count', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(6_000); // one empty answer, at 5 s
    state.tx = pending;
    await vi.advanceTimersByTimeAsync(5_000);
    state.tx = mined;
    state.receiptFor = refused;
    await vi.advanceTimersByTimeAsync(15_000); // 26 s: mined again since 15 s, every read refused
    state.receiptFor = undefined;
    await vi.advanceTimersByTimeAsync(8_000); // 34 s: one empty answer since, at 30 s
    expect(now()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(now()).toBe('WaitForTransactionReceiptTimeoutError');
  });

  it("ends a direct wait on wagmi's public client too", async () => {
    vi.useFakeTimers();
    const { config } = node();
    let kind = 'waiting';
    void waitForReceiptOutcome(getPublicClient(config)!, HASH).then((o) => { kind = o.kind; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kind).toBe('unreadable');
  });

  it('asks the node nothing more once the wait has ended', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    screenWait(config);
    await vi.advanceTimersByTimeAsync(60_000);
    const asked = state.asked;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(state.asked).toBe(asked);
  });

  it('is not ended by a read of the transaction that failed once it was seen mined', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(12_000);
    state.txReadFails = true;
    await vi.advanceTimersByTimeAsync(48_000);
    expect(now()).toBe('WaitForTransactionReceiptTimeoutError');
  });
});

describe('a receipt the node does give, late or unevenly', () => {
  // The head stays: viem asks again only on a new block, so the receipt the watch read must count.
  it('answered after the first reads: the wait confirms without waiting for another block', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(now()).toBe('waiting');
    state.receipt = receipt;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(now()).toBe('success');
  });

  it('reads of the receipt that are refused say nothing: the wait goes on and then confirms', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(1_000);
    state.receiptFor = refused;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(now()).toBe('waiting');
    state.receiptFor = undefined;
    state.receipt = receipt;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(now()).toBe('success');
  });

  it('one empty answer is not enough, however long the reads before it were refused', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(1_000);
    state.receiptFor = refused;
    await vi.advanceTimersByTimeAsync(11_000);
    state.receiptFor = undefined; // empty again, from 12 s
    await vi.advanceTimersByTimeAsync(6_000);
    expect(now()).toBe('waiting');
    state.receipt = receipt;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(now()).toBe('success');
  });

  it('a read refused after two empty answers ends nothing: only an empty answer can', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(11_000); // empty at the looks of 5 and 10 s
    state.receiptFor = refused;
    await vi.advanceTimersByTimeAsync(6_000); // refused at 15 s
    expect(now()).toBe('waiting');
    state.receiptFor = undefined;
    state.receipt = receipt;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(now()).toBe('success');
  });

  it('a wait for two confirmations that has had the receipt is not unread when it then reads empty', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    const inHead = { ...receipt, blockNumber: '0x6' };
    state.tx = { ...mined, blockNumber: '0x6' };
    state.receipt = inHead;
    const now = screenWait(config, 2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(now()).toBe('waiting'); // one confirmation is not two
    state.receipt = null;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(now()).toBe('waiting');
    state.receipt = inHead;
    state.head = '0x7';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(now()).toBe('success');
  });
});

describe('what the watch leaves alone', () => {
  it('a transaction still pending: it has its whole thirty minutes', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    state.tx = pending;
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(now()).toBe('waiting');
  });

  it('a pending one that is then mined with no receipt: unread from there, not at thirty minutes', async () => {
    vi.useFakeTimers();
    const { config, state } = node();
    state.tx = pending;
    const now = screenWait(config);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    state.tx = mined;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(now()).toBe('WaitForTransactionReceiptTimeoutError');
  });

  it("a cancelled transaction: the caller's onReplaced still says why", async () => {
    const { config, state } = node();
    // The node still returns the submitted one as pending; its nonce slot holds a 0-value self-send.
    const cancel = { ...mined, hash: `0x${'3'.repeat(64)}`, to: FROM };
    state.tx = { ...pending, input: '0xa9059cbb' };
    state.block = [cancel];
    state.receiptFor = (hash) => (hash === HASH ? null : { ...receipt, transactionHash: cancel.hash, to: FROM });
    const reasons: string[] = [];
    const data = await waitForTransactionReceipt(config, { hash: HASH, onReplaced: (r) => reasons.push(r.reason) });
    expect(data.transactionHash).toBe(cancel.hash);
    expect(reasons).toEqual(['cancelled']);
  });

  it('a clean confirmation resolves as it did', async () => {
    const { config, state } = node();
    state.receipt = receipt;
    await expect(waitForTransactionReceipt(config, { hash: HASH })).resolves.toMatchObject({ status: 'success' });
  });
});
