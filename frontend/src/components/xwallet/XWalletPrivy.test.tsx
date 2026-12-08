import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';

// Privy's hooks, held here so each test sets what Privy would answer.
const h = vi.hoisted(() => ({
  privy: { ready: true, authenticated: false, user: null as unknown, logout: vi.fn() },
  oauth: { initOAuth: vi.fn(), state: { status: 'initial' } as { status: string }, loading: false },
  exportWallet: vi.fn(),
  providerProps: [] as Record<string, unknown>[],
}));

vi.mock('@privy-io/react-auth', () => ({
  PrivyProvider: ({ children, ...props }: { children: ReactNode } & Record<string, unknown>) => {
    h.providerProps.push(props);
    return <>{children}</>;
  },
  usePrivy: () => h.privy,
  useLoginWithOAuth: () => h.oauth,
}));
vi.mock('@privy-io/react-auth/solana', () => ({
  useExportWallet: () => ({ exportWallet: h.exportWallet }),
}));

import XWalletPrivy from './XWalletPrivy';
import { PRIVY_CONFIG } from '../../lib/xWalletExport';

const ADDRESS = 'XWALLETtest1111111111111111111111111111111';
const embedded = (address: string, over: Record<string, unknown> = {}) => ({
  type: 'wallet', chainType: 'solana', walletClientType: 'privy', connectorType: 'embedded',
  walletIndex: 0, id: 'w', recoveryMethod: 'privy-v2', address, ...over,
});
const signedIn = (linkedAccounts: unknown[]) => {
  h.privy.authenticated = true;
  h.privy.user = { id: 'did:privy:x', linkedAccounts };
};

beforeEach(() => {
  h.privy.ready = true;
  h.privy.authenticated = false;
  h.privy.user = null;
  h.privy.logout = vi.fn().mockResolvedValue(undefined);
  h.oauth.initOAuth = vi.fn().mockResolvedValue(undefined);
  h.oauth.state = { status: 'initial' };
  h.oauth.loading = false;
  h.exportWallet = vi.fn().mockResolvedValue(undefined);
  h.providerProps.length = 0;
});

describe("XWalletPrivy: Privy's provider", () => {
  it('gets the App ID and a config that signs in with X only, makes no wallet and moves none', () => {
    render(<XWalletPrivy appId="clappid12345" />);
    expect(h.providerProps[0]).toMatchObject({ appId: 'clappid12345', config: PRIVY_CONFIG });
    expect(PRIVY_CONFIG.loginMethods).toEqual(['twitter']);
    expect(PRIVY_CONFIG.embeddedWallets?.solana?.createOnLogin).toBe('off');
    expect(PRIVY_CONFIG.embeddedWallets?.ethereum?.createOnLogin).toBe('off');
    expect(PRIVY_CONFIG.embeddedWallets?.disableAutomaticMigration).toBe(true);
  });

  it("never asks Privy for the key itself: only Privy's own window shows it", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'XWalletPrivy.tsx'), 'utf8');
    expect(source).toMatch(/useExportWallet/);
    // React SDK hooks that would hand the key, or a signature, to this site's code.
    for (const hook of ['useGetWalletPrivateKey', 'useSignTransaction', 'useSignAndSendTransaction', 'useSignMessage', 'useImportWallet']) {
      expect(source, `${hook} would put the key or a signature in this site's hands`).not.toContain(hook);
    }
  });
});

describe('XWalletPrivy: the panel', () => {
  it('says it is opening while Privy is not ready', () => {
    h.privy.ready = false;
    render(<XWalletPrivy appId="clappid12345" />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening Privy');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('signed out: Continue with X starts an X sign-in that makes no new account', async () => {
    render(<XWalletPrivy appId="clappid12345" />);
    expect(screen.getByTestId('x-wallet-signed-out')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(h.oauth.initOAuth).toHaveBeenCalledWith({ provider: 'twitter', disableSignup: true });
    expect(h.exportWallet).not.toHaveBeenCalled();
  });

  it("signed out after a sign-in that didn't finish: says so", () => {
    h.oauth.state = { status: 'error' };
    render(<XWalletPrivy appId="clappid12345" />);
    expect(screen.getByRole('alert')).toHaveTextContent('X sign-in didn’t finish');
  });

  it('signed in with no X wallet: says so, offers sign out, and no key button', () => {
    signedIn([{ type: 'twitter_oauth' }, embedded('PHANTOM1111111111111111111111111111111111', { walletClientType: 'phantom', connectorType: 'solana_adapter' })]);
    render(<XWalletPrivy appId="clappid12345" />);
    expect(screen.getByTestId('x-wallet-none')).toHaveTextContent('This X account has no wallet on memetics.finance.');
    expect(screen.queryByRole('button', { name: 'Show my key' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out of X on this device' }));
    expect(h.privy.logout).toHaveBeenCalledTimes(1);
  });

  it('signed in: shows the whole address and the warning, and Show my key opens the export for THAT address', async () => {
    signedIn([
      { type: 'twitter_oauth' },
      embedded('0xEthereumEmbedded', { chainType: 'ethereum' }),
      embedded(ADDRESS),
    ]);
    render(<XWalletPrivy appId="clappid12345" />);
    expect(screen.getByTestId('x-wallet-address')).toHaveTextContent(ADDRESS);
    expect(screen.getByTestId('x-wallet-warning')).toHaveTextContent('Anyone with this key can take every coin in this wallet.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show my key' }));
    });
    expect(h.exportWallet).toHaveBeenCalledTimes(1);
    expect(h.exportWallet).toHaveBeenCalledWith({ address: ADDRESS });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("holds the button while Privy's window is open", async () => {
    let close!: () => void;
    h.exportWallet = vi.fn(() => new Promise<void>((resolve) => { close = resolve; }));
    signedIn([embedded(ADDRESS)]);
    render(<XWalletPrivy appId="clappid12345" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show my key' }));
    });
    expect(screen.getByRole('button', { name: 'Privy’s window is open' })).toBeDisabled();
    await act(async () => close());
    expect(screen.getByRole('button', { name: 'Show my key' })).toBeEnabled();
  });

  it("says so when Privy can't show the key", async () => {
    h.exportWallet = vi.fn().mockRejectedValue(new Error('Wallet not ready for export'));
    signedIn([embedded(ADDRESS)]);
    render(<XWalletPrivy appId="clappid12345" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show my key' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Privy couldn’t show the key. Try again.');
    expect(screen.getByRole('button', { name: 'Show my key' })).toBeEnabled();
  });

  it('has no em dash in any state', () => {
    const states: (() => void)[] = [
      () => { h.privy.ready = false; },
      () => { h.oauth.state = { status: 'error' }; },
      () => signedIn([]),
      () => signedIn([embedded(ADDRESS)]),
    ];
    for (const set of states) {
      set();
      const { container, unmount } = render(<XWalletPrivy appId="clappid12345" />);
      expect(container.textContent).not.toContain(String.fromCharCode(0x2014));
      unmount();
    }
  });
});
