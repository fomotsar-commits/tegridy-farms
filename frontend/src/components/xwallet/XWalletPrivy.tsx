import { useState } from 'react';
import { PrivyProvider, usePrivy, useLoginWithOAuth } from '@privy-io/react-auth';
import { useExportWallet } from '@privy-io/react-auth/solana';
import { PRIVY_CONFIG, xWalletAddress, type LinkedAccountLike } from '../../lib/xWalletExport';

/**
 * Privy's React SDK, loaded only by /x-wallet (PRIVY_CONFIG in lib/xWalletExport.ts says
 * what it may do). The key is shown in Privy's own frame from auth.privy.io, so this
 * site's code never holds it.
 */

const BUTTON = 'btn-primary inline-flex min-h-[44px] w-full items-center justify-center px-6 text-[15px] disabled:opacity-60';

function XWalletPanel() {
  const { ready, authenticated, user, logout } = usePrivy();
  const { initOAuth, state, loading } = useLoginWithOAuth();
  const { exportWallet } = useExportWallet();
  const [showing, setShowing] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!ready) {
    return <p role="status" className="text-[14px] text-white/70">Opening Privy…</p>;
  }

  if (!authenticated) {
    return (
      <div className="space-y-3" data-testid="x-wallet-signed-out">
        <p className="text-[14px] text-white/80">Sign in with the X account you used on this site.</p>
        <button
          type="button"
          className={BUTTON}
          disabled={loading}
          onClick={() => void initOAuth({ provider: 'twitter', disableSignup: true }).catch(() => { /* state says it */ })}
        >
          {loading ? 'Opening X…' : 'Continue with X'}
        </button>
        {state.status === 'error' && (
          <p role="alert" className="text-[13px] text-amber-300">
            X sign-in didn’t finish. If you never made a wallet here with this X account, there is none to show.
          </p>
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
        {showing ? 'Privy’s window is open' : 'Show my key'}
      </button>
      {failed && (
        <p role="alert" className="text-[13px] text-amber-300">Privy couldn’t show the key. Try again.</p>
      )}
      {signOut}
    </div>
  );
}

/** Privy's provider and the panel, for one App ID. */
export default function XWalletPrivy({ appId }: { appId: string }) {
  return (
    <PrivyProvider appId={appId} config={PRIVY_CONFIG}>
      <XWalletPanel />
    </PrivyProvider>
  );
}
