// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  BaseMessageSignerWalletAdapter,
  WalletReadyState,
  type SupportedTransactionVersions,
  type WalletName,
} from '@solana/wallet-adapter-base';
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { SolanaWalletModalProvider } from './SolanaWalletModal';
import { PhantomSignInWalletAdapter } from '../../lib/solanaPhantomConnect';

/**
 * "Continue with Google or Apple" in the REAL WalletProvider and our modal, with the real
 * adapter over a stand-in for Phantom's SDK. Nothing leaves for Phantom: the stand-in's
 * connect() only records what it was asked.
 */

const h = vi.hoisted(() => ({ connects: [] as Array<{ provider: string }> }));
vi.mock('@phantom/browser-sdk', () => ({
  AddressType: { solana: 'Solana' },
  BrowserSDK: class {
    async autoConnect() {}
    isConnected() {
      return false;
    }
    getAddresses() {
      return [];
    }
    async connect(options: { provider: string }) {
      h.connects.push(options);
      return { addresses: [], status: 'pending' };
    }
    async disconnect() {}
  },
}));

const APP_ID = 'test-app-id-0001';

class FakeWallet extends BaseMessageSignerWalletAdapter {
  name: WalletName;
  url = 'https://example.test';
  icon = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';
  readonly supportedTransactionVersions: SupportedTransactionVersions = new Set(['legacy' as const, 0 as const]);
  private _rs: WalletReadyState;
  constructor(name: string, rs: WalletReadyState) {
    super();
    this.name = name as WalletName;
    this._rs = rs;
  }
  get publicKey() {
    return null;
  }
  get connecting() {
    return false;
  }
  get readyState() {
    return this._rs;
  }
  override async autoConnect() {}
  async connect() {}
  async disconnect() {}
  async signTransaction<T>(t: T) {
    return t;
  }
  async signMessage(m: Uint8Array) {
    return m;
  }
}

function Opener() {
  const { setVisible } = useWalletModal();
  return (
    <button type="button" onClick={() => setVisible(true)}>
      open wallets
    </button>
  );
}

function mount(adapters: unknown[]) {
  return render(
    <ConnectionProvider endpoint="http://127.0.0.1:8899">
      <WalletProvider wallets={adapters as never} autoConnect>
        <SolanaWalletModalProvider>
          <Opener />
        </SolanaWalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>,
  );
}

/** A visitor with no wallet in this browser: every named wallet is NotDetected. */
function noWalletVisitor(signIn = new PhantomSignInWalletAdapter({ appId: APP_ID })) {
  return [new FakeWallet('Phantom', WalletReadyState.NotDetected), new FakeWallet('Trust', WalletReadyState.NotDetected), signIn];
}

async function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'open wallets' }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  vi.stubEnv('VITE_PHANTOM_APP_ID', APP_ID);
  h.connects.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  document.body.style.overflow = '';
});

describe('the Google or Apple row', () => {
  it('is first for a visitor with no wallet, and says no app is needed', async () => {
    mount(noWalletVisitor());
    const rows = within(await openList()).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows[0]).toBe('Google or AppleNo app needed');
  });

  it('is not listed at all in a build without an App ID', async () => {
    vi.stubEnv('VITE_PHANTOM_APP_ID', '');
    mount(noWalletVisitor(new PhantomSignInWalletAdapter()));
    const dialog = await openList();
    expect(within(dialog).queryByText('Google or Apple')).toBeNull();
  });

  it('opens a panel that says Phantom holds the keys, before anything leaves the page', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('Google or Apple'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Continue with Google or Apple' })).toBeInTheDocument();
    expect(screen.getByTestId('sign-in-keys')).toHaveTextContent('Phantom holds its keys, not this site.');
    // The caveats are one press away, closed.
    const fine = screen.getByTestId('sign-in-fine-print');
    expect(fine.tagName).toBe('DETAILS');
    expect(fine).not.toHaveAttribute('open');
    expect(fine).toHaveTextContent('This site never sees a key.');
    expect(fine).toHaveTextContent('no approval screen of its own');
    // Nothing selected, nothing asked of Phantom yet.
    expect(localStorage.getItem('walletName')).toBeNull();
    expect(h.connects).toEqual([]);
    expect(dialog.textContent).not.toContain('—');
  });

  it('"Continue with Apple" picks Apple, selects the row, closes the list, and asks Phantom for that sign-in', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('Google or Apple'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Apple' }));
    await waitFor(() => expect(h.connects).toEqual([{ provider: 'apple' }]));
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('Phantom (Google or Apple)');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Back to wallets" returns to the list with nothing selected', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('Google or Apple'));
    fireEvent.click(screen.getByRole('button', { name: 'Back to wallets' }));
    expect(await within(screen.getByRole('dialog')).findByText('Trust Wallet')).toBeInTheDocument();
    expect(localStorage.getItem('walletName')).toBeNull();
    expect(h.connects).toEqual([]);
  });
});
