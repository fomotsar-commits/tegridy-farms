/**
 * The way out for a wallet made at "Continue with X" (a Privy embedded Solana wallet): the
 * /x-wallet page, where Privy's own sheet copies its key into another wallet app.
 * Without VITE_PRIVY_APP_ID there is no X wallet, no route and no Privy code in the build.
 */

// TYPE-ONLY: the SDK itself loads with /x-wallet's page, never with this file.
import type { PrivyClientConfig } from '@privy-io/react-auth';

/** The App ID, or '' (no page). Privy's provider throws unless the ID is 25 characters. */
export function privyAppId(): string {
  const raw = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined)?.trim() ?? '';
  return /^[\w-]{25}$/.test(raw) ? raw : '';
}

/** How long Privy may take to start before the page says it didn't load. */
export const PRIVY_START_LIMIT_MS = 20_000;
export const PRIVY_DIDNT_LOAD = 'Privy didn’t load. Reload the page to try again.';

/**
 * Privy's React SDK, for /x-wallet only: its plain-JS SDK has no key export. X only,
 * sign-up off: the page finds the wallet the X sign-in made; it makes none and signs nothing.
 * X sends the visitor back to exactly <origin>/x-wallet: Privy's list of return addresses
 * is exact, so the address they came in on (a slash, a ?ref=) must never be sent.
 */
export function privyConfig(origin: string): PrivyClientConfig {
  return {
    loginMethods: ['twitter'],
    customOAuthRedirectUrl: `${origin}/x-wallet`,
    appearance: { theme: 'dark', accentColor: '#2D8B4E', walletChainType: 'solana-only' },
    embeddedWallets: {
      ethereum: { createOnLogin: 'off' },
      solana: { createOnLogin: 'off' },
      disableAutomaticMigration: true,
    },
  };
}

// Privy reads these from the address to finish a phone wallet app's sign-in.
const PRIVY_WALLET_RETURN = ['privy_connector', 'privy_wallet_client', 'privy_connect_only'];

/**
 * The address without Privy's wallet-return words, or null when it has none. With them, a
 * link opens Privy's own wallet sheets over the page, and one path signs a new account up.
 * X's way back to Privy (privy_oauth_*) stays.
 */
export function withoutPrivyWalletReturn(href: string): string | null {
  const url = new URL(href);
  if (!PRIVY_WALLET_RETURN.some((word) => url.searchParams.has(word))) return null;
  for (const word of PRIVY_WALLET_RETURN) url.searchParams.delete(word);
  return url.toString();
}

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
