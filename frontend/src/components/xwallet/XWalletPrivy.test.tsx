import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import type { PrivyClientConfig } from '@privy-io/react-auth';

// Privy's hooks, held here so each test sets what Privy would answer.
const h = vi.hoisted(() => ({
  privy: { ready: true, authenticated: false, user: null as unknown, logout: vi.fn(), error: null as Error | null },
  oauth: { initOAuth: vi.fn(), state: { status: 'initial' } as { status: string; error?: unknown }, loading: false },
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

const APP_ID = 'clappid123456789012345678';
const ADDRESS = 'XWALLETtest1111111111111111111111111111111';
const DIDNT_LOAD = 'Privy didn’t load. Reload the page to try again.';
const embedded = (address: string, over: Record<string, unknown> = {}) => ({
  type: 'wallet', chainType: 'solana', walletClientType: 'privy', connectorType: 'embedded',
  walletIndex: 0, id: 'w', recoveryMethod: 'privy-v2', address, ...over,
});
const signedIn = (linkedAccounts: unknown[]) => {
  h.privy.authenticated = true;
  h.privy.user = { id: 'did:privy:x', linkedAccounts };
};
const privyError = (code?: string) => Object.assign(new Error('Privy said no'), code ? { privyErrorCode: code } : {});
const pending = () => new Promise<void>(() => { /* X's page is loading */ });

function resetPrivy() {
  h.privy.ready = true;
  h.privy.authenticated = false;
  h.privy.user = null;
  h.privy.error = null;
  h.privy.logout = vi.fn().mockResolvedValue(undefined);
  h.oauth.initOAuth = vi.fn().mockResolvedValue(undefined);
  h.oauth.state = { status: 'initial' };
  h.oauth.loading = false;
  h.exportWallet = vi.fn().mockResolvedValue(undefined);
  h.providerProps.length = 0;
}
beforeEach(resetPrivy);
afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe("XWalletPrivy: Privy's provider", () => {
  it('gets the App ID and a config that signs in with X only, makes no wallet and moves none', () => {
    render(<XWalletPrivy appId={APP_ID} />);
    expect(h.providerProps[0].appId).toBe(APP_ID);
    const config = h.providerProps[0].config as PrivyClientConfig;
    expect(config.loginMethods).toEqual(['twitter']);
    expect(config.embeddedWallets?.solana?.createOnLogin).toBe('off');
    expect(config.embeddedWallets?.ethereum?.createOnLogin).toBe('off');
    expect(config.embeddedWallets?.disableAutomaticMigration).toBe(true);
  });

  it('sends X back to /x-wallet itself, whatever address the visitor came in on', () => {
    // Privy's list of return addresses is exact: a slash, a ?ref= or a #how would not match.
    window.history.replaceState(null, '', '/x-wallet/?ref=tweet&utm_source=x#how');
    render(<XWalletPrivy appId={APP_ID} />);
    const config = h.providerProps[0].config as PrivyClientConfig;
    expect(config.customOAuthRedirectUrl).toBe(`${window.location.origin}/x-wallet`);
  });

  it("never asks Privy for the key itself: only Privy's own frame holds it", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'XWalletPrivy.tsx'), 'utf8');
    expect(source).toMatch(/useExportWallet/);
    // React SDK hooks that would hand the key, or a signature, to this site's code.
    for (const hook of ['useGetWalletPrivateKey', 'useSignTransaction', 'useSignAndSendTransaction', 'useSignMessage', 'useImportWallet']) {
      expect(source, `${hook} would put the key or a signature in this site's hands`).not.toContain(hook);
    }
  });
});

describe('XWalletPrivy: while Privy starts', () => {
  it('says it is opening while Privy is not ready', () => {
    h.privy.ready = false;
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening Privy');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("says Privy didn't load as soon as Privy reports its start failed (no such app, refused, blocked)", () => {
    h.privy.ready = false;
    h.privy.error = new Error('Invalid Privy app ID');
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByRole('alert').textContent).toBe(DIDNT_LOAD);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it("says Privy didn't load when Privy has not answered in 20 seconds, and goes on if it answers later", () => {
    vi.useFakeTimers();
    h.privy.ready = false;
    const { rerender } = render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening Privy');
    act(() => { vi.advanceTimersByTime(19_999); });
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('alert').textContent).toBe(DIDNT_LOAD);
    h.privy.ready = true;
    rerender(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByTestId('x-wallet-signed-out')).toBeInTheDocument();
  });
});

