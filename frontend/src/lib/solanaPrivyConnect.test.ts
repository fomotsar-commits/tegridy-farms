// @vitest-environment node
// (Signs real transactions: under jsdom web3.js's encoder refuses jsdom's Uint8Array, NOTES.md 2026-10-30.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WalletConnectionError,
  WalletNotConnectedError,
  WalletNotReadyError,
  WalletReadyState,
  WalletSignTransactionError,
} from '@solana/wallet-adapter-base';
import { Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';

type Account = { type: string; chain_type: string; address: string; id: string | null; recovery_method: string };
type User = { id: string; linked_accounts: Account[] };

/** A stand-in for @privy-io/js-sdk-core 0.82.0: never Privy's service, never a real sign-in. */
const h = vi.hoisted(() => ({
  made: [] as Array<Record<string, unknown>>,
  /** An access token on this device: a live Privy session. */
  token: null as string | null,
  user: null as User | null,
  /** The wallet createSolanaWallet() makes. */
  next: null as Account | null,
  created: 0,
  urlAsks: [] as Array<[string, string]>,
  url: 'https://x.com/i/oauth2/authorize?state=s1',
  logins: [] as Array<[string, string, string | undefined]>,
  /** The state Privy's SDK stored when this device started a sign-in. */
  stored: 's1' as string | null,
  logouts: [] as Array<{ userId: string }>,
  heard: [] as unknown[],
  poster: null as null | { postMessage: (m: unknown, o: string) => void; reload: () => void },
  initFails: false,
  sign: null as null | ((wire: Uint8Array) => Uint8Array),
}));
vi.mock('@privy-io/js-sdk-core', () => ({
  LocalStorage: class {},
  getUserEmbeddedSolanaWallet: (user: User | null) =>
    user?.linked_accounts.find((a) => a.type === 'wallet' && a.chain_type === 'solana') ?? null,
  getEntropyDetailsFromAccount: (a: Account) => ({ entropyId: a.address, entropyIdVerifier: 'solana-address-verifier' }),
  default: class {
    constructor(options: Record<string, unknown>) {
      h.made.push(options);
    }
    embeddedWallet = {
      getURL: () => 'https://auth.privy.io/apps/test-app-id-0001/embedded-wallets',
      onMessage: (data: unknown) => void h.heard.push(data),
      createSolanaWallet: async () => {
        h.created += 1;
        h.user = { ...h.user!, linked_accounts: [...h.user!.linked_accounts, h.next!] };
        return { user: { user: h.user }, wallet: h.next! };
      },
      getSolanaProvider: async () => ({
        request: async ({ params }: { params: { transaction: Uint8Array } }) => ({ signedTransaction: h.sign!(params.transaction) }),
      }),
    };
    auth = {
      oauth: {
        generateURL: async (provider: string, returnTo: string) => {
          h.urlAsks.push([provider, returnTo]);
          return { url: h.url };
        },
        loginWithCode: async (code: string, state: string, provider?: string) => {
          h.logins.push([code, state, provider]);
          // Privy's own first step (0.82.0): a state it did not store is refused, before any login.
          if (state !== h.stored) throw new Error('Unexpected auth flow. This may be a phishing attempt.');
          h.token = 'access';
          return { user: h.user };
        },
      },
      logout: async (o: { userId: string }) => {
        h.logouts.push(o);
        h.token = null;
      },
    };
    user = { get: async () => ({ user: h.user }) };
    setMessagePoster(poster: typeof h.poster) {
      h.poster = poster;
    }
    async initialize() {
      if (h.initFails) throw new Error('Privy could not start');
    }
    async getAccessToken() {
      return h.token;
    }
  },
}));

const mod = await import('./solanaPrivyConnect');
const { privyTrip } = await import('./signInTrip');
const APP_ID = 'test-app-id-0001';
const wallet = Keypair.generate();
const ADDRESS = wallet.publicKey.toBase58();
const enclave = (): Account => ({ type: 'wallet', chain_type: 'solana', address: ADDRESS, id: 'w1', recovery_method: 'privy-v2' });

/** A browser, as far as this adapter reads one: an address, storage, history, one frame, messages. */
function stubBrowser(href: string) {
  const store = new Map<string, string>();
  const location = new URL(href);
  const listeners = new Set<(event: unknown) => void>();
  const posted: Array<[unknown, string]> = [];
  const frameWindow = { postMessage: (m: unknown, o: string) => void posted.push([m, o]) };
  const frames: Array<Record<string, unknown>> = [];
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
    addEventListener: (type: string, fn: (event: unknown) => void) => type === 'message' && listeners.add(fn),
    removeEventListener: (type: string, fn: (event: unknown) => void) => type === 'message' && listeners.delete(fn),
  };
  const doc = {
    createElement: () => {
      const frame: Record<string, unknown> = {
        src: '',
        style: {},
        attributes: {} as Record<string, string>,
        contentWindow: frameWindow,
        setAttribute(name: string, value: string) {
          (frame.attributes as Record<string, string>)[name] = value;
        },
        remove() {
          frame.removed = true;
        },
      };
      frames.push(frame);
      return frame;
    },
    body: { appendChild: (frame: Record<string, unknown>) => void (frame.inPage = true) },
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const send = (event: { source: unknown; origin: string; data: unknown }) => listeners.forEach((fn) => fn(event));
  return { win, frames, frameWindow, posted, listeners, send };
}

const make = () => new mod.PrivySignInWalletAdapter({ appId: APP_ID });

function v0Tx(blockhash = '11111111111111111111111111111111'): VersionedTransaction {
  const message = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

/** Privy's signer, honest: signs exactly the bytes it was handed. */
const honest = (wire: Uint8Array) => {
  const tx = VersionedTransaction.deserialize(wire);
  tx.sign([wallet]);
  return tx.serialize();
};

let browser: ReturnType<typeof stubBrowser>;
let wentTo: string[];
let leftFor: string[];
beforeEach(() => {
  vi.stubEnv('VITE_PRIVY_APP_ID', APP_ID);
  h.made.length = 0;
  h.token = null;
  h.user = { id: 'did:privy:visitor', linked_accounts: [] };
  h.next = enclave();
  h.created = 0;
  h.urlAsks.length = 0;
  h.url = 'https://x.com/i/oauth2/authorize?state=s1';
  h.logins.length = 0;
  h.stored = 's1';
  h.logouts.length = 0;
  h.heard.length = 0;
  h.poster = null;
  h.initFails = false;
  h.sign = honest;
  browser = stubBrowser('https://memetics.test/');
  wentTo = [];
  leftFor = [];
  vi.spyOn(mod.PrivySignInWalletAdapter, 'goTo').mockImplementation((url) => void wentTo.push(url));
  vi.spyOn(mod.PrivySignInWalletAdapter, 'leaveTo').mockImplementation((path) => void leftFor.push(path));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('where the row exists', () => {
  it('only with an App ID: without one it is Unsupported, and WalletProvider drops it', () => {
    expect(make().readyState).toBe(WalletReadyState.Loadable);
    vi.stubEnv('VITE_PRIVY_APP_ID', '');
    expect(new mod.PrivySignInWalletAdapter().readyState).toBe(WalletReadyState.Unsupported);
  });

  it('a build without an App ID never loads Privy’s SDK, whatever it was given', async () => {
    vi.stubEnv('VITE_PRIVY_APP_ID', '');
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.connect()).rejects.toBeInstanceOf(WalletNotReadyError);
    expect(h.made).toEqual([]);
    expect(browser.frames).toEqual([]);
  });
});

describe('signing in with X', () => {
  it('leaves for X’s sign-in through Privy, which returns to the swap, and remembers where the visitor pressed', async () => {
    browser = stubBrowser('https://memetics.test/solana?out=Coin111');
    const adapter = make();
    await adapter.connect();
    expect(h.made).toEqual([{ appId: APP_ID, storage: expect.anything() }]);
    expect(h.urlAsks).toEqual([['twitter', 'https://memetics.test/solana']]);
    expect(wentTo).toEqual(['https://x.com/i/oauth2/authorize?state=s1']);
    expect(privyTrip.pending()).toBe(true);
    expect(adapter.connected).toBe(false);
  });

  it('refuses a sign-in address that is not https, and forgets the trip', async () => {
    h.url = 'javascript:alert(1)';
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.connect()).rejects.toBeInstanceOf(WalletConnectionError);
    expect(wentTo).toEqual([]);
    expect(privyTrip.pending()).toBe(false);
  });

  it('connects in place when this device is still signed in to Privy', async () => {
    h.token = 'access';
    h.user = { id: 'did:privy:visitor', linked_accounts: [enclave()] };
    const adapter = make();
    await adapter.connect();
    expect(wentTo).toEqual([]);
    expect(adapter.publicKey?.toBase58()).toBe(ADDRESS);
    expect(h.created).toBe(0);
  });
});

describe('the return from X', () => {
  const RETURN = 'privy_oauth_code=abc&privy_oauth_state=s1&privy_oauth_provider=twitter';

  it('spends the code, makes the wallet, connects, and clears Privy’s params from the address', async () => {
    browser = stubBrowser(`https://memetics.test/solana?${RETURN}`);
    // Pressed here, on the swap, before the page left for X.
    privyTrip.mark('https://memetics.test/solana');
    const adapter = make();
    await adapter.autoConnect();
    expect(h.logins).toEqual([['abc', 's1', 'twitter']]);
    expect(h.created).toBe(1);
    expect(adapter.publicKey?.toBase58()).toBe(ADDRESS);
    expect(browser.win.location.href).toBe('https://memetics.test/solana');
    expect(privyTrip.pending()).toBe(false);
    expect(leftFor).toEqual([]);
  });

  it('takes a visitor who pressed on a coin link back to that coin', async () => {
    browser = stubBrowser(`https://memetics.test/solana?${RETURN}`);
    privyTrip.mark('https://memetics.test/solana?out=Coin111');
    const adapter = make();
    await adapter.autoConnect();
    expect(adapter.connected).toBe(true);
    expect(leftFor).toEqual(['/solana?out=Coin111']);
  });

  it('never spends a code this tab did not ask for (a link carrying someone else’s sign-in)', async () => {
    browser = stubBrowser(`https://memetics.test/solana?${RETURN}`);
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.autoConnect()).rejects.toBeInstanceOf(WalletNotConnectedError);
    expect(h.logins).toEqual([]);
    expect(browser.win.location.href).toBe(`https://memetics.test/solana?${RETURN}`);
  });

  it('lets nothing in the address decide: what it says the sign-in was is not read, and the code is spent as X', async () => {
    browser = stubBrowser('https://memetics.test/solana?privy_oauth_code=abc&privy_oauth_state=s1&privy_oauth_provider=google');
    privyTrip.mark('https://memetics.test/solana');
    const adapter = make();
    await adapter.autoConnect();
    expect(h.logins).toEqual([['abc', 's1', 'twitter']]);
    expect(adapter.connected).toBe(true);
  });

  it('hands Privy the state as it came back, so a state Privy did not store connects nothing, and the trip is forgotten', async () => {
    browser = stubBrowser('https://memetics.test/solana?privy_oauth_code=abc&privy_oauth_state=forged');
    privyTrip.mark('https://memetics.test/solana');
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.autoConnect()).rejects.toThrow(/phishing/);
    expect(h.logins).toEqual([['abc', 'forged', 'twitter']]);
    expect(adapter.connected).toBe(false);
    expect(privyTrip.pending()).toBe(false);
    expect(browser.win.location.href).toBe('https://memetics.test/solana');
  });

  it('a sign-in abandoned at X (no code, no state) connects nothing', async () => {
    browser = stubBrowser('https://memetics.test/solana');
    privyTrip.mark('https://memetics.test/solana');
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.autoConnect()).rejects.toThrow(/phishing/);
    expect(h.logins).toEqual([['', '', 'twitter']]);
    expect(adapter.connected).toBe(false);
    expect(privyTrip.pending()).toBe(false);
  });

  it('refuses a wallet of Privy’s on-device kind, so the panel’s word on the key stays true', async () => {
    h.next = { ...enclave(), id: null, recovery_method: 'privy' };
    browser = stubBrowser(`https://memetics.test/solana?${RETURN}`);
    privyTrip.mark('https://memetics.test/solana');
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.autoConnect()).rejects.toThrow(/keeps its key in the browser/);
    expect(adapter.connected).toBe(false);
  });

  it('with nothing to restore, throws, so the saved choice is forgotten', async () => {
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.autoConnect()).rejects.toBeInstanceOf(WalletNotConnectedError);
  });
});

