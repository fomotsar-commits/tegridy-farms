// Polyfill MUST load before any @solana/* import — same rule as SolanaProviders.
import './solanaPolyfill';
import {
  BaseSignerWalletAdapter,
  WalletConnectionError,
  WalletDisconnectionError,
  WalletError,
  WalletNotConnectedError,
  WalletNotReadyError,
  WalletPublicKeyError,
  WalletReadyState,
  WalletSignTransactionError,
  isVersionedTransaction,
  type SupportedTransactionVersions,
  type WalletName,
} from '@solana/wallet-adapter-base';
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
// TYPE-ONLY. The SDK is loaded with import() in loadPrivy(), behind the literal
// VITE_PRIVY_APP_ID, so a build without an App ID carries none of it and a build with one
// fetches it only on a press or a return.
import type Privy from '@privy-io/js-sdk-core';
import { X_ICON } from './walletIcons';
import { finishSignInTrip, privyTrip } from './signInTrip';
import { messageBytes, putVerifiedSignature } from './solanaVerifiedSignature';

/**
 * "Continue with X": a Privy embedded Solana wallet, made at sign-in with an X account
 * (@privy-io/js-sdk-core, Privy's plain-JS SDK). Owner's decision, 2026-12-08. Without
 * VITE_PRIVY_APP_ID this row does not exist.
 *
 *  - The press leaves for X's sign-in through Privy and comes back to SIGN_IN_RETURN_PATH
 *    with Privy's one-time code (lib/signInTrip.ts). On that load the code is spent, the
 *    wallet is made or found, and the visitor is taken back to where they pressed.
 *  - Privy's key work runs in its own hidden frame from auth.privy.io. Every message to it
 *    is posted to that origin only (the SDK itself posts to '*'), and only that frame's
 *    messages from that origin are read.
 *  - Only an enclave wallet is used: Privy keeps its key in two shares and joins them only
 *    inside its secure enclave (Privy's docs, read 2026-12-08). The panel says so, and a
 *    wallet of Privy's older on-device kind is refused, so the panel stays true.
 *  - Privy shows no approval screen: this site's review before Sign is the only one. A
 *    signature is verified over OUR message bytes and put on OUR transaction
 *    (lib/solanaVerifiedSignature.ts).
 *  - X only. Privy's docs: "Personal Instagram accounts cannot be used to log into Privy
 *    applications", so Instagram has no button (the panel says why).
 */
export const PrivySignInWalletName = 'Privy (X)' as WalletName<'Privy (X)'>;

/** Privy's own host: its API and the frame that holds the key work. */
export const PRIVY_ORIGIN = 'https://auth.privy.io';

/** The one sign-in this row starts. Privy's own name for X. */
const PROVIDER = 'twitter';

type PrivySdk = typeof import('@privy-io/js-sdk-core');
type PrivyUser = NonNullable<Parameters<PrivySdk['getUserEmbeddedSolanaWallet']>[0]>;
type SolanaAccount = NonNullable<ReturnType<PrivySdk['getUserEmbeddedSolanaWallet']>>;
type SolanaProvider = Awaited<ReturnType<Privy['embeddedWallet']['getSolanaProvider']>>;

function loadPrivy(): Promise<PrivySdk> {
  return import.meta.env.VITE_PRIVY_APP_ID
    ? import('@privy-io/js-sdk-core')
    : Promise.reject<never>(new WalletNotReadyError('X sign-in is not configured in this build'));
}

/** The App ID, or '' (no row). Read here, not passed in: one variable, one place. */
export function privyAppId(): string {
  const raw = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined)?.trim() ?? '';
  return /^[\w-]{8,128}$/.test(raw) ? raw : '';
}

/**
 * Privy's enclave kind, as its own SDK tells them apart (0.82.0: an `id`, and recovery
 * `privy-v2`). The other kind rebuilds the key in the visitor's browser instead.
 */
export function isEnclaveWallet(account: SolanaAccount): boolean {
  const { id, recovery_method } = account as { id?: string | null; recovery_method?: string };
  return !!id && recovery_method === 'privy-v2';
}

interface Session {
  privy: Privy;
  sdk: PrivySdk;
  teardown: () => void;
}

