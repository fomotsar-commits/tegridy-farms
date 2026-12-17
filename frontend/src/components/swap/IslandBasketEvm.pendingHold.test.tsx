// An island order whose transaction was sent and not answered holds the next order, and
// holds it too when the swap form on the same chain sent the pending one (owner,
// 2026-12-03). Before: a reopened basket sent the whole order again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils/render';
import { type EvmLegQuote } from '../../lib/evm/islandBasketEvm';

const h = vi.hoisted(() => ({
  account: { address: '0x00000000000000000000000000000000000000aa' as `0x${string}`, isConnected: true },
  send: vi.fn(),
  quotes: vi.fn(),
  receipt: vi.fn(),
  client: {
    estimateGas: vi.fn(async () => 100_000n),
    estimateFeesPerGas: vi.fn(async () => ({ maxFeePerGas: 1_000_000_000n })),
    readContract: vi.fn(),
    simulateContract: vi.fn(),
    // The chain, asked directly: it knows the transaction and has no receipt yet.
    getTransactionReceipt: vi.fn(async ({ hash }: { hash: string }) => {
      throw Object.assign(new Error(`no receipt for ${hash}`), { name: 'TransactionReceiptNotFoundError' });
    }),
    getTransaction: vi.fn(async () => ({ nonce: 3, blockNumber: null })),
    getTransactionCount: vi.fn(async () => 3),
  },
}));

vi.mock('wagmi', () => ({
  useAccount: () => h.account,
  useBalance: () => ({ data: { value: 10n ** 18n }, refetch: vi.fn() }),
  usePublicClient: () => h.client,
  useSendTransaction: () => ({ sendTransactionAsync: h.send }),
}));
vi.mock('../../contexts/PriceContext', () => ({ useTOWELIPriceOptional: () => ({ ethUsd: 0, ethUsdForDisplay: 2401 }) }));
vi.mock('../../lib/evm/islandBasketEvm', async (orig) => ({ ...(await orig<typeof import('../../lib/evm/islandBasketEvm')>()), quoteEvmLegs: h.quotes }));
vi.mock('../../lib/txErrors', async (orig) => ({ ...(await orig<typeof import('../../lib/txErrors')>()), waitForReceiptOutcome: h.receipt, surfaceReceiptNotice: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

import { IslandBasketEvm } from './IslandBasketEvm';
import { NO_FUNDS, REQUEST_EXPIRED, walletError } from '../../test-utils/walletErrors';

const SAFE = '0xfc5D5018E557941A3BB7Ff057d1B0c2eCC09fbf1' as const;
const HASH = `0x${'d'.repeat(64)}`;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.quotes.mockImplementation(async (_c: unknown, _v: unknown, legs: { coin: EvmLegQuote['coin']; amountIn: bigint }[]): Promise<EvmLegQuote[]> =>
    legs.map((l) => ({ coin: l.coin, amountIn: l.amountIn, outside: l.coin.pools.map((pool) => ({ pool, out: 1_000_000n })), ours: null, venueFee: { bps: 50n, recipient: SAFE }, unread: false })));
  h.send.mockResolvedValue(HASH);
  h.receipt.mockResolvedValue({ kind: 'success', receipt: {}, replacement: null });
});

async function open() {
  renderWithProviders(<IslandBasketEvm chainId={8453} slippagePct={1} />);
  fireEvent.click(screen.getByTestId('island-basket-open'));
  // Priced, whatever the button then says.
  await waitFor(() => expect(screen.getByTestId('island-basket-buy')).toHaveTextContent(/Buy all 6|Waiting for your earlier swap|Check your wallet first/));
}
const buy = () => screen.getByTestId('island-basket-buy');

describe('the island order and a pending transaction', () => {
  it('after an order whose receipt cannot be read, a reopened basket sends nothing more', async () => {
    h.receipt.mockResolvedValueOnce({ kind: 'unreadable', error: new Error('timeout') });
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(screen.getAllByText('Sent, not confirmed').length).toBeGreaterThan(0));
    expect(h.send).toHaveBeenCalledTimes(1);

    cleanup();
    await open();
    fireEvent.click(buy());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send, 'a second order was sent while the first was not confirmed').toHaveBeenCalledTimes(1);
    expect(buy()).toBeDisabled();
    expect(screen.getByText('Your earlier swap is not confirmed yet')).toBeInTheDocument();
  });

  it('a swap pending from the form on this chain holds the order', async () => {
    localStorage.setItem(`tegridy:swap-pending:v1:8453:${h.account.address}:${HASH}`, JSON.stringify({ hash: HASH, nonce: 3, what: '0.01 ETH for BNKR', sentAt: Date.now() }));
    await open();
    expect(buy()).toBeDisabled();
    fireEvent.click(buy());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send).not.toHaveBeenCalled();
  });

  it('a swap another tab sends during the test run stops the order before the wallet', async () => {
    await open();
    h.client.estimateGas.mockImplementationOnce(async () => {
      localStorage.setItem(`tegridy:swap-pending:v1:8453:${h.account.address}:${HASH}`, JSON.stringify({ hash: HASH, nonce: 3, what: '0.01 ETH for BNKR', sentAt: Date.now() }));
      return 100_000n;
    });
    fireEvent.click(buy());
    await waitFor(() => expect(h.client.estimateFeesPerGas).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send, 'the order went out beside the swap the other tab sent').not.toHaveBeenCalled();
    expect(screen.getByText(/so this order was not sent/)).toBeInTheDocument();
  });

  it('an order that confirms leaves nothing held', async () => {
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(h.receipt).toHaveBeenCalled());
    await waitFor(() => expect(buy()).toHaveTextContent('Buy all 6'));
    cleanup();
    await open();
    expect(buy()).toHaveTextContent('Buy all 6');
    expect(buy()).not.toBeDisabled();
  });
});

