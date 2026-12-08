// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WalletReadyState, BaseMessageSignerWalletAdapter, type SupportedTransactionVersions, type WalletName } from '@solana/wallet-adapter-base';
import { ConnectionProvider, WalletProvider, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { Keypair, PublicKey } from '@solana/web3.js';
import { SolanaWalletModalProvider } from './SolanaWalletModal';
import { SolanaProviders } from './SolanaProviders';
import {
  PAIRING_REASONS,
  TangemWalletAdapter,
  WalletConnectWalletAdapter,
  resetWalletConnectClientForTests,
} from '../../lib/solanaWalletConnect';
import { orderWallets } from '../../lib/solanaWalletOrder';

/**
 * The WalletConnect row inside the REAL WalletProvider and our modal, with the
 * real adapter over a fake SignClient. The select → connect handoff, the
 * provider clearing the saved wallet when connect() throws, and the dialog's
 * own close paths are what break quietly, so none of that is mocked.
 */

const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const account = Keypair.generate().publicKey.toBase58();

const h = vi.hoisted(() => ({ client: null as unknown, init: null as null | (() => Promise<unknown>) }));
vi.mock('@walletconnect/sign-client', () => ({
  SignClient: { init: () => (h.init ? h.init() : Promise.resolve(h.client)) },
}));

/** A live Solana session, as the store holds it. */
function liveSession(pairingTopic = 'pair-earlier') {
  return {
    topic: 'sess-sol',
    pairingTopic,
    expiry: 9_999_999_999,
    namespaces: { solana: { accounts: [`${MAINNET}:${account}`], methods: ['solana_signTransaction'], events: [] } },
    peer: { metadata: { name: 'Test Wallet' } },
  };
}

function fakeClient() {
  let settle!: { resolve: (s: unknown) => void; reject: (e: unknown) => void };
  const sessions = new Map<string, Record<string, unknown>>();
  const client = {
    sessions,
    approve: () => settle.resolve(liveSession('pairtopic123')),
    decline: () => settle.reject({ code: 5000, message: 'User rejected.' }),
    session: {
      getAll: () => [...sessions.values()],
      get: (t: string) => sessions.get(t),
      update: async (t: string, u: Record<string, unknown>) => sessions.set(t, { ...(sessions.get(t) ?? { topic: t }), ...u }),
    },
    connect: async () => ({
      uri: 'wc:pairtopic123@2?relay-protocol=irn&symKey=00',
      approval: () =>
        new Promise((resolve, reject) => {
          settle = {
            resolve: (s) => {
              sessions.set('sess-sol', s as Record<string, unknown>);
              resolve(s);
            },
            reject,
          };
        }),
    }),
    disconnect: vi.fn(async () => {}),
    on: () => {},
    off: () => {},
  };
  return client;
}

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
  const { publicKey, connecting } = useWallet();
  return (
    <>
      <button type="button" onClick={() => setVisible(true)}>
        open wallets
      </button>
      <output data-testid="pk">{publicKey?.toBase58() ?? ''}</output>
      <output data-testid="connecting">{String(connecting)}</output>
    </>
  );
}

let client: ReturnType<typeof fakeClient>;
let wc: WalletConnectWalletAdapter;

function mount() {
  wc = new WalletConnectWalletAdapter({ projectId: 'test-project' });
  const adapters = [new FakeWallet('Phantom', WalletReadyState.Installed), new FakeWallet('Trust', WalletReadyState.NotDetected), wc];
  return render(
    <ConnectionProvider endpoint="http://127.0.0.1:8899">
      <WalletProvider wallets={adapters} autoConnect>
        <SolanaWalletModalProvider>
          <Opener />
        </SolanaWalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>,
  );
}

async function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'open wallets' }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  // What a production build has: without it the adapter's import() of
  // sign-client is compiled out.
  vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'test-project');
  localStorage.clear();
  resetWalletConnectClientForTests();
  client = fakeClient();
  h.client = client;
  h.init = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  document.body.style.overflow = '';
});

