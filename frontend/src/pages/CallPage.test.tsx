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
  // Unread by default, as every read here fails; a test says when the caller holds none.
  readBalance: vi.fn(async () => null),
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
import { readBalance, readCallBuy } from '../lib/call/callRead';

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
    // The move is published in an effect after the card draws: on a cold first run it can land a tick later.
    await waitFor(() => expect(screen.getByTestId('move')).toHaveTextContent('call'));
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

/** The page over a buy of `mint`, read from nothing else (every other read fails at once). */
async function openOn(mint: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
  vi.mocked(readCallBuy).mockResolvedValueOnce({
    kind: 'buy',
    buy: { signature: '1'.repeat(64), caller: '9WAugU3gHv4bPaJ5aD7x1d8m2KqyX4aZTq8f2Lr3dy2F', mint, at: 1, bought: 1n, decimals: 6, paid: 1n, account: null, tokenProgram: null },
  });
  render(
    <MemoryRouter initialEntries={[`/call/${'1'.repeat(64)}`]}>
      <Routes>
        <Route path="/call/:signature" element={<CallPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';

// The Fable read at 390, 12-02.
describe('what a stranger meets first', () => {
  it('with no wallet, the one green button keeps the call’s words: Buy with them', async () => {
    await openOn(BAYLA);
    await waitFor(() => expect(screen.getByTestId('call-card')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Buy with them' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Solana Wallet' })).toBeNull();
  });

  // The walk after the train, 12-04: a real caller had sold, and the button still offered to buy "with them".
  it('with no wallet, a call whose caller sold offers a plain Buy, never "with them"', async () => {
    vi.mocked(readBalance).mockResolvedValue(0n);
    await openOn(BAYLA);
    await waitFor(() => expect(screen.getByTestId('call-card')).toHaveAttribute('data-cold'));
    expect(screen.getByRole('button', { name: 'Buy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Buy with them' })).toBeNull();
    vi.mocked(readBalance).mockResolvedValue(null);
  });

  it('the call’s fire burns above the page and under its bars, so it is seen and never covers a card raised over it', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
    const page = Number(/className="min-h-screen relative z-(\d+) /.exec(src('components/layout/AppLayout.tsx'))?.[1]);
    const bars = Number(/fixed bottom-0 left-0 right-0 z-(\d+) /.exec(src('components/layout/BottomNav.tsx'))?.[1]);
    expect(page).toBeGreaterThan(0);
    expect(bars).toBeGreaterThan(page);
    await openOn(BAYLA);
    await waitFor(() => expect(screen.getByTestId('call-card')).toBeInTheDocument());
    const fx = document.querySelector('canvas.receipt-fx') as HTMLCanvasElement;
    expect(Number(fx.style.zIndex)).toBeGreaterThan(page);
    expect(Number(fx.style.zIndex)).toBeLessThan(bars);
  });

  it('a buy of a major coin (its smaller fee has no cut to share) is no call: it says so, and draws no card', async () => {
    await openOn('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    await waitFor(() => expect(screen.getByTestId('call-state')).toHaveTextContent('so a buy of it is not a call'));
    expect(screen.queryByTestId('call-card')).toBeNull();
  });
});
