// @vitest-environment node
// (Signs real transactions: under jsdom web3.js's encoder refuses jsdom's Uint8Array, NOTES.md 2026-10-30.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WalletNotConnectedError,
  WalletNotReadyError,
  WalletReadyState,
  WalletSignTransactionError,
} from '@solana/wallet-adapter-base';
import {
  Keypair,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';

/** A stand-in for @phantom/browser-sdk 2.0.5: never Phantom's service, never a real sign-in. */
const h = vi.hoisted(() => ({
  configs: [] as Array<Record<string, unknown>>,
  connects: [] as Array<{ provider: string }>,
  /** The Solana address a session holds, or null. */
  session: null as string | null,
  /** What autoConnect() finds: the exchange of a returning `code`, or a stored session. */
  restores: null as string | null,
  sign: null as null | ((tx: VersionedTransaction) => VersionedTransaction),
}));
vi.mock('@phantom/browser-sdk', () => ({
  AddressType: { solana: 'Solana' },
  BrowserSDK: class {
    constructor(config: Record<string, unknown>) {
      h.configs.push(config);
    }
    async autoConnect() {
      h.session = h.restores;
    }
    isConnected() {
      return h.session !== null;
    }
    getAddresses() {
      return h.session ? [{ addressType: 'Solana', address: h.session }] : [];
    }
    async connect(options: { provider: string }) {
      // The real one saves a pending session and sends the page to connect.phantom.app.
      h.connects.push(options);
      return { addresses: [], status: 'pending' };
    }
    async disconnect() {
      h.session = null;
    }
    get solana() {
      return { signTransaction: async (tx: VersionedTransaction) => h.sign!(tx) };
    }
  },
}));

const mod = await import('./solanaPhantomConnect');
const { phantomTrip } = await import('./signInTrip');
const phantomSignInPending = () => phantomTrip.pending();
const APP_ID = 'test-app-id-0001';
const wallet = Keypair.generate();

/** A browser, as far as this adapter reads one: an address, this tab's storage, history. */
function stubBrowser(href: string) {
  const store = new Map<string, string>();
  const location = new URL(href);
  const win = {
    location: {
      get href() {
        return location.href;
      },
      get origin() {
        return location.origin;
      },
    },
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => {
        const next = new URL(url, location.href);
        location.search = next.search;
        location.pathname = next.pathname;
        location.hash = next.hash;
      },
    },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', {});
  return win;
}

const make = () => new mod.PhantomSignInWalletAdapter({ appId: APP_ID });

function v0Tx(blockhash = '11111111111111111111111111111111'): VersionedTransaction {
  const message = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

beforeEach(() => {
  vi.stubEnv('VITE_PHANTOM_APP_ID', APP_ID);
  h.configs.length = 0;
  h.connects.length = 0;
  h.session = null;
  h.restores = null;
  h.sign = null;
  stubBrowser('https://memetics.test/');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('where the row exists', () => {
  it('only with an App ID: without one it is Unsupported, and WalletProvider drops it', () => {
    expect(make().readyState).toBe(WalletReadyState.Loadable);
    vi.stubEnv('VITE_PHANTOM_APP_ID', '');
    expect(new mod.PhantomSignInWalletAdapter().readyState).toBe(WalletReadyState.Unsupported);
  });

  it('a build without an App ID never loads Phantom’s SDK, whatever it was given', async () => {
    vi.stubEnv('VITE_PHANTOM_APP_ID', '');
    await expect(make().connect()).rejects.toBeInstanceOf(WalletNotReadyError);
    expect(h.configs).toHaveLength(0);
  });
});

describe('the press', () => {
  it('asks Phantom for the sign-in the visitor picked, Google or Apple only (never the extension), back to /solana', async () => {
    const adapter = make();
    adapter.chooseProvider('apple');
    await adapter.connect();
    expect(h.connects).toEqual([{ provider: 'apple' }]);
    expect(h.configs[0]).toMatchObject({
      providers: ['google', 'apple'],
      appId: APP_ID,
      addressTypes: ['Solana'],
      authOptions: { redirectUrl: 'https://memetics.test/solana' },
    });
    expect(adapter.connected).toBe(false);
    expect(mod.PhantomSignInWalletName).toBe('Phantom (Google or Apple)');
  });
});

describe('the return', () => {
  it('connects with the Solana address and takes the one-time code out of the address bar', async () => {
    const win = stubBrowser('https://memetics.test/solana');
    const adapter = make();
    await adapter.connect(); // the press: the trip is marked here
    win.history.replaceState(null, '', '/solana?code=one-time&state=s1');
    h.restores = wallet.publicKey.toBase58();
    const fresh = make(); // a new page load
    await fresh.autoConnect();
    expect(fresh.publicKey?.equals(wallet.publicKey)).toBe(true);
    expect(win.location.href).toBe('https://memetics.test/solana');
  });

  it('takes a visitor who pressed on a coin link back to that coin', async () => {
    const win = stubBrowser('https://memetics.test/solana?out=Coin111');
    const leave = vi.spyOn(mod.PhantomSignInWalletAdapter, 'leaveTo').mockImplementation(() => {});
    await make().connect();
    win.history.replaceState(null, '', '/solana?code=one-time&state=s1');
    h.restores = wallet.publicKey.toBase58();
    await make().autoConnect();
    expect(leave).toHaveBeenCalledWith('/solana?out=Coin111');
  });

  it('an abandoned sign-in takes the visitor nowhere: a later page with nothing to restore stays, and forgets it', async () => {
    const win = stubBrowser('https://memetics.test/solana?out=Coin111');
    const leave = vi.spyOn(mod.PhantomSignInWalletAdapter, 'leaveTo').mockImplementation(() => {});
    await make().connect(); // pressed, then never finished at Google
    win.history.replaceState(null, '', '/launch'); // a while later, another page of the site
    await expect(make().autoConnect()).rejects.toBeInstanceOf(WalletNotConnectedError);
    expect(leave).not.toHaveBeenCalled();
    expect(win.location.href).toBe('https://memetics.test/launch');
    expect(phantomSignInPending()).toBe(false);
  });

  it('a refused sign-in comes back to where the visitor pressed, and the trip is over', async () => {
    const win = stubBrowser('https://memetics.test/solana?out=Coin111');
    const leave = vi.spyOn(mod.PhantomSignInWalletAdapter, 'leaveTo').mockImplementation(() => {});
    await make().connect();
    win.history.replaceState(null, '', '/solana?error=access_denied&state=s1');
    await expect(make().autoConnect()).rejects.toBeInstanceOf(WalletNotConnectedError);
    expect(leave).toHaveBeenCalledWith('/solana?out=Coin111');
    expect(phantomSignInPending()).toBe(false);
  });

  it('with nothing to restore, throws (so the saved choice is forgotten) and leaves a page’s own ?code= alone', async () => {
    const win = stubBrowser('https://memetics.test/r?code=friend');
    await expect(make().autoConnect()).rejects.toBeInstanceOf(WalletNotConnectedError);
    expect(win.location.href).toBe('https://memetics.test/r?code=friend');
  });
});

describe('signing', () => {
  async function connected() {
    h.restores = wallet.publicKey.toBase58();
    const adapter = make();
    await adapter.autoConnect();
    return adapter;
  }

  it("puts Phantom's signature on OUR transaction, once it verifies over our bytes", async () => {
    h.sign = (tx) => {
      const copy = VersionedTransaction.deserialize(tx.serialize());
      copy.sign([wallet]);
      return copy;
    };
    const adapter = await connected();
    const tx = v0Tx();
    const signed = await adapter.signTransaction(tx);
    expect(signed).toBe(tx);
    expect(ed25519.verify(tx.signatures[0]!, tx.message.serialize(), wallet.publicKey.toBytes())).toBe(true);
  });

  it('refuses a signature over anything else, and nothing is signed', async () => {
    // Phantom's service hands back a transaction it changed (another blockhash), signed.
    h.sign = () => {
      const other = v0Tx('SysvarRent111111111111111111111111111111111');
      other.sign([wallet]);
      return other;
    };
    const adapter = await connected();
    const tx = v0Tx();
    await expect(adapter.signTransaction(tx)).rejects.toBeInstanceOf(WalletSignTransactionError);
    expect(tx.signatures[0]!.every((b) => b === 0)).toBe(true);
  });

  it('refuses a signature by another key', async () => {
    const stranger = Keypair.generate();
    h.sign = (tx) => {
      const copy = VersionedTransaction.deserialize(tx.serialize());
      const sig = ed25519.sign(copy.message.serialize(), stranger.secretKey.slice(0, 32));
      copy.signatures[0] = sig;
      return copy;
    };
    const adapter = await connected();
    await expect(adapter.signTransaction(v0Tx())).rejects.toBeInstanceOf(WalletSignTransactionError);
  });

  it('is never asked to sign while disconnected', async () => {
    const adapter = make();
    await expect(adapter.signTransaction(v0Tx())).rejects.toThrow();
  });
});
