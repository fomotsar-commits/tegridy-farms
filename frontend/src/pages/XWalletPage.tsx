import { Suspense, lazy } from 'react';
import { usePageTitle } from '../hooks/usePageTitle';
import { FinePrint } from '../components/ui/FinePrint';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { privyAppId } from '../lib/xWalletExport';

const XWalletPrivy = lazy(() => import('../components/xwallet/XWalletPrivy'));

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
        <a href="/" className="text-[14px] font-semibold tracking-wide text-white">memetics.finance</a>
        <a href="/solana" className="inline-flex min-h-[44px] items-center text-[13px] text-white/70 hover:text-white">Back to Swap</a>
      </header>
      <main id="main-content" className="mx-auto mt-8 max-w-md space-y-5">
        <h1 className="heading-luxury text-[28px] leading-tight text-white">Take your X wallet with you</h1>
        <p className="text-[15px] text-white/80">
          Copy its private key from Privy, then import it into Phantom or Solflare. Your coins come with it.
        </p>
        {appId ? (
          <ErrorBoundary
            fallback={
              <p role="alert" className="text-[14px] text-amber-300">
                Privy didn’t load. Reload the page to try again.
              </p>
            }
          >
            <Suspense fallback={<p role="status" className="text-[14px] text-white/70">Opening Privy…</p>}>
              <XWalletPrivy appId={appId} />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <p className="text-[14px] text-white/70">X sign-in is not set up on this site.</p>
        )}
        <FinePrint summary="How it works" testId="x-wallet-how">
          <p>Privy shows the key in its own window, served from auth.privy.io. This site never sees it, and this page signs nothing.</p>
          <p>In Phantom or Solflare, add a wallet by importing a private key, and paste it. The same coins then show in both apps.</p>
          <p>Importing copies the wallet, it doesn’t move it. The key never changes: if anyone else may have seen it, send your coins to a new wallet.</p>
          <p>You can still use this wallet here by signing in with X.</p>
        </FinePrint>
      </main>
    </div>
  );
}
