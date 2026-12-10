/**
 * A stake the wallet sent and the chain has not answered holds Stake: after leaving, after a
 * reload and in another tab (hooks/useSwapHold.ts). Approving and claiming are not held.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Bungalow } from '../../lib/bungalows';

type ReadCell = { status: 'success'; result: unknown } | { status: 'failure'; error: Error };
type Query = { address: string; functionName: string; args?: readonly unknown[] };
const USER = '0x00000000000000000000000000000000000000a1';
const HASH = `0x${'ab'.repeat(32)}` as const;
const KEY = `tegridy:swap-pending:v1:8453:${USER}`;

const w = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  sent: [] as { functionName: string }[],
  /** 'now': the wallet answers at once. 'later': it is still asking until `deliver()`. */
  wallet: 'now' as 'now' | 'later',
  deliver: null as null | (() => void),
  mined: false,
}));
const keyOf = (q: Query) => `${q.functionName}:${(q.args ?? []).map(String).join(',')}`;

vi.mock('wagmi', () => {
  // A node that has not seen the hash yet: no receipt, so a hold stays.
  const client = {};
  return {
    useAccount: () => ({ address: USER, isConnected: true }),
    useChainId: () => 8453,
    useSwitchChain: () => ({ switchChain: () => {} }),
    usePublicClient: () => client,
    useReadContracts: ({ contracts }: { contracts: Query[] }) => ({
      data: contracts.map((q) => w.answers.get(keyOf(q)) ?? { status: 'failure', error: new Error(`unmocked ${keyOf(q)}`) }),
      isLoading: false,
      refetch: () => Promise.resolve(),
    }),
    useWriteContract: () => ({
      writeContractAsync: (cfg: { functionName: string }) => {
        w.sent.push(cfg);
        return w.wallet === 'now' ? Promise.resolve(HASH) : new Promise((resolve) => (w.deliver = () => resolve(HASH)));
      },
    }),
    useWaitForTransactionReceipt: ({ hash }: { hash?: string }) =>
      hash && w.mined
        ? { data: { status: 'success', transactionHash: hash }, isSuccess: true, isError: false, error: null }
        : { data: undefined, isSuccess: false, isError: false, error: null },
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../RoomTorches', () => ({ RoomTorches: () => null }));

const { EvmLadderPoolLive } = await import('./EvmLadderPoolLive');

const E18 = 10n ** 18n;
const QR = {
  id: 'qr', name: 'QR', symbol: 'QR', chain: 'base',
  address: '0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf',
  stakePool: '0x55B72f09d31f43834bf7Eba42f53a419a716F554',
  poolKind: 'ladder', status: 'SETTLED', tagline: 'x', thumb: '/art/x.jpg', live: true,
} as unknown as Bungalow & { stakePool: string };

const ok = (result: unknown): ReadCell => ({ status: 'success', result });

function seed(allowance = 10_000n * E18) {
  w.answers = new Map(Object.entries({
    'totalSupply:': ok(200n * E18),
    'totalBoosted:': ok(200n * E18),
    'rewardSurplus:': ok(60n * E18),
    'rewardRate:': ok(1_000n),
    'periodFinish:': ok(BigInt(Math.floor(Date.now() / 1000) + 30 * 86_400)),
    'rewardsDuration:': ok(BigInt(60 * 86_400)),
    'decimals:': ok(18),
    [`earned:${USER}`]: ok(5n * E18),
    [`balanceOf:${USER}`]: ok(500n * E18),
    [`allowance:${USER},${QR.stakePool}`]: ok(allowance),
    [`positionsOf:${USER}`]: ok([]),
    'stakingToken:': ok(QR.address),
  }));
}

const notes = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { hash: string; what: string; other?: boolean }[];
const swapOut = () =>
  localStorage.setItem(KEY, JSON.stringify([{ hash: `0x${'77'.repeat(32)}`, nonce: 3, what: 'Swap 1 ETH for QR', sentAt: Date.now() - 60_000 }]));
const type = (amount = '100') => fireEvent.change(screen.getByLabelText(/amount of qr to stake/i), { target: { value: amount } });
const stakeButton = () => screen.getByRole('button', { name: /^Stake for|^Staking|^Waiting for your earlier/ });
const press = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button);
  });
};

beforeEach(() => {
  localStorage.clear();
  seed();
  w.sent = [];
  w.wallet = 'now';
  w.deliver = null;
  w.mined = false;
});
afterEach(() => cleanup());

describe('EvmLadderPoolLive: a stake the chain has not answered', () => {
  it('keeps Stake off after a reload, with the notice, until the person says they checked', async () => {
    const first = render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    await press(stakeButton());
    first.unmount();
    render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    expect(stakeButton()).toBeDisabled();
    expect(stakeButton()).toHaveTextContent('Waiting for your earlier transaction');
    expect(screen.getByTestId('swap-pending')).toHaveTextContent('Staking now could stake twice.');
    // Claim is not a second stake.
    expect(screen.getByRole('button', { name: /claim rewards/i })).toBeEnabled();
    await press(screen.getByRole('button', { name: /i checked my wallet, let me stake again/i }));
    expect(stakeButton()).toBeEnabled();
  });

  it('is noted with what it was, as a transaction that is not a swap', async () => {
    render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    await press(stakeButton());
    expect(notes()).toMatchObject([{ hash: HASH, other: true, what: 'Stake 100 QR' }]);
  });

  it('is noted when the page was left while the wallet was asking', async () => {
    w.wallet = 'later';
    const first = render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    await press(stakeButton());
    first.unmount();
    await act(async () => w.deliver?.());
    expect(notes().map((n) => n.hash)).toEqual([HASH]);
  });

  it('asks again right before the wallet: another tab\'s note counts before its event', async () => {
    render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    const button = stakeButton();
    swapOut();
    await press(button);
    expect(w.sent).toEqual([]);
  });

  it('is let go once this card reads its receipt', async () => {
    w.mined = true;
    render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    await press(stakeButton());
    expect(notes()).toEqual([]);
    expect(stakeButton()).toBeEnabled();
  });

  it('says waiting only over an amount Stake would otherwise take', () => {
    swapOut();
    render(<EvmLadderPoolLive bungalow={QR} />);
    // Nothing typed, then more than the wallet holds: the button is off for that, not for the wait.
    for (const amount of ['', '1000']) {
      type(amount);
      expect(screen.queryByTestId('swap-pending')).toBeNull();
      expect(screen.queryByRole('button', { name: /waiting for your earlier/i })).toBeNull();
    }
    expect(screen.getByRole('button', { name: /more than your balance/i })).toBeDisabled();
    type();
    expect(stakeButton()).toHaveTextContent('Waiting for your earlier swap');
    expect(screen.getByTestId('swap-pending')).toBeInTheDocument();
  });

  it('does not hold or note an approval or a claim', async () => {
    seed(0n);
    swapOut();
    render(<EvmLadderPoolLive bungalow={QR} />);
    type();
    const approve = screen.getByRole('button', { name: /^approve qr/i });
    expect(approve).toBeEnabled();
    await press(approve);
    await press(screen.getByRole('button', { name: /claim rewards/i }));
    expect(w.sent.map((c) => c.functionName)).toEqual(['approve', 'getReward']);
    expect(notes().map((n) => n.what)).toEqual(['Swap 1 ETH for QR']);
  });
});
