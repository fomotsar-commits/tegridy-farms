import { useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';
import type { LoanOfferJson } from './loanOffer.js';

/** A loan sent from an offer card that stopped following it before it had an answer. */
export type LeftLoan = {
  hash: Hex;
  /** The wallet that sent it. */
  by: Address | undefined;
  /** The NFT it was sent with: a request on it is over once the loan opens. */
  tokenId: bigint | null;
  offer: Pick<LoanOfferJson, 'lender' | 'offerId' | 'nftCollateralAddress'>;
  /** Its wait had ended unread, so its warning was raised already. */
  warned: boolean;
};

type Store = {
  get: () => readonly LeftLoan[];
  subscribe: (listener: () => void) => () => void;
  leave: (loan: LeftLoan) => void;
  forget: (hash: Hex) => void;
};

function createStore(): Store {
  let loans: readonly LeftLoan[] = [];
  const listeners = new Set<() => void>();
  const set = (next: readonly LeftLoan[]) => {
    loans = next;
    listeners.forEach((l) => l());
  };
  return {
    get: () => loans,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    leave: (loan) => {
      if (!loans.some((l) => l.hash === loan.hash)) set([...loans, loan]);
    },
    forget: (hash) => {
      if (loans.some((l) => l.hash === hash)) set(loans.filter((l) => l.hash !== hash));
    },
  };
}

// One list per query client: the app makes one per page load, and keeps its receipts there too.
const stores = new WeakMap<QueryClient, Store>();

/**
 * Loans whose offer card stopped following them before their answer: its one loan slot went to
 * the next press, or the card left the screen (another tab, a filter, the list). The lending
 * section watches them whenever it is on screen; a reload ends them. Nothing else finds a new
 * loan for My Loans.
 */
export function useLeftLoans(): { loans: readonly LeftLoan[]; leave: Store['leave']; forget: Store['forget'] } {
  const qc = useQueryClient();
  let store = stores.get(qc);
  if (!store) {
    store = createStore();
    stores.set(qc, store);
  }
  const loans = useSyncExternalStore(store.subscribe, store.get);
  return { loans, leave: store.leave, forget: store.forget };
}
