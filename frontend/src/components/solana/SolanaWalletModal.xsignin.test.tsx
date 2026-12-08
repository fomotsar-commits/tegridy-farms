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
import { PrivySignInWalletAdapter } from '../../lib/solanaPrivyConnect';

/**
 * "Continue with X" (change 14) in the REAL WalletProvider and our modal, with the real
 * adapter over a stand-in for Privy's SDK. Nothing leaves for X: the stand-in only records
 * what it was asked, and the page's way out to the sign-in is watched, not followed.
 */

const h = vi.hoisted(() => ({ asked: [] as Array<{ provider: string; returnTo: string }> }));
vi.mock('@privy-io/js-sdk-core', () => ({
  LocalStorage: class {},
  default: class {
    embeddedWallet = { getURL: () => 'https://auth.privy.io/apps/test/embedded-wallets', onMessage() {} };
    auth = {
      oauth: {
        generateURL: async (provider: string, returnTo: string) => {
          h.asked.push({ provider, returnTo });
          return { url: 'https://x.com/i/oauth2/authorize?state=s1' };
        },
      },
    };
    setMessagePoster() {}
    async initialize() {}
    async getAccessToken() {
      return null;
    }
  },
}));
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
    async connect() {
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

/** A visitor with no wallet in this browser, both sign-ins on. */
function noWalletVisitor(x = new PrivySignInWalletAdapter({ appId: APP_ID })) {
  return [
    new FakeWallet('Phantom', WalletReadyState.NotDetected),
    new FakeWallet('Trust', WalletReadyState.NotDetected),
    new PhantomSignInWalletAdapter({ appId: APP_ID }),
    x,
  ];
}

async function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'open wallets' }));
  return screen.findByRole('dialog');
}

let wentTo: string[];
beforeEach(() => {
  vi.stubEnv('VITE_PHANTOM_APP_ID', APP_ID);
  vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
  h.asked.length = 0;
  wentTo = [];
  vi.spyOn(PrivySignInWalletAdapter, 'goTo').mockImplementation((url) => void wentTo.push(url));
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  document.body.style.overflow = '';
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
});

describe('the X row', () => {
  it('comes right after Google or Apple for a visitor with no wallet, and says no app is needed', async () => {
    mount(noWalletVisitor());
    const rows = within(await openList()).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows.slice(0, 2)).toEqual(['Google or AppleNo app needed', 'X (Twitter)No app needed']);
  });

  it('is not listed at all in a build without a Privy App ID', async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', '');
    mount(noWalletVisitor(new PrivySignInWalletAdapter()));
    const dialog = await openList();
    expect(within(dialog).queryByText('X (Twitter)')).toBeNull();
    expect(within(dialog).getByText('Google or Apple')).toBeInTheDocument();
  });

  it('opens a panel that says who holds the key and that the coins stay here, before anything leaves', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('X (Twitter)'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Continue with X' })).toBeInTheDocument();
    expect(screen.getByTestId('x-sign-in-keys')).toHaveTextContent(
      'Its key is split in two and joined only inside Privy’s secure enclave, never on this site.',
    );
    expect(screen.getByTestId('x-sign-in-way-out')).toHaveTextContent('not sent to another wallet');
    // Instagram: said, never offered as a button that would fail for a personal account.
    expect(screen.getByTestId('x-sign-in-instagram')).toHaveTextContent('only business and creator accounts');
    expect(within(dialog).queryByRole('button', { name: /instagram/i })).toBeNull();
    // The caveats are one press away, closed.
    const fine = screen.getByTestId('x-sign-in-fine-print');
    expect(fine.tagName).toBe('DETAILS');
    expect(fine).not.toHaveAttribute('open');
    expect(fine).toHaveTextContent('This site never sees a key.');
    expect(fine).toHaveTextContent('Lose your X account and you lose this wallet.');
    // Nothing selected, nothing asked of Privy, nowhere to go yet.
    expect(localStorage.getItem('walletName')).toBeNull();
    expect(h.asked).toEqual([]);
    expect(wentTo).toEqual([]);
    expect(dialog.textContent).not.toContain('—');
  });

  it('"Continue with X" selects the row, closes the list, and leaves for X’s sign-in that returns to the swap', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('X (Twitter)'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue with X' }));
    await waitFor(() => expect(wentTo).toEqual(['https://x.com/i/oauth2/authorize?state=s1']));
    expect(h.asked).toEqual([{ provider: 'twitter', returnTo: `${window.location.origin}/solana` }]);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('Privy (X)');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Back to wallets" returns to the list with nothing selected', async () => {
    mount(noWalletVisitor());
    fireEvent.click(within(await openList()).getByText('X (Twitter)'));
    fireEvent.click(screen.getByRole('button', { name: 'Back to wallets' }));
    expect(await within(screen.getByRole('dialog')).findByText('Trust Wallet')).toBeInTheDocument();
    expect(localStorage.getItem('walletName')).toBeNull();
    expect(h.asked).toEqual([]);
  });
});
