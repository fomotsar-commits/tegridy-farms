import { useMemo, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';
import type { LoanOfferJson } from './loanOffer.js';
import type { BookLoan } from './offerBook';

/** A loan pressed on an offer card, from the wallet's prompt until the book has read its answer. */
export type LoanOut = {
  /** One per press. */
  key: number;
  /** Its transaction, once the wallet sent it. */
  hash: Hex | null;
  /** The wallet that pressed it. */
  by: Address;
  /** The NFT it was sent with: a request on it is over once the loan opens. */
  tokenId: bigint | null;
  offer: Pick<LoanOfferJson, 'lender' | 'offerId' | 'nftCollateralAddress'>;
  /** Its first wait ended unread: it holds no press of its offer, and is still watched. */
  ended: boolean;
  /** It opened: it is watched no more, and holds its offer until the book is read again, though its wait ended. */
  opened: boolean;
};

/** How a loan's closing step (a repayment, a claim) ended, and when it was known. */
type Closure = { how: BookLoan['status']; at: number };

// A chain read that came back this long after a closure, and still shows the loan open,
// outweighs it: a reorg took the transaction back. Long enough for a read begun before the
// closure, with its retries, and for a node a few blocks behind.
const CLOSURE_SETTLE_MS = 60_000;

type State = { loans: readonly LoanOut[]; closed: ReadonlyMap<string, Closure> };

type Store = {
  get: () => State;
  subscribe: (listener: () => void) => () => void;
  set: (next: Partial<State>) => void;
  presses: () => number;
};

function createStore(): Store {
  let state: State = { loans: [], closed: new Map() };
  let presses = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next) => {
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    presses: () => ++presses,
  };
}

// One store per query client: the app makes one per page load, and keeps its receipts there too.
const stores = new WeakMap<QueryClient, Store>();

function useStore(): { store: Store; state: State } {
  const qc = useQueryClient();
  let store = stores.get(qc);
  if (!store) {
    store = createStore();
    stores.set(qc, store);
  }
  return { store, state: useSyncExternalStore(store.subscribe, store.get) };
}

/**
 * Every loan pressed on an offer card, from the wallet's prompt until the book has read its
 * answer: one loan per offer at a time, whichever wallet pressed it and whether its card is on
 * screen. The lending section watches each sent one whenever it is on screen; a reload ends
 * them. Nothing else finds a new loan for My Loans.
 */
export function useLoansOut() {
  const { store, state } = useStore();
  const actions = useMemo(() => {
    const change = (key: number, to: Partial<LoanOut>) =>
      store.set({ loans: store.get().loans.map((l) => (l.key === key ? { ...l, ...to } : l)) });
    return {
      /** The wallet's prompt opens: returns the press's key. */
      press: (loan: Pick<LoanOut, 'by' | 'tokenId' | 'offer'>) => {
        const key = store.presses();
        store.set({ loans: [...store.get().loans, { ...loan, key, hash: null, ended: false, opened: false }] });
        return key;
      },
      sent: (key: number, hash: Hex) => change(key, { hash }),
      end: (key: number) => change(key, { ended: true }),
      open: (key: number) => change(key, { opened: true, ended: false }),
      forget: (key: number) => store.set({ loans: store.get().loans.filter((l) => l.key !== key) }),
    };
  }, [store]);
  return { loans: state.loans, ...actions };
}

/**
 * How each loan's closing step ended once it confirmed, for the page load: a card that comes
 * back after a switch or a tab is new, and the book and the chain read the loan open until they
 * are read again, so it offered the step a second time, which only reverts. `openReadAt`: when a
 * chain read showing the loan still open came back. One CLOSURE_SETTLE_MS after it wins.
 */
export function useClosedLoans() {
  const { store, state } = useStore();
  return useMemo(() => {
    const id = (contract: string, loanId: string) => `${contract.toLowerCase()}-${loanId}`;
    return {
      note: (contract: string, loanId: string, how: BookLoan['status']) => {
        const closed = store.get().closed;
        if (closed.get(id(contract, loanId))?.how === how) return;
        store.set({ closed: new Map(closed).set(id(contract, loanId), { how, at: Date.now() }) });
      },
      how: (contract: string, loanId: string, openReadAt?: number): BookLoan['status'] | undefined => {
        const kept = state.closed.get(id(contract, loanId));
        return kept && !(openReadAt !== undefined && openReadAt >= kept.at + CLOSURE_SETTLE_MS) ? kept.how : undefined;
      },
    };
  }, [store, state.closed]);
}
