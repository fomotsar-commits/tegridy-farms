// Polyfill MUST load before any @solana/* import — same rule as SolanaProviders.
import '../../lib/solanaPolyfill';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Cuer } from 'cuer';
import { WalletReadyState } from '@solana/wallet-adapter-base';
import { useWallet, type Wallet } from '@solana/wallet-adapter-react';
import { WalletModalContext, useWalletModal } from '@solana/wallet-adapter-react-ui';
import { toast } from 'sonner';
import {
  PHONE_WALLET_ROW,
  SIGN_IN_ROW,
  X_SIGN_IN_ROW,
  hasExtension,
  isSignInRow,
  opensInWalletApp,
  orderWallets,
  rowStatus,
  scansForWallet,
  waitedOnWalletLabel,
  walletLabel,
} from '../../lib/solanaWalletOrder';
import {
  WalletConnectWalletAdapter,
  WalletConnectWalletName,
  isPhoneBrowser,
  phonePairingLinks,
  type WalletConnectPairing,
} from '../../lib/solanaWalletConnect';
import { PhantomSignInWalletAdapter, type PhantomSignInProvider } from '../../lib/solanaPhantomConnect';
import { FinePrint } from '../ui/FinePrint';
import { markSolanaHandoff, shortSolanaAddress } from '../../lib/solanaSurface';
import { useWalletResync } from './useWalletResync';
import { usePhoneWalletFailure, type PhoneWalletFailure } from './usePhoneWalletFailure';

/**
 * The Solana connect modal — upstream's WalletModal (wallet-adapter-react-ui
 * 0.9.39, lib/esm/WalletModal.js) with its markup and class names kept, so the
 * vendored styles/wallet-adapter-ui.css still dresses it, and ONE behaviour
 * removed: the collapse.
 *
 * ── WHY IT IS OURS NOW ──
 *
 * Upstream lists the wallets it finds Installed and folds every other one —
 * NotDetected AND Loadable — behind a "More options" toggle, tabIndex -1 while
 * folded. With nothing installed that is invisible (every row is flat). With
 * ONE wallet installed, it hides the rest. On the BAYLA staking card that
 * meant a visitor with Phantom's extension saw one row, Phantom, and no Trust:
 * the owner's "doesn't have trust wallet" (2026-09-24). Every wallet added
 * since would have been folded away the same way. A CSS fix cannot undo it
 * (the folded rows stay out of the tab order and Collapse writes an inline
 * height), and 0.9.40 is byte-identical, so the modal is replaced — through
 * the exported WalletModalContext, whose whole contract is
 * `{ visible, setVisible }`. useSolanaConnect and SolanaConnectButton read
 * that context and need no change.
 *
 * ── WHAT IT KEEPS FROM UPSTREAM, DELIBERATELY ──
 *
 *  - The list comes from useWallet().wallets. Dedupe against Wallet Standard
 *    registrations, the Mobile Wallet Adapter and the Unsupported filter all
 *    stay inside WalletProvider. This file constructs no adapter.
 *  - A row click is `select(name)` then close. The connect happens in
 *    WalletProvider's effect, which calls connect() for a user selection and
 *    only for Installed or Loadable wallets. Calling connect() straight after
 *    select() would act on the PREVIOUS wallet — state has not updated yet.
 *  - No onError is added anywhere: WalletProvider's default handler is what
 *    turns WalletNotReadyError into the install page.
 *
 * ── WHAT IT CHANGES ──
 *
 *  1. Nothing folds. Detected wallets come first, then the wallets this venue
 *     offers in a fixed order, then anything else in WalletProvider's order
 *     (lib/solanaWalletOrder.ts).
 *  2. Every row says what a click will do: Detected, Open app, or Install.
 *  3. A not-installed wallet opens its install page in the same click and is
 *     NOT selected. Upstream selected it, which did nothing visible, and the
 *     choice was saved: every later Connect click then went to that wallet's
 *     install page instead of this list.
 *  4. Clicking the wallet that is already selected connects it. Upstream's
 *     select() of the same name is a silent no-op (WalletProvider.changeWallet).
 *  5. The dialog does its own focus handling — focus in on open, back to the
 *     trigger on close, Tab kept inside, a title the dialog is really labelled
 *     by. That replaces SolanaWalletModalA11y, which patched upstream's modal
 *     from outside and is deleted with it.
 *  6. WalletConnect (lib/solanaWalletConnect.ts, 2026-09-25) draws its QR code
 *     HERE, in place of the list, rather than in a second dialog that would
 *     fight this one's focus trap and scroll-lock restore. Its row keeps the
 *     dialog open. Back, Close, Escape, the backdrop and unmount all abandon
 *     the attempt, in any phase — "Starting WalletConnect…" included. A
 *     failure shows its reason above the list, and an attempt that ends
 *     connected closes the dialog. A click on the row while its own saved
 *     session is still being restored is kept, not dropped: the dialog closes
 *     if the restore connects, and goes on to the QR if it finds nothing.
 *     Swapping between the list and the QR moves focus to the new view's
 *     title, because the button that had it — the row, or Back — is gone.
 *  7. Trust's and Jupiter's rows, where that wallet is not in this browser
 *     but the WalletConnect row exists (a computer or an iPad), show that
 *     same QR, named for the wallet, with its extension as the second choice
 *     — not the extension's install page. Both phone apps scan it
 *     (solanaWalletOrder.ts SCANNABLE_WALLETS). The connection is the
 *     WalletConnect row's: the same adapter, saved under the same name.
 *  8. An "Open app" row (a phone browser) says where the connect went, and
 *     the page it opens inside the wallet's app connects by itself
 *     (lib/solanaSurface.ts markSolanaHandoff). Before, that page looked like
 *     the start again and the same three presses had to be repeated.
 *  9. A wallet detected in this browser is listed once: a row of ours under
 *     the same label is dropped (solanaWalletOrder.ts orderWallets).
 * 10. The row WalletProvider adds on Android Chrome is named in plain words,
 *     and its failed connect brings this list back (usePhoneWalletFailure.ts).
 * 11. Tangem's row on a phone (lib/solanaWalletConnect.ts TangemWalletAdapter)
 *     pairs over WalletConnect like the QR row, so it keeps the dialog open the
 *     same way. In place of a QR the dialog offers a button into the Tangem
 *     app, and closes once the app's approval connects this page.
 * 12. The WalletConnect row on a phone (2026-12-07) pairs the same way, with
 *     no QR: the dialog offers the link to Trust Wallet or to any wallet app
 *     on the phone, and the approval there connects this page.
 * 13. "Continue with Google or Apple" (lib/solanaPhantomConnect.ts) opens a
 *     panel here first, which says before anything leaves the page that
 *     Phantom holds the wallet's keys (owner's answer to roadmap question 12:
 *     yes, said on screen). Its Google and Apple buttons pick the sign-in and
 *     select the row; the page then leaves for Phantom.
 * 14. "Continue with X" (lib/solanaPrivyConnect.ts, owner 2026-12-08) opens its
 *     own panel the same way: who holds the key (Privy), that the coins cannot
 *     yet leave this site, and why there is no Instagram.
 */

