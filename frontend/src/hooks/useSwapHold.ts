import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePublicClient } from 'wagmi';
import { toast } from 'sonner';
import { getAddressUrl, getTxUrl } from '../lib/explorer';
import {
  NO_SWAPS,
  dropPendingSwap,
  isSwapWaitedOn,
  lookAtSwap,
  notePendingNonce,
  pendingSwapKey,
  readPendingSwaps,
  recordPendingSwap,
  settlePendingSwap,
  subscribePendingSwaps,
  waitOnSwap,
  type PendingSwap,
  type SwapLook,
} from '../lib/evm/pendingSwap';
import { NO_ASKS, askingKey, clearAsking, markAsking, markUnclear, newAskId, readAsks, subscribeAsks, type WalletAsk } from '../lib/evm/walletAsking';

/** An unanswered swap is looked up again this often while it holds Swap. */
export const PENDING_SWAP_RECHECK_MS = 8_000;
/** Between a hash reaching us and this surface's own wait taking it up. */
const HANDOVER_MS = 3_000;
/** Said by a surface that asked again just before the wallet and found a swap unanswered. */
export const HELD_SWAP_NOT_SENT = 'Your earlier swap is not confirmed yet, so this one was not sent.';

/** A held button's words: a sent swap is waited on and ends by itself; a mark does not, so it sends the person to the wallet. */
export const heldLabel = (hold: Pick<SwapHold, 'shown' | 'asked'>) =>
  hold.shown.length === 0 && hold.asked.length > 0 ? 'Check your wallet first' : 'Waiting for your earlier swap';

/** Called with the hash. `asking`: just before the wallet is asked. After an error, `refused` when
 * nothing can have been sent (lib/evm/nothingSent.ts), `unclear` when it still can. */
export type SwapSend = ((hash: `0x${string}`) => void) & { asking(): void; refused(): void; unclear(): void };

export interface SwapHold {
  /** A swap this wallet sent on this chain is unanswered: no new one is offered. */
  held: boolean;
  /** The unanswered swaps this surface is not itself waiting on: shown, with the release. */
  shown: readonly PendingSwap[];
  /** Swaps the wallet was asked about with no answer that settles them: shown, with the release. */
  asked: readonly WalletAsk[];
  /** Something is shown above the button: a note or an ask. */
  waiting: boolean;
  /** What the last look found for them; null before one. */
  look: Extract<SwapLook, 'pending' | 'mined' | 'unread'> | null;
  /** Read again now. A note another tab wrote counts before its event arrives. */
  holdsNow(): boolean;
  /** Taken at the press, for the wallet and chain pressed with: give it the hash when there is one. */
  sender(what: string): SwapSend;
  /** This surface's own wait read an answer for it. */
  answered(hash: `0x${string}`): void;
  /** "I checked my wallet": drop the shown notes. */
  release(): void;
}

