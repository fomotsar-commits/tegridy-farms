// THE CALL's page brings its own Solana connection and wallet list (SolanaProviders), as every Solana surface on the
// venue does. Seen on a production build at 390, 2026-12-01: without them the page had no connection, every chain read
// of the call failed at once ("The call could not be read just now"), and no wallet could connect to hold.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';

const read = vi.hoisted(() => ({ rpc: null as unknown }));
vi.mock('../lib/call/callRead', async (orig) => ({
  ...(await orig<typeof import('../lib/call/callRead')>()),
  readCallBuy: vi.fn(async (rpc: unknown) => {
    read.rpc = rpc;
    return { kind: 'not-found' as const };
  }),
}));
// The real providers mount every wallet adapter; here they are the connection alone, marked so the test can see them.
vi.mock('../components/solana/SolanaProviders', async () => {
  const { ConnectionProvider, WalletProvider } = await import('@solana/wallet-adapter-react');
  return {
    SolanaProviders: ({ children }: { children: ReactNode }) => (
      <div data-testid="solana-providers">
        <ConnectionProvider endpoint="http://localhost/api/solrpc">
          <WalletProvider wallets={[]} autoConnect={false}>{children}</WalletProvider>
        </ConnectionProvider>
      </div>
    ),
  };
});
vi.mock('../components/swap/useVenueSwap', () => ({
  useVenueSwap: () => ({ pending: { notes: [], hold: vi.fn(), release: vi.fn(), holdsNow: () => false } }),
}));

import CallPage from './CallPage';
import { clearScreenMoves, useCurrentScreenMove } from '../lib/screenMove';
import { readCallBuy } from '../lib/call/callRead';

function Move() {
  return <p data-testid="move">{useCurrentScreenMove() ?? 'none'}</p>;
}

afterEach(() => {
  cleanup();
  read.rpc = null;
  clearScreenMoves();
  vi.unstubAllGlobals();
});

// One green button a screen (island answer twenty-five, §2): the call's card draws its own, so Bayla's goes quiet.
describe('one green button', () => {
  it('with the call’s card on screen, the screen says it has its own green move', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    vi.mocked(readCallBuy).mockResolvedValueOnce({
      kind: 'buy',
      buy: { signature: '1'.repeat(64), caller: '9WAugU3gHv4bPaJ5aD7x1d8m2KqyX4aZTq8f2Lr3dy2F', mint: '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump', at: 1, bought: 1n, decimals: 6, paid: 1n, account: null, tokenProgram: null },
    });
    render(
      <MemoryRouter initialEntries={[`/call/${'1'.repeat(64)}`]}>
        <Move />
        <Routes>
          <Route path="/call/:signature" element={<CallPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('call-card')).toBeInTheDocument());
    expect(screen.getByTestId('move')).toHaveTextContent('call');
  });
});

describe('the call’s page', () => {
  it('reads the call through its own Solana connection, inside the venue’s Solana providers', async () => {
    render(
      <MemoryRouter initialEntries={[`/call/${'1'.repeat(64)}`]}>
        <Routes>
          <Route path="/call/:signature" element={<CallPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('solana-providers')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('call-state')).toHaveTextContent('No buy with this signature was found on Solana.'));
    expect(read.rpc).toBeTruthy();
    expect(typeof (read.rpc as { getTransaction?: unknown }).getTransaction).toBe('function');
  });
});
