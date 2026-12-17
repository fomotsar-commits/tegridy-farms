import { useRef, type ReactNode, type RefObject } from 'react';
import { formatAda } from '../../lib/cardano/format';
import type { CardanoAsset } from '../../lib/cardano/minswapV2';
import type { CoinLabel } from '../../lib/cardano/orderWatch';
import type { LpPrepared, LpPreparedCancel } from '../../lib/cardano/ownPools/lpFlow';
import { MIN_POOL_ADA } from '../../lib/cardano/ownPools/lpMath';
import type { LpOrderNote } from '../../lib/cardano/ownPools/lpWatch';
import { HoldButton } from '../HoldButton';
import { CTA } from '../hyperevm/styles';
import { SheetRow } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { AddressLine, CoinId, LpId } from './parts';
import { coinText, lpText, NETWORK_FEE_NOTE } from './lpText';

export interface Review {
  prepared: Extract<LpPrepared, { kind: 'review' }>;
  label: CoinLabel;
  coin: CardanoAsset;
  lp: CardanoAsset;
}

const WAITING = 'Waiting for your wallet…';

/** The frame both reviews share: what is signed, line by line, then the hold that opens the wallet. The lines light as it fills. */
function Frame({ title, testId, lines, rows, children, signing, signLabel, signTestId, backLabel, armedFor, onSign, onBack, onRising }: {
  title: string;
  testId: string;
  lines: RefObject<HTMLDivElement | null>;
  rows: ReactNode;
  children: ReactNode;
  signing: boolean;
  signLabel: string;
  signTestId: string;
  backLabel: string;
  armedFor: string;
  onSign: () => Promise<void>;
  onBack: () => void;
  onRising?: (rising: boolean) => void;
}) {
  return (
    <div className="space-y-3" data-testid={testId}>
      <p className="text-white text-[14px] font-semibold">{title}</p>
      <div ref={lines} className="space-y-1">
        {rows}
      </div>
      <div>{children}</div>
      <HoldButton
        testId={signTestId}
        label={signLabel}
        busyLabel={signing ? WAITING : null}
        className={CTA}
        lines={lines}
        armedFor={armedFor}
        onPress={(what) => onRising?.(what === 'begin')}
        onHeld={onSign}
      />
      <button type="button" className="btn-secondary w-full min-h-[44px] text-[13px]" disabled={signing} onClick={onBack}>
        {backLabel}
      </button>
    </div>
  );
}

function NetworkFee({ fee, excess = 0n }: { fee: bigint; excess?: bigint }) {
  return (
    <>
      <SheetRow label="Network fee" value={formatAda(fee)} />
      {excess > 0n && <SheetRow label="In that fee: change too small to send back" value={formatAda(excess)} />}
    </>
  );
}

