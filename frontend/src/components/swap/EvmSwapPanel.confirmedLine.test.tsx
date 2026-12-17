/**
 * The line under the Swap button says "Swap confirmed!" only for a swap. The hook's
 * `isSuccess` is true for an approval receipt too, and the hash stays on the approval until
 * the next send, so the line used to read "Swap confirmed!" under an explorer link to the
 * approval, with the swap still unsent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({ swap: {} as Record<string, unknown> }));

vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: false }) }));
vi.mock('@rainbow-me/rainbowkit', () => ({ ConnectButton: { Custom: () => null } }));
vi.mock('framer-motion', () => {
  const passthrough = new Proxy(
    {},
    { get: () => ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> },
  );
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});
vi.mock('../../hooks/useSwap', () => ({ useSwap: () => h.swap }));
vi.mock('../../contexts/PriceContext', () => ({ useTOWELIPriceOptional: () => null }));
vi.mock('../../hooks/useTowelie', () => ({ useTowelie: () => ({ say: vi.fn() }) }));
vi.mock('./CowSwapPanel', () => ({ CowSwapPanel: () => null }));
vi.mock('./MevProtectionPanel', () => ({ MevProtectionPanel: () => null }));
vi.mock('./TokenSelectModal', () => ({ TokenSelectModal: () => null }));
vi.mock('./IslandBasketEvm', () => ({ IslandBasketEvm: () => null }));
vi.mock('../RealYieldProof', () => ({ RealYieldProof: () => null }));
vi.mock('../ArtImg', () => ({ ArtImg: () => null }));
vi.mock('../ui/CardArt', () => ({ CardArt: () => null }));

import { EvmSwapPanel } from './EvmSwapPanel';

const ETH = { symbol: 'ETH', name: 'Ether', address: '0x0000000000000000000000000000000000000000', decimals: 18, isNative: true };
const TOWELI = { symbol: 'TOWELI', name: 'Towelie', address: '0x420698CFdEDdEa6bc78D59bC17798113ad278F9D', decimals: 18 };
const HASH = `0x${'ab'.repeat(32)}`;

function swapWith(over: Record<string, unknown>) {
  return {
    addCustomToken: vi.fn(), allAggQuotes: [], approve: vi.fn(), bestAggregatorName: null, customTokens: [],
    // The swap hold (#1429, #1462, #1467) as the panel reads it: nothing held, nothing asked.
    pendingSwap: { held: false, shown: [], asked: [], waiting: false, look: null, holdsNow: () => false },
    executeSwap: vi.fn(), flipDirection: vi.fn(), fromBalance: '2', fromToken: ETH, hasTegridyPair: false, impactBlocked: false,
    inputAmount: '1', insufficientBalance: false, isConfirming: false, isFromTokenCustom: false, isPending: false,
    isQuoteLoading: false, isSuccess: false, isSwapConfirmed: false, isToTokenCustom: false,
    minimumReceived: '1', needsApproval: false, outputAmount: 10n ** 21n,
    outputFormatted: '1000', priceImpact: 0.1, priceImpactUnread: false, routeLabel: 'Uniswap V2', selectedRoute: 'uniswap',
    setFromToken: vi.fn(), setInputAmount: vi.fn(), setSlippage: vi.fn(), setSupportsFeeOnTransfer: vi.fn(), setToToken: vi.fn(),
    slippage: 0.5, supportsFeeOnTransfer: false, swapChainId: 1, tegridyOutputFormatted: '', toBalance: '0', toToken: TOWELI,
    txHash: undefined, uniOutputFormatted: '', venue: { name: 'Ethereum' },
    ...over,
  };
}

function lineLink() {
  return screen.queryByRole('link', { name: 'View on Explorer' });
}

beforeEach(() => {
  h.swap = swapWith({});
});

describe('EvmSwapPanel: "Swap confirmed!" is for a swap', () => {
  it('says nothing under the button after an approval alone confirms', () => {
    // The hook latches isSuccess for the approval's receipt, with the approval's hash.
    h.swap = swapWith({ isSuccess: true, isSwapConfirmed: false, txHash: HASH });
    render(<MemoryRouter><EvmSwapPanel chainId={1} /></MemoryRouter>);
    expect(screen.queryByText(/Swap confirmed/)).toBeNull();
    expect(lineLink()).toBeNull();
  });

  it('says it, with the swap\'s explorer link, after a swap confirms', () => {
    h.swap = swapWith({ isSuccess: true, isSwapConfirmed: true, txHash: HASH });
    render(<MemoryRouter><EvmSwapPanel chainId={1} /></MemoryRouter>);
    expect(screen.getByText(/Swap confirmed!/)).toBeInTheDocument();
    expect(lineLink()).toHaveAttribute('href', expect.stringContaining(HASH));
  });

  it('says nothing before any send', () => {
    render(<MemoryRouter><EvmSwapPanel chainId={1} /></MemoryRouter>);
    expect(screen.queryByText(/Swap confirmed/)).toBeNull();
  });
});
