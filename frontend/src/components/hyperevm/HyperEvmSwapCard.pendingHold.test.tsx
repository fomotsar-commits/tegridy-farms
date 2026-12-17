// A HyperEVM swap that was sent and not answered holds the next one (owner, 2026-12-03).
// Before: leaving the card and coming back gave a live Review, and a second swap.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils/render';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  receipt: vi.fn(),
  account: { address: '0x00000000000000000000000000000000000000bb' as `0x${string}`, isConnected: true },
  client: {
    getTransactionReceipt: vi.fn(async () => { throw Object.assign(new Error('none'), { name: 'TransactionReceiptNotFoundError' }); }),
    getTransaction: vi.fn(async () => ({ nonce: 3, blockNumber: null })),
    getTransactionCount: vi.fn(async () => 3),
    // No ERC-20 allowance yet, and a Permit2 allowance that needs no signature.
    readContract: vi.fn(async ({ args }: { args: unknown[] }) => (args.length === 2 ? 0n : [10n ** 30n, 4_000_000_000, 0])),
  },
}));

vi.mock('wagmi', () => ({
  useAccount: () => h.account,
  useChainId: () => 999,
  usePublicClient: () => h.client,
  useSendTransaction: () => ({ sendTransactionAsync: h.send }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn() }),
  useSignTypedData: () => ({ signTypedDataAsync: vi.fn() }),
}));
// One object for every render: the card's quote effect is keyed on the pools.
const pools = vi.hoisted(() => ({ state: { status: 'ready' as const, pools: [] } }));
vi.mock('./useHyperEvm', async (orig) => ({
  ...(await orig<typeof import('./useHyperEvm')>()),
  usePools: () => pools,
  useBalance: () => 10n ** 20n,
}));
vi.mock('../../lib/hyperevm/swap', () => ({
  quoteSwap: async (_r: unknown, _v: unknown, _p: unknown, from: { address: string }, to: unknown, amountIn: bigint) => ({
    ok: true,
    best: {
      from, to, amountIn, out: 5_000_000n,
      pool: { address: '0x3000000000000000000000000000000000000003', fee: 3000, token0: { address: '0x5555555555555555555555555555555555555555' }, venueShare0: 0, venueShare1: 0 },
      siteFee: { amount: 1n, token: from },
    },
  }),
  minReceived: (out: bigint) => out,
  priceImpactBps: () => 0,
  buildSwapTx: () => ({ to: '0x1000000000000000000000000000000000000004', data: '0x', value: 1n }),
}));
vi.mock('../../lib/txErrors', async (orig) => ({ ...(await orig<typeof import('../../lib/txErrors')>()), waitForReceiptOutcome: h.receipt }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

import { HyperEvmSwapCard } from './HyperEvmSwapCard';
import { NO_FUNDS, REQUEST_EXPIRED, walletError } from '../../test-utils/walletErrors';

const HASH = `0x${'e'.repeat(64)}`;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.send.mockResolvedValue(HASH);
  h.receipt.mockResolvedValue({ kind: 'success', receipt: {}, replacement: null });
});

/** Fill an amount, wait for the quote, and press Review then Swap if the card allows it. */
async function trySwap() {
  fireEvent.change(screen.getByLabelText('Amount of HYPE to pay'), { target: { value: '1' } });
  await waitFor(() => expect(screen.getByTestId('hyperevm-swap-out')).not.toHaveTextContent(/^(0|…)$/));
  const review = screen.queryByTestId('hyperevm-swap-review-button');
  if (review) fireEvent.click(review);
  const send = screen.queryByTestId('hyperevm-swap-send');
  if (send) fireEvent.click(send);
  await new Promise((r) => setTimeout(r, 50));
}