const FADE_MS = 150;
/** How long the page left behind by an "Open app" press says where the connect went. */
const HANDOFF_NOTICE_MS = 20_000;

/** The wallet a QR was opened for (change 7): its row label and its install page, if it has an extension. */
interface ScanFor {
  readonly label: string;
  readonly installUrl: string | null;
}

const IDLE_PAIRING: WalletConnectPairing = { phase: 'idle' };
const noSubscription = () => () => {};
const idlePairing = () => IDLE_PAIRING;

/**
 * The WalletConnect row's QR state. The QR is drawn HERE, in this dialog, so
 * it inherits the dialog's focus trap, Escape, backdrop and scroll lock — a
 * second dialog would fight this one's scroll-lock restore.
 */
function useWalletConnectPairing(adapter: WalletConnectWalletAdapter | null): WalletConnectPairing {
  return useSyncExternalStore(
    adapter ? adapter.subscribePairing : noSubscription,
    adapter ? adapter.getPairing : idlePairing,
  );
}

function SolanaWalletModal({ phoneWallet }: { phoneWallet: PhoneWalletFailure }) {
  // `asked` and `seen` never change, so hideModal keeps its identity: the
  // focus and scroll-lock effect below is keyed on it.
  const { failed: phoneWalletFailed, asked: phoneWalletAsked, seen: phoneWalletSeen } = phoneWallet;
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { wallets, wallet: selected, select, connect, disconnect, connected, connecting, publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  const [fadeIn, setFadeIn] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ordered = useMemo(() => orderWallets(wallets), [wallets]);
  const onPhone = useMemo(() => isPhoneBrowser(), []);
  // The WalletConnect adapters that pair HERE: the QR row on a computer or an
  // iPad; on a phone the WalletConnect row and Tangem's (changes 11, 12), both
  // Loadable there. Tangem's computer row hands its click to the QR row.
  const pairable = useMemo(
    () =>
      wallets
        .map((w) => w.adapter)
        .filter(
          (a): a is WalletConnectWalletAdapter =>
            a instanceof WalletConnectWalletAdapter && a.readyState === WalletReadyState.Loadable,
        ),
    [wallets],
  );
  // The one whose pairing this dialog shows: the row chosen, else the WalletConnect row.
  const walletConnect = useMemo(
    () =>
      pairable.find((a) => a.name === selected?.adapter.name) ??
      pairable.find((a) => a.name === WalletConnectWalletName) ??
      pairable[0] ??
      null,
    [pairable, selected],
  );
  // The QR row (change 7): the WalletConnect row, where it draws a QR.
  const walletConnectWallet = useMemo(
    () =>
      onPhone
        ? null
        : (wallets.find(
            (w) => w.adapter.name === WalletConnectWalletName && w.readyState === WalletReadyState.Loadable,
          ) ?? null),
    [wallets, onPhone],
  );
  // The QR row exists here: Trust's, Jupiter's and Tangem's rows can show its QR (change 7).
  const canScan = walletConnectWallet !== null;
  // Changes 13 and 14: a sign-in panel is showing in place of the list.
  const [signIn, setSignIn] = useState<'google-or-apple' | 'x' | null>(null);
  // The wallet whose row opened the QR (change 7), named on it; null for the
  // WalletConnect row itself.
  const [scanFor, setScanFor] = useState<ScanFor | null>(null);
  const pairing = useWalletConnectPairing(walletConnect);
  const pairingActive = pairing.phase === 'starting' || pairing.phase === 'scan';
  const connectedAs = connected && publicKey ? shortSolanaAddress(publicKey.toBase58()) : null;
  // A phone's own browser has no wallet in it: every row then leaves for a wallet app.
  // Said once, above the rows, so the list does not read as seven dead ends.
  const opensApps =
    connectedAs === null &&
    !ordered.some((w) => w.readyState === WalletReadyState.Installed) &&
    ordered.some((w) => rowStatus(w.readyState, w.adapter.name, canScan) === 'Open app');
  // The wallet a connect is still waiting on: a locked wallet, or an approval
  // window nobody saw, answers late or never, and until 2026-10-03 nothing
  // named it. WalletConnect's own wait is its QR, or its saved session's restore.
  const waitingNow = connecting && !connected && selected ? waitedOnWalletLabel(selected.adapter.name) : null;
  // What the list shows is held as it was once the dialog starts to close. A
  // pick starts a connect and the list then fades for FADE_MS, still mounted:
  // following `connecting` through that fade, it said "it may be locked" at
  // every ordinary connect, in a live region, about a wallet asked a moment ago.
  const [closing, setClosing] = useState(false);
  const [waitingFor, setWaitingFor] = useState(waitingNow);
  if (!closing && waitingFor !== waitingNow) setWaitingFor(waitingNow);
  // The WalletConnect row clicked while its own saved session was still being
  // restored: connect once the restore is over, if it did not connect.
  const connectAfterRestore = useRef(false);

  const hideModal = useCallback(() => {
    // Closing the dialog abandons a QR in progress (connect() rejects with
    // WalletWindowClosedError, which clears the saved choice) and clears a
    // failure notice that has now been seen.
    connectAfterRestore.current = false;
    walletConnect?.cancelPairing();
    walletConnect?.dismissPairing();
    setClosing(true);
    setFadeIn(false);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      phoneWalletSeen();
      setVisible(false);
    }, FADE_MS);
  }, [setVisible, walletConnect, phoneWalletSeen]);

  // A WalletConnect attempt that ends CONNECTED closes the dialog. One that
  // fails leaves it open, showing the reason above the list.
  const sawPairing = useRef(false);
  useEffect(() => {
    if (pairingActive) sawPairing.current = true;
    else if (pairing.phase === 'failed') sawPairing.current = false;
  }, [pairingActive, pairing.phase]);
  useEffect(() => {
    if (connected && sawPairing.current) {
      sawPairing.current = false;
      hideModal();
    }
  }, [connected, hideModal]);
  // The list a phone-wallet failure brought back closes if the wallet app
  // answers after all: the attempt goes on behind its own late error.
  const openedOnFailure = useRef(phoneWalletFailed);
  useEffect(() => {
    if (!connected || !openedOnFailure.current) return;
    openedOnFailure.current = false;
    hideModal();
  }, [connected, hideModal]);
  useEffect(() => {
    if (!connectAfterRestore.current || connecting) return;
    connectAfterRestore.current = false;
    if (!connected) {
      connect().catch(() => {
        /* surfaced by the provider's error handler */
      });
    }
  }, [connecting, connected, connect]);

  // The swap between the list and the QR unmounts the button that had focus
  // (the row, or Back). Focus goes to the new view's title, which a screen
  // reader then reads. getElementById: a useId id is not a valid selector.
  const wasPairingActive = useRef(false);
  useEffect(() => {
    if (pairingActive === wasPairingActive.current) return;
    wasPairingActive.current = pairingActive;
    document.getElementById(titleId)?.focus();
  }, [pairingActive, titleId]);
  // The same for a sign-in panel (changes 13, 14): its row, or its Back, is gone.
  const wasSignIn = useRef<typeof signIn>(null);
  useEffect(() => {
    if (signIn === wasSignIn.current) return;
    wasSignIn.current = signIn;
    document.getElementById(titleId)?.focus();
  }, [signIn, titleId]);

  const handleDisconnect = useCallback(() => {
    disconnect().catch(() => {
      /* surfaced by the provider's error handler */
    });
    hideModal();
  }, [disconnect, hideModal]);

  const handleClose = useCallback(
    (event: MouseEvent) => {
      event.preventDefault();
      hideModal();
    },
    [hideModal],
  );

  const handleWalletClick = useCallback(
    (event: MouseEvent, clicked: Wallet) => {
      event.preventDefault();
      // Changes 13, 14: the panel that says who holds the keys, before anything leaves.
      const name = clicked.adapter.name;
      if (isSignInRow(name) && !(connectedAs !== null && selected?.adapter.name === name)) {
        setSignIn(name === SIGN_IN_ROW ? 'google-or-apple' : 'x');
        return;
      }
      let wallet = clicked;
      if (clicked.readyState === WalletReadyState.NotDetected) {
        if (!walletConnectWallet || !scansForWallet(clicked.readyState, clicked.adapter.name, canScan)) {
          // Change 3: the install page, now, in this click — and no selection.
          window.open(clicked.adapter.url, '_blank', 'noopener,noreferrer');
          return;
        }
        // Change 7: Trust, Jupiter or Tangem, not in this browser — the QR its phone app scans.
        wallet = walletConnectWallet;
      }
      // Change 8: an "Open app" row reopens this page inside the wallet's app.
      // The address it is handed carries a marker, so the page that opens
      // there asks the wallet to connect by itself (lib/solanaSurface.ts), and
      // the page left behind here says where the connect went.
      if (opensInWalletApp(clicked.readyState, clicked.adapter.name)) {
        const label = walletLabel(clicked.adapter.name);
        // Not carried where tab storage is blocked: the page in the app then waits for a press.
        const carried = markSolanaHandoff();
        // Long, because the wallet's app covers this page a moment after the press.
        toast(
          carried
            ? `Opening ${label}. This site opens again inside the ${label} app, and connects there.`
            : `Opening ${label}. This site opens again inside the ${label} app. Press Connect there.`,
          { duration: HANDOFF_NOTICE_MS },
        );
      }
      setScanFor(
        wallet === clicked
          ? null
          : {
              label: walletLabel(clicked.adapter.name),
              installUrl: hasExtension(clicked.adapter.name) ? clicked.adapter.url : null,
            },
      );
      if (wallet.adapter.name === PHONE_WALLET_ROW) phoneWalletAsked();
      // WalletConnect's QR (or its phone links) is drawn in this dialog, so its row does not close it.
      const keepOpen =
        wallet.adapter instanceof WalletConnectWalletAdapter && wallet.readyState === WalletReadyState.Loadable;
      if (keepOpen) (wallet.adapter as WalletConnectWalletAdapter).dismissPairing();
      if (selected?.adapter.name === wallet.adapter.name) {
        // Change 4: select() would be a no-op for the same name.
        if (!connected && !connecting) {
          connect().catch(() => {
            /* surfaced by the provider's error handler */
          });
        } else if (keepOpen && connecting) {
          // Its saved session is still being restored. Once that is over,
          // the restore's connect closes the dialog (sawPairing), and a
          // restore that found nothing goes on to the QR.
          sawPairing.current = true;
          connectAfterRestore.current = true;
        }
        // Connected already (the top bar's address opens this list): the row
        // of the wallet in use closes it, WalletConnect's included. That row
        // otherwise stays open for a QR, and here there is none to draw.
        if (!keepOpen || connected) hideModal();
        return;
      }
      select(wallet.adapter.name);
      if (!keepOpen) hideModal();
    },
    [selected, connected, connecting, connect, select, hideModal, walletConnectWallet, canScan, phoneWalletAsked, connectedAs],
  );

  // Changes 13, 14: a sign-in picked. Its row is selected like any other and connects in
  // WalletProvider's effect, which leaves the page for the sign-in.
  const pickSignIn = useCallback(
    (rowName: string, provider?: PhantomSignInProvider) => {
      const row = wallets.find((w) => w.adapter.name === rowName);
      if (!row) return;
      if (provider) {
        if (!(row.adapter instanceof PhantomSignInWalletAdapter)) return;
        row.adapter.chooseProvider(provider);
      }
      if (selected?.adapter.name === rowName) {
        if (!connected && !connecting) {
          connect().catch(() => {
            /* surfaced by the provider's error handler */
          });
        }
      } else {
        select(row.adapter.name);
      }
      hideModal();
    },
    [wallets, selected, connected, connecting, connect, select, hideModal],
  );

  // Focus in, Escape, Tab kept inside, scroll lock, focus back out.
  useLayoutEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const { overflow } = window.getComputedStyle(document.body);
    const fade = setTimeout(() => setFadeIn(true), 0);
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hideModal();
        return;
      }
      if (event.key !== 'Tab') return;
      const node = ref.current;
      if (!node) return;
      const buttons = Array.from(node.querySelectorAll<HTMLElement>('button'));
      if (buttons.length === 0) return;
      const first = buttons[0]!;
      const last = buttons[buttons.length - 1]!;
      const active = document.activeElement;
      // Focus that has left the dialog (or never entered it) is brought back
      // in, not just wrapped — upstream only wrapped from inside.
      if (!(active instanceof HTMLElement) || !node.contains(active)) {
        (event.shiftKey ? last : first).focus();
        event.preventDefault();
      } else if (event.shiftKey && active === first) {
        last.focus();
        event.preventDefault();
      } else if (!event.shiftKey && active === last) {
        first.focus();
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', handleKeyDown, false);

    return () => {
      clearTimeout(fade);
      document.body.style.overflow = overflow;
      window.removeEventListener('keydown', handleKeyDown, false);
      if (trigger && trigger.isConnected) trigger.focus();
    };
  }, [hideModal]);

  // The portal mounts in the same commit, so focus can move in right after.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    },
    [],
  );

  // However the dialog goes away, a QR nobody can see is not left pairing.
  useEffect(() => () => walletConnect?.cancelPairing(), [walletConnect]);

  return createPortal(
    <div
      aria-labelledby={titleId}
      aria-modal="true"
      className={`wallet-adapter-modal ${fadeIn ? 'wallet-adapter-modal-fade-in' : ''}`}
      ref={ref}
      role="dialog"
    >
      <div className="wallet-adapter-modal-container">
        <div className="wallet-adapter-modal-wrapper">
          <button
            ref={closeRef}
            type="button"
            onClick={handleClose}
            className="wallet-adapter-modal-button-close"
            aria-label="Close"
          >
            <svg width="14" height="14" aria-hidden="true">
              <path d="M14 12.461 8.3 6.772l5.234-5.233L12.006 0 6.772 5.234 1.54 0 0 1.539l5.234 5.233L0 12.006l1.539 1.528L6.772 8.3l5.69 5.7L14 12.461z" />
            </svg>
          </button>
          {pairingActive && walletConnect ? (
            <WalletConnectQr
              pairing={pairing}
              titleId={titleId}
              scanFor={scanFor}
              app={pairing.phase === 'scan' ? walletConnect.appLink(pairing.uri) : null}
              appLabel={walletLabel(walletConnect.name)}
              phoneLinks={onPhone && walletConnect.name === WalletConnectWalletName}
              onBack={() => walletConnect.cancelPairing()}
            />
          ) : signIn === 'google-or-apple' ? (
            <SignInPanel
              titleId={titleId}
              onPick={(provider) => pickSignIn(SIGN_IN_ROW, provider)}
              onBack={() => setSignIn(null)}
            />
          ) : signIn === 'x' ? (
            <XSignInPanel titleId={titleId} onPick={() => pickSignIn(X_SIGN_IN_ROW)} onBack={() => setSignIn(null)} />
          ) : ordered.length > 0 ? (
            <>
              {/* The top bar's address opens this list while connected: it then
                  says so, names the wallet in use, and offers the way out the
                  Solana pages lacked (only the dashboard panel had one). */}
              <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
                {connectedAs ? 'Switch Solana wallet' : 'Connect a wallet on Solana to continue'}
              </h1>
              {connectedAs && (
                <p className="wallet-adapter-modal-note">
                  Connected as {connectedAs}.{' '}
                  <button type="button" onClick={handleDisconnect} className="underline font-semibold text-white">
                    Disconnect
                  </button>
                </p>
              )}
              {opensApps && (
                <p className="wallet-adapter-modal-note" data-testid="wallet-opens-apps">
                  No wallet was found in this browser. Open app hands you to that wallet’s own app to connect; most
                  load this page inside it. The app has to be installed on this device.
                </p>
              )}
              {waitingFor && (
                <p role="status" className="wallet-adapter-modal-note">
                  Waiting for {waitingFor} to answer. Open {waitingFor}: it may be locked, or waiting for you to
                  approve this site. Or pick another wallet below.
                </p>
              )}
              {pairing.phase === 'failed' && (
                <p role="alert" className="wallet-adapter-modal-note">
                  {pairing.reason}
                </p>
              )}
              {phoneWalletFailed && (
                <p role="alert" className="wallet-adapter-modal-note">
                  Could not connect to a wallet app on this device. Pick a wallet below to open this page inside
                  its app.
                </p>
              )}
              <ul className="wallet-adapter-modal-list">
                {ordered.map((wallet) => (
                  <WalletRow
                    key={wallet.adapter.name}
                    wallet={wallet}
                    canScan={canScan}
                    onPhone={onPhone}
                    current={connectedAs !== null && selected?.adapter.name === wallet.adapter.name}
                    onClick={handleWalletClick}
                  />
                ))}
              </ul>
              {/* On a Solana page the top bar's Connect opens this list
                  (lib/solanaSurface.ts). An Ethereum wallet connected on
                  another page is a separate connection and never shows here. */}
              <p className="wallet-adapter-modal-note">
                Only wallets that work on Solana are listed. This connects your Solana account. An Ethereum or
                Base connection is separate and stays as it is.
              </p>
            </>
          ) : (
            <h1 id={titleId} className="wallet-adapter-modal-title">
              You&apos;ll need a wallet on Solana to continue
            </h1>
          )}
        </div>
      </div>
      <div className="wallet-adapter-modal-overlay" onMouseDown={handleClose} />
    </div>,
    document.body,
  );
}

