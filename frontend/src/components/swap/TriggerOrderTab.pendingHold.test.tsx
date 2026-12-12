// While a trade this wallet sent is unanswered, the trigger tab says why its button is off.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ME = '0x1111111111111111111111111111111111111111';
vi.mock('wagmi', () => ({
  useAccount: () => ({ isConnected: true, address: ME }),
  useChainId: () => 1,
  usePublicClient: () => ({ getCode: async () => '0x' }),
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
const { arm } = vi.hoisted(() => ({ arm: { armed: true } }));
vi.mock('../../lib/triggers/armState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/triggers/armState')>();
  return {
    ...actual,
    triggerArmState: (input: Parameters<typeof actual.triggerArmState>[0]) =>
      (arm.armed ? { ...actual.triggerArmState(input), armed: true, blockers: [], statusLabel: 'Armed' as const } : actual.triggerArmState(input)),
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

import { TriggerOrderTab } from './TriggerOrderTab';

beforeEach(() => { localStorage.clear(); arm.armed = true; });

describe('the trigger tab while a trade is unanswered', () => {
  it('says why, offers the way out, and keeps the button off', async () => {
    localStorage.setItem(`tegridy:swap-pending:v1:1:${ME}`, JSON.stringify([{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'Stop-loss registration', sentAt: Date.now(), other: true }]));
    render(<TriggerOrderTab />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet'));
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'I checked my wallet, let me trade again' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByRole('button', { name: /^arm /i })).toBeDisabled();
  });
});

describe('the trigger tab when the order cannot be armed', () => {
  it('does not say it is waiting: no wait would arm it', async () => {
    arm.armed = false;
    localStorage.setItem(`tegridy:swap-pending:v1:1:${ME}`, JSON.stringify([{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: '1000 TOWELI for ETH', sentAt: Date.now() }]));
    render(<TriggerOrderTab />);
    await waitFor(() => expect(screen.getByRole('button', { name: /not armed yet/i })).toBeDisabled());
    expect(screen.queryByTestId('swap-pending')).toBeNull();
    expect(screen.queryByRole('button', { name: /waiting for your earlier/i })).toBeNull();
  });
});
