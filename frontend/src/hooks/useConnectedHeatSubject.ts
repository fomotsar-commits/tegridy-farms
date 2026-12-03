import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { warmestConnected } from '../lib/heat/connectedHeat';
import { fetchHeat } from '../lib/heat/heatClient';
import type { FillNetwork } from '../lib/heat/walletFill';
import { SOLANA_CONNECT_WAIT_NOTICE_MS, solanaToRestore, useSolanaSurface } from '../lib/solanaSurface';

/** The last resort: how long an Ethereum account waits for a saved Solana wallet whose code never reports. */
export const SOLANA_RESTORE_LIMIT_MS = 15_000;

// One answer for every card and line on the page. `restoreBy`: the last resort's moment, 0 when no Solana
// wallet was saved to restore. `connectBy`: the top bar's own wait, from the moment a connect is first seen.
let restoreBy: number | null = null;
let connectBy: number | null = null;
// Once the saved wallet's restore has ended it has ended for every card: a card that mounts during a later
// connect by hand answers as the cards already there (the train's review, #1422).
let restoreEnded = false;
function restoreDeadline(connecting: boolean): number {
  restoreBy ??= solanaToRestore() ? Date.now() + SOLANA_RESTORE_LIMIT_MS : 0;
  if (restoreBy !== 0 && connecting) connectBy ??= Date.now() + SOLANA_CONNECT_WAIT_NOTICE_MS;
  return connectBy !== null ? Math.min(restoreBy, connectBy) : restoreBy;
}

// The hand's Solana wallet, kept while a page change hands it from one connection to the next (the top bar's
// to the home's, and back): for that moment it has no address and is still the hand's. Dropped when a
// connection ends with no wallet, and not used once the venue's saved-wallet mark is out (a disconnect).
let handSolana: string | null = null;
function handWallet(live: string | null, between: boolean): string | null {
  if (live !== null) handSolana = live;
  else if (!between) handSolana = null;
  return between && handSolana !== null && solanaToRestore() ? handSolana : null;
}

function restoreHasEnded(restoring: boolean): boolean {
  if (!restoring) restoreEnded = true;
  return restoreEnded;
}

/** Tests only: back to a page that has not asked yet. */
export function resetConnectedHeatSubjectForTests(): void {
  restoreBy = null;
  connectBy = null;
  restoreEnded = false;
  handSolana = null;
}

const warm = (r: { isCold: boolean; degrees: number }) => !r.isCold && r.degrees > 0;

/**
 * The connected wallet the heat card and Bayla's line both read (lib/heat/connectedHeat.ts): one wallet is
 * itself, two are read and the warmest speaks, and null while it is not yet known which. A hand with a saved
 * Solana wallet never reads cold while that wallet is unread (island answer forty §6 C): an Ethereum account
 * waits until the restore has ended. Past the top bar's wait or the last resort it speaks only if warm, or
 * if it could not be read. `only`: a page about one network reads that network's wallet alone, at once.
 */
export function useConnectedHeatSubject(only?: FillNetwork): string | null {
  const { address: evm } = useAccount();
  const { surface, ownFailed } = useSolanaSurface();
  const live = surface?.address ?? null;
  const between = live === null && !ownFailed && (surface === null || surface.connecting);
  const kept = handWallet(live, between);
  const sol = live ?? kept;

  const by = restoreDeadline(surface?.connecting === true);
  const [passed, setPassed] = useState<number | null>(null);
  const limitPassed = by === 0 || passed === by;
  useEffect(() => {
    if (by === 0 || passed === by) return;
    const timer = window.setTimeout(() => setPassed(by), Math.max(0, by - Date.now()));
    return () => window.clearTimeout(timer);
  }, [by, passed]);
  // The saved wallet is on its way while its code has not reported or it is connecting. Once that has ended
  // it is over for good: a later connect by hand is not a restore, and does not silence the account.
  const restoring = by !== 0 && !ownFailed && (surface === null || surface.connecting);
  const restoreOver = restoreHasEnded(restoring);
  const waitedOut = !restoreOver && limitPassed && !sol && !only && !!evm;

  // Past a bound with the saved wallet still on its way, the account is read before it may speak alone.
  const [evmRead, setEvmRead] = useState<{ address: string; speaks: boolean } | null>(null);
  useEffect(() => {
    if (!waitedOut || !evm) return;
    let on = true;
    fetchHeat(evm).then(
      (r) => on && setEvmRead({ address: evm, speaks: warm(r) }),
      () => on && setEvmRead({ address: evm, speaks: true }),
    );
    return () => {
      on = false;
    };
  }, [waitedOut, evm]);

  const pair = sol && evm ? `${sol}|${evm.toLowerCase()}` : null;
  const [warmest, setWarmest] = useState<{ pair: string; address: string } | null>(null);
  useEffect(() => {
    if (only || !pair || !sol || !evm) return;
    let on = true;
    void warmestConnected([sol, evm]).then((address) => {
      if (on) setWarmest({ pair, address });
    });
    return () => {
      on = false;
    };
  }, [only, pair, sol, evm]);

  if (only === 'ethereum') return evm ?? null;
  if (only === 'solana') return sol;
  if (sol && evm) return warmest !== null && warmest.pair === pair ? warmest.address : null;
  if (sol) return sol;
  if (!evm) return null;
  if (restoreOver || !restoring) return evm;
  return waitedOut && evmRead !== null && evmRead.address === evm && evmRead.speaks ? evm : null;
}