export class PrivySignInWalletAdapter extends BaseSignerWalletAdapter {
  name = PrivySignInWalletName;
  url = 'https://privy.io';
  icon = X_ICON;
  readonly supportedTransactionVersions: SupportedTransactionVersions = new Set(['legacy' as const, 0 as const]);

  private readonly _appId: string;
  private _readyState: WalletReadyState;
  private _connecting = false;
  private _publicKey: PublicKey | null = null;
  private _provider: SolanaProvider | null = null;
  private _userId: string | null = null;
  private _session: Promise<Session> | null = null;

  constructor(config: { appId?: string } = {}) {
    super();
    this._appId = config.appId ?? privyAppId();
    this._readyState =
      typeof window === 'undefined' || typeof document === 'undefined' || !this._appId
        ? WalletReadyState.Unsupported
        : WalletReadyState.Loadable;
  }

  get publicKey(): PublicKey | null {
    return this._publicKey;
  }

  get connecting(): boolean {
    return this._connecting;
  }

  get readyState(): WalletReadyState {
    return this._readyState;
  }

  /** A full load of `path` on this site. Static so a test can watch it. */
  static leaveTo(path: string): void {
    window.location.replace(path);
  }

  /** Off to X's sign-in page (through Privy). Static so a test can watch it. */
  static goTo(url: string): void {
    window.location.assign(url);
  }

