// `wallet_connect` counts a wallet the visitor connected, on either rail, and not a page load
// restoring one. Before 2026-12-16 it was sent by an effect on wagmi's `isConnected`, so every
// page load with a remembered EVM wallet counted again, and no Solana wallet ever counted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackWalletConnect } from './analytics';
import { PICK_WINDOW_MS, evmWalletConnected, resetSolanaConnectCount, solanaWalletConnected, solanaWalletPicked } from './walletConnectCount';

vi.mock('./analytics', () => ({ trackWalletConnect: vi.fn() }));
const counted = vi.mocked(trackWalletConnect);

beforeEach(() => resetSolanaConnectCount());

describe('an EVM wallet', () => {
  it('a connect the visitor made counts, by the wallet’s name', () => {
    evmWalletConnected({ connector: { name: 'MetaMask' }, isReconnected: false });
    expect(counted.mock.calls).toEqual([['MetaMask', 'evm']]);
  });

  it('the page load reconnecting a remembered wallet does not', () => {
    evmWalletConnected({ connector: { name: 'MetaMask' }, isReconnected: true });
    expect(counted).not.toHaveBeenCalled();
  });

  it('the layout counts through wagmi’s connect event, not an effect on "is connected"', () => {
    const layout = readFileSync(join(process.cwd(), 'src/components/layout/AppLayout.tsx'), 'utf8');
    expect(layout).toMatch(/useConnectionEffect\(\{ onConnect: evmWalletConnected \}\)/);
    expect(layout).not.toMatch(/trackWalletConnect\(/);
  });
});

describe('a Solana wallet', () => {
  it('the visitor picks it in the list and it connects: one count', () => {
    solanaWalletPicked('Phantom', 1_000);
    solanaWalletConnected('Phantom', 2_000);
    solanaWalletConnected('Phantom', 3_000);
    expect(counted.mock.calls).toEqual([['Phantom', 'solana']]);
  });

  it('a page restoring the saved wallet, with no pick, does not count', () => {
    solanaWalletConnected('Phantom', 2_000);
    expect(counted).not.toHaveBeenCalled();
  });

  it('another wallet connecting than the one picked, or one long after the pick, does not count', () => {
    solanaWalletPicked('Phantom', 1_000);
    solanaWalletConnected('Solflare', 2_000);
    solanaWalletConnected('Phantom', 1_000 + PICK_WINDOW_MS + 1);
    expect(counted).not.toHaveBeenCalled();
  });

  it('the wallet list marks a pick, and every Solana section reports its connect', () => {
    const modal = readFileSync(join(process.cwd(), 'src/components/solana/SolanaWalletModal.tsx'), 'utf8');
    expect(modal).toMatch(/solanaWalletPicked\(wallet\.adapter\.name\)/);
    expect(modal).toMatch(/solanaWalletConnected\(connectedName\)/);
  });
});
