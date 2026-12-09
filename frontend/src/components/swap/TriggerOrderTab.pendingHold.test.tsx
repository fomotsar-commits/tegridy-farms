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
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

import { TriggerOrderTab } from './TriggerOrderTab';

beforeEach(() => localStorage.clear());

describe('the trigger tab while a trade is unanswered', () => {
  it('says why, offers the way out, and keeps the button off', async () => {
    localStorage.setItem(`tegridy:swap-pending:v1:1:${ME}`, JSON.stringify([{ hash: `0x${'ee'.repeat(32)}`, nonce: 4, what: 'Stop-loss registration', sentAt: Date.now(), other: true }]));
    render(<TriggerOrderTab />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet'));
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'I checked my wallet, let me trade again' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByRole('button', { name: /not armed yet/i })).toBeDisabled();
  });
});
