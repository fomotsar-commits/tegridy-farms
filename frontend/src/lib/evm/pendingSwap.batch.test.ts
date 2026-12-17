// A batch (EIP-5792 wallet_sendCalls) answers with an id, not a hash. The store keeps that id
// as a note too, and the wallet, not the node, says how it ended.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lookAtBatch, pendingSwapKey, readPendingSwaps, recordPendingSwap } from './pendingSwap';

const wallet = '0x00000000000000000000000000000000000000b1';
const key = pendingSwapKey(1, wallet);
const reader = { getTransaction: vi.fn(), getTransactionCount: vi.fn(), getTransactionReceipt: vi.fn() };

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

describe('a batch note', () => {
  it('is kept under the wallet\'s own id, without asking the node about it', () => {
    recordPendingSwap(reader as never, 1, wallet, 'batch-id-7f3a', 'Stake 1000 TOWELI', { batch: true, other: true });
    const [note] = readPendingSwaps(key);
    expect(note).toMatchObject({ hash: 'batch-id-7f3a', what: 'Stake 1000 TOWELI', batch: true, other: true, nonce: null });
    expect(reader.getTransaction).not.toHaveBeenCalled();
  });

  it('survives a reload: it is read back from storage', () => {
    recordPendingSwap(undefined, 1, wallet, `0x${'ab'.repeat(40)}`, 'Zap', { batch: true, other: true });
    // One entry under the prefix, written as the batch note it is.
    const entries = Object.keys(localStorage).filter((k) => k.startsWith(key));
    expect(entries).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(entries[0]!)!)).toMatchObject({ batch: true, other: true });
    expect(readPendingSwaps(key)).toHaveLength(1);
  });

  it('is not written for an id that is empty, has spaces or control characters, or is very long', () => {
    for (const id of ['', 'two words', 'tab\there', 'line\nbreak', 'x'.repeat(8195)]) {
      recordPendingSwap(undefined, 1, wallet, id, 'x', { batch: true });
    }
    expect(readPendingSwaps(key)).toHaveLength(0);
  });

  it('is dropped on reading when storage holds a bad id, and a transaction note still needs a real hash', () => {
    localStorage.setItem(key, JSON.stringify([
      { hash: 'two words', nonce: null, what: 'a', sentAt: 1, batch: true },
      { hash: 'not-a-hash', nonce: null, what: 'b', sentAt: 1 },
      { hash: 'fine-id', nonce: null, what: 'c', sentAt: 1, batch: true },
    ]));
    expect(readPendingSwaps(key).map((n) => n.hash)).toEqual(['fine-id']);
  });

  it('is a swap unless it says otherwise', () => {
    recordPendingSwap(undefined, 1, wallet, `0x${'c'.repeat(64)}`, '1 ETH for TOWELI');
    expect(readPendingSwaps(key)[0]!.other).toBeUndefined();
    expect(readPendingSwaps(key)[0]!.batch).toBeUndefined();
  });
});

describe('looking at a batch', () => {
  const note = { hash: 'batch-id', nonce: null, what: 'Stake', sentAt: 1, batch: true as const };

  it('asks the wallet for it, by id and chain', async () => {
    const read = vi.fn().mockResolvedValue({ status: 100 });
    expect(await lookAtBatch(read, 8453, note)).toEqual({ look: 'pending' });
    expect(read).toHaveBeenCalledWith('batch-id', 8453);
  });

  it('names how it ended', async () => {
    const ended = (raw: unknown) => lookAtBatch(vi.fn().mockResolvedValue(raw), 1, note).then((r) => r.look);
    expect(await ended({ status: 200, receipts: [{ status: '0x1' }] })).toBe('confirmed');
    expect(await ended({ status: 500 })).toBe('reverted');
    expect(await ended({ status: 400 })).toBe('rejected');
  });

  it('never ends on a failed or missing read', async () => {
    expect(await lookAtBatch(null, 1, note)).toEqual({ look: 'unread' });
    expect(await lookAtBatch(vi.fn().mockRejectedValue(new Error('provider gone')), 1, note)).toEqual({ look: 'unread' });
    expect(await lookAtBatch(vi.fn().mockResolvedValue({ status: 'WHO KNOWS' }), 1, note)).toEqual({ look: 'unread' });
  });
});

// EIP-5792 allows an id up to 4096 bytes: 8194 characters as hex. A refused id is a batch held by nothing.
describe('a long batch id', () => {
  it('is noted and read back at the longest the standard allows', () => {
    const long = `0x${'a'.repeat(8192)}`;
    recordPendingSwap(undefined, 1, wallet, long, 'Zap', { batch: true, other: true });
    expect(readPendingSwaps(key).map((n) => n.hash)).toEqual([long]);
  });
});

describe('a note from a contract wallet', () => {
  it('is still marked as one after it is read back from storage', () => {
    recordPendingSwap(undefined, 1, wallet, `0x${'d'.repeat(64)}`, 'TWAP registration', { other: true, queue: true });
    expect(readPendingSwaps(key)[0]!.queue).toBe(true);
  });
});
