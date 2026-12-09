import { useState, useEffect, useCallback, useRef } from 'react';
import { useAccount, useChainId } from 'wagmi';
import { formatEther, zeroAddress } from 'viem';
import { getWalletCapabilities, isAtomicBatchSupported, sendCalls, callsId, type Eip1193Like } from '../lib/eip5792';
import { buildLaunchBuyCalls, type LaunchBuyParams } from '../lib/launcher/launchBuy';
import { isLauncherEnabled } from '../lib/launcher/config';
import { CHAIN_ID } from '../lib/constants';
import { HoldRefusal, useSwapHold } from './useSwapHold';

const CHAIN_HEX = '0x1';

/**
 * One-click launch-buy via EIP-5792 (the legit "bundler" — one signature, one
 * address, fully disclosed; see docs/LAUNCHER_LIQUIDITY_AND_UX_RESEARCH.md Part B).
 * Mirrors `useOneClickStake`: `canBatch` is only true when the launcher rail is live
 * AND the connected wallet advertises atomic-batch support on mainnet, so the UI
 * offers the one-click affordance exclusively when it will work — otherwise the
 * caller keeps the proven sequential approve→buy flow.
 *
 * `params` comes from `planLaunchBuy` (Doppler's V4 Quoter for the min-out, then the
 * UniversalRouter encoding in launchBuy.ts). This hook re-composes the batch from those
 * params rather than accepting a call list, so the composer's guards — exact allowances,
 * value/deadline agreement, V4_SWAP-only — run again on the way to the wallet.
 * `canBatch` gates the affordance; there is no sequential launch-buy path to fall back
 * to, so a wallet without atomic batching is told that, not offered a partial one.
 */
export function useOneClickLaunchBuy() {
  const { address, connector } = useAccount();
  const chainId = useChainId();
  const [canBatch, setCanBatch] = useState(false);
  // Same hold as Swap: the batch's id is noted, and a second buy waits for the first to be answered.
  const hold = useSwapHold({ chainId: CHAIN_ID, wallet: address });
  const { holdsNow, notSent, sender } = hold;
  /** Set from the press until the wallet has answered: a second press sends nothing. */
  const pressed = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!isLauncherEnabled() || !address || !connector || chainId !== CHAIN_ID) {
      setCanBatch(false);
      return;
    }
    (async () => {
      try {
          const provider = (await connector.getProvider()) as Eip1193Like;
          const caps = await getWalletCapabilities(provider, address);
          if (!cancelled) setCanBatch(isAtomicBatchSupported(caps, CHAIN_HEX));
        } catch {
          // Wallet doesn't implement wallet_getCapabilities → no one-click; the
          // sequential flow remains the path.
          if (!cancelled) setCanBatch(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [address, connector, chainId]);

    /** Submit the approve+buy (or native buy) batch. Throws on gate/rejection/unsupported
     *  so the caller can toast + leave the user on the normal flow. A `HoldRefusal` means
     *  nothing was sent because an earlier trade is not answered: not a wallet fault. */
    const buyOneClick = useCallback(
      async (params: LaunchBuyParams): Promise<string> => {
        if (!isLauncherEnabled()) throw new Error('The launch rail is not enabled yet.');
        if (!address || !connector) throw new Error('Wallet not connected');
        if (chainId !== CHAIN_ID) throw new Error('Wrong network');
        if (pressed.current) throw new HoldRefusal('Your wallet is already asking about this buy.');
        // Asked right before the wallet, not when the button last painted.
        if (holdsNow()) throw new HoldRefusal(notSent());
        pressed.current = true;
        try {
        const provider = (await connector.getProvider()) as Eip1193Like;
        const calls = buildLaunchBuyCalls(params);
        const noteSent = sender(
          `Launch buy ${formatEther(params.amountInWei)} ${params.paymentToken.toLowerCase() === zeroAddress ? 'ETH' : 'TOWELI'}`,
          { other: true, batch: true },
        );
        // atomicRequired: the approve + swap MUST land all-or-nothing. Without it, a
        // wallet that supports non-atomic batching could execute the approve without
        // the swap (or vice-versa), leaving a dangling allowance / partial state.
        // `canBatch` already gates the affordance on atomic support, so this only
        // tightens the guarantee — it never routes to an unsupported wallet.
        const res = await sendCalls(provider, {
          from: address,
          chainId: CHAIN_HEX,
          calls,
          atomicRequired: true,
        });
        const id = callsId(res);
        noteSent(id);
        return id;
      } finally {
        pressed.current = false;
      }
    },
    [address, connector, chainId, holdsNow, notSent, sender],
  );

  return { canBatch, buyOneClick, hold };
}