function announce(look: 'confirmed' | 'reverted' | 'moved', note: PendingSwap, chainId: number, wallet: string): void {
  // A replaced swap's own hash leads nowhere: the wallet's page shows what took its place.
  const url = look === 'moved' ? getAddressUrl(chainId, wallet) : getTxUrl(chainId, note.hash);
  const opts = {
    id: `swap-pending-${note.hash}`,
    action: { label: 'View on Explorer', onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
  };
  if (look === 'confirmed') toast.success('Your earlier swap went through', { ...opts, description: note.what, duration: 10_000 });
  else if (look === 'reverted') {
    toast.error('Your earlier swap failed', { ...opts, description: `${note.what}: nothing was swapped, but the network fee was spent.`, duration: 15_000 });
  } else {
    toast.warning('That swap was replaced in your wallet', { ...opts, description: `${note.what}: if you sped it up, the faster copy is in your wallet's history. If you cancelled it, nothing was swapped. Check before you swap again.`, duration: 30_000 });
  }
}

/**
 * Hold Swap while a swap this wallet sent on this chain is unanswered, across leaving the
 * page, reloading and other tabs (lib/evm/pendingSwap.ts). It ends when the chain answers,
 * when the wallet has moved past it, or when the person says they checked their wallet.
 * `waitingOn`: the hash this surface's own wait is on; null once that wait has ended.
 */
export function useSwapHold({ chainId, wallet, waitingOn = null, onCleared }: {
  chainId: number;
  wallet: `0x${string}` | undefined;
  waitingOn?: `0x${string}` | null;
  /** A swap this surface was showing is gone, however it ended: read balances again. */
  onCleared?: () => void;
}): SwapHold {
  const client = usePublicClient({ chainId });
  const key = wallet ? pendingSwapKey(chainId, wallet) : null;
  const notes = useSyncExternalStore(subscribePendingSwaps, () => (key ? readPendingSwaps(key) : NO_SWAPS), () => NO_SWAPS);

  const akey = wallet ? askingKey(chainId, wallet) : null;
  const asks = useSyncExternalStore(subscribeAsks, () => (akey ? readAsks(akey) : NO_ASKS), () => NO_ASKS);
  /** The asks whose prompt this surface is itself waiting on: it draws no notice of those. */
  const [asking, setAsking] = useState<readonly string[]>([]);

  const clientRef = useRef(client);
  const clearedRef = useRef(onCleared);
  useEffect(() => {
    clientRef.current = client;
    clearedRef.current = onCleared;
  });

  const [handing, setHanding] = useState<readonly string[]>([]);
  const handovers = useRef(new Map<string, () => void>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const open = handovers.current;
    return () => {
      mounted.current = false;
      open.forEach((end) => end());
    };
  }, []);

  useEffect(() => {
    if (!waitingOn) return;
    const stop = waitOnSwap(waitingOn);
    handovers.current.get(waitingOn)?.();
    return stop;
  }, [waitingOn]);

  const [seen, setSeen] = useState<{ key: string; look: SwapHold['look'] } | null>(null);
  const holding = notes.length > 0;
  const canRead = !!client;
  useEffect(() => {
    if (!key || !wallet || !holding || !canRead) return;
    let live = true;
    let busy = false;
    const movedOnce = new Set<string>();
    const run = async () => {
      if (busy) return;
      busy = true;
      let found: SwapHold['look'] = null;
      for (const note of readPendingSwaps(key)) {
        const reader = clientRef.current;
        if (!reader || isSwapWaitedOn(note.hash)) continue;
        const r = await lookAtSwap(reader, wallet, note);
        if (!live) return;
        if (r.nonce !== null && note.nonce === null) notePendingNonce(key, note.hash, r.nonce);
        // Called replaced only on two looks running.
        if (r.look === 'moved' && !movedOnce.has(note.hash)) {
          movedOnce.add(note.hash);
          found ??= 'pending';
          continue;
        }
        movedOnce.delete(note.hash);
        if (r.look === 'confirmed' || r.look === 'reverted' || r.look === 'moved') {
          if (!dropPendingSwap(key, note.hash)) continue;
          announce(r.look, note, chainId, wallet);
        } else found = r.look;
      }
      busy = false;
      if (live) setSeen({ key, look: found });
    };
    void run();
    const t = setInterval(() => void run(), PENDING_SWAP_RECHECK_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [key, wallet, holding, canRead, chainId]);

  const shown = notes.filter((n) => n.hash !== waitingOn && !handing.includes(n.hash));
  const asked = asks.filter((a) => !asking.includes(a.id));

  // Told here whoever dropped a note or a mark: this look or button, another surface on this page,
  // or another tab. Only one of them wrote; each had read balances while it was pending, and a
  // spent approval still reads as Swap until the form reads again.
  const showed = useRef<{ key: string | null; hashes: readonly string[]; ids: readonly string[] }>({ key: null, hashes: [], ids: [] });
  useEffect(() => {
    const before = showed.current;
    showed.current = { key, hashes: shown.map((n) => n.hash), ids: asked.map((a) => a.id) };
    const gone = before.hashes.some((h) => !notes.some((n) => n.hash === h)) || before.ids.some((id) => !asks.some((a) => a.id === id));
    if (before.key === key && gone) clearedRef.current?.();
  });

  const sender = useCallback<SwapHold['sender']>(
    (what) => {
      const reader = clientRef.current ?? client;
      const ownKey = wallet ? askingKey(chainId, wallet) : null;
      let askId: string | null = null;
      const endAsk = () => {
        if (!askId || !ownKey) return;
        const id = askId;
        askId = null;
        clearAsking(ownKey, id);
        if (mounted.current) setAsking((a) => a.filter((x) => x !== id));
      };
      const send = ((hash) => {
        if (!wallet) return;
        if (mounted.current) {
          const stop = waitOnSwap(hash);
          const end = () => {
            clearTimeout(t);
            handovers.current.delete(hash);
            stop();
            setHanding((h) => h.filter((x) => x !== hash));
          };
          const t = setTimeout(end, HANDOVER_MS);
          handovers.current.set(hash, end);
          setHanding((h) => [...h, hash]);
        }
        recordPendingSwap(reader, chainId, wallet, hash, what);
        endAsk();
      }) as SwapSend;
      send.asking = () => {
        if (!ownKey || askId) return;
        const id = newAskId();
        askId = id;
        // This surface's own state first: the store's change redraws at once, and must not flash a notice.
        if (mounted.current) setAsking((a) => [...a, id]);
        markAsking(ownKey, id, what);
      };
      send.refused = endAsk;
      send.unclear = () => {
        if (!askId || !ownKey) return;
        const id = askId;
        askId = null;
        markUnclear(ownKey, id, what);
        // No longer a prompt this surface is waiting on: it draws the notice itself.
        if (mounted.current) setAsking((a) => a.filter((x) => x !== id));
      };
      return send;
    },
    [client, wallet, chainId],
  );

  const holdsNow = useCallback(() => (!!key && readPendingSwaps(key).length > 0) || (!!akey && readAsks(akey).length > 0), [key, akey]);

  return {
    held: holding || asks.length > 0,
    shown,
    asked,
    waiting: shown.length > 0 || asked.length > 0,
    look: seen && seen.key === key ? seen.look : null,
    holdsNow,
    sender,
    answered: settlePendingSwap,
    release: () => {
      if (key) for (const n of shown) dropPendingSwap(key, n.hash);
      if (akey) for (const a of asked) clearAsking(akey, a.id);
    },
  };
}