describe('Privy’s frame', () => {
  it('is hidden, sits on auth.privy.io, and is posted to on that origin only', async () => {
    await make().connect();
    const [frame] = browser.frames;
    expect(frame.src).toBe('https://auth.privy.io/apps/test-app-id-0001/embedded-wallets');
    expect(frame.inPage).toBe(true);
    expect(frame.style).toEqual({ display: 'none' });
    expect((frame.attributes as Record<string, string>)['aria-hidden']).toBe('true');
    // The SDK itself posts to '*'.
    h.poster!.postMessage('{"event":"privy:iframe:ready"}', '*');
    expect(browser.posted).toEqual([['{"event":"privy:iframe:ready"}', 'https://auth.privy.io']]);
  });

  it('is heard only from that frame and that origin', async () => {
    await make().connect();
    browser.send({ source: browser.frameWindow, origin: 'https://auth.privy.io', data: '{"id":"1"}' });
    browser.send({ source: browser.frameWindow, origin: 'https://evil.test', data: '{"id":"2"}' });
    browser.send({ source: {}, origin: 'https://auth.privy.io', data: '{"id":"3"}' });
    expect(h.heard).toEqual([{ id: '1' }]);
  });

  it('leaves nothing behind when Privy fails to start, and the next press tries again', async () => {
    h.initFails = true;
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.connect()).rejects.toThrow(/could not start/);
    expect(browser.frames[0].removed).toBe(true);
    expect(browser.listeners.size).toBe(0);
    h.initFails = false;
    await adapter.connect();
    expect(browser.frames).toHaveLength(2);
    expect(wentTo).toHaveLength(1);
  });

  it('disconnect signs out of Privy on this device and removes the frame', async () => {
    h.token = 'access';
    h.user = { id: 'did:privy:visitor', linked_accounts: [enclave()] };
    const adapter = make();
    await adapter.connect();
    await adapter.disconnect();
    expect(h.logouts).toEqual([{ userId: 'did:privy:visitor' }]);
    expect(browser.frames[0].removed).toBe(true);
    expect(browser.listeners.size).toBe(0);
    expect(adapter.connected).toBe(false);
  });
});