describe('XWalletPrivy: signing in with X', () => {
  it('Continue with X starts an X sign-in that makes no new account', async () => {
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByTestId('x-wallet-signed-out')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(h.oauth.initOAuth).toHaveBeenCalledWith({ provider: 'twitter', disableSignup: true });
    expect(h.exportWallet).not.toHaveBeenCalled();
  });

  it('holds the button from the tap, so a second tap starts no second sign-in', async () => {
    h.oauth.initOAuth = vi.fn(pending);
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    const held = screen.getByRole('button', { name: 'Opening X…' });
    expect(held).toBeDisabled();
    await act(async () => {
      fireEvent.click(held);
    });
    expect(h.oauth.initOAuth).toHaveBeenCalledTimes(1);
  });

  it('lets go of the button if the page is still here 10 seconds after Privy sent it to X', async () => {
    // A phone may open the X app and leave this page as it was, never unloaded.
    vi.useFakeTimers();
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(screen.getByRole('button', { name: 'Opening X…' })).toBeDisabled();
    act(() => { vi.advanceTimersByTime(9_999); });
    expect(screen.getByRole('button', { name: 'Opening X…' })).toBeDisabled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('button', { name: 'Continue with X' })).toBeEnabled();
  });

  it("lets go of the button when the visitor comes back from X's page with Back", async () => {
    h.oauth.initOAuth = vi.fn(pending);
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(screen.getByRole('button', { name: 'Opening X…' })).toBeDisabled();
    // The browser shows the page as it was left (its back-forward cache).
    act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
    expect(screen.getByRole('button', { name: 'Continue with X' })).toBeEnabled();
  });

  it('on the way back from X, says it is finishing the sign-in', () => {
    h.oauth.loading = true;
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByRole('button', { name: 'Finishing sign-in…' })).toBeDisabled();
  });

  it("a start that fails lets go of the button and says the sign-in couldn't start", async () => {
    const failure = privyError();
    h.oauth.initOAuth = vi.fn(async () => {
      h.oauth.state = { status: 'error', error: failure };
      throw failure;
    });
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(screen.getByRole('button', { name: 'Continue with X' })).toBeEnabled();
    expect(screen.getByRole('alert').textContent).toBe('X sign-in couldn’t start. Check your connection and try again.');
  });

  it.each([
    ['user_does_not_exist', 'This X account has no wallet on memetics.finance. If you made one with a different X account, sign in with that one.'],
    ['oauth_user_denied', 'X sign-in was cancelled. Press Continue with X to try again.'],
    ['too_many_requests', 'Too many sign-in tries. Wait a minute, then try again.'],
    ['invalid_data', 'X sign-in didn’t finish, and nothing in your wallet changed. Try again.'],
    [undefined, 'X sign-in didn’t finish, and nothing in your wallet changed. Try again.'],
  ])('a sign-in that came back with %s gets its own line', (code, line) => {
    h.oauth.state = { status: 'error', error: privyError(code) };
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByRole('alert').textContent).toBe(line);
  });

  it('hides the last failure while a new sign-in starts', async () => {
    h.oauth.state = { status: 'error', error: privyError('oauth_user_denied') };
    h.oauth.initOAuth = vi.fn(pending);
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('XWalletPrivy: signed in', () => {
  it('with no X wallet: says so, offers sign out, and no key button', () => {
    signedIn([{ type: 'twitter_oauth' }, embedded('PHANTOM1111111111111111111111111111111111', { walletClientType: 'phantom', connectorType: 'solana_adapter' })]);
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByTestId('x-wallet-none')).toHaveTextContent('This X account has no wallet on memetics.finance.');
    expect(screen.queryByRole('button', { name: 'Copy my key' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out of X on this device' }));
    expect(h.privy.logout).toHaveBeenCalledTimes(1);
  });

  it('shows the whole address and the warning, and Copy my key opens the export for THAT address', async () => {
    signedIn([
      { type: 'twitter_oauth' },
      embedded('0xEthereumEmbedded', { chainType: 'ethereum' }),
      embedded(ADDRESS),
    ]);
    render(<XWalletPrivy appId={APP_ID} />);
    expect(screen.getByTestId('x-wallet-address')).toHaveTextContent(ADDRESS);
    expect(screen.getByTestId('x-wallet-warning')).toHaveTextContent('Anyone with this key can take every coin in this wallet.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy my key' }));
    });
    expect(h.exportWallet).toHaveBeenCalledTimes(1);
    expect(h.exportWallet).toHaveBeenCalledWith({ address: ADDRESS });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("holds the button while Privy's sheet is open", async () => {
    let close!: () => void;
    h.exportWallet = vi.fn(() => new Promise<void>((resolve) => { close = resolve; }));
    signedIn([embedded(ADDRESS)]);
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy my key' }));
    });
    expect(screen.getByRole('button', { name: 'Privy’s sheet is open' })).toBeDisabled();
    await act(async () => close());
    expect(screen.getByRole('button', { name: 'Copy my key' })).toBeEnabled();
  });

  it("says so when Privy can't open the key", async () => {
    h.exportWallet = vi.fn().mockRejectedValue(new Error('Wallet not ready for export'));
    signedIn([embedded(ADDRESS)]);
    render(<XWalletPrivy appId={APP_ID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy my key' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('Privy couldn’t open your key. Try again.');
    expect(screen.getByRole('button', { name: 'Copy my key' })).toBeEnabled();
  });
});

describe('XWalletPrivy: copy', () => {
  it('has no em dash in any state', () => {
    const states: (() => void)[] = [
      () => { h.privy.ready = false; },
      () => { h.privy.ready = false; h.privy.error = new Error('x'); },
      () => { h.oauth.loading = true; },
      ...['user_does_not_exist', 'oauth_user_denied', 'too_many_requests', 'invalid_data'].map((code) => () => {
        h.oauth.state = { status: 'error', error: privyError(code) };
      }),
      () => signedIn([]),
      () => signedIn([embedded(ADDRESS)]),
    ];
    for (const set of states) {
      resetPrivy();
      set();
      const { container, unmount } = render(<XWalletPrivy appId={APP_ID} />);
      expect(container.textContent).not.toContain(String.fromCharCode(0x2014));
      unmount();
    }
  });
});
