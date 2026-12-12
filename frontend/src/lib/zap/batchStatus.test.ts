import { describe, it, expect } from 'vitest';
import { batchEnded, parseCallsStatus } from './batchStatus';

describe('parseCallsStatus', () => {
  it('reads a pending batch as pending', () => {
    expect(parseCallsStatus({ status: 100 }, 2)).toEqual({ kind: 'pending' });
    expect(parseCallsStatus({ status: 'PENDING' }, 2)).toEqual({ kind: 'pending' });
  });

  it('spreads one shared receipt across every call in the batch', () => {
    const out = parseCallsStatus({ status: 200, receipts: [{ status: '0x1', transactionHash: '0xabc' }] }, 3);
    expect(out).toEqual({
      kind: 'settled',
      calls: [
        { status: 'confirmed', txHash: '0xabc' },
        { status: 'confirmed', txHash: '0xabc' },
        { status: 'confirmed', txHash: '0xabc' },
      ],
    });
  });

  it('maps one receipt per call when the wallet returns them that way', () => {
    const out = parseCallsStatus(
      { status: 200, receipts: [{ status: '0x1', transactionHash: '0xa' }, { status: '0x0', transactionHash: '0xb' }] },
      2,
    );
    expect(out).toEqual({
      kind: 'settled',
      calls: [
        { status: 'confirmed', txHash: '0xa' },
        { status: 'reverted', txHash: '0xb' },
      ],
    });
  });

  it('reports a pre-execution rejection as failed, which is safe to send again', () => {
    expect(parseCallsStatus({ status: 400 }, 2)).toMatchObject({ kind: 'failed' });
  });

  it('refuses to align a receipt count that matches neither shape', () => {
    const out = parseCallsStatus({ status: 200, receipts: [{ status: '0x1' }, { status: '0x1' }] }, 3);
    expect(out.kind).toBe('unreadable');
  });

  it('refuses a receipt whose status it does not recognise', () => {
    expect(parseCallsStatus({ status: 200, receipts: [{ status: 'maybe' }] }, 1).kind).toBe('unreadable');
  });

  it('treats a failure with no receipts as unknown, not as failed', () => {
    // The difference matters: `failed` resumes, `unreadable` blocks until someone looks.
    const out = parseCallsStatus({ status: 500 }, 2);
    expect(out.kind).toBe('unreadable');
  });

  it('refuses garbage rather than reading it optimistically', () => {
    for (const payload of [null, 'ok', 42, [], {}, { status: 200 }]) {
      expect(parseCallsStatus(payload, 1).kind).toBe('unreadable');
    }
  });
});

// Only whether a batch can still land: it ends a hold, so a doubtful answer never ends one.
describe('batchEnded', () => {
  const ok = { status: '0x1', transactionHash: '0xabc' };
  const bad = { status: '0x0', transactionHash: '0xabc' };

  it('reads a batch the wallet is still working on as pending', () => {
    for (const status of [100, 'PENDING', 'pending']) expect(batchEnded({ status })).toBe('pending');
  });

  it('reads a batch refused before it ran as rejected', () => {
    expect(batchEnded({ status: 400 })).toBe('rejected');
  });

  it('reads a finished batch as confirmed, with or without receipts', () => {
    expect(batchEnded({ status: 200, receipts: [ok] })).toBe('confirmed');
    expect(batchEnded({ status: 200, receipts: [ok, ok] })).toBe('confirmed');
    expect(batchEnded({ status: 200 })).toBe('confirmed');
    expect(batchEnded({ status: 'CONFIRMED' })).toBe('confirmed');
  });

  it('reads a batch that ran into an error, in part or whole, as reverted', () => {
    for (const status of [500, 600, 'FAILED', 'REVERTED']) expect(batchEnded({ status })).toBe('reverted');
    expect(batchEnded({ status: 200, receipts: [ok, bad] })).toBe('reverted');
  });

  it('never ends on an answer it cannot read', () => {
    for (const raw of [null, undefined, 'ok', 42, [], {}, { status: 'WHO KNOWS' }, { status: 777 }, { receipts: [{ status: 'maybe' }] }]) {
      expect(batchEnded(raw), JSON.stringify(raw)).toBe('unread');
    }
  });
});
