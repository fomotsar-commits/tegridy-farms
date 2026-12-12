// A launch buy that finds an unanswered trade is not sent: the panel says why and keeps the quote.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Address } from 'viem';
import type { SwapHold } from '../../hooks/useSwapHold';

const HOOK = '0xdddddddddddddddddddddddddddddddddddddddd' as Address;
const TOKEN = '0xcccccccccccccccccccccccccccccccccccccccc' as Address;
const NATIVE = '0x0000000000000000000000000000000000000000' as Address;
const POOL_TUPLE = [NATIVE, TOKEN, 8_388_608, -60, HOOK] as const;

vi.mock('../../lib/launcher/config', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/launcher/config')>()), isLauncherEnabled: () => true }));
const readContract = vi.fn();
const publicClient = { readContract };
vi.mock('wagmi', () => ({ usePublicClient: () => publicClient }));
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError } }));
vi.mock('@whetstone-research/doppler-sdk/evm', () => ({
  Quoter: class { quoteExactInputV4() { return Promise.resolve({ amountOut: 1_000_000n }); } },
  getAddresses: () => ({ universalRouter: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af' }),
}));
const { state } = vi.hoisted(() => ({ state: { refuse: false } }));

import { HoldRefusal } from '../../hooks/useSwapHold';
const buyOneClick = vi.fn(async (): Promise<string> => {
  if (state.refuse) throw new HoldRefusal('Your earlier swap is not confirmed yet, so this one was not sent.');
  return '0xbatch';
});
const hold = (over: Partial<SwapHold>): SwapHold => ({ held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false, noun: 'swap', nounNow: () => 'transaction', notSent: () => '', tellOnce: () => false, sender: () => Object.assign(() => {}, { asking: () => {}, refused: () => {}, unclear: () => {} }), answered: () => {}, release: vi.fn(), ...over });
const hookState = { canBatch: true, buyOneClick, hold: hold({}) };
vi.mock('../../hooks/useOneClickLaunchBuy', () => ({ useOneClickLaunchBuy: () => hookState }));

import { LaunchBuyPanel } from './LaunchBuyPanel';

const NOW = 1_800_000_000;
const quote = async () => {
  render(<LaunchBuyPanel hookAddress={HOOK} tokenAddress={TOKEN} tokenSymbol="TEG" numeraire={NATIVE} now={() => NOW} />);
  fireEvent.change(await screen.findByLabelText('Amount of ETH to spend'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: /get quote/i }));
  await screen.findByText(/minimum you receive/i);
};

beforeEach(() => {
  vi.clearAllMocks();
  state.refuse = false;
  hookState.hold = hold({});
  readContract.mockResolvedValue(POOL_TUPLE);
});

describe('a launch buy while an earlier trade is unanswered', () => {
  it('turns the Buy button off, says why, and offers the way out', async () => {
    hookState.hold = hold({ held: true, shown: [{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'Stake 1 TOWELI', sentAt: Date.now(), other: true, batch: true }], noun: 'transaction' });
    await quote();
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
    expect(screen.getByRole('button', { name: 'I checked my wallet, let me buy again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^buy TEG$/i })).toBeNull();
  });

  it('keeps the quote and says the buy was not sent when the hold refuses at the press', async () => {
    state.refuse = true;
    await quote();
    fireEvent.click(screen.getByRole('button', { name: /^buy TEG$/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Your earlier swap is not confirmed yet, so this one was not sent.'));
    expect(screen.getByRole('button', { name: /^buy TEG$/i })).toBeEnabled();
    expect(screen.queryByText(/this buy wasn’t sent/i)).toBeNull();
  });
});
