/**
 * An unread receipt can belong to a transaction no block holds yet, with the
 * screen's button usable again. Every EVM warning for one says not to send a
 * second: speed up or cancel the first, which reuses its nonce.
 */
import { describe, it, expect, vi } from 'vitest';
import { surfaceReceiptNotice, surfaceUnconfirmedTx, type UnconfirmedToastLike } from './txErrors';
import { receiptResult } from './harvest/evm';
import { txOutcomeResult } from '../nakamigos/lib/txOutcome';

// The words as a visitor reads them, typed here and not imported: this pins them.
const ADVICE = "If your wallet or the explorer still shows it pending, don't send it again: speed it up or cancel it in your wallet.";
const HASH = `0x${'ab'.repeat(32)}` as const;
const TOOK = `0x${'cd'.repeat(32)}` as const;
const SIGNATURE = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const COST = 'a second one buys again.';

function warned(run: (toast: UnconfirmedToastLike) => void): string {
  const warning = vi.fn();
  run({ warning });
  expect(warning).toHaveBeenCalledTimes(1);
  return String((warning.mock.calls[0] as [string, { description: string }])[1].description);
}

describe('the warning for an unread EVM receipt says what to do while it is still pending', () => {
  it('the shared pop-up, after what a resend of a landed one costs', () => {
    const said = warned((toast) => surfaceUnconfirmedTx(toast, { hash: HASH, explorerUrl: 'https://x', repeatCost: COST }));
    expect(said.endsWith(`if it landed, ${COST} ${ADVICE}`), said).toBe(true);
  });

  it('the shared pop-up stays a minute: it is long, and it is about money', () => {
    const warning = vi.fn();
    surfaceUnconfirmedTx({ warning }, { hash: HASH, explorerUrl: 'https://x', repeatCost: COST });
    expect((warning.mock.calls[0] as [string, { duration: number }])[1].duration).toBe(60_000);
  });

  it('a direct wait that read nothing says the same', () => {
    const said = warned((toast) => surfaceReceiptNotice(toast, { kind: 'unreadable', error: null }, { hash: HASH, chainId: 8453, repeatCost: COST }));
    expect(said.endsWith(ADVICE), said).toBe(true);
  });

  it('a replaced transaction is not pending, and is not told it might be', () => {
    const said = warned((toast) =>
      surfaceReceiptNotice(
        toast,
        { kind: 'replaced', receipt: {}, replacement: { hash: TOOK, reason: 'cancelled' } },
        { hash: HASH, chainId: 1, repeatCost: COST },
      ),
    );
    expect(said).not.toMatch(/pending/i);
  });

  it('a Solana signature gets no speed-up or cancel advice: that chain has neither', () => {
    const said = warned((toast) => surfaceUnconfirmedTx(toast, { hash: SIGNATURE, explorerUrl: 'https://x', repeatCost: COST }));
    expect(said.endsWith(`if it landed, ${COST}`), said).toBe(true);
    expect(said).not.toMatch(/pending|speed it up/i);
  });

  it('the marketplace words its own, and says it too', () => {
    const words = { reverted: { error: 'reverted', message: 'x' }, ifLanded: 'it is already done.' };
    const unread = txOutcomeResult({ kind: 'unreadable', hash: HASH, sentHash: HASH, error: new Error('rpc') }, words);
    expect(unread.message.endsWith(`if it landed, it is already done. ${ADVICE}`), unread.message).toBe(true);
    const cancelled = txOutcomeResult({ kind: 'replaced', reason: 'cancelled', hash: TOOK, sentHash: HASH }, words);
    expect(cancelled.message).not.toMatch(/pending/i);
  });

  it('a harvest claim whose receipt was not read says it on its own line', () => {
    const unread = receiptResult({ kind: 'unreadable', error: null }, HASH);
    expect('reason' in unread && unread.reason.endsWith(ADVICE), JSON.stringify(unread)).toBe(true);
    const replaced = receiptResult({ kind: 'replaced', receipt: {}, replacement: { hash: TOOK, reason: 'cancelled' } }, HASH);
    expect(JSON.stringify(replaced)).not.toMatch(/pending/i);
  });
});