describe('the WalletConnect row', () => {
  it('is last, and says what a click does', async () => {
    mount();
    const dialog = await openList();
    const rows = within(dialog).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows[rows.length - 1]).toBe('WalletConnectScan QR code');
  });

  it('sorts LAST whatever else is listed: passed first, and beside a wallet this venue does not offer', () => {
    // Offered order alone put it last only while every wallet outside that
    // list happened to be Installed (a Wallet Standard extension). A Loadable
    // or NotDetected wallet outside the list ranked after every offered one —
    // after WalletConnect.
    const qr = new WalletConnectWalletAdapter({ projectId: 'test-project' }) as unknown as FakeWallet;
    const others = [
      new FakeWallet('Glow', WalletReadyState.Loadable),
      new FakeWallet('Nightly', WalletReadyState.NotDetected),
      new FakeWallet('Phantom', WalletReadyState.Installed),
      new FakeWallet('Trust', WalletReadyState.Loadable),
    ];
    const orders = [[qr, ...others], [...others, qr], [others[0]!, qr, ...others.slice(1)]];
    for (const adapters of orders) {
      const names = orderWallets(adapters.map((adapter) => ({ adapter, readyState: adapter.readyState }))).map(
        (w) => w.adapter.name,
      );
      expect(names).toHaveLength(adapters.length);
      expect(names[names.length - 1]).toBe('WalletConnect');
    }
  });

  it('Back while WalletConnect is still STARTING returns to the list and ends the attempt', async () => {
    let release!: (c: unknown) => void;
    h.init = () =>
      new Promise((r) => {
        release = r;
      });
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    expect(await screen.findByText('Starting WalletConnect…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to wallets' }));
    expect(await within(screen.getByRole('dialog')).findByText('Trust Wallet')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('walletName')).toBeNull());
    // WalletConnect finishing its start-up afterwards must not bring a QR back.
    await act(async () => {
      release(client);
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();
    expect(wc.getPairing()).toEqual({ phase: 'idle' });
    expect(wc.connecting).toBe(false);
  });

  it('keeps the dialog open and shows the QR; approving connects and closes it', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    expect(await screen.findByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
    // Still there after the dialog's 150 ms close fade would have run.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(screen.getByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('Scan with your phone’s wallet');
    await act(async () => client.approve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('WalletConnect');
  });

  it('"Back to wallets" cancels: the list returns, with no notice, and nothing stays selected', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to wallets' }));
    expect(await within(screen.getByRole('dialog')).findByText('Trust Wallet')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(localStorage.getItem('walletName')).toBeNull());
    expect(client.disconnect).toHaveBeenCalledWith(expect.objectContaining({ topic: 'pairtopic123' }));
  });

  it('a declined connection says so above the list, and a second tap starts a new QR', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    await screen.findByRole('img', { name: 'WalletConnect QR code' });
    await act(async () => client.decline());
    expect(await screen.findByRole('alert')).toHaveTextContent(PAIRING_REASONS.declined);
    await waitFor(() => expect(localStorage.getItem('walletName')).toBeNull());
    fireEvent.click(within(screen.getByRole('dialog')).getByText('WalletConnect'));
    expect(await screen.findByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Escape during the QR closes the dialog AND abandons the pairing', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    await screen.findByRole('img', { name: 'WalletConnect QR code' });
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    // At once, not when the 150 ms fade unmounts the dialog: an approval that
    // lands during the fade must not connect a wallet the visitor just closed.
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(wc.getPairing()).toEqual({ phase: 'idle' });
    expect(wc.connecting).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(localStorage.getItem('walletName')).toBeNull());
    expect(wc.getPairing()).toEqual({ phase: 'idle' });
  });

  it('a failure notice already seen is gone when the list is opened again', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    await screen.findByRole('img', { name: 'WalletConnect QR code' });
    await act(async () => client.decline());
    expect(await screen.findByRole('alert')).toHaveTextContent(PAIRING_REASONS.declined);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openList();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('while a saved WalletConnect session is still being restored', () => {
  // walletName=WalletConnect is saved, so WalletProvider's autoConnect starts
  // a restore on mount, and `connecting` is true until WalletConnect has
  // started. The BAYLA Connect buttons stay enabled meanwhile, so the list
  // can be opened in that state. Nothing here may be lost or stuck.
  let release: ((c: unknown) => void) | undefined;
  async function mountRestoring({ live }: { live: boolean }) {
    localStorage.setItem('walletName', JSON.stringify('WalletConnect'));
    if (live) client.sessions.set('sess-sol', liveSession());
    release = undefined;
    h.init = () =>
      new Promise((r) => {
        release = r;
      });
    mount();
    await waitFor(() => expect(release).toBeDefined());
    expect(screen.getByTestId('connecting')).toHaveTextContent('true');
  }
  /** Outside act(): the dialog's close runs in an effect act() defers. */
  const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

  it('picking ANOTHER wallet stops the restore, and picking WalletConnect later still connects', async () => {
    // WalletProvider calls disconnect() on the wallet being left. Before the
    // fix a restore ignored it: it finished anyway, the adapter read
    // connected while the provider read disconnected, and the later
    // WalletConnect pick then did nothing at all — no QR, no error.
    await mountRestoring({ live: true });
    fireEvent.click(within(await openList()).getByText('Phantom'));
    await act(async () => {
      release!(client);
      await settle(50);
    });
    await settle();
    expect(wc.connected).toBe(false);
    fireEvent.click(within(await openList()).getByText('WalletConnect'));
    // The session is still live, so it is restored without a QR.
    await waitFor(() => expect(screen.getByTestId('pk')).toHaveTextContent(account));
  });

  // The list names a wallet it is waiting on and says to open it, because it
  // may be locked (2026-10-03). None of that is true of WalletConnect: its wait
  // here is this restore, and there is no app of that name to open.
  it('the list does not say it is waiting for WalletConnect to be opened or unlocked', async () => {
    await mountRestoring({ live: false });
    const dialog = await openList();
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(dialog).not.toHaveTextContent(/Waiting for/);
  });

  it('clicking the WalletConnect row with NO session to restore: the click is kept, and the QR follows', async () => {
    await mountRestoring({ live: false });
    fireEvent.click(within(await openList()).getByText('WalletConnect'));
    await act(async () => {
      release!(client);
      await settle(50);
    });
    await settle();
    expect(await screen.findByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
  });

  it('clicking the WalletConnect row with a LIVE session: the restore connects it, and the dialog closes', async () => {
    await mountRestoring({ live: true });
    fireEvent.click(within(await openList()).getByText('WalletConnect'));
    await act(async () => {
      release!(client);
      await settle(50);
    });
    await settle();
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // The top bar's address opens the list while connected (2026-10-02). The
  // WalletConnect row stays open for a QR; connected, there is none to draw,
  // and the row did nothing at all, with the dialog left open.
  it('once CONNECTED over WalletConnect, its row reads Connected and a tap on it closes the list', async () => {
    await mountRestoring({ live: true });
    await act(async () => {
      release!(client);
      await settle(50);
    });
    await settle();
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    const dialog = await openList();
    expect(dialog).toHaveTextContent('Switch Solana wallet');
    const row = within(dialog).getByText('WalletConnect').closest('button')!;
    expect(row).toHaveTextContent('WalletConnectConnected');
    fireEvent.click(row);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
  });

  it('a kept click is dropped by Close: a restore ending during the fade starts no QR', async () => {
    await mountRestoring({ live: false });
    const connect = vi.spyOn(client, 'connect');
    fireEvent.click(within(await openList()).getByText('WalletConnect'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    // Inside the 150 ms fade, while the dialog is still mounted.
    await act(async () => {
      release!(client);
      await settle(20);
    });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('focus follows the dialog between the list and the QR', () => {
  // The row that was clicked, and the Back button, are unmounted by the swap.
  // Focus that was on them fell to <body>, and nothing said the view had
  // changed. It now lands on the new view's title, which a screen reader
  // reads out.
  it('onto the QR view, and back onto the list, focus stays inside the dialog', async () => {
    mount();
    const row = within(await openList()).getByText('WalletConnect').closest('button')!;
    row.focus();
    fireEvent.click(row);
    await screen.findByRole('img', { name: 'WalletConnect QR code' });
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toHaveTextContent('Scan with your phone’s wallet');
    const back = screen.getByRole('button', { name: 'Back to wallets' });
    back.focus();
    fireEvent.click(back);
    await within(dialog).findByText('Trust Wallet');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toHaveTextContent('Connect a wallet on Solana to continue');
  });
});

describe('SolanaProviders and the project id', () => {
  function Names() {
    const { wallets } = useWallet();
    return <output data-testid="names">{wallets.map((w) => w.adapter.name).join(',')}</output>;
  }
  it.each([
    ['unset (CI, previews)', '', false],
    ['set (production)', 'abc123', true],
  ])('%s', (_label, id, present) => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', id);
    render(
      <SolanaProviders>
        <Names />
      </SolanaProviders>,
    );
    const names = screen.getByTestId('names').textContent ?? '';
    expect(names.split(',').includes('WalletConnect')).toBe(present);
    // Tangem rides on the same WalletConnect code: no project id, no row.
    expect(names.split(',').includes('Tangem')).toBe(present);
  });
});

/**
 * CHANGE 7 (owner, 2026-09-30): "None of the trust wallets are connecting to
 * Solana when connected through the QR code" and "jupiter wallet not
 * supported". On a computer without the extension, Trust's row opened the
 * extension's install page and Jupiter had no row; the only Solana QR was a
 * row named "WalletConnect" at the bottom that named neither. Now each row
 * opens that QR, named for the wallet whose phone app scans it.
 */
describe('Trust and Jupiter, not in this browser, open the QR their phone app scans', () => {
  function mountWith(adapters: unknown[]) {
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

  it.each([
    ['Trust', 'Trust Wallet'],
    ['Jupiter', 'Jupiter'],
  ])('%s: its row says "Scan QR code", shows the QR named for it, and never the install page', async (name, label) => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    wc = new WalletConnectWalletAdapter({ projectId: 'test-project' });
    mountWith([new FakeWallet('Phantom', WalletReadyState.Installed), new FakeWallet(name, WalletReadyState.NotDetected), wc]);
    const dialog = await openList();
    const row = within(dialog).getByText(label).closest('button')!;
    expect(row).toHaveTextContent(`${label}Scan QR code`);
    fireEvent.click(row);
    expect(await screen.findByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent(`Scan with ${label} on your phone`);
    expect(open, 'the install page opened instead of the QR').not.toHaveBeenCalled();

    // The extension stays one click away, as the second choice.
    fireEvent.click(screen.getByRole('button', { name: `Use the ${label} extension instead` }));
    expect(open).toHaveBeenCalledWith('https://example.test', '_blank', 'noopener,noreferrer');

    // It is the WalletConnect row's connection: same adapter, same saved name.
    await act(async () => client.approve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('WalletConnect');
  });

  it('the WalletConnect row itself keeps its own wording and offers no extension', async () => {
    mount();
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('WalletConnect'));
    await screen.findByRole('img', { name: 'WalletConnect QR code' });
    expect(screen.getByRole('dialog')).toHaveTextContent('Scan with your phone’s wallet');
    expect(screen.queryByRole('button', { name: /extension instead/ })).toBeNull();
  });

  it('with no WalletConnect row (a phone, or a build without a project id), Trust opens its install page as before', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    mountWith([new FakeWallet('Phantom', WalletReadyState.Installed), new FakeWallet('Trust', WalletReadyState.NotDetected)]);
    const dialog = await openList();
    const row = within(dialog).getByText('Trust Wallet').closest('button')!;
    expect(row).toHaveTextContent('Trust WalletInstall');
    fireEvent.click(row);
    expect(open).toHaveBeenCalledWith('https://example.test', '_blank', 'noopener,noreferrer');
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();
  });

  it('a wallet whose phone app is not known to scan it keeps its install page', async () => {
    // Solflare cannot connect over WalletConnect at all (the QR note says so).
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    wc = new WalletConnectWalletAdapter({ projectId: 'test-project' });
    mountWith([new FakeWallet('Solflare', WalletReadyState.NotDetected), wc]);
    const dialog = await openList();
    const row = within(dialog).getByText('Solflare').closest('button')!;
    expect(row).toHaveTextContent('SolflareInstall');
    fireEvent.click(row);
    expect(open).toHaveBeenCalledWith('https://example.test', '_blank', 'noopener,noreferrer');
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();
  });
});

/**
 * CHANGE 11 (owner, 2026-11-01: "tangem compatible on all chains"). Tangem's
 * phone app connects over WalletConnect only. A computer gets the QR, named
 * for Tangem, with no extension to offer; a phone gets a link into the app,
 * and the approval there connects this page.
 */
describe('Tangem: the QR on a computer, its app on a phone', () => {
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  function mountWith(adapters: unknown[]) {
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
  function onAPhone() {
    Object.defineProperty(navigator, 'userAgent', { value: IPHONE, configurable: true });
  }
  afterEach(() => {
    // The own property shadows jsdom's getter; deleting it brings that back.
    delete (navigator as unknown as Record<string, unknown>).userAgent;
  });

  it('on a computer: its row scans, the QR is named for it, no extension is offered, and the QR row connects', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    wc = new WalletConnectWalletAdapter({ projectId: 'test-project' });
    mountWith([new FakeWallet('Phantom', WalletReadyState.Installed), new TangemWalletAdapter({ projectId: 'test-project' }), wc]);
    const dialog = await openList();
    const row = within(dialog).getByText('Tangem').closest('button')!;
    expect(row).toHaveTextContent('TangemScan QR code');
    fireEvent.click(row);
    expect(await screen.findByRole('img', { name: 'WalletConnect QR code' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('Scan with Tangem on your phone');
    expect(screen.queryByRole('button', { name: /extension instead/ })).toBeNull();
    expect(open, 'tangem.com opened instead of the QR').not.toHaveBeenCalled();

    await act(async () => client.approve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('WalletConnect');
  });

  it('on a phone: its row stays in the dialog, offers the app in place of a QR, and the approval there connects', async () => {
    onAPhone();
    const qr = new WalletConnectWalletAdapter({ projectId: 'test-project' });
    mountWith([new FakeWallet('Phantom', WalletReadyState.Loadable), new TangemWalletAdapter({ projectId: 'test-project' }), qr]);
    const dialog = await openList();
    // On a phone the WalletConnect row pairs with any wallet app (rule 2); Tangem's opens Tangem.
    expect(within(dialog).getByText('WalletConnect').closest('button')).toHaveTextContent('WalletConnectApprove in app');
    const row = within(dialog).getByText('Tangem').closest('button')!;
    expect(row).toHaveTextContent('TangemOpen app');
    fireEvent.click(row);
    expect(await screen.findByRole('heading', { name: 'Approve in Tangem' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Tangem' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();

    await act(async () => client.approve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('Tangem');
  });

  it('on a phone, "Back to wallets" ends the attempt and the list returns', async () => {
    onAPhone();
    mountWith([new TangemWalletAdapter({ projectId: 'test-project' })]);
    const dialog = await openList();
    fireEvent.click(within(dialog).getByText('Tangem'));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to wallets' }));
    expect(await screen.findByRole('heading', { name: /on Solana to continue/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('connecting')).toHaveTextContent('false'));
  });

  it('on a phone, Trust not in this browser still opens its install page: Tangem’s link is no QR for Trust', async () => {
    onAPhone();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    mountWith([new FakeWallet('Trust', WalletReadyState.NotDetected), new TangemWalletAdapter({ projectId: 'test-project' })]);
    const dialog = await openList();
    const row = within(dialog).getByText('Trust Wallet').closest('button')!;
    expect(row).toHaveTextContent('Trust WalletInstall');
    fireEvent.click(row);
    expect(open).toHaveBeenCalledWith('https://example.test', '_blank', 'noopener,noreferrer');
    expect(screen.queryByRole('heading', { name: 'Approve in Tangem' })).toBeNull();
  });
});

describe('the list no longer says the top bar cannot connect Solana', () => {
  // On a Solana page the top bar's Connect opens this list (lib/solanaSurface.ts).
  it('says what it connects, and that an Ethereum or Base connection is separate and stays', async () => {
    mount();
    const dialog = await openList();
    expect(dialog).not.toHaveTextContent('does not connect Solana');
    expect(dialog).toHaveTextContent(
      'Only wallets that work on Solana are listed. This connects your Solana account. An Ethereum or Base connection is separate and stays as it is.',
    );
  });
});

void PublicKey;

describe('the WalletConnect row on a phone (change 12)', () => {
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  beforeEach(() => {
    Object.defineProperty(navigator, 'userAgent', { value: IPHONE, configurable: true });
  });
  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).userAgent;
  });

  it('is listed, offers wallet apps in place of a QR, and the approval there connects', async () => {
    mount();
    const dialog = await openList();
    const row = within(dialog).getByText('WalletConnect').closest('button')!;
    expect(row).toHaveTextContent('WalletConnectApprove in app');
    fireEvent.click(row);
    expect(await screen.findByRole('heading', { name: 'Approve in your wallet app' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Trust Wallet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open another wallet app' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'WalletConnect QR code' })).toBeNull();
    expect(screen.getByRole('dialog').textContent).not.toContain('\u2014');

    await act(async () => client.approve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('pk')).toHaveTextContent(account);
    expect(JSON.parse(localStorage.getItem('walletName') ?? 'null')).toBe('WalletConnect');
  });

  it('"Back to wallets" ends the attempt and the list returns', async () => {
    mount();
    fireEvent.click(within(await openList()).getByText('WalletConnect'));
    await screen.findByRole('heading', { name: 'Approve in your wallet app' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to wallets' }));
    expect(await within(screen.getByRole('dialog')).findByText('Trust Wallet')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('walletName')).toBeNull());
    expect(wc.getPairing()).toEqual({ phase: 'idle' });
  });
});
