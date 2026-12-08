/**
 * The way out for a wallet made at "Continue with X" (a Privy embedded Solana wallet): the
 * /x-wallet page, where Privy's own window shows its key to copy into another wallet app.
 * Without VITE_PRIVY_APP_ID there is no X wallet, no route and no Privy code in the build.
 */

// TYPE-ONLY: the SDK itself loads with /x-wallet's page, never with this file.
import type { PrivyClientConfig } from '@privy-io/react-auth';

/** The App ID, or '' (no page). The same check the X sign-in row makes. */
export function privyAppId(): string {
  const raw = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined)?.trim() ?? '';
  return /^[\w-]{8,128}$/.test(raw) ? raw : '';
}

/**
 * Privy's React SDK, for /x-wallet only: Privy's plain-JS SDK has no key export
 * (its docs: "client side export is only available in the React SDK"). The key is shown
 * in Privy's own frame from auth.privy.io, so this site's code never holds it.
 *
 * X only, sign-up off: this page finds a wallet the X sign-in made; it makes none, moves
 * none to another kind, and signs nothing.
 */
export const PRIVY_CONFIG: PrivyClientConfig = {
  loginMethods: ['twitter'],
  appearance: { theme: 'dark', accentColor: '#2D8B4E', walletChainType: 'solana-only' },
  embeddedWallets: {
    ethereum: { createOnLogin: 'off' },
    solana: { createOnLogin: 'off' },
    disableAutomaticMigration: true,
  },
};

/** The fields of a Privy linked account this page reads (@privy-io/react-auth 3.52). */
export interface LinkedAccountLike {
  type: string;
  address?: string;
  chainType?: string;
  walletClientType?: string;
  connectorType?: string;
  walletIndex?: number | null;
  id?: string | null;
  recoveryMethod?: string;
}

/**
 * The wallet the X sign-in uses: Privy's own pick (getUserEmbeddedSolanaWallet in
 * @privy-io/js-sdk-core 0.82.0). Privy-made Solana wallets by index; the enclave one first,
 * else index 0. A wallet another app connected is never shown.
 */
export function xWalletAddress(accounts: readonly LinkedAccountLike[] | null | undefined): string | null {
  const made = (accounts ?? [])
    .filter(
      (a) =>
        a.type === 'wallet'
        && a.walletClientType === 'privy'
        && a.connectorType === 'embedded'
        && a.chainType === 'solana'
        && typeof a.address === 'string'
        && a.address.length > 0,
    )
    .sort((a, b) => (a.walletIndex ?? 0) - (b.walletIndex ?? 0));
  const wallet = made.find((a) => !!a.id && a.recoveryMethod === 'privy-v2') ?? made.find((a) => a.walletIndex === 0);
  return wallet?.address ?? null;
}