/** What the transaction does, read back out of its own bytes (the check in lpTx.ts / openPoolTx.ts), then the hold that signs it. */
export function ReviewCard({ review, wallet, signing, onSign, onBack, onRising }: {
  review: Review;
  /** The wallet connected now: a hold begun for another is taken away. */
  wallet: string | null;
  signing: boolean;
  onSign: () => Promise<void>;
  onBack: () => void;
  onRising: (rising: boolean) => void;
}) {
  const { prepared, label, coin, lp } = review;
  const lines = useRef<HTMLDivElement | null>(null);
  const trader = prepared.action === 'open' ? prepared.plan.opener : prepared.plan.trader;
  let rows: ReactNode;
  let tells: ReactNode;
  if (prepared.action === 'deposit') {
    const { plan, checked: c } = prepared;
    rows = (
      <>
        <SheetRow label="You put in" value={`${formatAda(plan.amountA)} and ${coinText(plan.amountB, label)}`} />
        <SheetRow label="You get at least" value={lpText(plan.minimumLp)} />
        <SheetRow label="Leaves your wallet, all in" value={`${formatAda(c.paidLovelace)} and ${coinText(plan.amountB, label)}`} />
        <SheetRow label="Of that: the order" value={formatAda(c.orderLovelace)} />
        <NetworkFee fee={c.networkFee} excess={c.networkFeeExcess} />
      </>
    );
    tells = (
      <>
        <Tell short="Below that minimum, your coins come back"><p>The batcher must send them back instead of filling the order. It keeps its fee.</p></Tell>
        <Tell short="2 ADA of the order is a deposit: it comes back"><p>The order holds your ADA, the batcher fee, and the 2 ADA deposit.</p></Tell>
      </>
    );
  } else if (prepared.action === 'withdraw') {
    const { plan, checked: c } = prepared;
    rows = (
      <>
        <SheetRow label="You take out" value={lpText(plan.lp)} />
        <SheetRow label="You get at least" value={`${formatAda(plan.minimumA)} and ${coinText(plan.minimumB, label)}`} />
        <SheetRow label="Leaves your wallet, all in" value={`${formatAda(c.paidLovelace)} and ${lpText(plan.lp)}`} />
        <SheetRow label="Of that: the order" value={formatAda(c.orderLovelace)} />
        <NetworkFee fee={c.networkFee} excess={c.networkFeeExcess} />
      </>
    );
    tells = (
      <>
        <Tell short="Below that minimum, your LP tokens come back"><p>The batcher must send them back instead of filling the order. It keeps its fee.</p></Tell>
        <Tell short="2 ADA of the order is a deposit: it comes back"><p>The order holds the batcher fee and the 2 ADA deposit.</p></Tell>
      </>
    );
  } else {
    const { plan, checked: c } = prepared;
    rows = (
      <>
        <SheetRow label="Into the pool" value={`${formatAda(plan.amountAda)} and ${coinText(plan.amountToken, label)}`} />
        <SheetRow label="You get" value={lpText(c.openerLp)} />
        <SheetRow label="Opening fee, to the venue’s treasury" value={formatAda(c.openingFee)} />
        <SheetRow label="The pool keeps, for good" value={formatAda(MIN_POOL_ADA)} />
        <SheetRow label="The pool list keeps, for good" value={formatAda(c.factoryLovelace)} />
        <NetworkFee fee={c.networkFee} excess={c.networkFeeExcess} />
        <SheetRow label="Leaves your wallet, all in" value={`${formatAda(c.paidLovelace)} and ${coinText(c.paidToken, label)}`} />
        <SheetRow label="Pledged, comes back" value={formatAda(c.collateralPledged)} />
      </>
    );
    tells = (
      <>
        <Tell short="The pledge is kept only if the pool contracts fail on chain" />
        <Tell short="The pool list keeps one pool per pair"><p>Your opening adds an entry to it, and that entry holds its ADA for good.</p></Tell>
      </>
    );
  }
  return (
    <Frame
      title="Check, then hold to sign"
      testId="cardano-pools-review"
      lines={lines}
      rows={rows}
      signing={signing}
      signLabel="Hold to sign"
      signTestId="cardano-pools-sign"
      backLabel="Back"
      armedFor={`${wallet}|${prepared.checked.txHash}`}
      onSign={onSign}
      onBack={onBack}
      onRising={onRising}
    >
      <CoinId coin={coin} ticker={label.ticker} />
      {tells}
      <Tell tone="good" short={prepared.action === 'open' ? 'Checked: it pays only the pool, the venue’s treasury and you' : 'Checked: nothing in it pays anyone else'}>
        <p>Nothing in this transaction pays anyone else{prepared.action === 'open' ? ' but the pool and the venue’s treasury' : ''}, or touches your stake. Paid to your own address, staking key included:</p>
        <AddressLine>{trader.bech32}</AddressLine>
      </Tell>
      <Tell short="The network fee is Cardano’s, not ours"><p>{NETWORK_FEE_NOTE}</p></Tell>
      <LpId lp={lp} />
    </Frame>
  );
}

/** The same for an order's cancel. */
export function CancelReview({ note, prepared, wallet, signing, onSign, onBack }: {
  note: LpOrderNote;
  prepared: Extract<LpPreparedCancel, { kind: 'review' }>;
  wallet: string | null;
  signing: boolean;
  onSign: () => Promise<void>;
  onBack: () => void;
}) {
  const c = prepared.checked;
  const lines = useRef<HTMLDivElement | null>(null);
  // An order this page placed holds its coin or its LP tokens; anything else is named by its whole id.
  const tokens = c.backTokens.map((t) =>
    t.policyId === note.token.policyId && t.assetName === note.token.assetName ? coinText(t.quantity, note.tokenLabel)
    : t.policyId === note.lp.policyId && t.assetName === note.lp.assetName ? lpText(t.quantity)
    : `${t.quantity} units of ${t.policyId}.${t.assetName || '(no name)'}`,
  );
  return (
    <Frame
      title="Check, then hold to sign the cancel"
      testId="cardano-pools-cancel-review"
      lines={lines}
      rows={
        <>
          <SheetRow label="You get back" value={[formatAda(c.backLovelace), ...tokens].join(' and ')} />
          <NetworkFee fee={c.networkFee} />
          <SheetRow label="Batcher fee" value="None" />
          <SheetRow label="Pledged, comes back" value={formatAda(c.collateralPledged)} />
        </>
      }
      signing={signing}
      signLabel="Hold to sign the cancel"
      signTestId="cardano-pools-cancel-sign"
      backLabel="Keep the order"
      armedFor={`${wallet}|${prepared.checked.txHash}`}
      onSign={onSign}
      onBack={onBack}
    >
      <CoinId coin={note.token} ticker={note.tokenLabel.ticker} />
      <Tell short="You get back all the order holds, less the network fee"><p>A cancel does not go through the venue’s batcher, so it pays no batcher fee. {NETWORK_FEE_NOTE}</p></Tell>
      <Tell short="The pledge is kept only if the order contract fails on chain"><p>It is one coin of your wallet.</p></Tell>
      <Tell tone="good" short="Checked: it spends only this order, and pays only you">
        <p>It uses the order contract’s own cancel. It never changes your stake or your vote. Paid to your own address, staking key included:</p>
        <AddressLine>{prepared.plan.trader.bech32}</AddressLine>
      </Tell>
      <LpId lp={note.lp} />
    </Frame>
  );
}
