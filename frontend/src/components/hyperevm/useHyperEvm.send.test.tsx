/**
 * A HyperEVM step whose receipt was not read may still be pending, with the button usable
 * again: the status line says so, and the run stops there.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const HASH = `0x${'ab'.repeat(32)}` as const;
const OWNER = '0x7000000000000000000000000000000000000007' as const;
const h = vi.hoisted(() => ({ wait: (): Promise<unknown> => Promise.resolve(undefined), sends: 0 }));

vi.mock('wagmi', () => {
  const client = { waitForTransactionReceipt: () => h.wait() };
  return {
    useAccount: () => ({ address: OWNER, isConnected: true }),
    useChainId: () => 999,
    usePublicClient: () => client,
    useSwitchChain: () => ({ switchChainAsync: () => Promise.resolve() }),
    useSendTransaction: () => ({
      sendTransactionAsync: () => {
        h.sends += 1;
        return Promise.resolve(HASH);
      },
    }),
  };
});

import { useHyperEvmSend } from './useHyperEvm';

const step = (label: string) => ({ label, tx: () => Promise.resolve({ to: OWNER, data: '0x' as const, value: 0n }) });

async function runTwoSteps() {
  const { result } = renderHook(() => useHyperEvmSend());
  await act(async () => {
    await result.current.run([step('Approve'), step('Swap')]);
  });
  return result.current.state;
}

beforeEach(() => {
  h.sends = 0;
});

describe('useHyperEvmSend: a step it could not confirm', () => {
  it('says where to look and what to do while it is still pending, and sends nothing more', async () => {
    h.wait = () => Promise.reject(new Error('timed out'));
    const state = await runTwoSteps();
    expect(state).toEqual({
      kind: 'failed',
      hash: HASH,
      // What holds the next send (HyperEvmPoolsSection).
      unsure: true,
      message:
        "Approve could not be confirmed, and nothing after it was sent. Check it on HyperEVMScan before you send it again. If your wallet or the explorer still shows it pending, don't send it again: speed it up or cancel it in your wallet.",
    });
    expect(h.sends).toBe(1);
  });

  it('a step the chain refused is not pending, and is not told it might be', async () => {
    h.wait = () => Promise.resolve({ status: 'reverted', transactionHash: HASH });
    const state = await runTwoSteps();
    expect(state).toEqual({ kind: 'failed', hash: HASH, message: 'Approve was refused on chain. Nothing after it was sent.' });
  });
});
