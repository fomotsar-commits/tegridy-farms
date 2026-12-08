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
import { PublicKey, type Transaction, type VersionedTransaction } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';
// TYPE-ONLY. The SDK (about 1 MB unpacked with ethers and axios under it) is loaded with
// import() in loadPhantom(), behind the literal VITE_PHANTOM_APP_ID, so a build without an
// App ID carries none of it and a build with one fetches it only on a press or a return.
import type { BrowserSDK } from '@phantom/browser-sdk';
import { PHANTOM_ICON } from './walletIcons';
import {
  clearPhantomSignIn,
  markPhantomSignIn,
  phantomReturnUrl,
  phantomSignInReturn,
  strippedOfSignInParams,
} from './phantomSignIn';

/**
 * "Continue with Google or Apple": Phantom Connect's embedded wallet (@phantom/browser-sdk),
 * for a visitor with no wallet at all. Phantom's own docs, 2026-12-07: Connect is free, and an
 * app needs an App ID from Phantom's portal, whose sign-ups are paused. Without
 * VITE_PHANTOM_APP_ID this row does not exist.
 *
 *  - The press leaves the page for Phantom's sign-in (connect.phantom.app) and comes back to
 *    PHANTOM_RETURN_PATH with a one-time code (lib/phantomSignIn.ts). On that load the saved
 *    wallet is restored, which here finishes the sign-in, then the visitor is taken back to
 *    where they pressed.
 *  - Phantom holds the keys and signs on its own servers when this site asks. It shows no
 *    approval screen of its own: this site's review before Sign is the only one. The connect
 *    list says so before the visitor leaves (SolanaWalletModal.tsx).
 *  - A signature is VERIFIED over OUR message bytes before it is used, in RFC 8032 strict
 *    mode, and put on OUR transaction (as solanaWalletConnect.ts rule 6): what is sent is
 *    exactly what the review showed, whatever Phantom's service returns.
 *  - providers: ['google', 'apple'] only. Never 'injected': the SDK would then fall back to
 *    the Phantom extension, which has its own row.
 */
export const PhantomSignInWalletName = 'Phantom (Google or Apple)' as WalletName<'Phantom (Google or Apple)'>;

export type PhantomSignInProvider = 'google' | 'apple';

function loadPhantom() {
  return import.meta.env.VITE_PHANTOM_APP_ID
    ? import('@phantom/browser-sdk')
    : Promise.reject<never>(new WalletNotReadyError('Phantom sign-in is not configured in this build'));
}

/** The App ID, or '' (no row). Read here, not passed in: one variable, one place. */
export function phantomAppId(): string {
  const raw = (import.meta.env.VITE_PHANTOM_APP_ID as string | undefined)?.trim() ?? '';
  return /^[\w-]{8,128}$/.test(raw) ? raw : '';
}

/** The Solana address of a connected SDK, or null. */
function solanaAddressOf(sdk: BrowserSDK): string | null {
  const found = sdk.getAddresses().find((a) => String(a.addressType).toLowerCase() === 'solana');
  return found?.address ?? null;
}

/** The signature bytes for `signer` in a transaction Phantom's service returned. */
function signatureFor(returned: Transaction | VersionedTransaction, signer: PublicKey): Uint8Array | null {
  if (isVersionedTransaction(returned)) {
    const keys = returned.message.staticAccountKeys.slice(0, returned.message.header.numRequiredSignatures);
    const index = keys.findIndex((key) => key.equals(signer));
    return index >= 0 ? (returned.signatures[index] ?? null) : null;
  }
  const entry = returned.signatures.find((s) => s.publicKey.equals(signer));
  return entry?.signature ? new Uint8Array(entry.signature) : null;
}

export class PhantomSignInWalletAdapter extends BaseSignerWalletAdapter {
  name = PhantomSignInWalletName;
  url = 'https://phantom.com';
  icon = PHANTOM_ICON;
  readonly supportedTransactionVersions: SupportedTransactionVersions = new Set(['legacy' as const, 0 as const]);

  private readonly _appId: string;
  private _readyState: WalletReadyState;
  private _connecting = false;
  private _publicKey: PublicKey | null = null;
  private _sdk: BrowserSDK | null = null;
  /** Which sign-in the next connect() opens. The connect list sets it before selecting this row. */
  private _provider: PhantomSignInProvider = 'google';

