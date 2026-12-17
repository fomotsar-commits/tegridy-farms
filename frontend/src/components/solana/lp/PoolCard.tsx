import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isCreatedPool, type PoolEntry, type PoolView } from '../../../lib/solana/lp/poolFinder';
import { REFERENCE_NAME, formatWhen, vaultFreezer, type PoolHealth, type PriceReference, type WithdrawalsState } from '../../../lib/solana/lp/poolHealth';
import { feeRateText, formatSolPrice, priceText, quoteText, tokenText, tradeCostText, turnedDiff } from '../../../lib/solana/lp/format';
import { SHEET_WORDS } from '../../../lib/arrival';
import { useSheet } from '../../sheet/sheetContext';
import { pairLabel, tokenTicker } from '../../../lib/solana/lp/identity';
import { isWithdrawOnly, withdrawOnlyWhy, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { NOTHING_WHY, noPriceClause } from '../../../lib/solana/lp/poolHealth';
import { readAgo } from '../../../lib/solana/lp/outsidePrice';
import { publishRoomPrice } from '../../../lib/solana/lp/roomPrice';
import { getActiveBungalow } from '../../../lib/bungalows';
import { chargedCreatorFeeRate, feeSplit, feeSplitText } from '../../../lib/solana/cpswap/venue';
import { EXACT_EXTENSIONS, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { poolEarned } from '../../../lib/solana/lp/poolGrowth';
import {
  POOL_PAST_AGAIN,
  POOL_PAST_BUTTON,
  POOL_PAST_READING,
  POOL_PAST_READ_MORE,
  olderPageProblem,
  pagePast,
  poolPastText,
  type PoolPastPage,
  type PoolTx,
} from '../../../lib/solana/lp/poolPast';
import { HISTORY_PAGES_MAX } from '../../../lib/solana/lp/txHistory';
import { Notice, Row } from '../curve/ui';
import { CARD, CARD_STYLE, DIVIDER, SHADOW } from '../curve/uiFormat';
import { CardArt } from '../../ui/CardArt';
import { FinePrint } from '../../ui/FinePrint';
import { Tell } from '../../ui/Tell';
import { shortCheckLine } from '../../../lib/solana/lp/shortWords';
import { PoolTradeDialWhenOpen } from './PoolTradeDial';
import { CoinName } from '../../ui/CoinName';
import { AddLiquidityPanel } from './AddLiquidityPanel';
import { AddOneCoinPanel } from './AddOneCoinPanel';
import { AddressRow } from './AddressRow';
import { PriceFlip } from './PriceFlip';
import { usePriceSide } from './priceSide';
import { depositOffer, lpHeld, type DepositOffer } from './offers';
import { explorerOf } from './panelKit';
import type { LpReaders } from './readers';
import { useLpWrites, type LpWrites } from './useLpWrites';
import { WholeDates } from './WholeDates';
import { DoorPortal } from './LpDoorFrame';
import { LpSummary } from './LpDisclosures';
import { Link } from 'react-router-dom';
import { pairSwapLink } from '../../../lib/solana/lp/poolList';
import { bringIntoView } from '../../../lib/bringIntoView';

const ORIGIN_LABEL: Record<PoolView['origin'], string> = {
  'launch-pool': 'Launch pool: opened by the launch program when the token graduated',
  standard: 'At the standard address for its fee tier (anyone could have opened it)',
  other: 'At its own address (anyone could have opened it)',
};

/**
 * The token in an amount or a price: its ticker as the heading names it ("BAYLA", or "fake
 * BAYLA" for a copy: identity.ts), else the plain word.
 */
const tokenUnits = (mint: string, safety: TokenSafety | null): { one: string; many: string } => {
  const symbol = tokenTicker(mint, safety);
  return symbol ? { one: symbol, many: symbol } : { one: 'token', many: 'tokens' };
};

/** A group of the card's lines under its name, which a screen reader lists as a heading. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 pt-3" style={DIVIDER} data-dwg="part">
      <h4 className="text-[10px] uppercase tracking-[0.18em] text-white/55 font-semibold">{title}</h4>
      {children}
    </div>
  );
}

const withdrawalsText = (state: WithdrawalsState, quote: QuoteCoin): string =>
  state === 'open'
    ? 'Open'
    : state === 'switched-off'
      ? 'Switched off by the pool program’s admin'
      : `Blocked: the pool’s own account for a coin is frozen by ${vaultFreezer(quote)}`;

function swapsText(h: PoolHealth): { text: string; tone: 'good' | 'warn' | 'bad' } {
  switch (h.swaps.state) {
    case 'open':
      return { text: 'Open', tone: 'good' };
    case 'switched-off':
      return { text: 'Switched off by the pool program’s admin', tone: 'bad' };
    case 'unread':
      return { text: `Not checked: ${h.swaps.detail}`, tone: 'warn' };
    case 'not-open-yet':
      return h.swaps.farFuture
        ? { text: `Blocked until ${formatWhen(h.swaps.opensAt)}. A pool set up like this cannot trade.`, tone: 'bad' }
        : { text: `Opens ${formatWhen(h.swaps.opensAt)}`, tone: 'warn' };
  }
}

/**
 * The heading over a pool's deposit checks. A pool that takes deposits WITH warnings
 * (owner ruling 2026-10-04: its price is off, it has no market price, its token copies a
 * name or can be frozen) is never called a clean pass: the heading says there are
 * warnings, in the warning colour, and they are listed under it.
 */
function depositHeading(d: PoolHealth['deposits'], restart: boolean): { title: string; tone: string } {
  if (d.verdict === 'refused' && restart) return { title: 'Deposits: only as a restart at the market price', tone: 'text-amber-300/90' };
  if (d.verdict === 'refused') return { title: 'Deposits: refused here', tone: 'text-rose-300/90' };
  if (d.verdict === 'unchecked') return { title: 'Deposits: a check did not run', tone: 'text-amber-300/90' };
  return d.warnings.length > 0
    ? { title: 'Deposits: the checks pass, with warnings', tone: 'text-amber-300/90' }
    : { title: 'Deposits: the checks pass', tone: 'text-emerald-300/90' };
}

/** How far a price is from what it was checked against, said once: "2.6% above", "1.2% below" (never "-1.2% below"). */
const differenceText = (diff: number) => `${(Math.abs(diff) * 100).toFixed(1)}% ${diff >= 0 ? 'above' : 'below'}`;

/** The row label for what a price was checked against. A Record, so a new reference must say. */
const REFERENCE_LABEL: Readonly<Record<PriceReference, string>> = {
  outside: 'Outside price (Jupiter)',
  'own-average': 'Its own average, last 30 minutes',
  'launch-pool': 'The launch pool’s price',
};

/**
 * The pool's price and what it was checked against, both in the pool's own pairing coin.
 * A press on either price turns every pool's prices round (PriceFlip); the difference is
 * then worked out the same way round, so it matches the two numbers above it.
 */
function PriceRows({ price, quote, unit }: { price: PoolHealth['price']; quote: QuoteCoin; unit: { one: string; many: string } }) {
  const side = usePriceSide();
  const here = (perToken: number) => <PriceFlip perToken={perToken} quote={quote} unit={unit} />;
  switch (price.state) {
    case 'empty-pool':
      return <Row label="Price" value="No price: one side is empty" mono={false} />;
    case 'no-market':
      // Jupiter ANSWERED that it has no market for the token. That is not a failed read,
      // so it is not "unread": the price is shown, and what it was not checked against.
      // When it is the pairing COIN Jupiter has no price for, the row names the coin:
      // the token has a price then, and "this token" would be wrong.
      return (
        <>
          <Row label="Price here" value={here(price.pool)} mono={false} />
          <Row label="Checked against" value={`Nothing: ${noPriceClause(price.of, quote)}`} mono={false} />
        </>
      );
    case 'too-new':
    case 'reserves-moved':
    case 'too-quiet':
      // A launch pool with no route whose own record proves nothing. Read, not unread:
      // the price is shown, and why it was compared with nothing.
      return (
        <>
          <Row label="Price here" value={here(price.pool)} mono={false} />
          <Row label="Checked against" value={`Nothing: ${NOTHING_WHY[price.state]}`} mono={false} />
        </>
      );
    case 'no-trades-yet':
      return (
        <>
          <Row label="Price here" value={here(price.pool)} mono={false} />
          <Row label="Checked against" value="Nothing needed: untraded since launch, at its launch price" mono={false} />
        </>
      );
    case 'skipped':
    case 'unread':
      // An outside price not read is one row, "not read yet" or the last one with its age, never a gate (answer twenty-seven).
      if (price.state === 'unread' && price.outside) {
        return (
          <>
            <Row label="Price here" value={price.pool === null ? 'not worked out' : here(price.pool)} mono={false} />
            <Row label="Outside price" value={price.detail.replace(/^Outside price /, '')} mono={false} />
          </>
        );
      }
      return (
        <>
          <Row label="Price here" value={price.pool === null ? 'not worked out' : here(price.pool)} mono={false} />
          <Row label="Checked against" value={price.state === 'skipped' ? `Not compared: ${price.detail.replace(/^not compared, /, '')}` : `Nothing: ${price.detail}`} mono={false} />
        </>
      );
    case 'agrees':
    case 'disagrees': {
      const diff = side === 'coin' ? turnedDiff(price.diff) : price.diff;
      return (
        <>
          <Row label="Price here" value={here(price.pool)} mono={false} />
          {/* With the shared list's read time: "read 40 s ago" (answer twenty-four, build 1). */}
          <Row
            label={REFERENCE_LABEL[price.against]}
            value={
              price.readAtMs === undefined ? (
                here(price.reference)
              ) : (
                <>
                  {here(price.reference)}
                  <span className="text-white/55">, {readAgo(price.readAtMs)}</span>
                </>
              )
            }
            mono={false}
          />
          {/* Further apart than the check allows is a warning, not a refusal: the value is in the warning colour and names what it is off from; its cost is listed with the deposit checks. */}
          {price.state === 'disagrees' ? (
            <Row label="Difference" value={`${differenceText(diff)} ${REFERENCE_NAME[price.against]}`} mono={false} tone="warn" />
          ) : (
            <Row label="Difference" value={differenceText(diff)} mono={false} />
          )}
        </>
      );
    }
  }
}

/**
 * The sheet's two rows and its fee line (island answer twenty-five, screen 1, rows 6 and 7),
 * from the same reads as the card's rows: "Pool price / 1 BAYLA = 0.000007394 SOL" and
 * "Outside price / 0.000007465 SOL · read 37 s ago", 24 px each, 13 px; past ten minutes, or
 * with none, the outside price is one row and never a gate (answer twenty-seven). A price with
 * no outside reference is said in the card's own words. Never a typed figure.
 */
function SheetPoolRows({ price, quote, unit, split }: { price: PoolHealth['price']; quote: QuoteCoin; unit: { one: string; many: string }; split: string | null }) {
  const row = (label: string, value: ReactNode, warn = false) => (
    <div className="flex items-baseline justify-between gap-3 min-h-[24px] text-[13px]">
      <span className="shrink-0" style={{ color: 'var(--color-text-secondary)' }}>
        {label}
      </span>
      <span className={`text-right [overflow-wrap:anywhere] ${warn ? 'text-amber-300' : ''}`} style={warn ? undefined : { color: 'var(--color-text-primary)' }}>
        {value}
      </span>
    </div>
  );
  let rows: ReactNode;
  if (price.state === 'agrees' || price.state === 'disagrees') {
    const value = (
      <>
        {formatSolPrice(price.reference)} {quote.symbol}
        {price.readAtMs !== undefined && <span style={{ color: 'var(--color-text-secondary)' }}> · {readAgo(price.readAtMs)}</span>}
      </>
    );
    rows = (
      <>
        {row(SHEET_WORDS.poolPrice, priceText(price.pool, quote, unit.one))}
        {row(price.against === 'outside' ? SHEET_WORDS.outsidePrice : REFERENCE_LABEL[price.against], value)}
        {price.state === 'disagrees' && row('Difference', `${differenceText(price.diff)} ${REFERENCE_NAME[price.against]}`, true)}
      </>
    );
  } else if (price.state === 'unread' && price.outside) {
    rows = (
      <>
        {row(SHEET_WORDS.poolPrice, price.pool === null ? 'not worked out' : priceText(price.pool, quote, unit.one))}
        {row(SHEET_WORDS.outsidePrice, price.detail.replace(/^Outside price /, ''))}
      </>
    );
  } else {
    rows = (
      <div className="space-y-1.5 text-[12px]">
        <PriceRows price={price} quote={quote} unit={unit} />
      </div>
    );
  }
  return (
    <div data-testid="lp-door-facts" className="!mt-4">
      {rows}
      <p data-testid="sheet-fee-line" className={`text-[12px] mt-3 ${split ? '' : 'text-amber-300'}`} style={split ? { color: 'var(--color-text-secondary)' } : undefined}>
        {split ? `${split}.` : 'This pool’s fee settings could not be read.'}
      </p>
    </div>
  );
}

/**
 * A wish naming this pool that cannot end in its Add form (PoolFinder `LpWish.pool`: refused,
 * unchecked, unread, a deposit pending, or adding paused): nothing opens; the heading takes focus
 * and the card comes onto the screen, once, so the visitor reads its reason by eye, keyboard or
 * screen reader. In a layout effect, so both land in the commit that draws the reason; the ref
 * keeps a Suspense boundary's re-show from repeating it (NOTES 2026-10-10).
 */
function useShownOnce(showNow: number, onActed: ((n: number) => void) | undefined, card: RefObject<HTMLLIElement | null>, heading: RefObject<HTMLHeadingElement | null>, atTop = false) {
  const shown = useRef(0);
  useLayoutEffect(() => {
    if (!showNow || shown.current === showNow) return;
    shown.current = showNow;
    heading.current?.focus({ preventScroll: true });
    // The door's reason is drawn in the door, at the top, where the visitor already is.
    if (!atTop) bringIntoView(card.current, { block: 'start' });
    onActed?.(showNow);
  }, [showNow, onActed, card, heading, atTop]);
}

/**
 * Why a wish that named this pool did not end in its Add form, in one sentence; the heading
 * is described by it, since two cards can carry the same heading. A failed check's reasons
 * are listed once, under Deposits: on the card this points there (`listedBelow`), and the
 * door, away from the card, says them.
 */
function notOpenedWhy(offer: DepositOffer, health: PoolHealth, listedBelow: boolean): string {
  const reasons = listedBelow ? ' (see Deposits, below).' : `. ${health.deposits.reasons.join(' ')}`;
  switch (offer) {
    case 'paused-here':
      return 'adding liquidity from this site is paused right now.';
    case 'held':
      return 'a deposit you sent to this pool is not confirmed yet.';
    case 'restart':
      return 'this pool is almost empty, so it can only be restarted at the market price (under Deposits, below).';
    case 'checks':
      return health.deposits.verdict === 'refused'
        ? `this pool does not pass the checks a deposit needs${reasons}`
        : `the checks a deposit needs could not be run on this pool${reasons}`;
    case 'gate':
    case 'off':
    case 'offer':
      return 'adding liquidity is not open right now.';
  }
}

/** The wish number this card was last shown for (`useShownOnce`), kept after the wish is spent. */
function useShownFor(showNow: number): number {
  return useShownWish(showNow, false, false).shownFor;
}

/**
 * The same, with whether that wish came from the LP door, and from its link (`atTop`), latched
 * with it: the wish is spent once the card acts on it, and its `door` with it, while the line
 * stays. Read from the live wish, a door's line turned back into "your position's pool" a moment later.
 */
function useShownWish(showNow: number, fromDoor: boolean, atTop: boolean): { shownFor: number; door: boolean; top: boolean } {
  const [shown, setShown] = useState({ shownFor: 0, door: false, top: false });
  // Adjusted during render, so the line is on the page before the heading takes focus.
  if (showNow && showNow !== shown.shownFor) setShown({ shownFor: showNow, door: fromDoor, top: atTop });
  return shown;
}

function WishWhy({ id, why, fromDoor = false }: { id: string; why: string; fromDoor?: boolean }) {
  return (
    <div id={id} data-testid="lp-wish-why" className="mb-2 text-[12px] leading-relaxed">
      <Notice tone="warn">{fromDoor ? 'This pool’s' : 'This is your position’s pool. Its'} Add form stays closed: {why}</Notice>
    </div>
  );
}

export function PoolCard({
  view,
  health,
  tokenDecimals,
  safety = null,
  chainNow = null,
  readers = null,
  openNow = 0,
  openForm,
  showNow = 0,
  onActed,
  fromDoor = false,
  atTop = false,
}: {
  /** The wish this card shows a reason for came from the LP door, not a position (LpWish `door`). */
  fromDoor?: boolean;
  /** The wish came from the door's link (LpWish `top`): its form, or why it did not open, is drawn in the door at the top. */
  atTop?: boolean;
  view: PoolView;
  health: PoolHealth;
  tokenDecimals: number | null;
  /** The token's check, for the heading's ticker, the Add panel's warnings and its "calls itself" row. */
  safety?: TokenSafety | null;
  /** The chain's clock as read with the pools: the pace is measured to it, never to the device's. */
  chainNow?: bigint | null;
  /** For the pool's past, on a press only. Without `poolPast` no button is shown. */
  readers?: Pick<LpReaders, 'poolPast'> | null;
  /** A wish's number (PoolFinder LpWish), or 0: open this pool's Add form by itself, once. */
  openNow?: number;
  /** Which form `openNow` opens: 'one' is Add with one coin (the LP door). Absent: Add liquidity. */
  openForm?: 'one';
  /** A wish's number, or 0: the wish named this pool and its form cannot open (`useShownOnce`). */
  showNow?: number;
  /** Told when this card acts on a wish, so the finder spends it. */
  onActed?: (n: number) => void;
}) {
  const cardRef = useRef<HTMLLIElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useShownOnce(showNow, onActed, cardRef, headingRef, atTop);
  const { shownFor, door: shownFromDoor, top: shownAtTop } = useShownWish(showNow, fromDoor, atTop);
  const whyId = useId();
  const reasonsId = useId();
  const writes = useLpWrites();
  const offer: DepositOffer = writes
    ? depositOffer({ mode: writes.mode, gate: writes.gate, health, held: lpHeld(writes.pending.notes, view.address, 'add') })
    : 'off';
  // Gone as soon as the pool offers adding again: the button under the checks says so then.
  const why = shownFor && offer !== 'offer' ? notOpenedWhy(offer, health, !shownAtTop) : null;
  // Pointed at, not said again: the heading is described by the reasons under Deposits too.
  const describedBy = why && offer === 'checks' && !shownAtTop ? `${whyId} ${reasonsId}` : why ? whyId : undefined;
  const { pool } = view.snapshot;
  const swaps = swapsText(health);
  const cfg = view.config;
  const split = cfg ? feeSplit(cfg) : null;
  // cp-swap adjust_creator_fee_rate: the tier's rate, only when this pool's own switch is on.
  const creatorRate = cfg ? chargedCreatorFeeRate(cfg, pool.enableCreatorFee) : 0n;
  const quoteFees = view.quoteIsToken0 ? [pool.protocolFeesToken0 + pool.fundFeesToken0, pool.creatorFeesToken0] : [pool.protocolFeesToken1 + pool.fundFeesToken1, pool.creatorFeesToken1];
  const tokFees = view.quoteIsToken0 ? [pool.protocolFeesToken1 + pool.fundFeesToken1, pool.creatorFeesToken1] : [pool.protocolFeesToken0 + pool.fundFeesToken0, pool.creatorFeesToken0];
  const price = health.price;
  const depositsHead = depositHeading(health.deposits, health.restart !== null);
  const cardWarnings = health.restart ? health.restart.warnings : health.deposits.warnings;
  // The room's own pool tells Bayla's line its price and how old its outside price is (answer twenty-four, build 4).
  useEffect(() => {
    if ((price.state !== 'agrees' && price.state !== 'disagrees') || price.readAtMs === undefined) return;
    if (getActiveBungalow()?.address !== view.tokenMint) return;
    publishRoomPrice({ mint: view.tokenMint, text: `${price.pool.toPrecision(3)} ${view.quote.symbol}`, readAtMs: price.readAtMs });
  }, [price, view.tokenMint, view.quote.symbol]);
  // What its shares have earned, from what the finder already read: no call of its own.
  const earned = poolEarned(view, chainNow);
  const unit = tokenUnits(view.tokenMint, safety);
  // The explorer link comes with the write code (lpWriteApi.ts); until it loads there is none.
  const explorer = explorerOf(writes);
  // The wallet a creator fee is paid to stays in view whenever this pool charges one.
  const openedBy = <AddressRow label="Opened by" value={pool.poolCreator} explorer={explorer(pool.poolCreator, 'wallet')} />;
  const splitText = cfg ? feeSplitText(cfg, pool.enableCreatorFee) : null;
  // The pool's own account keeps its records; its coins sit in its two vaults, each a press away.
  const [quoteVault, tokenVault] = view.quoteIsToken0 ? [pool.token0Vault, pool.token1Vault] : [pool.token1Vault, pool.token0Vault];
  const address = (
    <div className="text-[11px] mb-3">
      <AddressRow label="Pool address" value={view.address} explorer={explorer(view.address, 'activity')} />
      <AddressRow label={`Holds its ${view.quote.symbol}`} value={quoteVault} explorer={explorer(quoteVault, 'balance')} />
      <AddressRow label={`Holds its ${unit.many}`} value={tokenVault} explorer={explorer(tokenVault, 'balance')} />
      <p className="text-white/60 text-[12px]">Each also holds fees not collected yet.</p>
    </div>
  );
  const facts = (
    <>
        <Part title="What this pool earned">
          {earned && (
            <div data-testid="lp-pool-earned" className="space-y-1 text-white/80 text-[12px]">
              <p data-testid="lp-pool-trade">
                <WholeDates text={earned.trade} />
              </p>
              {earned.growth && (
                <p data-testid="lp-pool-growth">
                  <WholeDates text={earned.growth} />
                </p>
              )}
              {earned.pace && <p data-testid="lp-pace">{earned.pace}</p>}
            </div>
          )}
          <Notice>
            LPs’ share of fees stays in the pool, so each pool share is worth a little more after every trade.
          </Notice>
          {readers?.poolPast && <PoolPastBlock view={view} safety={safety} readers={readers} />}
        </Part>

        <Part title="What each trade pays">
          {cfg && split ? (
            <>
              {/* What a trade on THIS pool costs: its tier's trade fee, plus the creator fee when the pool's own switch is on. */}
              <Row label={`Fee tier ${cfg.index}`} value={`Traders pay ${tradeCostText(cfg, pool.enableCreatorFee)}`} mono={false} />
              <Row label="Of that fee" value={splitText!} mono={false} />
              {creatorRate > 0n && (
                <Row
                  label="Creator fee"
                  value={`${feeRateText(creatorRate)} a trade on top of the trade fee, paid to the wallet that opened this pool (Opened by, on this card), not to LPs`}
                  mono={false}
                />
              )}
            </>
          ) : (
            <Notice tone="warn">This pool’s fee settings could not be read.</Notice>
          )}
          {/* Each is named for whose it is: neither is a liquidity provider's, and neither can be claimed by one. */}
          <Row label="Venue’s cut, not collected yet" value={`${quoteText(quoteFees[0]!, view.quote)} and ${tokenText(tokFees[0]!, tokenDecimals, unit.many)}`} mono={false} />
          {pool.enableCreatorFee && (
            <Row label="Creator’s fee, not collected yet" value={`${quoteText(quoteFees[1]!, view.quote)} and ${tokenText(tokFees[1]!, tokenDecimals, unit.many)}`} mono={false} />
          )}
        </Part>
    </>
  );

  // The door draws the Add form away from this card (LpDoorFrame): the figures it needs go with it.
  // In the sheet (island answer twenty-five) they are its two rows and its fee line.
  const sheet = useSheet();
  const doorFacts = sheet ? (
    <SheetPoolRows price={price} quote={view.quote} unit={unit} split={splitText} />
  ) : (
    <div data-testid="lp-door-facts" className="space-y-1.5 text-[12px]">
      <PriceRows price={price} quote={view.quote} unit={unit} />
      <Row label="Who earns" value={splitText ? `${splitText}.` : 'This pool’s fee settings could not be read.'} mono={false} />
    </div>
  );

  // In the order a visitor asks, and only that in view (owner, 2026-10-17: "i dont want people
  // to see too much text unless they want to"): which pool, how its fee splits, what it holds and
  // its price against the outside one (owner, 2026-10-21: "super important"), whether it can be
  // used, and Add. What it earned, what a trade pays and its addresses are under More about this pool.
  return (
    <li
      ref={cardRef}
      className={`${CARD} isolate fx-solana-lp-b-band`}
      style={CARD_STYLE}
      data-testid="lp-pool"
      data-fx-reveal=""
      data-pool={view.address}
      data-origin={view.origin}
      data-quote={view.quote.symbol}
      data-swaps={health.swaps.state}
      data-withdrawals={health.withdrawals}
      data-deposits={health.deposits.verdict}
      data-price={price.state}
      data-add={offer}
    >
      <CardArt pageId="solana-lp" idx={7} />
      {/* Named as a position names its pool (identity.ts): the coin's ticker, the pairing coin, the tier. */}
      <h3 ref={headingRef} tabIndex={-1} aria-describedby={describedBy} className="text-white font-semibold text-[15px] mb-1 outline-none [overflow-wrap:anywhere]" style={SHADOW}>
        {pairLabel(view, safety)}
      </h3>
      {/* Each coin's name copies its whole address (island answer twenty-four), under the heading's words. */}
      <div data-testid="lp-pool-coins" className="flex flex-wrap gap-x-4 mb-1">
        <CoinName name={tokenTicker(view.tokenMint, safety) ?? 'Token'} address={view.tokenMint} />
        <CoinName name={view.quote.symbol} address={view.quote.mint} />
      </div>
      {why && (
        <DoorPortal when={shownAtTop}>
          <WishWhy id={whyId} why={why} fromDoor={shownFromDoor} />
        </DoorPortal>
      )}
      {isCreatedPool(view.address) && (
        <p className="text-emerald-300/90 text-[12px] mt-2" data-testid="lp-opened-here">
          You opened this pool just now. Your share is under &apos;Your positions&apos;.
        </p>
      )}
      <div className="text-white/60 text-[11px] leading-relaxed space-y-3">
        {/* How LPs earn and what the venue takes stays in view (owner, 2026-10-09). */}
        <p data-testid="lp-pool-split" className="text-white/85 text-[12px]">
          {splitText ? `${splitText}.` : 'This pool’s fee settings could not be read.'}
        </p>
        {/* A creator fee goes to a third party: the wallet it is paid to stays in view (owner, 2026-10-10). */}
        {creatorRate > 0n && openedBy}

        {/* Above the checks and Add: a warning about the price gap reads after the figures it rests on. */}
        <Part title="Price">
          <Row label="In the pool" value={`${quoteText(view.quoteReserve, view.quote)} and ${tokenText(view.tokenReserve, tokenDecimals, unit.many)}`} mono={false} />
          <PriceRows price={price} quote={view.quote} unit={unit} />
          {/* The pair on the swap page, under the price it would trade at (owner, 2026-10-30: Swap beside Add). */}
          <div className="pt-1">
            <Link to={pairSwapLink(view)} className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" data-testid="lp-pool-swap" aria-label={`Swap ${pairLabel(view, safety)}`} data-fx-magnet="">
              Swap
            </Link>
          </div>
        </Part>

        <Part title="Trading and deposits">
          {swaps.tone === 'good' && health.withdrawals === 'open' ? (
            // Both as they should be: one line. Anything else gets its own row.
            <p data-testid="lp-pool-open" className="text-white/70 text-[12px]">Swaps and withdrawals open</p>
          ) : (
            <>
              <Row label="Swaps" value={swaps.text} mono={false} />
              <Row label="Withdrawals" value={withdrawalsText(health.withdrawals, view.quote)} mono={false} />
            </>
          )}
          <div data-testid="lp-pool-deposits">
            <p className={`text-[12px] font-semibold ${depositsHead.tone}`}>{depositsHead.title}</p>
            <div id={reasonsId}>
              {health.deposits.reasons.map((r) => (
                <Notice key={r} tone={health.deposits.verdict === 'refused' && !health.restart ? 'bad' : 'warn'} short={shortCheckLine(r) ?? undefined}>
                  {r}
                </Notice>
              ))}
            </div>
            {/* Withdraw only (quotes.ts): its one line is among the reasons above; why, in the small print. */}
            {isWithdrawOnly(view.quote) && (
              <FinePrint summary="Why" testId="lp-pool-withdraw-only-why">
                <p>{withdrawOnlyWhy(view.quote)}</p>
              </FinePrint>
            )}
            {/* Said whatever the verdict is: a pool that is refused or unchecked for another reason still has them. */}
            {/* A restart sets the pool's price (restart.ts), so its gap to the market is no warning there: only the token's are said. */}
            {cardWarnings.length > 0 && (
              <div data-testid="lp-pool-warnings" className="space-y-1">
                {health.deposits.verdict !== 'allowed' && <p className="text-amber-300/90 font-semibold">Warnings about this pool, apart from that:</p>}
                {cardWarnings.map((w) => (
                  <Notice key={w} tone="warn" short={shortCheckLine(w) ?? undefined}>
                    {w}
                  </Notice>
                ))}
              </div>
            )}
            {!writes && health.deposits.verdict === 'allowed' && (
              <Notice>Adding liquidity here is not switched on yet.</Notice>
            )}
            {writes && <DepositOfferBlock writes={writes} offer={offer} view={view} health={health} safety={safety} tokenDecimals={tokenDecimals} openNow={openNow} openForm={openForm} onActed={onActed} atTop={atTop} doorFacts={doorFacts} />}
          </div>
        </Part>

        {/* The pool's other accounts, a press away, as a position keeps its own (YourPositions.tsx). */}
        <details data-testid="lp-pool-more" className="rounded-lg" style={{ border: '1px solid rgba(255,255,255,0.08)' }}>
          <LpSummary className="text-[12px]">More about this pool</LpSummary>
          <div className="space-y-2 px-3 pb-3">
            <PoolTradeDialWhenOpen view={view} creatorFeeRate={creatorRate} />
            <div className="space-y-3 pb-1">
              {address}
              {facts}
            </div>
            <p>{ORIGIN_LABEL[view.origin]}</p>
            {!writes && health.deposits.verdict === 'allowed' && <p>These checks will run again before any deposit.</p>}
            <AddressRow label="Token" value={view.tokenMint} explorer={explorer(view.tokenMint, 'token')} />
            <Row label="Paired with" value={view.quote.symbol} mono={false} />
            <Row label="Pool shares issued" value={tokenText(pool.lpSupply, pool.lpMintDecimals, 'shares')} mono={false} />
            {creatorRate === 0n && openedBy}
          </div>
        </details>
      </div>
    </li>
  );
}

interface PastAnswer {
  /** Every entry read so far, newest first. */
  items: PoolTx[];
  more: boolean;
  pages: number;
}

const PAST_BUTTON = 'btn-secondary w-full sm:w-auto min-h-[44px] px-4 text-[13px] aria-disabled:opacity-60';

/**
 * The pool's last transactions, on a press only: one signatures page and at most 20
 * transaction reads a press, behind the budget gate (poolPast.ts). A search can list 100
 * pools, so nothing here reads by itself. Read 20 more joins the older page's entries and
 * totals them again, up to HISTORY_PAGES_MAX pages. A failed read prints its reason and no
 * count. The first button and the status line stay mounted: focus stays, answers are read out.
 */
function PoolPastBlock({ view, safety, readers }: { view: PoolView; safety: TokenSafety | null; readers: Pick<LpReaders, 'poolPast'> }) {
  const [answer, setAnswer] = useState<PastAnswer | null>(null);
  const [problem, setProblem] = useState<{ text: string; tone: 'info' | 'warn' } | null>(null);
  const [busy, setBusy] = useState(false);
  const againButton = useRef<HTMLButtonElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const ask = async (before?: string): Promise<PoolPastPage> => {
    try {
      // Called through its object, so a reader that needs `this` keeps it.
      return before === undefined ? await readers.poolPast!(view) : await readers.poolPast!(view, { before });
    } catch (e) {
      return { kind: 'unread', detail: e instanceof Error ? e.message : String(e) };
    }
  };
  const said = (page: PoolPastPage, text: string) => setProblem({ text, tone: page.kind === 'paused' ? 'info' : 'warn' });
  const read = async (older: boolean) => {
    if (busy) return;
    const held = older ? answer : null;
    const oldest = held?.items[held.items.length - 1];
    if (older && (!held || !oldest)) return;
    setBusy(true);
    setProblem(null);
    const page = await ask(oldest?.signature);
    if (held) {
      // What was read stays; an older page joins it only when every entry of it was read.
      const why = olderPageProblem(page);
      if (page.kind === 'page' && why === null) {
        // Read 20 more leaves the page when nothing older is offered: focus goes to the button that stays.
        const offeredAgain = page.more && held.pages + 1 < HISTORY_PAGES_MAX;
        if (!offeredAgain && document.activeElement === moreButton.current) againButton.current?.focus();
        setAnswer({ items: [...held.items, ...page.items], more: page.more, pages: held.pages + 1 });
      } else if (why !== null) said(page, why);
    } else if (page.kind === 'page') setAnswer({ items: page.items, more: page.more, pages: 1 });
    else {
      setAnswer(null);
      said(page, poolPastText(page, view, safety));
    }
    setBusy(false);
  };
  const past = answer ? pagePast({ kind: 'page', items: answer.items, more: answer.more }) : null;
  const canPage = past?.kind === 'ok' && answer !== null && answer.more && answer.pages < HISTORY_PAGES_MAX;
  const pastText = past ? poolPastText(past, view, safety) : null;
  return (
    <div data-testid="lp-pool-past" data-past={past?.kind ?? 'idle'} className="relative space-y-2 text-white/75">
      {past && pastText !== null &&
        (past.kind === 'ok' ? (
          <p data-testid="lp-pool-past-text">
            <WholeDates text={pastText} />
          </p>
        ) : (
          <Notice tone="warn">{pastText}</Notice>
        ))}
      {problem && <Notice tone={problem.tone}>{problem.text}</Notice>}
      <div className="flex flex-col sm:flex-row gap-2">
        {canPage && (
          <button ref={moreButton} type="button" className={PAST_BUTTON} aria-disabled={busy} onClick={() => void read(true)}>
            {POOL_PAST_READ_MORE}
          </button>
        )}
        {/* Always here: pressing it never takes it off the page, so focus stays on it. */}
        <button ref={againButton} type="button" className={PAST_BUTTON} aria-disabled={busy} onClick={() => void read(false)}>
          {past ? POOL_PAST_AGAIN : POOL_PAST_BUTTON}
        </button>
      </div>
      {/* Always there, so the reading line and each answer are read out when they arrive. */}
      <p role="status" className={busy ? undefined : 'sr-only'}>
        {busy ? POOL_PAST_READING : problem?.text ?? pastText ?? ''}
      </p>
    </div>
  );
}

/** The line under a pool's deposit checks for each offer (spec 4.3), and the Add button and panel when offered. */
function DepositOfferBlock({
  writes,
  offer,
  view,
  health,
  safety,
  tokenDecimals,
  openNow,
  openForm,
  onActed,
  atTop,
  doorFacts,
}: {
  writes: LpWrites;
  offer: DepositOffer;
  view: PoolView;
  health: PoolHealth;
  safety: TokenSafety | null;
  tokenDecimals: number | null;
  openNow: number;
  openForm?: 'one';
  onActed?: (n: number) => void;
  atTop: boolean;
  doorFacts: ReactNode;
}) {
  const key = `add:${view.address}`;
  const open = writes.active?.key === key;
  // The visitor asked for this lookup to end in the Add form: it opens by itself, once.
  const addButton = useRef<HTMLButtonElement | null>(null);
  const blockRef = useRef<HTMLDivElement | null>(null);
  const acted = useRef(0);
  const { open: openPanel, busy } = writes;
  // "Add with one coin" swaps, then deposits, with no transfer-fee maths: a token whose
  // transfers do not move exactly what is sent (EXACT_EXTENSIONS) is added with both coins.
  const oneCoinOff = safety?.kind === 'read' && (safety.facts?.extensions ?? []).some((e) => !EXACT_EXTENSIONS.has(e));
  // The LP door asks for Add with one coin (`openForm`); every other wish, Add liquidity.
  const wishKey = openForm === 'one' && !oneCoinOff && offer === 'offer' ? `one:${view.address}` : key;
  useEffect(() => {
    if (!openNow || acted.current === openNow || (offer !== 'offer' && offer !== 'restart')) return;
    acted.current = openNow;
    // Already open, or another form is mid-flow: the press still shows where its form is.
    if (writes.active?.key !== wishKey && !busy) openPanel('add', wishKey, addButton.current);
    else bringIntoView(blockRef.current?.querySelector('h4') ?? addButton.current, { block: 'start' });
    onActed?.(openNow);
  }, [openNow, offer, writes.active?.key, wishKey, busy, openPanel, onActed]);
  // Another panel's flow is running: this one cannot open over it.
  const blockedByOther = writes.busy && !open;
  // An open panel stays mounted whatever the offer turns into while its flow runs: its
  // own sent deposit makes this pool `held`, and the outcome on screen must not vanish.
  // "Add with one coin" (AddOneCoinPanel.tsx): offered exactly where Add liquidity is, and held by the same lock.
  const oneKey = `one:${view.address}`;
  const oneOpen = writes.active?.key === oneKey && !oneCoinOff;
  const blockedOne = writes.busy && !oneOpen;
  // The door's wish (`atTop`) opens its form in the door, and this card's forms stay there ("I
  // have both coins" too) until they close; the next form it opens is on the card. Latched when
  // the wish arrives, adjusted during render: the wish is spent in the same pass the form opens.
  const [door, setDoor] = useState<{ n: number; opened: boolean } | null>(null);
  const panelOpen = open || oneOpen;
  if (atTop && openNow && openNow !== door?.n) setDoor({ n: openNow, opened: false });
  else if (door && !door.opened && panelOpen) setDoor({ ...door, opened: true });
  else if (door && !panelOpen && (door.opened || !openNow)) setDoor(null);
  const inDoor = door !== null && panelOpen;
  const panel = open ? (
    <AddLiquidityPanel view={view} health={health} safety={safety} tokenDecimals={tokenDecimals} onClose={writes.close} lead={inDoor ? doorFacts : undefined} />
  ) : oneOpen ? (
    <AddOneCoinPanel
      view={view}
      health={health}
      safety={safety}
      tokenDecimals={tokenDecimals}
      onClose={writes.close}
      onPair={() => writes.open('add', key, addButton.current)}
      poolRows={inDoor ? doorFacts : undefined}
    />
  ) : null;
  return (
    <div ref={blockRef} className="space-y-2 mt-2">
      <OfferLine offer={offer} health={health} />
      {offer === 'offer' && (
        <>
          {/* Stay mounted while their panel is open, so focus can come back on Close. */}
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              ref={addButton}
              type="button"
              className="btn-primary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
              disabled={blockedByOther}
              aria-expanded={open}
              onClick={(e) => writes.open('add', key, e.currentTarget)}
            >
              Add liquidity
            </button>
            {!oneCoinOff && (
              <button
                type="button"
                className="btn-secondary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
                disabled={blockedOne}
                aria-expanded={oneOpen}
                onClick={(e) => writes.open('add', oneKey, e.currentTarget)}
              >
                Add with one coin
              </button>
            )}
          </div>
          {oneCoinOff && (
            <Tell short="No one-coin add: transfer fee">Add with one coin is not offered for a token with a transfer fee: add both sides.</Tell>
          )}
          {(blockedByOther || blockedOne) && <Notice>Finish or close the open liquidity panel first.</Notice>}
          {/* The checks run again at Review, where they are said; nothing about them here (owner, 2026-10-17). */}
        </>
      )}
      {offer === 'restart' && (
        <>
          <Tell tone="warn" short="Pool emptied: restart at market price">
            {RESTART_LINE}
          </Tell>
          <button
            ref={addButton}
            type="button"
            data-testid="lp-pool-restart"
            className="btn-primary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
            disabled={blockedByOther}
            aria-expanded={open}
            onClick={(e) => writes.open('add', key, e.currentTarget)}
          >
            Restart at market price
          </button>
          <FinePrint summary="How a restart keeps your deposit safe">
            <p>{RESTART_FINE}</p>
          </FinePrint>
          {blockedByOther && <Notice>Finish or close the open liquidity panel first.</Notice>}
        </>
      )}
      {inDoor ? <DoorPortal>{panel}</DoorPortal> : panel}
    </div>
  );
}

/** A restart (restart.ts), in one line on the card; how it is kept safe, in the small print under it. */
export const RESTART_LINE =
  'Everyone has taken their money out of this pool. You can restart it: a few units top it up to Jupiter’s price and stay in it for good, then your deposit goes in at that price.';
const RESTART_FINE =
  'A pool this empty can be pushed to any price for almost nothing, so the restart is one transaction. It tops the pool up to Jupiter’s price, adds your deposit, then takes a sliver of your new shares straight back out. If the pool changed by more than your price tolerance before it runs, the deposit or that sliver falls outside its limits and the whole transaction fails: nothing goes in and only the network fee is spent. The review shows the exact amounts.';

function OfferLine({ offer, health }: { offer: DepositOffer; health: PoolHealth }) {
  switch (offer) {
    case 'paused-here':
      return <Notice>Adding liquidity from this site is paused. Removing it still works.</Notice>;
    case 'held':
      return (
        <Notice tone="warn" short="Your deposit here is not confirmed yet">
          A deposit you sent to this pool is not confirmed yet (see the top of this section).
        </Notice>
      );
    case 'checks':
      // Not about the outside price alone any more: a pool with no market price at all is
      // offered, with a warning. What stops it here is a check that could not be RUN (the
      // reasons above say which), and a read that failed is never taken as a pass.
      return health.deposits.verdict === 'unchecked' ? (
        <Notice>Adding is off: a check above could not be run just now.</Notice>
      ) : null;
    case 'offer':
    case 'restart':
    case 'gate':
    case 'off':
      return null;
  }
}

export function UnreadPoolCard({
  entry,
  showNow = 0,
  onActed,
}: {
  entry: Extract<PoolEntry, { kind: 'unread' }>;
  /** As on PoolCard: a wish named this pool, and a pool that was not read opens no form. */
  showNow?: number;
  onActed?: (n: number) => void;
}) {
  const cardRef = useRef<HTMLLIElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useShownOnce(showNow, onActed, cardRef, headingRef);
  const shownFor = useShownFor(showNow);
  const whyId = useId();
  return (
    <li ref={cardRef} className={`${CARD} isolate fx-solana-lp-b-band`} style={CARD_STYLE} data-testid="lp-pool" data-fx-reveal="" data-pool={entry.address} data-deposits="unchecked" data-swaps="unread">
      <CardArt pageId="solana-lp" idx={8} />
      <h3 ref={headingRef} tabIndex={-1} aria-describedby={shownFor ? whyId : undefined} className="text-white font-semibold text-[13px] mb-1 outline-none" style={SHADOW}>Pool not read</h3>
      {shownFor > 0 && <WishWhy id={whyId} why="this pool could not be read just now. Press Add more liquidity on your position again in a minute." />}
      <div className="text-white/60 text-[11px] leading-relaxed space-y-2">
        <Row label="Pool address" value={entry.address} />
        <Notice tone="warn" short="Pool not read: nothing checked">
          We could not read this pool ({entry.detail}). Nothing about it is checked.
        </Notice>
      </div>
    </li>
  );
}
