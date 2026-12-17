// A wallet the visitor connected, counted as `wallet_connect`; a page load restoring an
// earlier connection is not. EVM: wagmi says which (`isReconnected`, AppLayout). Solana:
// every Solana section restores the saved wallet (autoConnect), so only a connect that
// follows the visitor's pick in the wallet list counts (components/solana/SolanaWalletModal.tsx
// marks the pick, and its provider reports the connect).
import { trackWalletConnect } from './analytics';

/** wagmi's onConnect (useConnectionEffect): counted unless it is a reconnect. */
export function evmWalletConnected(c: { connector: { name: string }; isReconnected: boolean }): void {
  if (!c.isReconnected && c.connector.name) trackWalletConnect(c.connector.name, 'evm');
}

/** A pick that has not connected within this long is not what connects later. */
export const PICK_WINDOW_MS = 5 * 60_000;

let picked: { name: string; at: number } | null = null;

/** The visitor picked this wallet in the list, and a connect to it is under way. */
export function solanaWalletPicked(name: string, now: number = Date.now()): void {
  picked = { name, at: now };
}

/** This wallet is connected now: counted when the visitor's own pick asked for it. */
export function solanaWalletConnected(name: string, now: number = Date.now()): void {
  const p = picked;
  if (!p || p.name !== name || now < p.at || now - p.at > PICK_WINDOW_MS) return;
  picked = null;
  trackWalletConnect(name, 'solana');
}

/** Tests only. */
export function resetSolanaConnectCount(): void {
  picked = null;
}