  constructor(config: { appId?: string } = {}) {
    super();
    this._appId = config.appId ?? phantomAppId();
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

  /** A full load of `path` on this site. Static so a test can watch it (as the SDK's own navigate). */
  static leaveTo(path: string): void {
    window.location.replace(path);
  }

  /** Google or Apple, for the next connect(). */
  chooseProvider(provider: PhantomSignInProvider): void {
    this._provider = provider;
  }

  private async _sdkInstance(): Promise<BrowserSDK> {
    if (this._sdk) return this._sdk;
    const { BrowserSDK, AddressType } = await loadPhantom();
    this._sdk = new BrowserSDK({
      providers: ['google', 'apple'],
      appId: this._appId,
      addressTypes: [AddressType.solana],
      authOptions: { redirectUrl: phantomReturnUrl(window.location.origin) },
      // No restore here: 2.0.5's constructor starts none (only wallet discovery), and this
      // adapter restores when WalletProvider asks, through autoConnect().
    });
    return this._sdk;
  }

  private _adopt(sdk: BrowserSDK): void {
    const address = solanaAddressOf(sdk);
    if (!address) throw new WalletConnectionError('Phantom shared no Solana address');
    let publicKey: PublicKey;
    try {
      publicKey = new PublicKey(address);
    } catch (error) {
      throw new WalletPublicKeyError((error as Error)?.message, error);
    }
    this._publicKey = publicKey;
    this.emit('connect', publicKey);
  }

  /**
   * Restore only: a live Phantom session, or the return from Phantom's sign-in (its `code`
   * in the address). Never leaves the page. Nothing found throws, so WalletProvider forgets
   * the saved choice and the SDK is not fetched again on every later load.
   */
  override async autoConnect(): Promise<void> {
    if (this.connected || this._connecting || this._readyState !== WalletReadyState.Loadable) return;
    this._connecting = true;
    let restored = false;
    try {
      const sdk = await this._sdkInstance();
      await sdk.autoConnect();
      if (!sdk.isConnected()) throw new WalletNotConnectedError('No Phantom sign-in to restore');
      this._adopt(sdk);
      restored = true;
    } catch (error) {
      const walletError = error instanceof WalletError ? error : new WalletConnectionError((error as Error)?.message, error);
      this.emit('error', walletError);
      throw walletError;
    } finally {
      this._connecting = false;
      this._afterReturn(restored);
    }
  }

  /**
   * Leaves for Phantom's Google or Apple sign-in. The page goes away mid-call; if the SDK
   * already holds a live session it connects in place instead.
   */
  async connect(): Promise<void> {
    if (this.connected || this._connecting) return;
    try {
      if (this._readyState !== WalletReadyState.Loadable) throw new WalletNotReadyError();
      this._connecting = true;
      const sdk = await this._sdkInstance();
      markPhantomSignIn(window.location.href);
      await sdk.connect({ provider: this._provider });
      if (sdk.isConnected()) {
        clearPhantomSignIn();
        this._adopt(sdk);
      }
    } catch (error) {
      clearPhantomSignIn();
      const walletError = error instanceof WalletError ? error : new WalletConnectionError((error as Error)?.message, error);
      this.emit('error', walletError);
      throw walletError;
    } finally {
      this._connecting = false;
    }
  }

  /**
   * Only while this tab has a sign-in pending (a page's own `?code=` is not ours). A visitor
   * who pressed somewhere else (a coin link) goes back there by a full load, so that page
   * reads its own address from the start. Otherwise Phantom's params leave the address bar.
   * Nothing restored ends the trip, and only Phantom's own return (a refusal) moves anyone:
   * a later page after an abandoned sign-in stays where it is.
   */
  private _afterReturn(restored: boolean): void {
    const href = window.location.href;
    const clean = strippedOfSignInParams(href);
    const trip = phantomSignInReturn(href);
    if (!trip) return;
    if (!restored) {
      clearPhantomSignIn();
      if (!clean) return;
    }
    if (trip.back) PhantomSignInWalletAdapter.leaveTo(trip.back);
    else if (clean) window.history.replaceState(window.history.state, '', clean);
  }

  async disconnect(): Promise<void> {
    const sdk = this._sdk;
    this._publicKey = null;
    if (sdk) {
      try {
        await sdk.disconnect();
      } catch (error) {
        this.emit('error', new WalletDisconnectionError((error as Error)?.message, error));
      }
    }
    this.emit('disconnect');
  }

  /**
   * The only signing primitive: BaseSignerWalletAdapter derives sendTransaction and
   * signAllTransactions from it. Phantom's service signs a copy; its signature must verify
   * over our own message bytes, and is then put on OUR transaction.
   */
  async signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
    try {
      const sdk = this._sdk;
      const publicKey = this._publicKey;
      if (!sdk || !publicKey || !sdk.isConnected()) throw new WalletNotConnectedError();
      try {
        const message = isVersionedTransaction(transaction)
          ? transaction.message.serialize()
          : (transaction as Transaction).serializeMessage();
        const returned = (await sdk.solana.signTransaction(transaction)) as Transaction | VersionedTransaction;
        const signature = signatureFor(returned, publicKey);
        if (!signature || signature.length !== 64 || !ed25519.verify(signature, message, publicKey.toBytes(), { zip215: false })) {
          throw new Error("Phantom's signature doesn't match this transaction. Nothing was sent");
        }
        (transaction as { addSignature(k: PublicKey, s: Uint8Array): void }).addSignature(
          publicKey,
          isVersionedTransaction(transaction) ? signature : Buffer.from(signature),
        );
        return transaction;
      } catch (error) {
        throw new WalletSignTransactionError((error as Error)?.message, error);
      }
    } catch (error) {
      this.emit('error', error as WalletError);
      throw error;
    }
  }
}
