// The approval step's button says what it is waiting on: the wallet until the wallet has
// answered, the chain after that. A sent approval can wait on the chain for 30 minutes.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { yieldVenues } from '../../lib/yield/venues';
import type { StepPhase } from '../../hooks/useYieldDeposit';

const venue = yieldVenues().find((v) => v.route.kind === 'erc20-supply')!;
const asset = venue.route.kind === 'erc20-supply' ? venue.route.asset : null;
const h = vi.hoisted(() => ({ phase: 'idle' as string }));

vi.mock('wagmi', () => ({ useSwitchChain: () => ({ switchChain: () => {} }) }));
vi.mock('../../hooks/useYieldDeposit', () => ({
  useYieldDeposit: () => ({
    plan: {
      state: 'needs-approval',
      asset,
      spender: venue.depositTarget,
      amount: 1_000_000n,
      steps: [{ label: 'Approve' }, { label: 'Supply' }],
    },
    stepIndex: 0,
    phase: h.phase as StepPhase,
    hash: undefined,
    explorerUrl: null,
    receiptBalances: null,
    nativeBalance: 10n ** 18n,
    assetBalance: 5_000_000n,
    allowance: 0n,
    submit: () => {},
    reset: () => {},
    hold: { held: false, shown: [], asked: [], waiting: false, noun: 'transaction' },
  }),
}));

import { YieldDepositPanel } from './YieldDepositPanel';

const show = (phase: StepPhase) => {
  h.phase = phase;
  render(
    <MemoryRouter>
      <YieldDepositPanel venue={venue} rocket={null} block={null} />
    </MemoryRouter>,
  );
};
const text = () => document.body.textContent ?? '';

describe('YieldDepositPanel: the approval step', () => {
  beforeEach(() => {
    h.phase = 'idle';
  });

  it('offers the approval before anything is sent', () => {
    show('idle');
    expect((screen.getByRole('button', { name: /^Step 1 of 2/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('names the wallet while the wallet has not answered', () => {
    show('submitting');
    expect((screen.getByRole('button', { name: 'Waiting for your wallet…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a sent approval waits on the chain, and does not name the wallet again', () => {
    show('confirming');
    expect((screen.getByRole('button', { name: 'Waiting for confirmation…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).not.toContain('Waiting for your wallet');
  });
});