describe('the island order behind a transaction that is not a swap', () => {
  it('says transaction on the button, as the notice does', async () => {
    localStorage.setItem(`tegridy:swap-pending:v1:8453:${h.account.address}`, JSON.stringify([{ hash: HASH, nonce: 3, what: 'Zap: Stake', sentAt: Date.now(), other: true }]));
    renderWithProviders(<IslandBasketEvm chainId={8453} slippagePct={1} />);
    fireEvent.click(screen.getByTestId('island-basket-open'));
    await waitFor(() => expect(buy()).toHaveTextContent('Waiting for your earlier transaction'));
    expect(screen.getByText('Your earlier transaction is not confirmed yet')).toBeInTheDocument();
  });
});

describe('the island order while the wallet is still asking', () => {
  // F1 of the read of #1429: nothing was noted until the wallet gave back a hash, so a page
  // reloaded under an open prompt offered the order again, and both orders landed.
  it('a reloaded page holds the order, says why, and lets it go on the button', async () => {
    h.send.mockImplementationOnce(() => new Promise(() => {}));
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));

    cleanup();
    await open();
    fireEvent.click(buy());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send, 'a second order was sent while the wallet was still asking about the first').toHaveBeenCalledTimes(1);
    expect(buy()).toBeDisabled();
    // Nothing is waited on here, and nothing will end by itself: the person is sent to the wallet.
    expect(buy()).toHaveTextContent('Check your wallet first');
    expect(screen.getByText('Your wallet may have an earlier swap waiting')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'I checked my wallet, let me buy again' }));
    await waitFor(() => expect(buy()).not.toBeDisabled());
    fireEvent.click(buy());
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(2));
  });

  it('a wallet that says no leaves nothing held on the next page', async () => {
    h.send.mockRejectedValueOnce(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(screen.getAllByText('You declined').length).toBeGreaterThan(0));
    cleanup();
    await open();
    expect(buy()).toHaveTextContent('Buy all 6');
    expect(buy()).not.toBeDisabled();
  });
});

// F1 of the read of #1462: a request that timed out can still be sent by the wallet.
describe('the island order and a wallet error that does not say whether it was sent', () => {
  it('holds the order here, claims nothing about what was sent, and lets it go on the button', async () => {
    h.send.mockRejectedValueOnce(await walletError(REQUEST_EXPIRED, { via: 'sendTransaction' }));
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(screen.getByText('Your wallet may have an earlier swap waiting')).toBeInTheDocument());
    expect(screen.getAllByText('No clear answer').length, 'the rows say something else about the order').toBeGreaterThan(0);
    expect(screen.queryByText(/did not send it/), 'the page claimed the wallet did not send it').toBeNull();
    expect(buy()).toBeDisabled();
    expect(buy()).toHaveTextContent('Check your wallet first');
    fireEvent.click(buy());
    await new Promise((r) => setTimeout(r, 50));
    expect(h.send, 'a second order was sent while the first could still go through').toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'I checked my wallet, let me buy again' }));
    await waitFor(() => expect(buy()).not.toBeDisabled());
  });

  it('control: not enough ETH for the fee leaves nothing held', async () => {
    h.send.mockRejectedValueOnce(await walletError(NO_FUNDS, { via: 'sendTransaction' }));
    await open();
    fireEvent.click(buy());
    await waitFor(() => expect(screen.getByText(/did not send it/)).toBeInTheDocument());
    expect(screen.queryByText('Your wallet may have an earlier swap waiting')).toBeNull();
    expect(buy()).not.toBeDisabled();
  });
});
