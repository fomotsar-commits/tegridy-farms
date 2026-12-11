import { Suspense, lazy } from 'react';
import { usePageTitle } from '../hooks/usePageTitle';
import { FinePrint } from '../components/ui/FinePrint';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import OpeningPrivy, { PrivyDidntLoad } from '../components/xwallet/OpeningPrivy';
import { privyAppId, withoutPrivyWalletReturn } from '../lib/xWalletExport';

// The address loses Privy's wallet-return words before any of Privy's code runs.
const XWalletPrivy = lazy(() => {
  const tidy = withoutPrivyWalletReturn(window.location.href);
  if (tidy) window.history.replaceState(window.history.state, '', tidy);
  return import('../components/xwallet/XWalletPrivy');
});

/**
 * /x-wallet: the way out for a wallet made at "Continue with X". Routed only in a build
 * with VITE_PRIVY_APP_ID (App.tsx).
 *
 * Outside AppLayout, so its top bar never restores the X sign-in here with Privy's other
 * SDK: two SDKs refreshing one session at once may end it. Its links are full loads.
 */
export default function XWalletPage() {
  usePageTitle('Your X wallet', 'Copy your X wallet’s key from Privy to use it in another wallet app.', { noIndex: true });
  const appId = privyAppId();
  return (
    <div className="min-h-screen px-4 py-6 sm:py-10">
      <header className="mx-auto flex max-w-md items-center justify-between">
        <a href="/" className="inline-flex min-h-[44px] items-center text-[14px] font-semibold tracking-wide text-white">memetics.finance</a>
        <a href="/solana" className="inline-flex min-h-[44px] items-center text-[13px] text-white/70 hover:text-white">Back to Swap</a>
      </header>
      <main id="main-content" className="mx-auto mt-8 max-w-md space-y-5">
        <h1 className="heading-luxury text-[28px] leading-tight text-white">Take your X wallet with you</h1>
        <p className="text-[15px] text-white/80">
          Copy its private key from Privy, then import it into Phantom or Solflare. Your coins come with it.
        </p>
        {appId ? (
          <ErrorBoundary fallback={<PrivyDidntLoad />}>
            <Suspense fallback={<OpeningPrivy />}>
              <XWalletPrivy appId={appId} />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <p className="text-[14px] text-white/70">X sign-in is not set up on this site.</p>
        )}
        <FinePrint summary="How it works" testId="x-wallet-how">
          <p>Privy opens a sheet on this page. The key stays in Privy’s own frame, from auth.privy.io: this site never sees it, and this page signs nothing.</p>
          <p>In Phantom or Solflare, add a wallet by importing a private key, and paste it. The same coins then show in both apps.</p>
          <p>Once it’s pasted, copy something else, so the key leaves your clipboard.</p>
          <p>Importing copies the wallet, it doesn’t move it. The key never changes: if anyone else may have seen it, send your coins to a new wallet.</p>
          <p>You can still use this wallet here by signing in with X.</p>
        </FinePrint>
      </main>
    </div>
  );
}
