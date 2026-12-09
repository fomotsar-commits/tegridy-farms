import { WalletReadyState } from '@solana/wallet-adapter-base';
import type { Wallet } from '@solana/wallet-adapter-react';

/**
 * Order and labels for the Solana connect modal
 * (components/solana/SolanaWalletModal.tsx). Pure data and pure functions, so
 * they are testable without mounting the modal and the modal file exports only
 * components.
 */

/**
 * The wallets this venue offers on Solana, in display order, with the label
 * each row shows. `name` is the adapter's name and must stay EXACTLY what the
 * wallet registers under — it is the dedupe key (see solanaWallets.ts). The
 * label may differ: Trust registers as "Trust" and is shown as "Trust Wallet",
 * matching the EVM connect modal.
 *
 * Kept as a local constant rather than imported from the EVM side:
 * rainbowkitWallets.ts pulls in wagmi, and importing it here would weld the
 * lazy Solana chunk to the EVM one (vite.config.ts manualChunks).
 */
export const OFFERED_WALLETS: ReadonlyArray<{ readonly name: string; readonly label: string }> = [
  { name: 'Phantom', label: 'Phantom' },
  { name: 'Trust', label: 'Trust Wallet' },
  { name: 'Jupiter', label: 'Jupiter' },
  { name: 'MetaMask', label: 'MetaMask' },
  { name: 'Coinbase Wallet', label: 'Coinbase Wallet' },
  { name: 'Solflare', label: 'Solflare' },
  { name: 'Backpack', label: 'Backpack' },
  { name: 'Tangem', label: 'Tangem' },
];

/**
 * Tangem (owner ask, 2026-11-01): a card wallet whose phone app connects over
 * WalletConnect only (lib/solanaWalletConnect.ts TangemWalletAdapter). On a
 * computer or an iPad its row shows the QR (SCANNABLE_WALLETS). On a phone it
 * opens the Tangem app, and the connection comes back to THIS page: it never
 * reopens the page inside the app (opensInWalletApp). It has no extension.
 */
const TANGEM = 'Tangem';

/**
 * The WalletConnect row (lib/solanaWalletConnect.ts): ALWAYS the last row,
 * after every other wallet, offered or not. It is a QR code for a wallet on
 * ANOTHER device — the fallback, not a peer of the wallets in this browser.
 * It is deliberately not in OFFERED_WALLETS: the offered order puts a wallet
 * after the offered ones only while every wallet outside that list is
 * Installed, and a Loadable or NotDetected wallet outside it (Glow, say)
 * ranks after all of them. Its label is its name. It exists only when a
 * WalletConnect project id is set. On a phone it pairs with a wallet app on
 * the same phone instead of drawing a QR (roadmap item 7, 2026-12-07).
 */
const WALLETCONNECT_ROW = 'WalletConnect';

/**
 * Wallets whose PHONE app connects to Solana over WalletConnect, each per a
 * primary source: Trust's developer docs list Solana among its WalletConnect
 * networks, and Jupiter's docs say Jupiter Mobile's scanner reads WalletConnect
 * codes (both are on WalletConnect's registry for solana mainnet). Where the
 * WalletConnect row exists (a computer or an iPad, with a project id) and
 * the wallet is not in this browser, its row shows that QR, named for it,
 * rather than the extension's install page: a visitor with the app on their
 * phone and no extension otherwise met a dead end, or a QR they had no
 * reason to think was theirs (owner, 2026-09-30). Tangem's own guide says its
 * app scans a site's WalletConnect QR to connect Solana
 * (tangem.com/en/blog/post/solana-walletconnect).
 */
export const SCANNABLE_WALLETS: ReadonlySet<string> = new Set(['Trust', 'Jupiter', TANGEM]);

/**
 * Does this wallet have an extension to offer instead of its QR? Every
 * scannable wallet but Tangem, which is a card and a phone app only.
 */
export function hasExtension(name: string): boolean {
  return name !== TANGEM;
}

/**
 * The row WalletProvider adds itself on Android Chrome: its Mobile Wallet
 * Adapter, which asks Android for any wallet app on the phone and connects it
 * without leaving this browser. No visitor knows the protocol's name, so the
 * row says what it is. Spelled out, not imported: the package is
 * wallet-adapter-react's dependency (@solana-mobile/wallet-adapter-mobile).
 */
export const PHONE_WALLET_ROW = 'Mobile Wallet Adapter';
const PHONE_WALLET_LABEL = 'Any wallet app';

/**
 * Phantom's Google or Apple sign-in (lib/solanaPhantomConnect.ts, roadmap item 7): a
 * wallet made on this page, for a visitor who has none. Spelled out, not imported, so this
 * file pulls in no adapter. FIRST when no wallet is detected in this browser: an iPhone
 * with no wallet app otherwise met only rows that leave for an app store. Once a wallet is
 * detected it is the visitor's own, and this row steps behind every named wallet.
 */
export const SIGN_IN_ROW = 'Phantom (Google or Apple)';
// Short enough for one line beside its status at 390 px; the panel it opens says the rest.
const SIGN_IN_LABEL = 'Google or Apple';

/**
 * Privy's X sign-in (lib/solanaPrivyConnect.ts, owner 2026-12-08): the same kind of row,
 * placed right after Google or Apple wherever that one goes.
 */
export const X_SIGN_IN_ROW = 'Privy (X)';
const X_SIGN_IN_LABEL = 'X (Twitter)';
const SIGN_IN_ROWS: readonly string[] = [SIGN_IN_ROW, X_SIGN_IN_ROW];

