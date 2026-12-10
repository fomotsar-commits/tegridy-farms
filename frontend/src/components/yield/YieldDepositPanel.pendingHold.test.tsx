/**
 * A deposit the wallet sent and the chain has not answered holds the deposit button: after
 * leaving, after a reload and in another tab (hooks/useSwapHold.ts). Approvals are not held.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { yieldVenue } from '../../lib/yield/venues';

const USER = '0x00000000000000000000000000000000000000A1';
const HASH = `0x${'ab'.repeat(32)}` as const;
const KEY = `tegridy:swap-pending:v1:1:${USER.toLowerCase()}`;

const w = vi.hoisted(() => ({
  sent: [] as { functionName: string }[],
  /** 'now': the wallet answers at once. 'later': it is still asking until `deliver()`. */
  wallet: 'now' as 'now' | 'later',
  deliver: null as null | (() => void),
  mined: false,
  allowance: 0n as bigint,
}));

vi.mock('wagmi', async () => {
  const { useCallback, useEffect, useRef, useState } = await import('react');
  // The balance reads answer; a receipt is never found, so a hold stays.
  const client = { readContract: () => Promise.resolve(0n) };
  return {
    useAccount: () => ({ address: USER }),
    useChainId: () => 1,
    useSwitchChain: () => ({ switchChain: () => {} }),
    useBalance: () => ({ data: { value: 10n ** 19n } }),
    usePublicClient: () => client,
    useReadContracts: () => ({
      data: [{ status: 'success', result: 10n ** 12n }, { status: 'success', result: w.allowance }],
      refetch: () => Promise.resolve(),
    }),
    // As TanStack: the options' callbacks run even after the component is gone, the call's do not.
    useWriteContract: (opts?: { mutation?: { onSuccess?: (h: string, vars: unknown) => void } }) => {
      const [data, setData] = useState<string>();
      const alive = useRef(true);
      useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
        };
      }, []);
      return {
        data,
        reset: useCallback(() => setData(undefined), []),
        writeContract: (cfg: { functionName: string }, call?: { onSuccess?: (h: string) => void }) => {
          w.sent.push(cfg);
          const answer = () => {
            opts?.mutation?.onSuccess?.(HASH, cfg);
            if (!alive.current) return;
            setData(HASH);
            call?.onSuccess?.(HASH);
          };
          if (w.wallet === 'now') answer();
          else w.deliver = answer;
        },
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: string }) =>
      hash && w.mined
        ? { data: { status: 'success', blockNumber: 10n, transactionHash: hash }, isSuccess: true, isError: false, error: null }
        : { data: undefined, isSuccess: false, isError: false, error: null },
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

import { YieldDepositPanel } from './YieldDepositPanel';

const LIDO = yieldVenue('lido-steth')!;
const AAVE = yieldVenue('aave-v3-usdc')!;

const panel = (venue = LIDO) =>
  render(
    <MemoryRouter>
      <YieldDepositPanel venue={venue} rocket={null} block={null} />
    </MemoryRouter>,
  );
const notes = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { hash: string; what: string; other?: boolean }[];
const swapOut = () =>
  localStorage.setItem(KEY, JSON.stringify([{ hash: `0x${'77'.repeat(32)}`, nonce: 3, what: 'Swap 1 ETH for USDC', sentAt: Date.now() - 60_000 }]));
const type = (amount = '1') => fireEvent.change(screen.getByLabelText(/to deposit/i), { target: { value: amount } });
const cta = () => (LIDO.route.kind === 'none' ? '' : LIDO.route.cta);
const depositButton = () => screen.getByRole('button', { name: new RegExp(`^(${cta()}|Waiting for.*)$`) });
const press = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button);
  });
};

beforeEach(() => {
  localStorage.clear();
  w.sent = [];
  w.wallet = 'now';
  w.deliver = null;
  w.mined = false;
  w.allowance = 0n;
});
afterEach(() => cleanup());

describe('YieldDepositPanel: a deposit the chain has not answered', () => {
  it('keeps the deposit off after a reload, with the notice, until the person says they checked', async () => {
    const first = panel();
    type();
    await press(depositButton());
    first.unmount();
    panel();
    type();
    expect(depositButton()).toBeDisabled();
    expect(depositButton()).toHaveTextContent('Waiting for your earlier transaction');
    expect(screen.getByTestId('swap-pending')).toHaveTextContent('Depositing now could deposit twice.');
    await press(screen.getByRole('button', { name: /i checked my wallet, let me deposit again/i }));
    expect(depositButton()).toBeEnabled();
  });

  it('is noted with what it was, as a transaction that is not a swap', async () => {
    panel();
    type();
    await press(depositButton());
    expect(notes()).toMatchObject([{ hash: HASH, other: true }]);
    expect(notes()[0]!.what).toContain('Lido');
    expect(notes()[0]!.what).toContain('1 ETH');
  });

  it('is noted when the panel was closed while the wallet was asking', async () => {
    w.wallet = 'later';
    const first = panel();
    type();
    await press(depositButton());
    first.unmount();
    await act(async () => w.deliver?.());
    expect(notes().map((n) => n.hash)).toEqual([HASH]);
  });

  it('asks again right before the wallet: another tab\'s note counts before its event', async () => {
    panel();
    type();
    const button = depositButton();
    swapOut();
    await press(button);
    expect(w.sent).toEqual([]);
  });

  it('is let go once this panel reads its receipt', async () => {
    w.mined = true;
    panel();
    type();
    await press(depositButton());
    expect(notes()).toEqual([]);
  });

  it('says waiting only over a deposit that would otherwise run', () => {
    swapOut();
    panel();
    // Nothing typed, then more than the wallet holds: no deposit to hold.
    for (const amount of ['', '100000']) {
      type(amount);
      expect(screen.queryByTestId('swap-pending')).toBeNull();
      expect(screen.queryByRole('button', { name: /waiting for your earlier/i })).toBeNull();
    }
    type();
    expect(depositButton()).toHaveTextContent('Waiting for your earlier swap');
    expect(screen.getByTestId('swap-pending')).toBeInTheDocument();
  });

  it('does not hold or note an approval', async () => {
    swapOut();
    panel(AAVE);
    type();
    const approve = screen.getByRole('button', { name: /^step 1 of 2/i });
    expect(approve).toBeEnabled();
    // Said already here: the deposit after this approval will wait.
    expect(screen.getByTestId('swap-pending')).toHaveTextContent('Depositing stays off');
    await press(approve);
    expect(w.sent.map((c) => c.functionName)).toEqual(['approve']);
    expect(notes().map((n) => n.what)).toEqual(['Swap 1 ETH for USDC']);
  });
});
