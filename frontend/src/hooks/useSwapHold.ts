import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePublicClient } from 'wagmi';
import { toast } from 'sonner';
import { getAddressUrl, getTxUrl } from '../lib/explorer';
import { batchReader } from '../lib/evm/batchReader';
import {
  NO_SWAPS,
  dropPendingSwap,
  isSwapWaitedOn,
  lookAtBatch,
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

/** An unanswered swap is looked up again this often while it holds Swap. */
export const PENDING_SWAP_RECHECK_MS = 8_000;
/** Between a hash reaching us and this surface's own wait taking it up. */
const HANDOVER_MS = 3_000;
/** Thrown by a send that asked the hold and was refused: nothing was sent, and the wallet is not at fault. */
export class HoldRefusal extends Error {}

export interface SwapHold {
  /** A swap this wallet sent on this chain is unanswered: no new one is offered. */
  held: boolean;
  /** The unanswered swaps this surface is not itself waiting on: shown, with the release. */
  shown: readonly PendingSwap[];
  /** What the last look found for them; null before one. */
  look: Extract<SwapLook, 'pending' | 'mined' | 'unread'> | null;
  /** Read again now. A note another tab wrote counts before its event arrives. */
  holdsNow(): boolean;
  /**
   * Taken at the press, for the wallet and chain pressed with: give it the hash when there is one.
   * `other`: not a swap (the page says "transaction"). `batch`: what it is given is a wallet's
   * batch id, not a hash. `queue`: from a contract wallet, whose hash may be on no chain.
   */
  sender(what: string, how?: { other?: boolean; batch?: boolean; queue?: boolean }): (hash: string) => void;
  /** True the first time it is asked about a hold: for a poller that would else say it every tick. */
  tellOnce(): boolean;
  /** "swap" while every unanswered note is a swap, else "transaction". */
  noun: 'swap' | 'transaction';
  /** `noun`, read at the moment of asking: for words said after a prompt, when another tab may have sent. */
  nounNow(): 'swap' | 'transaction';
  /** What to say when a surface asked again right before the wallet and found the hold. */
  notSent(): string;
  /** This surface's own wait read an answer for it. */
  answered(hash: string): void;
  /** "I checked my wallet": drop the shown notes. */
  release(): void;
}

const nounOf = (notes: readonly PendingSwap[]): 'swap' | 'transaction' => (notes.every((n) => !n.other) ? 'swap' : 'transaction');

function announce(look: 'confirmed' | 'reverted' | 'moved' | 'rejected', note: PendingSwap, chainId: number, wallet: string): void {
  // A replaced swap's own hash leads nowhere, and a batch has none: the wallet's page shows what happened.
  const url = look === 'moved' || note.batch ? getAddressUrl(chainId, wallet) : getTxUrl(chainId, note.hash);
  const opts = {
    id: `swap-pending-${note.hash}`,
    action: { label: 'View on Explorer', onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
  };
  const noun = nounOf([note]);
  if (look === 'confirmed') toast.success(`Your earlier ${noun} went through`, { ...opts, description: note.what, duration: 10_000 });
  else if (look === 'rejected') {
    toast.error('Your wallet did not run it', { ...opts, description: `${note.what}: your wallet says it refused it before running any of it, so nothing was sent.`, duration: 15_000 });
  } else if (look === 'reverted') {
    if (note.batch) toast.error('Your earlier transaction ended with an error', { ...opts, description: `${note.what}: part of it may have run. Check what your wallet shows before you try again.`, duration: 15_000 });
    else if (noun === 'swap') toast.error('Your earlier swap failed', { ...opts, description: `${note.what}: nothing was swapped, but the network fee was spent.`, duration: 15_000 });
    else toast.error('Your earlier transaction failed', { ...opts, description: `${note.what}: the network fee was spent.`, duration: 15_000 });
  } else if (noun === 'swap') {
    toast.warning('That swap was replaced in your wallet', { ...opts, description: `${note.what}: if you sped it up, the faster copy is in your wallet's history. If you cancelled it, nothing was swapped. Check before you swap again.`, duration: 30_000 });
  } else {
    toast.warning('That transaction was replaced in your wallet', { ...opts, description: `${note.what}: if you sped it up, the faster copy is in your wallet's history. If you cancelled it, it did not go through. Check before you try again.`, duration: 30_000 });
  }
}

/**
 * Hold Swap while a swap this wallet sent on this chain is unanswered, across leaving the
 * page, reloading and other tabs (lib/evm/pendingSwap.ts). It ends when the chain answers,
 * when the wallet has moved past it, or when the person says they checked their wallet.
 * `waitingOn`: the hash (or batch id) this surface's own wait is on; null once that wait has ended.
 */
export function useSwapHold({ chainId, wallet, waitingOn = null, onCleared }: {
  chainId: number;
  wallet: `0x${string}` | undefined;
  waitingOn?: string | null;
  /** A swap this surface was showing is gone, however it ended: read balances again. */
  onCleared?: () => void;
}): SwapHold {
  const client = usePublicClient({ chainId });
  const key = wallet ? pendingSwapKey(chainId, wallet) : null;
  const notes = useSyncExternalStore(subscribePendingSwaps, () => (key ? readPendingSwaps(key) : NO_SWAPS), () => NO_SWAPS);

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
  const canRead = !!client || notes.some((n) => n.batch);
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
        if (isSwapWaitedOn(note.hash) || (!note.batch && !reader)) continue;
        // A batch is asked of the wallet; a transaction of the chain.
        const r = note.batch ? { ...(await lookAtBatch(batchReader(), chainId, note)), nonce: null } : await lookAtSwap(reader!, wallet, note);
        if (!live) return;
        if (r.nonce !== null && note.nonce === null) notePendingNonce(key, note.hash, r.nonce);
        // Called replaced only on two looks running.
        if (r.look === 'moved' && !movedOnce.has(note.hash)) {
          movedOnce.add(note.hash);
          found ??= 'pending';
          continue;
        }
        movedOnce.delete(note.hash);
        if (r.look === 'confirmed' || r.look === 'reverted' || r.look === 'moved' || r.look === 'rejected') {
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

  // Told here whoever dropped it: this look or button, another surface on this page, or
  // another tab. Only one of them wrote; each of them had read balances while it was pending.
  const showed = useRef<{ key: string | null; hashes: readonly string[] }>({ key: null, hashes: [] });
  useEffect(() => {
    const before = showed.current;
    showed.current = { key, hashes: shown.map((n) => n.hash) };
    if (before.key === key && before.hashes.some((h) => !notes.some((n) => n.hash === h))) clearedRef.current?.();
  });

  const sender = useCallback<SwapHold['sender']>(
    (what, how) => {
      const reader = clientRef.current ?? client;
      return (hash) => {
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
        recordPendingSwap(reader, chainId, wallet, hash, what, how);
      };
    },
    [client, wallet, chainId],
  );

  const holdsNow = useCallback(() => !!key && readPendingSwaps(key).length > 0, [key]);
  const told = useRef(new Set<string>());
  const tellOnce = useCallback(() => {
    const fresh = (key ? readPendingSwaps(key) : NO_SWAPS).filter((n) => !told.current.has(n.hash));
    for (const n of fresh) told.current.add(n.hash);
    return fresh.length > 0;
  }, [key]);
  const nounNow = useCallback(() => nounOf(key ? readPendingSwaps(key) : NO_SWAPS), [key]);
  const notSent = useCallback(() => `Your earlier ${nounNow()} is not confirmed yet, so this one was not sent.`, [nounNow]);

  return {
    held: holding,
    shown,
    look: seen && seen.key === key ? seen.look : null,
    holdsNow,
    noun: nounOf(notes),
    nounNow,
    notSent,
    sender,
    tellOnce,
    answered: settlePendingSwap,
    release: () => {
      if (!key) return;
      for (const n of shown) dropPendingSwap(key, n.hash);
    },
  };
}