describe('a HyperEVM swap that was not answered', () => {
  it('holds the next one after leaving and coming back', async () => {
    h.receipt.mockResolvedValueOnce({ kind: 'unreadable', error: new Error('timeout') });
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(1);

    cleanup();
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send, 'a second swap was sent while the first was not confirmed').toHaveBeenCalledTimes(1);
    expect(screen.getByText('Your earlier swap is not confirmed yet')).toBeInTheDocument();
  });

  it('a swap another tab sends while the approval is mining stops this one', async () => {
    h.receipt.mockImplementationOnce(async () => {
      const hash = `0x${'f'.repeat(64)}`;
      const key = `tegridy:swap-pending:v1:999:${h.account.address}:${hash}`;
      localStorage.setItem(key, JSON.stringify({ hash, nonce: 9, what: '1 HYPE for USDC', sentAt: Date.now() }));
      return { kind: 'success', receipt: {}, replacement: null };
    });
    renderWithProviders(<HyperEvmSwapCard />);
    fireEvent.click(screen.getByLabelText('Swap the two coins'));
    fireEvent.change(screen.getByLabelText(/Amount of .+ to pay/), { target: { value: '1' } });
    await waitFor(() => expect(screen.getByTestId('hyperevm-swap-out')).not.toHaveTextContent(/^(0|\u2026)$/));
    fireEvent.click(screen.getByTestId('hyperevm-swap-review-button'));
    fireEvent.click(screen.getByTestId('hyperevm-swap-send'));
    await waitFor(() => expect(h.receipt).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send, 'the swap went out beside the one the other tab sent').toHaveBeenCalledTimes(1);
    expect(screen.getByText(/so this one was not sent/)).toBeInTheDocument();
  });

  it('one that confirms holds nothing', async () => {
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    await waitFor(() => expect(h.receipt).toHaveBeenCalled());
    cleanup();
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(2);
  });
});

describe('a HyperEVM swap behind a transaction that is not a swap', () => {
  it('says transaction on the button, as the notice does', async () => {
    localStorage.setItem(`tegridy:swap-pending:v1:999:${h.account.address}`, JSON.stringify([{ hash: `0x${'f'.repeat(64)}`, nonce: 9, what: 'Zap: Stake', sentAt: Date.now(), other: true }]));
    renderWithProviders(<HyperEvmSwapCard />);
    expect(await screen.findByRole('button', { name: 'Waiting for your earlier transaction' })).toBeDisabled();
  });
});

describe('a HyperEVM swap while the wallet is still asking', () => {
  // F1 of the read of #1429: nothing was noted until the wallet gave back a hash.
  it('a reloaded card holds the swap and says why', async () => {
    h.send.mockImplementationOnce(() => new Promise(() => {}));
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(1);

    cleanup();
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send, 'a second swap was sent while the wallet was still asking about the first').toHaveBeenCalledTimes(1);
    expect(screen.getByText('Your wallet may have an earlier swap waiting')).toBeInTheDocument();
    expect(screen.getByTestId('hyperevm-swap-review-button')).toHaveTextContent('Check your wallet first');
  });

  it('a wallet that says no leaves nothing held', async () => {
    h.send.mockRejectedValueOnce(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(1);
    cleanup();
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(2);
  });
});

// F1 of the read of #1462: a request that timed out can still be sent by the wallet.
describe('a HyperEVM swap and a wallet error that does not say whether it was sent', () => {
  it('holds the card that asked and says so', async () => {
    h.send.mockRejectedValueOnce(await walletError(REQUEST_EXPIRED, { via: 'sendTransaction' }));
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Your wallet may have an earlier swap waiting')).toBeInTheDocument();
    expect(screen.getByText(/Your wallet did not give a clear answer/)).toBeInTheDocument();
    await trySwap();
    expect(h.send, 'a second swap was sent while the first could still go through').toHaveBeenCalledTimes(1);
  });

  it('control: not enough funds leaves nothing held', async () => {
    h.send.mockRejectedValueOnce(await walletError(NO_FUNDS, { via: 'sendTransaction' }));
    renderWithProviders(<HyperEvmSwapCard />);
    await trySwap();
    expect(screen.queryByText('Your wallet may have an earlier swap waiting')).toBeNull();
    await trySwap();
    expect(h.send).toHaveBeenCalledTimes(2);
  });
});