describe('signing', () => {
  async function connected() {
    h.token = 'access';
    h.user = { id: 'did:privy:visitor', linked_accounts: [enclave()] };
    const adapter = make();
    await adapter.connect();
    return adapter;
  }

  it('puts Privy’s signature on OUR transaction once it verifies over our own message', async () => {
    const adapter = await connected();
    const tx = v0Tx();
    const signed = await adapter.signTransaction(tx);
    expect(signed).toBe(tx);
    expect(ed25519.verify(tx.signatures[0], tx.message.serialize(), wallet.publicKey.toBytes())).toBe(true);
  });

  it('signs a legacy transaction the same way', async () => {
    h.sign = (wire) => {
      const copy = Transaction.from(wire);
      copy.partialSign(wallet);
      return copy.serialize({ requireAllSignatures: false });
    };
    const adapter = await connected();
    const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: '11111111111111111111111111111111' }).add(
      SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
    );
    await adapter.signTransaction(tx);
    expect(tx.verifySignatures()).toBe(true);
  });

  it('refuses a signature over anything else, and signs nothing', async () => {
    // Privy's service signs a different transaction from the same wallet.
    h.sign = () => {
      const other = v0Tx('So11111111111111111111111111111111111111112');
      other.sign([wallet]);
      return other.serialize();
    };
    const adapter = await connected();
    adapter.on('error', () => {});
    const tx = v0Tx();
    await expect(adapter.signTransaction(tx)).rejects.toBeInstanceOf(WalletSignTransactionError);
    await expect(adapter.signTransaction(tx)).rejects.toThrow("Privy's signature doesn't match this transaction. Nothing was sent");
    expect(tx.signatures[0].every((b) => b === 0)).toBe(true);
  });

  it('cannot sign before it is connected', async () => {
    const adapter = make();
    adapter.on('error', () => {});
    await expect(adapter.signTransaction(v0Tx())).rejects.toBeInstanceOf(WalletNotConnectedError);
  });
});
