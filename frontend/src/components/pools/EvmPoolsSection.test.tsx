/**
 * AN ETHEREUM OR BASE VISITOR SEES THE POOLS WHEREVER THE FORM IS.
 *
 * The home's pools card and the sheet drew only the add / remove form for these networks, with no
 * list and no positions, while Solana's and HyperEVM's drew all three (owner, 2026-12-15: "other
 * chains … their lps dont even show").
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { oneBrbPool, resetFake } from '../../test/fakeFactory';

vi.mock('wagmi', async () => {
  const fake = await import('../../test/fakeFactory');
  return { useAccount: () => ({ address: undefined, isConnected: false }), useChainId: () => 1, useReadContract: fake.useReadContract, useReadContracts: fake.useReadContracts };
});
vi.mock('../swap/LiquidityTab', () => ({
  LiquidityTab: ({ chainId, pick }: { chainId: number; pick?: { b: { symbol: string }; mode?: string } }) => <p data-testid="form">{`${chainId} ${pick ? `${pick.mode} ${pick.b.symbol}` : ''}`}</p>,
}));
vi.mock('../../hooks/useLpPosition', () => ({ useLpPosition: () => ({ stakedLp: 0n, stakedLpFormatted: '0', lpUnread: false }) }));
vi.mock('../ui/WrongChainGuard', () => ({ WrongChainBanner: () => null }));
vi.mock('../ui/CardArt', () => ({ CardArt: () => null }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('../../lib/solana/lp/fieldStore', async (real) => ({ ...(await real<object>()), publishFieldPools: vi.fn(), setFieldView: vi.fn() }));

import { OffSolanaPools } from '../swap/NetworkForms';
import EvmPoolsSection from './EvmPoolsSection';
import { publishFieldPools, setFieldView } from '../../lib/solana/lp/fieldStore';

beforeEach(() => {
  resetFake();
  oneBrbPool();
  vi.mocked(publishFieldPools).mockClear();
  vi.mocked(setFieldView).mockClear();
});

describe('the pools of an EVM network, in a module', () => {
  it('the home card and the sheet draw the form, your positions and every pool; a row opens the form on its pool', async () => {
    render(<MemoryRouter><OffSolanaPools chain="base" /></MemoryRouter>);
    const row = (await screen.findAllByTestId('lp-all-pools-row'))[0]!;
    expect(row).toHaveTextContent('BRB');
    expect(screen.getByTestId('lp-positions')).toBeInTheDocument();
    expect(screen.getByTestId('lp-earn-line')).toHaveTextContent('Venue: up to 0.05%');
    expect(screen.getByTestId('form')).toHaveTextContent(/^8453\s*$/);
    fireEvent.click(within(row).getByRole('button', { name: /^Add/ }));
    expect(screen.getByTestId('form')).toHaveTextContent('8453 add BRB');
  });

  it("only the page hands its list to the page's drawing of tanks", () => {
    const module = render(<MemoryRouter><EvmPoolsSection chainId={8453} /></MemoryRouter>);
    module.unmount();
    expect(publishFieldPools).not.toHaveBeenCalled();
    expect(setFieldView).not.toHaveBeenCalled();
    render(<MemoryRouter><EvmPoolsSection chainId={8453} onSheet /></MemoryRouter>).unmount();
    expect(publishFieldPools).toHaveBeenLastCalledWith(null);
    expect(setFieldView).toHaveBeenCalled();
  });
});
