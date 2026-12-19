// A CoW order is not signed, and a signed one is not submitted, while a swap this wallet sent
// is unanswered. The button is off when held; a swap another tab sends after the press is not
// seen by it, so the flow asks again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  sign: vi.fn(),
  // Plenty of balance and allowance: no approval leg.
  client: { readContract: vi.fn(async () => 10n ** 24n) },
}));

vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useAccount: () => ({ address: `0x${'5a'.repeat(20)}` }),
  usePublicClient: () => h.client,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
  useSignTypedData: () => ({ signTypedDataAsync: h.sign }),
}));

import { useCowSwap } from './useCowSwap';

const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.sign.mockResolvedValue(`0x${'5'.repeat(130)}`);
  fetchMock.mockImplementation(async (url: string) =>
    String(url).includes('quote')
      ? new Response(JSON.stringify({ quote: { sellAmount: '1000000000000000000', buyAmount: '2000000000000000000', feeAmount: '0', validTo: Math.floor(Date.now() / 1000) + 600 }, id: 7 }), { status: 200 })
      : new Response(JSON.stringify('0xuid'), { status: 201 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const orderPosts = () => fetchMock.mock.calls.filter(([url]) => !String(url).includes('quote'));
const params = (held: () => boolean) => ({
  sellToken: { symbol: 'SELL', address: `0x${'3'.repeat(40)}`, decimals: 18 },
  buyToken: { symbol: 'BUY', address: `0x${'4'.repeat(40)}`, decimals: 18 },
  sellAmount: 10n ** 18n,
  slippagePct: 0.5,
  held,
});

async function place(held: () => boolean) {
  const { result } = renderHook(() => useCowSwap());
  let uid: string | null = null;
  await act(async () => { uid = await result.current.placeSwap(params(held)); });
  return uid;
}

describe('CoW placement while a swap is unanswered', () => {
  it('signs nothing when the hold is there by the time of signing', async () => {
    const uid = await place(() => true);
    expect(h.sign, 'an order was signed beside a pending swap').not.toHaveBeenCalled();
    expect(orderPosts()).toHaveLength(0);
    expect(uid).toBeNull();
    expect(h.toast.error.mock.calls.map(([t]) => t)).toContain('Your earlier swap is not confirmed yet, so nothing was sent to CoW');
  });

  it('submits nothing when the hold arrives while the wallet is signing', async () => {
    let held = false;
    h.sign.mockImplementationOnce(async () => { held = true; return `0x${'5'.repeat(130)}`; });
    const uid = await place(() => held);
    expect(orderPosts(), 'a signed order was submitted beside a pending swap').toHaveLength(0);
    expect(uid).toBeNull();
  });

  it('places the order when nothing is held', async () => {
    const uid = await place(() => false);
    expect(orderPosts()).toHaveLength(1);
    expect(uid).toBe('0xuid');
  });
});

describe('CoW placement while a transaction that is not a swap is unanswered', () => {
  it('says transaction when it refuses', async () => {
    const { result } = renderHook(() => useCowSwap());
    await act(async () => { await result.current.placeSwap({ ...params(() => true), heldNoun: 'transaction' }); });
    expect(h.sign).not.toHaveBeenCalled();
    expect(h.toast.error.mock.calls.map(([t]) => t)).toContain('Your earlier transaction is not confirmed yet, so nothing was sent to CoW');
  });
});
