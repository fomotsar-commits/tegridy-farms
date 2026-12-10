// The two one-click hooks send one wallet_sendCalls batch, which answers with an id and nothing
// else. The id is noted so a reload or another tab finds the trade, and a trade this wallet sent
// that is not answered stops the next one: the hook says so with an error that is not a wallet fault.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const WALLET = '0x1111111111111111111111111111111111111111' as const;
const OTHER = `0x${'ee'.repeat(32)}`;
const NOTES = `tegridy:swap-pending:v1:1:${WALLET}`;
const earlier = () => JSON.stringify([{ hash: OTHER, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]);
const notes = () => JSON.parse(localStorage.getItem(NOTES) ?? '[]') as { hash: string; what: string; other?: boolean; batch?: boolean }[];

const state = vi.hoisted(() => ({
  request: null as null | ((args: { method: string; params?: unknown[] }) => Promise<unknown>),
  sent: [] as string[],
  gate: null as null | Promise<void>,
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: WALLET, connector: { getProvider: () => Promise.resolve({ request: state.request! }) } }),
  useChainId: () => 1,
  usePublicClient: () => undefined,
}));
vi.mock('../lib/launcher/config', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/launcher/config')>()), isLauncherEnabled: () => true }));
vi.mock('../lib/launcher/launchBuy', () => ({ buildLaunchBuyCalls: () => [{ to: `0x${'5'.repeat(40)}`, data: '0x', value: 1n }] }));

import { useOneClickStake } from './useOneClickStake';
import { useOneClickLaunchBuy } from './useOneClickLaunchBuy';
import { HoldRefusal } from './useSwapHold';

const buyParams = { paymentToken: `0x${'0'.repeat(40)}`, router: `0x${'6'.repeat(40)}`, amountInWei: 10n ** 18n, deadline: 1n, swapCall: {} } as never;

beforeEach(() => {
  localStorage.clear();
  state.sent = [];
  state.gate = null;
  state.request = async ({ method }) => {
    if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } };
    state.sent.push(method);
    if (method === 'wallet_sendCalls') {
      await state.gate;
      return { id: '0xbatch1' };
    }
    throw new Error(`Unsupported: ${method}`);
  };
});
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

describe.each([
  ['one-click stake', () => useOneClickStake(), (r: { current: ReturnType<typeof useOneClickStake> }) => r.current.stakeOneClick(10n ** 18n, 7_776_000n), /^Stake 1 TOWELI/],
  ['one-click launch buy', () => useOneClickLaunchBuy(), (r: { current: ReturnType<typeof useOneClickLaunchBuy> }) => r.current.buyOneClick(buyParams), /^Launch buy/],
] as const)('%s', (_name, hook, send, what) => {
  it('notes the batch under the wallet\'s own id, as a transaction that is not a swap', async () => {
    const { result } = renderHook(hook as never);
    await settle();
    let id = '';
    await act(async () => { id = await send(result as never); });
    expect(id).toBe('0xbatch1');
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: '0xbatch1', batch: true, other: true });
    expect(notes()[0]!.what).toMatch(what);
  });

  it('sends nothing while a trade this wallet sent is unanswered, and says so without blaming the wallet', async () => {
    localStorage.setItem(NOTES, earlier());
    const { result } = renderHook(hook as never);
    await settle();
    let error: unknown;
    await act(async () => { await send(result as never).catch((e: unknown) => { error = e; }); });
    expect(error).toBeInstanceOf(HoldRefusal);
    expect((error as Error).message).toBe('Your earlier swap is not confirmed yet, so this one was not sent.');
    expect(state.sent).not.toContain('wallet_sendCalls');
  });

  it('sends a second batch only once the first is answered: the second press finds the note', async () => {
    const { result } = renderHook(hook as never);
    await settle();
    await act(async () => { await send(result as never); });
    let error: unknown;
    await act(async () => { await send(result as never).catch((e: unknown) => { error = e; }); });
    expect(error).toBeInstanceOf(HoldRefusal);
    expect(state.sent.filter((m) => m === 'wallet_sendCalls')).toHaveLength(1);
  });

  it('sends once however many times it is pressed while the wallet is still asking', async () => {
    let open!: () => void;
    state.gate = new Promise<void>((r) => { open = r; });
    const { result } = renderHook(hook as never);
    await settle();
    const errors: unknown[] = [];
    await act(async () => {
      const first = send(result as never);
      const second = send(result as never).catch((e: unknown) => { errors.push(e); });
      await second;
      open();
      await first;
    });
    expect(state.sent.filter((m) => m === 'wallet_sendCalls')).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(HoldRefusal);
  });
});