/** A row that makes a wallet on this page by signing in, rather than connecting one. */
export function isSignInRow(name: string): boolean {
  return SIGN_IN_ROWS.includes(name);
}

const LABELS = new Map(OFFERED_WALLETS.map((w) => [w.name, w.label]));
const PRIORITY = new Map(OFFERED_WALLETS.map((w, i) => [w.name, i]));

/** The row label for an adapter name: ours where we have one, else its own. */
export function walletLabel(name: string): string {
  if (name === PHONE_WALLET_ROW) return PHONE_WALLET_LABEL;
  if (name === SIGN_IN_ROW) return SIGN_IN_LABEL;
  if (name === X_SIGN_IN_ROW) return X_SIGN_IN_LABEL;
  return LABELS.get(name) ?? name;
}

/**
 * The name to say for a wallet a connect is still waiting on ("Open Phantom: it
 * may be locked"), or null where that sentence would be untrue. WalletConnect
 * waits on its QR code in the list, or on the restore of its saved session:
 * there is no app of that name to open and nothing that can be locked. The
 * phone-wallet row waits on whichever app Android opened. One rule for the
 * list's notice and the card's (SolanaWalletModal, SolanaConnectButton).
 */
export function waitedOnWalletLabel(name: string): string | null {
  // A sign-in row's wait is the page leaving for the sign-in, or its return being read.
  if (name === WALLETCONNECT_ROW || isSignInRow(name)) return null;
  return name === PHONE_WALLET_ROW ? 'your wallet app' : walletLabel(name);
}

/**
 * Detected first; then the offered order; then everything else as given;
 * WalletConnect last of all. The Google or Apple row, then the X row, lead when
 * nothing is detected, and otherwise come after every other row but WalletConnect.
 * Fixed on purpose: Standard wallets register in whatever order their
 * extensions load. A row that is not detected is dropped
 * when a detected wallet carries its label: WalletProvider dedupes by exact
 * name only, so a wallet registered as "Trust Wallet" left our "Trust" row
 * beside it, as a link out of the browser the visitor is already in.
 */
export function orderWallets(wallets: readonly Wallet[]): Wallet[] {
  const detected = new Set(
    wallets.filter((w) => w.readyState === WalletReadyState.Installed).map((w) => walletLabel(w.adapter.name)),
  );
  // -1 before everything, +1 after everything but WalletConnect (which is +2).
  const signInPlace = detected.size === 0 ? -1 : 1;
  const place = (wallet: Wallet) =>
    wallet.adapter.name === WALLETCONNECT_ROW ? 2 : isSignInRow(wallet.adapter.name) ? signInPlace : 0;
  return wallets
    .filter((w) => w.readyState === WalletReadyState.Installed || !detected.has(walletLabel(w.adapter.name)))
    .map((wallet, index) => ({ wallet, index }))
    .sort((a, b) => {
      const placeA = place(a.wallet);
      const placeB = place(b.wallet);
      if (placeA !== placeB) return placeA - placeB;
      if (placeA === signInPlace) return SIGN_IN_ROWS.indexOf(a.wallet.adapter.name) - SIGN_IN_ROWS.indexOf(b.wallet.adapter.name);
      const installedA = a.wallet.readyState === WalletReadyState.Installed ? 0 : 1;
      const installedB = b.wallet.readyState === WalletReadyState.Installed ? 0 : 1;
      if (installedA !== installedB) return installedA - installedB;
      const rankA = PRIORITY.get(a.wallet.adapter.name) ?? OFFERED_WALLETS.length + a.index;
      const rankB = PRIORITY.get(b.wallet.adapter.name) ?? OFFERED_WALLETS.length + b.index;
      return rankA - rankB;
    })
    .map(({ wallet }) => wallet);
}

/**
 * Does a click on this row show the WalletConnect QR for it? `canScan`: the
 * WalletConnect row exists here.
 */
export function scansForWallet(readyState: WalletReadyState, name: string, canScan: boolean): boolean {
  return canScan && readyState === WalletReadyState.NotDetected && SCANNABLE_WALLETS.has(name);
}

/**
 * Does a click on this row reopen the page inside that wallet's own app? True
 * for the offered wallets in a phone browser. Not for the Mobile Wallet
 * Adapter row, which is Loadable too and connects in place, nor for Tangem,
 * whose app hands the connection back to this page.
 */
export function opensInWalletApp(readyState: WalletReadyState, name: string): boolean {
  return readyState === WalletReadyState.Loadable && PRIORITY.has(name) && name !== TANGEM;
}

/**
 * What a click on this row will do, in the row's own words. `onPhone`: the
 * WalletConnect row pairs with an app on this same phone (solanaWalletConnect.ts
 * rule 2), so there is nothing to scan.
 */
export function rowStatus(readyState: WalletReadyState, name?: string, canScan = false, onPhone = false): string {
  // Always Loadable, but a click shows a QR code, or on a phone opens a wallet app to approve.
  if (name === WALLETCONNECT_ROW) return onPhone ? 'Approve in app' : 'Scan QR code';
  if (name !== undefined && isSignInRow(name)) return 'No app needed';
  if (name !== undefined && scansForWallet(readyState, name, canScan)) return 'Scan QR code';
  if (readyState === WalletReadyState.Installed) return 'Detected';
  if (readyState === WalletReadyState.Loadable) return 'Open app';
  return 'Install';
}