  /** The SDK, its frame and the frame's listener, made once. A failure leaves nothing behind. */
  private _privy(): Promise<Session> {
    if (this._session) return this._session;
    const made = (async (): Promise<Session> => {
      const sdk = await loadPrivy();
      const privy = new sdk.default({ appId: this._appId, storage: new sdk.LocalStorage() });
      const frame = document.createElement('iframe');
      frame.src = privy.embeddedWallet.getURL();
      frame.title = 'Privy wallet';
      frame.tabIndex = -1;
      frame.setAttribute('aria-hidden', 'true');
      frame.style.display = 'none';
      const listener = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || event.origin !== PRIVY_ORIGIN) return;
        try {
          privy.embeddedWallet.onMessage(typeof event.data === 'string' ? JSON.parse(event.data) : event.data);
        } catch {
          /* not one of Privy's messages */
        }
      };
      const teardown = () => {
        window.removeEventListener('message', listener);
        frame.remove();
      };
      try {
        window.addEventListener('message', listener);
        document.body.appendChild(frame);
        privy.setMessagePoster({
          postMessage: (message: unknown) => frame.contentWindow?.postMessage(message, PRIVY_ORIGIN),
          reload: () => {
            frame.src = privy.embeddedWallet.getURL();
          },
        });
        await privy.initialize();
      } catch (error) {
        teardown();
        throw error;
      }
      return { privy, sdk, teardown };
    })();
    this._session = made;
    made.catch(() => {
      if (this._session === made) this._session = null;
    });
    return made;
  }

  /** The signed-in Privy user on this device, or null. */
  private async _user(privy: Privy): Promise<PrivyUser | null> {
    if (!(await privy.getAccessToken())) return null;
    const { user } = await privy.user.get();
    return user ?? null;
  }

  /** The user's Solana wallet, made if they have none, then ready to sign. */
  private async _finish({ privy, sdk }: Session, signedIn: PrivyUser): Promise<void> {
    let user = signedIn;
    let account = sdk.getUserEmbeddedSolanaWallet(user);
    if (!account) {
      const made = await privy.embeddedWallet.createSolanaWallet();
      user = made.user.user;
      account = made.wallet;
    }
    if (!isEnclaveWallet(account)) {
      throw new WalletConnectionError("This Privy wallet keeps its key in the browser, which this site doesn't use");
    }
    const entropy = sdk.getEntropyDetailsFromAccount(account);
    const provider = await privy.embeddedWallet.getSolanaProvider(account, entropy.entropyId, entropy.entropyIdVerifier);
    let publicKey: PublicKey;
    try {
      publicKey = new PublicKey(account.address);
    } catch (error) {
      throw new WalletPublicKeyError((error as Error)?.message, error);
    }
    this._provider = provider;
    this._userId = user.id;
    this._publicKey = publicKey;
    this.emit('connect', publicKey);
  }

  /**
   * Restore only: the return from X's sign-in (Privy's code in the address, and a sign-in
   * this tab started), or a live Privy session. Never leaves the page. Nothing found throws,
   * so WalletProvider forgets the saved choice and the SDK is not fetched on every load.
   */
  override async autoConnect(): Promise<void> {
    if (this.connected || this._connecting || this._readyState !== WalletReadyState.Loadable) return;
    this._connecting = true;
    let restored = false;
    try {
      const session = await this._privy();
      let user: PrivyUser | null;
      if (privyTrip.pending()) {
        // Only this tab's own marker decides; nothing in the address does. Privy's SDK
        // refuses a state it did not store, before any login, and Privy's server knows
        // the sign-in from that state: the only one this site starts is X.
        const params = new URL(window.location.href).searchParams;
        ({ user } = await session.privy.auth.oauth.loginWithCode(
          params.get('privy_oauth_code') ?? '',
          params.get('privy_oauth_state') ?? '',
          PROVIDER,
        ));
      } else {
        user = await this._user(session.privy);
      }
      if (!user) throw new WalletNotConnectedError('No X sign-in to restore');
      await this._finish(session, user);
      restored = true;
    } catch (error) {
      const walletError = error instanceof WalletError ? error : new WalletConnectionError((error as Error)?.message, error);
      this.emit('error', walletError);
      throw walletError;
    } finally {
      this._connecting = false;
      finishSignInTrip(privyTrip, restored, (path) => PrivySignInWalletAdapter.leaveTo(path));
    }
  }

  /** Leaves for X's sign-in. A live Privy session on this device connects in place instead. */
  async connect(): Promise<void> {
    if (this.connected || this._connecting) return;
    try {
      if (this._readyState !== WalletReadyState.Loadable) throw new WalletNotReadyError();
      this._connecting = true;
      const session = await this._privy();
      const user = await this._user(session.privy);
      if (user) {
        await this._finish(session, user);
        return;
      }
      privyTrip.mark(window.location.href);
      const { url } = await session.privy.auth.oauth.generateURL(PROVIDER, privyTrip.returnUrl(window.location.origin));
      if (new URL(url).protocol !== 'https:') throw new WalletConnectionError('Privy sent an unexpected sign-in address');
      PrivySignInWalletAdapter.goTo(url);
    } catch (error) {
      privyTrip.clear();
      const walletError = error instanceof WalletError ? error : new WalletConnectionError((error as Error)?.message, error);
      this.emit('error', walletError);
      throw walletError;
    } finally {
      this._connecting = false;
    }
  }

  /** Signs out of Privy on this device: the next press goes through X again. */
  async disconnect(): Promise<void> {
    const pending = this._session;
    const userId = this._userId;
    this._session = null;
    this._provider = null;
    this._userId = null;
    this._publicKey = null;
    if (pending) {
      try {
        const { privy, teardown } = await pending;
        try {
          if (userId) await privy.auth.logout({ userId });
        } finally {
          teardown();
        }
      } catch (error) {
        this.emit('error', new WalletDisconnectionError((error as Error)?.message, error));
      }
    }
    this.emit('disconnect');
  }

  /**
   * The only signing primitive: BaseSignerWalletAdapter derives sendTransaction and
   * signAllTransactions from it. Privy signs a serialized copy; its signature must verify
   * over our own message bytes, and is then put on OUR transaction.
   */
  async signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
    try {
      const provider = this._provider;
      const publicKey = this._publicKey;
      if (!provider || !publicKey) throw new WalletNotConnectedError();
      try {
        const message = messageBytes(transaction);
        const versioned = isVersionedTransaction(transaction);
        const wire = versioned
          ? transaction.serialize()
          : (transaction as Transaction).serialize({ requireAllSignatures: false, verifySignatures: false });
        const { signedTransaction } = await provider.request({
          method: 'signTransaction',
          params: { transaction: new Uint8Array(wire) },
        });
        const returned = versioned ? VersionedTransaction.deserialize(signedTransaction) : Transaction.from(signedTransaction);
        return putVerifiedSignature(transaction, message, returned, publicKey, 'Privy');
      } catch (error) {
        throw new WalletSignTransactionError((error as Error)?.message, error);
      }
    } catch (error) {
      this.emit('error', error as WalletError);
      throw error;
    }
  }
}
