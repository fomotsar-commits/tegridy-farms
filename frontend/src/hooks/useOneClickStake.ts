import { useState, useEffect, useCallback, useRef } from 'react';
import { useAccount, useChainId } from 'wagmi';
import { formatEther } from 'viem';
import { getWalletCapabilities, isAtomicBatchSupported, sendCalls, callsId, type Eip1193Like } from '../lib/eip5792';
import { buildApproveStakeCalls } from '../lib/stakeBatch';
import { CHAIN_ID } from '../lib/constants';
import { HoldRefusal, useSwapHold } from './useSwapHold';

const CHAIN_HEX = '0x1';

/**
 * One-click "approve + stake" via EIP-5792 (#8). `canBatch` is only true when the
 * connected wallet advertises atomic-batch support on mainnet, so the UI offers
 * the one-click path exclusively when it will work — otherwise the caller keeps
 * using the proven sequential approve→stake flow.
 *
 * NOTE: the atomic-execution path needs live-wallet QA (a smart-account / 7702
 * wallet must actually sign the batch). This hook is purely additive and never
 * replaces the existing flow; `canBatch` gates the affordance.
 */
export function useOneClickStake() {
  const { address, connector } = useAccount();
  const chainId = useChainId();
  const [canBatch, setCanBatch] = useState(false);
  // The batch answers with an id and nothing else, so its id is what is noted and held on.
  const hold = useSwapHold({ chainId: CHAIN_ID, wallet: address });
  const { holdsNow, notSent, sender } = hold;
  /** Set from the press until the wallet has answered: a second press sends nothing. */
  const pressed = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!address || !connector || chainId !== CHAIN_ID) {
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
    return () => { cancelled = true; };
  }, [address, connector, chainId]);

  /** Submit the approve+stake batch. Throws on rejection/unsupported so the
   *  caller can toast + leave the user on the normal flow. A `HoldRefusal` means
   *  nothing was sent because an earlier trade is not answered: not a wallet fault. */
  const stakeOneClick = useCallback(
    async (amountWei: bigint, lockDurationSeconds: bigint): Promise<string> => {
      if (!address || !connector) throw new Error('Wallet not connected');
      if (chainId !== CHAIN_ID) throw new Error('Wrong network');
      if (pressed.current) throw new HoldRefusal('Your wallet is already asking about this stake.');
      // Asked right before the wallet, not when the button last painted.
      if (holdsNow()) throw new HoldRefusal(notSent());
      pressed.current = true;
      try {
        const provider = (await connector.getProvider()) as Eip1193Like;
        const calls = buildApproveStakeCalls(amountWei, lockDurationSeconds);
        const noteSent = sender(`Stake ${formatEther(amountWei)} TOWELI`, { other: true, batch: true });
        const res = await sendCalls(provider, { from: address, chainId: CHAIN_HEX, calls });
        const id = callsId(res);
        noteSent(id);
        return id;
      } finally {
        pressed.current = false;
      }
    },
    [address, connector, chainId, holdsNow, notSent, sender],
  );

  return { canBatch, stakeOneClick, hold };
}
