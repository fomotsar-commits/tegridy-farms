// The turn-round arrow is off while the wallet is asking or an approval confirms (#1429's read).
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { formatUnits } from 'viem';

const h = vi.hoisted(() => ({ swap: {} as Record<string, unknown>, connected: false }));

vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: h.connected }) }));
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

function swapWith(minimumReceivedRaw: bigint) {
  return {
    addCustomToken: vi.fn(), allAggQuotes: [], approve: vi.fn(), bestAggregatorName: null, customTokens: [],
    pendingSwap: { held: false, waiting: false, shown: [], asked: [] },
    executeSwap: vi.fn(), flipDirection: vi.fn(), fromBalance: '2', fromToken: ETH, hasTegridyPair: false, impactBlocked: false,
    inputAmount: '1', insufficientBalance: false, isConfirming: false, isFromTokenCustom: false, isPending: false,
    isQuoteLoading: false, isSuccess: false, isToTokenCustom: false,
    minimumReceived: formatUnits(minimumReceivedRaw, 18), needsApproval: false, outputAmount: 10n ** 21n,
    outputFormatted: '1284.56789', priceImpact: 0.1, priceImpactUnread: false, routeLabel: 'Uniswap V2', selectedRoute: 'uniswap',
    setFromToken: vi.fn(), setInputAmount: vi.fn(), setSlippage: vi.fn(), setSupportsFeeOnTransfer: vi.fn(), setToToken: vi.fn(),
    slippage: 0.5, supportsFeeOnTransfer: false, swapChainId: 1, tegridyOutputFormatted: '', toBalance: '0', toToken: TOWELI,
    txHash: undefined, uniOutputFormatted: '', venue: { name: 'Ethereum' },
  };
}

describe('EvmSwapPanel: the turn-round arrow', () => {
  const arrow = () => screen.getByRole('button', { name: 'Swap From/To tokens' });
  const draw = () => render(<MemoryRouter><EvmSwapPanel chainId={1} /></MemoryRouter>);

  it('is off while the turn is locked', () => {
    h.swap = { ...swapWith(10n ** 18n), turnLocked: true };
    draw();
    expect(arrow()).toBeDisabled();
  });

  it('is on otherwise', () => {
    h.swap = { ...swapWith(10n ** 18n), turnLocked: false };
    draw();
    expect(arrow()).toBeEnabled();
  });
});

describe('EvmSwapPanel: held by a transaction that is not a swap', () => {
  it('says transaction on the button', () => {
    h.swap = {
      ...swapWith(10n ** 18n),
      pendingSwap: { held: true, waiting: true, asked: [], noun: 'transaction', look: null, release: vi.fn(), holdsNow: () => true, shown: [{ hash: `0x${'f'.repeat(64)}`, nonce: 1, what: 'Zap: Stake', sentAt: Date.now(), other: true }] },
    } as never;
    // Connected, or the form shows Connect where its Swap button goes.
    h.connected = true;
    try {
      render(<MemoryRouter><EvmSwapPanel chainId={1} /></MemoryRouter>);
      expect(screen.getByRole('button', { name: 'Waiting for your earlier transaction' })).toBeDisabled();
    } finally {
      h.connected = false;
    }
  });
});