function WalletRow({
  wallet,
  canScan,
  onPhone,
  current,
  onClick,
}: {
  wallet: Wallet;
  canScan: boolean;
  onPhone: boolean;
  /** The wallet connected right now. */
  current: boolean;
  onClick: (event: MouseEvent, wallet: Wallet) => void;
}) {
  const label = walletLabel(wallet.adapter.name);
  return (
    <li>
      <button type="button" className="wallet-adapter-button" onClick={(event) => onClick(event, wallet)}>
        <i className="wallet-adapter-button-start-icon">
          <img src={wallet.adapter.icon} alt="" />
        </i>
        {label}
        <span>{current ? 'Connected' : rowStatus(wallet.readyState, wallet.adapter.name, canScan, onPhone)}</span>
      </button>
    </li>
  );
}

/**
 * The QR, drawn with cuer — RainbowKit's own QR component (rainbowkit
 * dist/index.js:4350-4410: the same Cuer.Root / Cells / Finder parts and
 * radii), already in the eager vendor-wagmi chunk. Dark cells on white
 * whatever the theme, because phone cameras read that.
 */
function WalletConnectQr({
  pairing,
  titleId,
  scanFor,
  app,
  appLabel,
  phoneLinks,
  onBack,
}: {
  pairing: WalletConnectPairing;
  titleId: string;
  scanFor: ScanFor | null;
  /** The link into the wallet's app on this device (change 11): shown in place of the QR. */
  app: string | null;
  appLabel: string;
  /** The WalletConnect row on a phone (change 12): links into wallet apps, in place of the QR. */
  phoneLinks: boolean;
  onBack: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const uri = pairing.phase === 'scan' ? pairing.uri : null;
  const copyLink = useCallback(() => {
    if (!uri) return;
    // Say "copied" only when the browser said so.
    if (!navigator.clipboard) {
      setCopy('failed');
      return;
    }
    navigator.clipboard.writeText(uri).then(
      () => setCopy('copied'),
      () => setCopy('failed'),
    );
  }, [uri]);
  if (uri && app) {
    // The adapter has opened the app already; a browser that would not leave
    // without a tap gets one here.
    return (
      <>
        <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
          {`Approve in ${appLabel}`}
        </h1>
        <p className="wallet-adapter-modal-note">
          {`${appLabel} opens to approve this site. Tap your card when it asks, then come back here.`}
        </p>
        <button type="button" className="wallet-adapter-button" onClick={() => (window.location.href = app)}>
          {`Open ${appLabel}`}
        </button>
        <button type="button" className="wallet-adapter-button" onClick={onBack}>
          Back to wallets
        </button>
      </>
    );
  }
  if (uri && phoneLinks) {
    return (
      <>
        <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
          Approve in your wallet app
        </h1>
        <p className="wallet-adapter-modal-note">
          Open the app that holds your Solana wallet and approve. Then come back here. Signing works the same way.
        </p>
        {phonePairingLinks(uri).map((link) => (
          <button
            key={link.label}
            type="button"
            className="wallet-adapter-button"
            onClick={() => (window.location.href = link.href)}
          >
            {link.label}
          </button>
        ))}
        <button type="button" className="wallet-adapter-button" onClick={copyLink}>
          {copy === 'copied' ? 'Link copied' : copy === 'failed' ? 'Couldn’t copy' : 'Copy link'}
        </button>
        <button type="button" className="wallet-adapter-button" onClick={onBack}>
          Back to wallets
        </button>
      </>
    );
  }
  return (
    <>
      <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
        {!uri
          ? 'Starting WalletConnect…'
          : scanFor
            ? `Scan with ${scanFor.label} on your phone`
            : 'Scan with your phone’s wallet'}
      </h1>
      {uri && (
        <>
          <div style={{ background: '#fff', color: '#000', padding: 16, borderRadius: 12, margin: '0 auto', width: 'max-content' }}>
            <Cuer.Root errorCorrection="medium" size={240} value={uri} role="img" aria-label="WalletConnect QR code">
              <Cuer.Cells fill="currentColor" radius={1} />
              <Cuer.Finder fill="currentColor" radius={0.25} />
            </Cuer.Root>
          </div>
          <p className="wallet-adapter-modal-note">
            {scanFor
              ? `Open ${scanFor.label} on your phone and scan this code with its scanner. It connects your Solana account.`
              : 'Use a wallet app that supports Solana through WalletConnect, such as Trust Wallet or Jupiter. Phantom and Solflare can’t connect this way.'}
          </p>
          <button type="button" className="wallet-adapter-button" onClick={copyLink}>
            {copy === 'copied' ? 'Link copied' : copy === 'failed' ? 'Couldn’t copy — scan instead' : 'Copy link'}
          </button>
        </>
      )}
      {scanFor?.installUrl && (
        <button
          type="button"
          className="wallet-adapter-button"
          onClick={() => window.open(scanFor.installUrl!, '_blank', 'noopener,noreferrer')}
        >
          {/* One text node: this button is a flex row, and split text lays out as separate items. */}
          {`Use the ${scanFor.label} extension instead`}
        </button>
      )}
      <button type="button" className="wallet-adapter-button" onClick={onBack}>
        Back to wallets
      </button>
    </>
  );
}

/**
 * Change 13: what "Continue with Google or Apple" means, said before the page leaves.
 * Heading, one line (who holds the keys), the two sign-ins; the rest one press away.
 * Every sentence is one Phantom's SDK build or its own docs state; the commit that
 * added it names the source of each.
 */
function SignInPanel({
  titleId,
  onPick,
  onBack,
}: {
  titleId: string;
  onPick: (provider: PhantomSignInProvider) => void;
  onBack: () => void;
}) {
  return (
    <>
      <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
        Continue with Google or Apple
      </h1>
      <p className="wallet-adapter-modal-note" data-testid="sign-in-keys">
        Phantom makes you a Solana wallet in seconds. Phantom holds its keys, not this site.
      </p>
      <div className="flex w-full flex-col gap-2 px-6 pb-2">
        <button type="button" className="wallet-adapter-button wallet-adapter-button-trigger justify-center" onClick={() => onPick('google')}>
          Continue with Google
        </button>
        <button type="button" className="wallet-adapter-button wallet-adapter-button-trigger justify-center" onClick={() => onPick('apple')}>
          Continue with Apple
        </button>
      </div>
      <div className="w-full px-6 pb-2 text-left">
        <FinePrint summary="How it works" testId="sign-in-fine-print">
          <ul className="space-y-1.5 text-[12px] leading-relaxed text-white/70">
            <li>You sign in on Phantom’s page, then come back here with a wallet.</li>
            <li>Your Google or Apple sign-in unlocks it. Phantom holds the keys and signs for it. This site never sees a key.</li>
            <li>Phantom shows no approval screen of its own. This site’s review, before you press Sign, is your check.</li>
            <li>Phantom’s own default caps spending at $1,000 a day on each site.</li>
            <li>Phantom says the same sign-in opens this wallet in its own app.</li>
            <li>Signing in is free, Phantom says. A trade costs what it costs from any wallet: the swap shows this site’s fee before you sign.</li>
          </ul>
        </FinePrint>
      </div>
      <button type="button" className="wallet-adapter-button" onClick={onBack}>
        Back to wallets
      </button>
    </>
  );
}

/**
 * Change 14: what "Continue with X" means, said before the page leaves. Heading, one line
 * (who holds the key), the warning that the coins cannot yet leave this site, the button,
 * and why there is no Instagram; the rest one press away. Sources, read 2026-12-08:
 * Privy's docs (the two shares joined only in its enclave; "Account access is wallet
 * access"; "Personal Instagram accounts cannot be used") and its SDK (no approval screen,
 * no key export outside its React SDK). This site has no Send on Solana.
 */
function XSignInPanel({ titleId, onPick, onBack }: { titleId: string; onPick: () => void; onBack: () => void }) {
  return (
    <>
      <h1 id={titleId} tabIndex={-1} className="wallet-adapter-modal-title">
        Continue with X
      </h1>
      <p className="wallet-adapter-modal-note" data-testid="x-sign-in-keys">
        Privy makes you a Solana wallet in seconds. Its key is split in two and joined only inside Privy’s secure enclave,
        never on this site.
      </p>
      <p className="wallet-adapter-modal-note" data-testid="x-sign-in-way-out">
        For now this wallet’s coins can only be traded here, not sent to another wallet.
      </p>
      <div className="flex w-full flex-col gap-2 px-6 pb-2">
        <button type="button" className="wallet-adapter-button wallet-adapter-button-trigger justify-center" onClick={onPick}>
          Continue with X
        </button>
      </div>
      <p className="w-full px-6 pb-2 text-left text-[12px] leading-relaxed text-white/60" data-testid="x-sign-in-instagram">
        No Instagram: Instagram lets only business and creator accounts sign in to other sites.
      </p>
      <div className="w-full px-6 pb-2 text-left">
        <FinePrint summary="How it works" testId="x-sign-in-fine-print">
          <ul className="space-y-1.5 text-[12px] leading-relaxed text-white/70">
            <li>You sign in on X’s page, then come back here with a wallet.</li>
            <li>Your X sign-in unlocks it. Privy joins the two parts of the key only inside its enclave, to sign. This site never sees a key.</li>
            <li>Privy shows no approval screen of its own. This site’s review, before you press Sign, is your check.</li>
            <li>Lose your X account and you lose this wallet.</li>
            <li>Signing in is free. A trade costs what it costs from any wallet: the swap shows this site’s fee before you sign.</li>
          </ul>
        </FinePrint>
      </div>
      <button type="button" className="wallet-adapter-button" onClick={onBack}>
        Back to wallets
      </button>
    </>
  );
}

/**
 * Drop-in for upstream's WalletModalProvider: same context, same
 * `{ visible, setVisible }`, our modal.
 */
export function SolanaWalletModalProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  // Here because this provider is mounted once inside every Solana section's WalletProvider.
  useWalletResync();
  const openList = useCallback(() => setVisible(true), []);
  const phoneWallet = usePhoneWalletFailure(openList);
  const value = useMemo(() => ({ visible, setVisible }), [visible]);
  return (
    <WalletModalContext.Provider value={value}>
      {children}
      {visible && <SolanaWalletModal phoneWallet={phoneWallet} />}
    </WalletModalContext.Provider>
  );
}
