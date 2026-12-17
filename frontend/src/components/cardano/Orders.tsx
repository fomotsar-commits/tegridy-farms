import { cardanoscanTx, formatAda } from '../../lib/cardano/format';
import type { LpPreparedCancel } from '../../lib/cardano/ownPools/lpFlow';
import { lpCancelInFlight, type LpOrderNote, type LpOrderStatus } from '../../lib/cardano/ownPools/lpWatch';
import { CardArt } from '../ui/CardArt';
import { SheetCard } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { CoinId, LpId, Stopped } from './parts';
import { CancelReview } from './Reviews';
import { coinText, lpText, statusWords } from './lpText';

type Prepared = Extract<LpPreparedCancel, { kind: 'review' }>;

/** One order's cancel, from the press of Cancel order to the wallet's answer. One at a time. */
export type CancelFlow = { orderTx: string } & (
  | { kind: 'preparing' }
  | { kind: 'review'; prepared: Prepared }
  | { kind: 'signing'; prepared: Prepared }
  | { kind: 'stopped'; message: string; problems?: string[] }
  | { kind: 'done'; message: string }
);

/** This wallet's orders and openings, each followed until it ends, with the cancel of one still open. */
export function Orders({ notes, statuses, expiredPolls, clock, wallet, canBuild, cancelFlow, onCancel, onSignCancel, onKeep, onClear }: {
  notes: readonly LpOrderNote[];
  statuses: Readonly<Record<string, LpOrderStatus>>;
  expiredPolls: Readonly<Record<string, number>>;
  /** What "a cancel is still on its way" is read against. */
  clock: number;
  /** The connected wallet's address, as hex. */
  wallet: string | null;
  /** The pools are on chain and the library that builds a cancel is here. */
  canBuild: boolean;
  cancelFlow: CancelFlow | null;
  onCancel: (note: LpOrderNote) => void;
  onSignCancel: () => Promise<void>;
  onKeep: () => void;
  onClear: (note: LpOrderNote) => void;
}) {
  return (
    <SheetCard title="Your pool orders" art={<CardArt pageId="cardano-pools" idx={2} />}>
      <ul className="space-y-4">
        {notes.map((n) => {
          const read = statuses[n.txHash];
          const s = statusWords(read, n, expiredPolls[n.txHash] ?? 0, clock);
          const coins = `${formatAda(BigInt(n.amountAda))} and ${coinText(BigInt(n.amountToken), n.tokenLabel)}`;
          const lp = lpText(BigInt(n.lpAmount));
          const cancel = cancelFlow?.orderTx === n.txHash ? cancelFlow : null;
          const cancelBusy = cancelFlow !== null && (cancelFlow.kind === 'preparing' || cancelFlow.kind === 'review' || cancelFlow.kind === 'signing');
          // Only on an add or remove of the connected wallet's that the chain reads as open, with no cancel of it on its way.
          const canCancel = n.kind !== 'open' && canBuild && wallet === n.traderHex && read?.kind === 'placed' && !lpCancelInFlight(n, clock) && !(cancel && cancelBusy);
          return (
            <li key={n.txHash} className="space-y-1" data-testid="cardano-pools-order">
              <p className="text-white text-[14px] font-semibold">{n.kind === 'deposit' ? `Add ${coins}` : n.kind === 'withdraw' ? `Take out ${lp}` : `Open a pool with ${coins}`}</p>
              <CoinId coin={n.token} ticker={n.tokenLabel.ticker} />
              <div role="status">
                <Tell tone={s.tone} short={s.short}>{s.full && <p>{s.full}</p>}</Tell>
              </div>
              {canCancel && (
                <>
                  <button type="button" disabled={cancelBusy} onClick={() => onCancel(n)} className="btn-secondary min-h-[44px] px-4 text-[13px] disabled:opacity-50">Cancel order</button>
                  <Tell short="A cancel brings all of it back, less the network fee">
                    <p>Your {n.kind === 'deposit' ? coins : lp}, the batcher fee and the 2 ADA deposit all come back to your wallet, less the network fee.</p>
                  </Tell>
                </>
              )}
              {cancel?.kind === 'preparing' && <p role="status">Building and checking the cancel…</p>}
              {(cancel?.kind === 'review' || cancel?.kind === 'signing') && (
                <CancelReview note={n} prepared={cancel.prepared} wallet={wallet} signing={cancel.kind === 'signing'} onSign={onSignCancel} onBack={onKeep} />
              )}
              {cancel?.kind === 'stopped' && <Stopped message={cancel.message} problems={cancel.problems} />}
              {cancel?.kind === 'done' && !s.final && <div role="status"><Tell tone="warn" short={cancel.message} /></div>}
              <LpId lp={n.lp} />
              <div className="flex flex-wrap gap-x-4">
                <a href={cardanoscanTx(n.txHash)} target="_blank" rel="noopener noreferrer nofollow" className="min-h-[44px] inline-flex items-center text-[12px] underline">On Cardanoscan</a>
                {s.final && <button type="button" className="min-h-[44px] px-2 text-[12px] underline text-white/80" onClick={() => onClear(n)}>Clear</button>}
              </div>
            </li>
          );
        })}
      </ul>
    </SheetCard>
  );
}
