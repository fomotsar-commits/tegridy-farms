/**
 * "Check on Explorer" opens the explorer and leaves the warning up: a visitor who finds the
 * transaction still pending comes back to the advice and the hash. This runs the real sonner,
 * which closes a toast on its action button unless the press says not to.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Toaster, toast } from 'sonner';
import { surfaceReplacedTx, surfaceUnconfirmedTx } from './txErrors';

const HASH = `0x${'ab'.repeat(32)}` as const;
const TOOK = `0x${'cd'.repeat(32)}` as const;
const URL = 'https://explorer.example.test/tx';
/** Longer than sonner takes to take a dismissed toast off the page. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 600)));

afterEach(async () => {
  act(() => {
    toast.dismiss();
  });
  await settle();
  vi.restoreAllMocks();
});

describe('a warning about a sent transaction survives a look at the explorer', () => {
  it.each([
    ['the unconfirmed warning', () => surfaceUnconfirmedTx(toast, { hash: HASH, explorerUrl: URL, repeatCost: 'a second one buys again.' }), "We couldn't confirm this transaction"],
    ['the replaced warning', () => surfaceReplacedTx(toast, { hash: HASH, replacement: { hash: TOOK, reason: 'unknown' }, explorerUrl: URL }), 'Transaction replaced'],
  ])('%s', async (_name, raise, title) => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Toaster />);
    act(() => {
      raise();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Check on Explorer' }));
    expect(open).toHaveBeenCalledWith(URL, '_blank');
    await settle();
    expect(screen.queryByText(title)).toBeInTheDocument();
  });
});
