import { useEffect, useState } from 'react';
import { PrivyProvider, usePrivy, useLoginWithOAuth } from '@privy-io/react-auth';
import { useExportWallet } from '@privy-io/react-auth/solana';
import { privyConfig, xWalletAddress, type LinkedAccountLike } from '../../lib/xWalletExport';
import OpeningPrivy from './OpeningPrivy';

/**
 * Privy's React SDK, loaded only by /x-wallet (privyConfig in lib/xWalletExport.ts says
 * what it may do). The key stays in Privy's own frame from auth.privy.io, so this site's
 * code never holds it.
 */

const BUTTON = 'btn-primary inline-flex min-h-[44px] w-full items-center justify-center px-6 text-[15px] disabled:opacity-60';
const CONFIG = privyConfig(window.location.origin);

// A page still here this long after Privy sent it to X (a phone opened the X app) lets go.
const STILL_HERE_MS = 10_000;

/** The line for an X sign-in that came back failed, by the code Privy's own screens read. */
function signInFailure(error: unknown): string {
  switch ((error as { privyErrorCode?: unknown } | null)?.privyErrorCode) {
    case 'user_does_not_exist':
      return 'This X account has no wallet on memetics.finance. If you made one with a different X account, sign in with that one.';
    case 'oauth_user_denied':
      return 'X sign-in was cancelled. Press Continue with X to try again.';
    case 'too_many_requests':
      return 'Too many sign-in tries. Wait a minute, then try again.';
    default:
      return 'X sign-in didn’t finish, and nothing in your wallet changed. Try again.';
  }
}

function XWalletPanel() {
  const { ready, authenticated, user, logout, error } = usePrivy();
  const { initOAuth, state, loading } = useLoginWithOAuth();
  const { exportWallet } = useExportWallet();
  // Held from the tap: Privy's `loading` covers only the way back from X.
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [showing, setShowing] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Back from X's page, the browser may show this page as it was left: held.
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setStarting(false);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  if (!ready) {
    return <OpeningPrivy failed={!!error} />;
  }

  if (!authenticated) {
    const start = () => {
      setStarting(true);
      setStartFailed(false);
      void initOAuth({ provider: 'twitter', disableSignup: true }).then(
        () => window.setTimeout(() => setStarting(false), STILL_HERE_MS),
        () => {
          setStarting(false);
          setStartFailed(true);
        },
      );
    };
    let failure: string | null = null;
    if (!starting && startFailed) failure = 'X sign-in couldn’t start. Check your connection and try again.';
    else if (!starting && state.status === 'error') failure = signInFailure(state.error);
    return (
      <div className="space-y-3" data-testid="x-wallet-signed-out">
        <p className="text-[14px] text-white/80">Sign in with the X account you used on this site.</p>
        <button type="button" className={BUTTON} disabled={starting || loading} onClick={start}>
          {starting ? 'Opening X…' : loading ? 'Finishing sign-in…' : 'Continue with X'}
        </button>
        {failure && (
          <p role="alert" className="text-[13px] text-amber-300">{failure}</p>
        )}
      </div>
    );
  }

  const address = xWalletAddress(user?.linkedAccounts as readonly LinkedAccountLike[] | undefined);
  const signOut = (
    <button
      type="button"
      className="min-h-[44px] text-[13px] text-white/60 underline underline-offset-2 hover:text-white"
      onClick={() => void logout()}
    >
      Sign out of X on this device
    </button>
  );

  if (!address) {
    return (
      <div className="space-y-3" data-testid="x-wallet-none">
        <p className="text-[14px] text-white/80">This X account has no wallet on memetics.finance.</p>
        {signOut}
      </div>
    );
  }

  const show = async () => {
    setFailed(false);
    setShowing(true);
    try {
      await exportWallet({ address });
    } catch {
      setFailed(true);
    } finally {
      setShowing(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="x-wallet-ready">
      <div className="rounded-xl border border-white/10 bg-white/[0.04] p-4">
        <p className="text-[12px] uppercase tracking-wider text-white/50">Your X wallet</p>
        <p className="mt-1 break-all font-mono text-[13px] text-white" data-testid="x-wallet-address">{address}</p>
      </div>
      <p className="text-[13px] text-amber-200" data-testid="x-wallet-warning">
        Anyone with this key can take every coin in this wallet. Never paste it into a website or send it to anyone, us included.
      </p>
      <button type="button" className={BUTTON} disabled={showing} onClick={() => void show()}>
        {showing ? 'Privy’s sheet is open' : 'Copy my key'}
      </button>
      {failed && (
        <p role="alert" className="text-[13px] text-amber-300">Privy couldn’t open your key. Try again.</p>
      )}
      {signOut}
    </div>
  );
}

/** Privy's provider and the panel, for one App ID. */
export default function XWalletPrivy({ appId }: { appId: string }) {
  return (
    <PrivyProvider appId={appId} config={CONFIG}>
      <XWalletPanel />
    </PrivyProvider>
  );
}
