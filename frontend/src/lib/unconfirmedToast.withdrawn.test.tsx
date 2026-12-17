/**
 * "We couldn't confirm this transaction" comes down once the venue has the answer. Left up, it
 * says "we can't tell whether it went through" beside "Loan repaid". This runs the real sonner,
 * whose dismissal is by id.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { Toaster, toast } from 'sonner';
import { readReceiptOutcome, surfaceUnconfirmedTx, withdrawUnconfirmedTx } from './txErrors';

const HASH = `0x${'ab'.repeat(32)}` as const;
const OTHER = `0x${'cd'.repeat(32)}` as const;
const TITLE = "We couldn't confirm this transaction";
const warn = (hash: string) =>
  act(() => surfaceUnconfirmedTx(toast, { hash, explorerUrl: 'https://explorer.example.test/tx', repeatCost: 'a second one buys again.' }));
const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
/** sonner marks a dismissed toast, then unmounts it 200 ms on: an act for each, or the second is still queued. */
const settle = async () => {
  await pause();
  await pause();
};
const receiptOf = (hash: string) => ({ status: 'success', transactionHash: hash });

afterEach(async () => {
  act(() => {
    toast.dismiss();
  });
  await settle();
});

describe('the unconfirmed warning is withdrawn once the answer is known', () => {
  it("comes down for its own transaction, and leaves another one's up", async () => {
    render(<Toaster />);
    warn(HASH);
    warn(OTHER);
    await waitFor(() => expect(screen.getAllByText(TITLE)).toHaveLength(2));
    act(() => withdrawUnconfirmedTx(HASH));
    await settle();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(screen.getByText(/0xcdcdcdcd/)).toBeInTheDocument();
  });

  it('a receipt read directly is an answer', async () => {
    render(<Toaster />);
    warn(HASH);
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    const outcome = await readReceiptOutcome({ getTransactionReceipt: async () => receiptOf(HASH) }, HASH);
    expect(outcome.kind).toBe('success');
    await settle();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('a read that still finds no receipt leaves it up', async () => {
    render(<Toaster />);
    warn(HASH);
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect((await readReceiptOutcome({ getTransactionReceipt: async () => null }, HASH)).kind).toBe('unreadable');
    await settle();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
  });

  it('the same transaction can warn again after its warning came down', async () => {
    render(<Toaster />);
    warn(HASH);
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    act(() => withdrawUnconfirmedTx(HASH));
    await settle();
    expect(screen.queryByText(TITLE)).toBeNull();
    warn(HASH);
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });

  it('a transaction that never warned has nothing to withdraw', async () => {
    render(<Toaster />);
    warn(OTHER);
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    act(() => withdrawUnconfirmedTx(HASH));
    await settle();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
  });

  it('is taken down once, by its own id', () => {
    const dismissed: unknown[] = [];
    const double = { warning: () => undefined, dismiss: (id?: string) => dismissed.push(id) };
    surfaceUnconfirmedTx(double, { hash: HASH, explorerUrl: 'https://explorer.example.test/tx', repeatCost: 'x.' });
    withdrawUnconfirmedTx(HASH);
    withdrawUnconfirmedTx(HASH);
    expect(dismissed).toEqual([`unconfirmed-${HASH}`]);
  });

  it('a toast double with no dismiss is left alone', () => {
    const double = { warning: () => undefined };
    surfaceUnconfirmedTx(double, { hash: HASH, explorerUrl: 'https://explorer.example.test/tx', repeatCost: 'x.' });
    expect(() => withdrawUnconfirmedTx(HASH)).not.toThrow();
  });
});
