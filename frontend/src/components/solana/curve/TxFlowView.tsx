import { useEffect, useId, useRef, type ReactNode, type Ref } from 'react';
import { describeTreasury, formatSol, formatTokenAmount } from '../../../lib/launcher/solana/curve';
import { ExplorerLink, ImpactRows, Notice, Row } from './ui';
import { HoldButton } from '../../HoldButton';
import { DIVIDER, bpsPercent, fractionToBps, sharePercent } from './uiFormat';
import { splitShares } from '../../../lib/solana/swap/split';
import { CREATOR_FEE_SWITCH, feeSplit } from '../../../lib/solana/cpswap/venue';
import { feeRateText, formatSolPrice, priceText as pricePerToken, tradeCostText, worthText } from '../../../lib/solana/lp/format';
import { edgePercent } from '../../../lib/solana/route';
import { perMillionPercent } from '../../../lib/solana/clmm/feeText';
import type { FeeSplitView, NotSent, PreparedTx, SolanaCluster, TokenRole, TxKind, TxOutcome, TxSigner, TxSummary, TxViewApi } from './ports';
import { reviewLines } from './reviewLines';
import { feePercent } from './OpeningFee';
import { RangeCreateRows, RangeRows } from './RangeRows';
import { rewardCoin, siteCoin } from '../range/rangeText';
import { tokenTicker } from '../../../lib/solana/lp/identity';
import { rangeVenueEarns, type RangeVenueEarns } from '../../../lib/solana/clmm/venueEarns';
import { PLATFORM_TREASURY_VAULT } from '../../../lib/launcher/solana/curve/program';
import type { ReviewState, TxFlow } from './useTxFlow';
import { quoteCoin, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { NOTHING_WHY, type PriceReference } from '../../../lib/solana/lp/poolHealth';
import { holdPress } from '../../../lib/bringIntoView';
import { shortCheckLine, shortTokenWarning } from '../../../lib/solana/lp/shortWords';
import { shortLine } from '../../../lib/shortLine';
import { FinePrint } from '../../ui/FinePrint';

// What the user sees between pressing a Review button and the chain's answer.
// Every word here is about THIS transaction, and the numbers come from the
// prepared transaction, never from the form the user typed into.
//
// Screen readers: this view replaces the panel's form, so the button that had focus
// is gone. Each step moves focus to its own heading or notice (tabIndex -1), which
// also reads it out. Progress is role="status"; what needs attention (a refusal, an
// unconfirmed send, a review that changed or can no longer be signed) is role="alert"
// and takes focus. A button whose work is running stays focusable and says so in a
// status line, instead of switching off under the keyboard.

const SOL = (l: bigint) => `${formatSol(l)} SOL`;
const signedSol = (l: bigint) => `${l < 0n ? '-' : '+'}${SOL(l < 0n ? -l : l)}`;
function tokenText(v: bigint, d: number | null, maxFractionDigits?: number, up = false): string {
  const f = formatTokenAmount(v, d, maxFractionDigits, { up });
  return f.isBaseUnits ? `${f.text} (base units)` : f.text;
}
/** $BAYLA always has 6 decimals, whatever the launch token's are. */
const BAYLA_DECIMALS = 6;
const baylaText = (v: bigint) => formatTokenAmount(v, BAYLA_DECIMALS, BAYLA_DECIMALS).text;

/** The amount a fee is measured against, in lamports, when the trade has one. */
function tradeLamports(s: TxSummary): bigint | null {
  switch (s.kind) {
    case 'buy':
      return s.quote.lamportsIn;
    case 'sell':
      return s.quote.lamportsOut;
    case 'pool-buy':
      return s.amountIn;
    case 'pool-sell':
      return s.quote.outAmount;
    case 'venue-swap':
      return !s.coin.native ? null : s.paysCoin ? s.amountIn : s.quoted.outAmount;
    case 'split-swap':
      return !s.own.coin.native ? null : s.own.paysCoin ? s.own.amountIn + s.aggregator.amountIn : s.own.quoted.outAmount + s.aggregator.quotedOut;
    case 'range-swap':
      return !s.poolLine.quote.native ? null : s.paysCoin ? s.amountIn : s.quotedOut;
    case 'create':
      return s.openingBuy ? s.openingBuy.quote.lamportsIn : null;
    // A pool paired with USDC or BAYLA moves none of the trade in SOL, so a fee has
    // nothing in lamports to be measured against: it is shown as its own amount.
    case 'lp-deposit':
    case 'lp-withdraw':
      return s.quote.native ? s.quoted.quote : null;
    case 'lp-create':
      return s.quote.native ? s.put.quote : null;
    default:
      return null;
  }
}

/**
 * How the trade fee is scheduled to split. Not an upper bound per leg: when the
 * creator's wallet would be left below rent, the program pays the creator's share to
 * the platform instead, so the platform can receive the whole fee. The trader never
 * pays more than the fee.
 */
function FeeSplitRows({ split }: { split: FeeSplitView }) {
  return (
    <>
      <Row label="…creator's share" value={SOL(split.creator)} />
      <Row label="…platform's share" value={SOL(split.platform)} />
      <Notice short="Creator's share can go to the platform">
        If the creator&apos;s wallet holds too little SOL to receive its share, that share goes to the platform instead.
      </Notice>
    </>
  );
}

/**
 * The rest of a review (owner, 2026-12-15: text "absolutely minimized, or a drop down"). In view: what leaves the
 * wallet, what comes back at least, the price, who is paid, and every warning. One press away: the addresses the
 * program fixes, the fee's parts, where a rent goes. Every row stays in the DOM, so a review built again is still
 * compared line by line (reviewLines.ts), and the held button lights only the rows in view (HoldButton).
 */
const More = ({ children }: { children: ReactNode }) => (
  <FinePrint summary="Every detail" testId="tx-review-more">
    {children}
  </FinePrint>
);

/** One warning or notice: its few words in view, the whole of it one press away. A line that is already short stays whole. */
function Folded({ lines, tone = 'warn' }: { lines: readonly string[]; tone?: 'info' | 'warn' }) {
  return (
    <>
      {lines.map((n, i) => (
        <Notice key={`${i}:${n}`} tone={tone} short={shortCheckLine(n) ?? shortLine(n) ?? undefined}>
          {n}
        </Notice>
      ))}
    </>
  );
}

/** What LPs earn and what the venue keeps of every trade: in view on a review that puts money in (owner, 2026-10-09). */
const EachTradeRow = ({ config }: { config: LpSummary['config'] }) =>
  config ? <Row label="Each trade pays" value={`LPs ${Number(feeSplit(config).lpKeepsPct.toFixed(3))}%, the venue ${Number(feeSplit(config).venueTakesPct.toFixed(3))}%`} mono={false} /> : <Row label="Each trade pays" value="not read" mono={false} />;

/** Takes `never`, so a summary kind with no rows below does not compile. */
function noRowsFor(_summary: never): null {
  return null;
}

export function SummaryRows({
  summary,
  decimals,
  display,
  coinName,
}: {
  summary: TxSummary;
  /** A coin's own ticker, from its check (a range position's reward coin); names a coin off the site's list. */
  coinName?: (mint: string) => string | null;
  /** The launch mint's decimals, when read. `null` shows raw base units, never an assumed 9. */
  decimals: number | null;
  display: (s: string, max: number) => string;
}) {
  const tok = (v: bigint, d: number | null = decimals, up = false) => {
    const f = formatTokenAmount(v, d, undefined, { up });
    return f.isBaseUnits ? `${f.text} (base units)` : f.text;
  };
  switch (summary.kind) {
    case 'create':
      return (
        <>
          <Row label="Name" value={display(summary.name, 32)} mono={false} />
          <Row label="Symbol" value={display(summary.symbol, 10)} />
          <Row label="Details link" value={summary.uri} />
          <Row label="Token address (mint)" value={summary.mint.toBase58()} />
          <Row label="Creator (you)" value={summary.creator.toBase58()} />
          <Row label="Decimals" value={String(summary.decimals)} />
          {summary.openingBuy ? (
            <>
              <Row label="Your opening buy: you pay" value={`${formatSol(summary.openingBuy.quote.lamportsIn, 4, { up: true })} SOL`} />
              <Row
                label={`…of which opening fee (${feePercent(summary.openingBuy.quote.feeBps)})`}
                value={`${formatSol(summary.openingBuy.quote.feeLamports, 4, { up: true })} SOL`}
              />
              <Row label="You receive exactly" value={tok(summary.openingBuy.minTokensOut, 6)} />
            </>
          ) : (
            <Row label="Opening buy" value="none" mono={false} />
          )}
          <CreateReserveRows summary={summary} />
          <CreatePlantRows plant={summary.plant} />
        </>
      );
    case 'buy':
      return (
        <>
          <Row label="Token address (mint)" value={summary.mint.toBase58()} />
          {summary.fillsCurve && (
            <Notice tone="warn" short={`Fills the curve: at most ${formatSol(summary.maxLamportsIn, 4, { up: true })} SOL is taken`}>
              This buy fills the curve, so this transaction can take at most {`${formatSol(summary.maxLamportsIn, 4, { up: true })} SOL`} of the{' '}
              {SOL(summary.requestedLamports)} you entered. The rest never leaves your wallet.
            </Notice>
          )}
          <Row label="You pay (at most)" value={`${formatSol(summary.maxLamportsIn, 4, { up: true })} SOL`} />
          <Row label={`…of which fee (${feePercent(summary.quote.feeBps)})`} value={`${formatSol(summary.quote.feeLamports, 4, { up: true })} SOL`} />
          <FeeSplitRows split={summary.feeSplit} />
          <Row label="You receive (quoted)" value={tok(summary.quote.tokensOut)} />
          <Row label="You receive at least" value={tok(summary.minTokensOut)} />
          <ImpactRows bps={summary.priceImpactBps} />
        </>
      );
    case 'sell':
      return (
        <>
          <Row label="Token address (mint)" value={summary.mint.toBase58()} />
          <Row label="You sell" value={tok(summary.tokensIn, decimals, true)} />
          <Row label="You receive (quoted)" value={SOL(summary.quote.lamportsOut)} />
          <Row label="Trade fee" value={`${formatSol(summary.quote.feeLamports, 4, { up: true })} SOL`} />
          <FeeSplitRows split={summary.feeSplit} />
          <Row label="You receive at least" value={SOL(summary.minLamportsOut)} />
          <ImpactRows bps={summary.priceImpactBps} />
        </>
      );
    case 'migrate':
      return (
        <>
          <Row label="Token address (mint)" value={summary.mint.toBase58()} />
          <Row label="Pool it opens" value={summary.pool.toBase58()} />
          <Notice short="Anyone can do this; you pay only the fees below">
            Finishing graduation moves the curve&apos;s SOL and unsold tokens into the pool and burns the pool&apos;s
            LP tokens. Anyone can do it. You pay the transaction fees shown below. The rent for the accounts it opens
            for you is paid back to you inside the same transaction.
          </Notice>
        </>
      );
    case 'pool-buy':
    case 'pool-sell': {
      const buying = summary.kind === 'pool-buy';
      return (
        <>
          <Row label="Token address (mint)" value={summary.mint.toBase58()} />
          <Row label="You pay" value={buying ? `${formatSol(summary.amountIn, 4, { up: true })} SOL` : tok(summary.amountIn, decimals, true)} />
          <Row label="You receive (quoted)" value={buying ? tok(summary.quote.outAmount) : SOL(summary.quote.outAmount)} />
          <Row label="You receive at least" value={buying ? tok(summary.minimumAmountOut) : SOL(summary.minimumAmountOut)} />
          <Row
            label="Pool fee (inside what you pay)"
            value={buying ? `${formatSol(summary.quote.result.tradeFee, 4, { up: true })} SOL` : tok(summary.quote.result.tradeFee, decimals, true)}
          />
          <PoolCreatorFeeRow quote={summary.quote} buying={buying} sol={(v) => `${formatSol(v, 4, { up: true })} SOL`} tok={(v) => tok(v, decimals, true)} />
          <ImpactRows bps={fractionToBps(summary.quote.priceImpact)} />
          <More>
          <Row label="Pool" value={summary.pool.toBase58()} />
          <Notice>
            {buying
              ? 'Your SOL is wrapped into a token account for the swap'
              : 'The pool pays out wrapped SOL'}
            {summary.unwrapsWsol
              ? ', and that account is closed at the end, so you get plain SOL back.'
              : '. You already had a wrapped SOL account, so it is left open with its balance.'}
          </Notice>
          </More>
        </>
      );
    }
    case 'venue-swap':
      return <VenueSwapRows summary={summary} />;
    case 'split-swap':
      return <SplitSwapRows summary={summary} />;
    case 'lp-deposit':
      return <LpDepositRows summary={summary} />;
    case 'lp-withdraw':
      return <LpWithdrawRows summary={summary} />;
    case 'lp-create':
      return <LpCreateRows summary={summary} />;
    case 'range-open':
    case 'range-remove':
    case 'range-close':
      return <RangeRows summary={summary} coinName={coinName} />;
    case 'range-create':
      return <RangeCreateRows summary={summary} />;
    case 'range-swap':
      return <RangeSwapRows summary={summary} />;
    default:
      // A new kind of transaction is a compile error here until it has rows.
      return noRowsFor(summary);
  }
}

/**
 * The platform reserve a new launch pays in its own create transaction, and the
 * rent the creator pays for the treasury's token account. Every value comes from
 * the prepared transaction: the recipient is global.fee_recipient as read from
 * chain, the amount is what the test run had to show arriving, and the rent was
 * read from the cluster. "A multisig" only when the recipient is the known vault.
 */
function CreateReserveRows({ summary }: { summary: Extract<TxSummary, { kind: 'create' }> }) {
  const r = summary.platformReserve;
  const rent = summary.treasuryAccountRent;
  const rentText =
    rent > 0n ? `${formatSol(rent, 9)} SOL (rent, read from the network just now)` : 'nothing: it already exists';
  if (!r) {
    return (
      <>
        <Row label="Platform reserve" value="none: the platform receives no tokens from this launch" mono={false} />
        <Row label="You pay for the treasury's token account" value={rentText} mono={false} />
      </>
    );
  }
  const treasury = describeTreasury(r.recipient);
  const amount = `${formatTokenAmount(r.amount, 6).text} (${bpsPercent(r.bps)} of the supply)`;
  return (
    <>
      <Row label="Platform reserve, paid in this transaction" value={amount} />
      <Row label="Sent to (platform treasury)" value={r.recipient.toBase58()} />
      <Row label="Into its token account" value={r.treasuryToken.toBase58()} />
      <Row label="You pay for that token account" value={rentText} mono={false} />
      <Notice short={treasury.multisig ? 'The treasury can sell its part at any time' : 'Treasury not confirmed as a multisig; it can sell its part'}>
        When this token is created, the platform receives {bpsPercent(r.bps)} of the supply, sent to {treasury.name}.
        {treasury.multisig
          ? ''
          : " This page cannot confirm that account is a multisig: it is not the platform's known Squads vault."}{' '}
        The program does not stop the treasury selling those tokens, including while the curve is live.
      </Notice>
    </>
  );
}

// ── liquidity ────────────────────────────────────────────────────────────────
// Every value below comes from the prepared transaction: the maxima and minima are
// decoded from its bytes, the amounts were worked out from the read it was built
// on. A row never falls back to a value the panel was typed into.

type LpSummary = Extract<TxSummary, { kind: 'lp-deposit' | 'lp-withdraw' }>;
/** Any liquidity summary: each one names the pool's pairing coin (`quote`). */
type AnyLpSummary = Extract<TxSummary, { kind: 'lp-deposit' | 'lp-withdraw' | 'lp-create' }>;
const isLpSummary = (s: TxSummary): s is AnyLpSummary => s.kind === 'lp-deposit' || s.kind === 'lp-withdraw' || s.kind === 'lp-create';

// A bound the program enforces, or a count of pool shares, is printed to its last
// digit: rounding "at most" down, or "you get" either way, would misstate it.
const solExact = (l: bigint) => `${formatSol(l, 9)} SOL`;
const unitsExact = (v: bigint, d: number) => tokenText(v, d, d);
/**
 * An amount of a pool's pairing coin, in that coin's own decimals: "about" (the page's
 * usual rounding) and exact (to the last digit). SOL is `SOL` / `solExact`, to the
 * character; USDC and BAYLA are printed with their own 6 decimals and symbol.
 */
const coinAbout = (v: bigint, q: QuoteCoin, up = false) => (q.native ? `${formatSol(v, 4, { up })} SOL` : `${formatTokenAmount(v, q.decimals, 4, { up }).text} ${q.symbol}`);
const coinExact = (v: bigint, q: QuoteCoin) => (q.native ? solExact(v) : `${formatTokenAmount(v, q.decimals, q.decimals).text} ${q.symbol}`);

function poolKindText(s: Pick<LpSummary, 'origin' | 'config'>): string {
  switch (s.origin) {
    case 'launch-pool':
      return 'Launch pool: opened by the launch program at graduation';
    case 'standard':
      return s.config ? `Standard address for fee tier ${s.config.index}` : 'Standard address for its fee tier';
    case 'other':
      return 'Its own address';
  }
}

/**
 * The pool's tier and what a trade on the pool costs: the trade fee, plus the creator fee
 * when the pool's own switch is on (`enableCreatorFee`, read with the pool while preparing).
 * Two whole phrases: a phone breaks the row between them, never before its last word. Also
 * the Open a pool form's own row (CreatePoolPanel.tsx).
 */
export function FeeTierValue({ config, enableCreatorFee }: { config: LpSummary['config']; enableCreatorFee: boolean }) {
  if (!config) return <>not read</>;
  return (
    <>
      <span className="inline-block">
        Tier {config.index}: traders pay {tradeCostText(config, enableCreatorFee)};
      </span>{' '}
      {/* What LPs keep and what the venue takes, together (owner, 2026-10-09: it stays in view). */}
      <span className="inline-block">
        LPs keep {feeSplit(config).lpKeepsPct.toFixed(3)}% of each trade, the venue {feeSplit(config).venueTakesPct.toFixed(3)}%
      </span>
    </>
  );
}

/** A share of the pool, said as a percentage; a real share that rounds to nothing says so. */
function shareText(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return 'none';
  return pct < 0.01 ? '<0.01%' : `${pct.toFixed(2)}%`;
}

/**
 * A price further than 3% from what it was checked against (poolHealth.ts
 * `PRICE_TOLERANCE`; a test pins the two together). It no longer stops a deposit or an
 * opening, so the price row must not read as a check that passed: it says so in words.
 */
const OFF_PRICE = 'That is off by more than 3%.';

/** What a pool's price was checked against, as the review's price row says it. A Record, so a new reference must say. */
const CHECKED_AGAINST: Readonly<Record<PriceReference, string>> = {
  outside: 'the outside price (Jupiter), read just now',
  'own-average': 'its own average over the last 30 minutes',
  'launch-pool': 'the launch pool’s price, read just now',
};

function priceText(p: Extract<TxSummary, { kind: 'lp-deposit' }>['price']): string {
  switch (p.state) {
    case 'agrees': {
      const d = (Math.abs(p.diff) * 100).toFixed(1);
      return p.against === 'own-average' ? `${d}% from ${CHECKED_AGAINST[p.against]}` : `${d}% ${p.diff >= 0 ? 'above' : 'below'} ${CHECKED_AGAINST[p.against]}`;
    }
    case 'disagrees': {
      const gap = `${(Math.abs(p.diff) * 100).toFixed(1)}% ${p.diff >= 0 ? 'above' : 'below'}`;
      return `${gap} ${CHECKED_AGAINST[p.against]}. ${OFF_PRICE}`;
    }
    case 'no-trades-yet':
      return 'nobody has traded since the launch program opened it';
    case 'too-new':
    case 'reserves-moved':
    case 'too-quiet':
      // A launch pool with no route whose own record proves nothing: built for, with a warning.
      return `not checked against anything: ${NOTHING_WHY[p.state]}`;
    case 'empty-pool':
      return 'not checked: the pool is empty';
    case 'no-market':
      // The token's. When it is the pairing coin Jupiter has no price for, `pricedText` says so, with the coin's name.
      return 'not checked against anything: Jupiter has no market price for this token';
    case 'skipped':
    case 'unread':
      return `not checked (${p.detail})`;
  }
}

/**
 * Who Jupiter has no price for when it ANSWERED "no route": the token, or the pool's
 * pairing coin (owner ruling 2026-10-07). With the coin the token HAS a price, so the row
 * names the coin and never says "this token". The words are poolHealth.ts
 * `noPriceClause`'s, and a test pins the two together.
 */
const noPriceClause = (of: 'token' | 'coin', q: QuoteCoin) =>
  of === 'coin' ? `Jupiter has no price for ${q.symbol} right now` : 'Jupiter has no market price for this token';

/** `priceText` for a pool whose pairing coin is known: the one answer that must name the coin does. */
function pricedText(p: Extract<TxSummary, { kind: 'lp-deposit' }>['price'], q: QuoteCoin): string {
  return p.state === 'no-market' && p.of === 'coin' ? `not checked against anything: ${noPriceClause('coin', q)}` : priceText(p);
}

type PriceGap = NonNullable<Extract<TxSummary, { kind: 'lp-deposit' }>['priceGap']>;
/**
 * What a price that is off is estimated to cost at the amounts going in, in the pool's
 * OWN coin and that coin's decimals (the builder gives base units of the coin, never
 * lamports for a USDC or BAYLA pool). An estimate that could not be worked out is said
 * as that, never shown as 0.
 */
const gapCostText = (g: PriceGap, q: QuoteCoin) =>
  g.lossQuote === null ? 'could not be worked out' : `up to about ${coinExact(g.lossQuote, q)} of what you put in`;

/**
 * A range review whose fee tier is not the agreed split: where the venue's cut goes, said
 * first, in bold, above every row (owner, 2026-10-10). It is one of the review's OWN lines,
 * not a warning: any change to it, numbers included, shows the review again before signing.
 */
function rangeVenueFirst(s: TxSummary): RangeVenueEarns | null {
  if (s.kind !== 'range-open' && s.kind !== 'range-remove' && s.kind !== 'range-close' && s.kind !== 'range-create' && s.kind !== 'range-swap') return null;
  const venue = rangeVenueEarns(s.poolLine, s.poolLine.feeCeiling);
  return venue.elsewhere ? venue : null;
}

function VenueFirst({ id, venue }: { id: string; venue: RangeVenueEarns }) {
  const wallets = venue.wallets.map((w) => `${w.label}: ${w.address}`).join('. ');
  return (
    <div id={id} data-testid="tx-review-venue-elsewhere">
      <Notice tone="bad">
        <strong>{venue.where}</strong>
        {wallets && ` ${wallets}.`}
      </Notice>
    </div>
  );
}

/**
 * What the builder says must be read before this is signed (`summary.warnings`: a price
 * that is off and what it may cost, no market price, a copied name, a freezable token;
 * a range opening's `warnings`: its own price check).
 * Only adding and opening carry any. A removal never does: nothing here may give someone
 * a reason to wait before taking their money out.
 *
 * What the pool's pairing coin itself adds to the risks (quotes.ts `risk`: Circle can
 * freeze a pool's USDC account) is one of them, said last. It was a plain notice far down
 * the rows, so a clean USDC review had no warnings box and its heading was described by
 * nothing: someone moving by keyboard reached Sign without hearing it (review, 2026-10-04).
 * Here it is read out when the review opens, like a token its creator can freeze. It is
 * said once: the rows below do not repeat it.
 */
function reviewWarnings(s: TxSummary): string[] {
  if (s.kind === 'range-open' || s.kind === 'range-create') return s.poolLine.quote.risk ? [...s.warnings, s.poolLine.quote.risk] : s.warnings;
  if (s.kind !== 'lp-deposit' && s.kind !== 'lp-create') return [];
  return s.quote.risk ? [...s.warnings, s.quote.risk] : s.warnings;
}

/**
 * The warnings, first on the review, above every row: on a phone the review is two screens
 * long, and a warning at the foot of it is read after the decision is made. The review's
 * heading is described by them, so a screen reader says them when the review opens.
 */
function ReviewWarnings({ id, warnings }: { id: string; warnings: string[] }) {
  return (
    <div id={id} data-testid="tx-review-warnings" data-review-line="warning">
      <Folded lines={warnings} />
    </div>
  );
}

/** A token's own transfer fee (lp/transferFee.ts): the token keeps it, never the pool or the venue. */
const TRANSFER_FEE_LABEL = 'The token’s own transfer fee';
const KEPT_BY_TOKEN = 'kept by the token for its fee collector, not by the pool or this site';

/** The pool's own facts, in "Every detail": the token's address stays in view. */
function LpPoolRows({ summary }: { summary: LpSummary }) {
  return (
    <>
      <Row label="Pool" value={summary.pool.toBase58()} />
      <Row label="Pool kind" value={poolKindText(summary)} mono={false} />
      <Row label="Paired with" value={summary.quote.symbol} mono={false} />
    </>
  );
}

function LpDepositRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'lp-deposit' }> }) {
  const tok = (v: bigint, up = false) => tokenText(v, s.tokenDecimals, undefined, up);
  const q = s.quote;
  const limited =
    s.limitedByBalance === 'token'
      ? ' (all the tokens you have)'
      : s.limitedByBalance === 'quote'
        ? q.native ? ' (all the SOL you can spend)' : ` (all the ${q.symbol} you have)`
        : '';
  const unused = s.max.quote > s.quoted.quote ? s.max.quote - s.quoted.quote : 0n;
  return (
    <>
      <Row label="Token (mint)" value={s.tokenMint.toBase58()} />
      <Row label="You put in about" value={`${coinAbout(s.quoted.quote, q)} and ${tok(s.quoted.token)} tokens`} mono={false} />
      <Row label="At most" value={`${coinExact(s.max.quote, q)} and ${unitsExact(s.max.token, s.tokenDecimals)} tokens${limited}`} mono={false} />
      {s.transferFee && (
        <Row
          label={TRANSFER_FEE_LABEL}
          value={`about ${tok(s.transferFee.kept, true)} tokens of what you put in (${s.transferFee.rate}), ${KEPT_BY_TOKEN}; the pool gets the rest`}
          mono={false}
        />
      )}
      {s.restart ? (
        <LpRestartRows summary={s} restart={s.restart} />
      ) : (
        <Row label="You get" value={`${unitsExact(s.lpAmount, s.lpDecimals)} pool shares, exactly`} mono={false} />
      )}
      <Row label="Your share of the pool" value={`${shareText(s.sharePct.before)} → ${shareText(s.sharePct.after)}`} />
      {!s.restart && <Row label="Price check" value={pricedText(s.price, q)} mono={false} line="market" />}
      {s.priceGap && <Row label="Estimated cost of that gap" value={gapCostText(s.priceGap, q)} mono={false} line="market" />}
      <EachTradeRow config={s.config} />
      <TokenWarnings warnings={s.tokenWarnings} />
      <Folded lines={s.notices} />
      <More>
      <LpPoolRows summary={s} />
      <Row label="Fee tier" value={<FeeTierValue config={s.config} enableCreatorFee={s.enableCreatorFee} />} mono={false} />
      <Row label="Pool fee to add" value="none" mono={false} />
      <Notice>
        {!q.native
          ? `Your ${q.symbol} is spent straight from your own ${q.symbol} account. Nothing is wrapped, and what the pool does not use never leaves that account.`
          : s.unwrapsWsol
            ? 'Your SOL is wrapped into a token account for the deposit, and the account is closed at the end, so anything not used comes back as plain SOL.'
            : `You already hold ${formatSol(s.wsolHeldBefore, 9)} wrapped SOL. None of it is spent. Up to ${solExact(unused)} of this deposit that the pool does not use stays in that account as wrapped SOL; your wallet app can unwrap it.`}
      </Notice>
      </More>
    </>
  );
}

/**
 * A restart's own rows (restart.ts): the price the pool is set to, what tops it up and stays
 * in it for good, the shares kept, and the check-back that undoes everything if the pool was
 * moved first. Every amount but the top-up's worth is decoded from the bytes.
 */
function LpRestartRows({ summary: s, restart: r }: { summary: Extract<TxSummary, { kind: 'lp-deposit' }>; restart: NonNullable<Extract<TxSummary, { kind: 'lp-deposit' }>['restart']> }) {
  const q = s.quote;
  const shares = (v: bigint) => unitsExact(v, s.lpDecimals);
  return (
    <>
      <Row label="Restarts at" value={`${pricePerToken(r.perToken, q)}, Jupiter’s price read just now`} mono={false} line="market" />
      <Row
        label="Also goes in, for good"
        value={`${coinExact(r.topUp.quote, q)} and ${unitsExact(r.topUp.token, s.tokenDecimals)} tokens (${worthText(coinAbout(r.costQuote, q, true))}), to set the pool to that price. They stay in the pool, and you cannot take them back out.`}
        mono={false}
      />
      <Row label="You get" value={`${shares(r.keep)} pool shares, exactly`} mono={false} />
      <Row
        label="Check-back"
        value={`${shares(r.checkLp)} pool shares come straight back out, as at least ${coinExact(r.checkMin.quote, q)} and ${unitsExact(r.checkMin.token, s.tokenDecimals)} tokens. If the pool changed by more than your tolerance before this runs, it fails and nothing goes in.`}
        mono={false}
      />
    </>
  );
}

function LpWithdrawRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'lp-withdraw' }> }) {
  const tok = (v: bigint) => tokenText(v, s.tokenDecimals);
  const shares = (v: bigint) => unitsExact(v, s.lpDecimals);
  const ofYours = sharePercent(s.lpAmount, s.heldBefore);
  const q = s.quote;
  return (
    <>
      {s.claim && <Notice short="Only the fees come out; your stake stays in">Just enough of your shares to pay out the fees they earned. The rest stay in the pool.</Notice>}
      {s.all && <Notice>This is all of your share in this pool.</Notice>}
      <Row label="You get about" value={`${coinAbout(s.quoted.quote, q)} and ${tok(s.quoted.token)} tokens`} mono={false} />
      <Row label="You get at least" value={`${coinExact(s.min.quote, q)} and ${unitsExact(s.min.token, s.tokenDecimals)} tokens`} mono={false} />
      {s.transferFee && (
        <Row
          label={TRANSFER_FEE_LABEL}
          value={`about ${tokenText(s.transferFee.kept, s.tokenDecimals, undefined, true)} tokens more of what the pool pays out (${s.transferFee.rate}), ${KEPT_BY_TOKEN}; the amounts above are after it`}
          mono={false}
        />
      )}
      <Folded lines={s.notices} />
      <More>
      <Row label="Token (mint)" value={s.tokenMint.toBase58()} />
      <Row label="Pool shares you give back" value={`${shares(s.lpAmount)}${ofYours ? ` (${ofYours} of yours)` : ''}`} mono={false} />
      <Row label="You keep" value={s.keep > 0n ? `${shares(s.keep)} pool shares` : 'none in this pool'} mono={false} />
      <LpPoolRows summary={s} />
      <Row
        words
        label="The tokens arrive in"
        value={`${s.tokenAccount.toBase58()}${
          s.tokenAccountRent > 0n
            ? ` (opened for you; its deposit of ${solExact(s.tokenAccountRent)} stays in that account)`
            : ''
        }`}
      />
      {/* The coin decides which row this is, not the account: a USDC pool never says "The SOL arrives", even when its summary names no account. */}
      {q.native ? (
        <Row label="The SOL arrives" value={s.unwrapsWsol ? 'as plain SOL' : 'as wrapped SOL in the account you already hold'} mono={false} />
      ) : s.quoteAccount ? (
        <Row
          words
          label={`The ${q.symbol} arrives in`}
          value={`${s.quoteAccount.address.toBase58()}${
            s.quoteAccount.rent > 0n ? ` (opened for you; its deposit of ${solExact(s.quoteAccount.rent)} stays in that account)` : ''
          }`}
        />
      ) : (
        <Row label={`The ${q.symbol} arrives in`} value={`your own ${q.symbol} account (its address was not read)`} mono={false} />
      )}
      <Row label="Pool fee to take out" value="none" mono={false} />
      </More>
    </>
  );
}

/** What a live mint authority allows, said once more where a pool is about to be opened. */
const mintAuthorityLine = (q: QuoteCoin) => `Whoever holds that mint authority can make new tokens at any time and sell them into your pool for its ${q.symbol}.`;

/**
 * The opening price against the market, from the fresh check made while preparing. An
 * opening is built when that check agrees, and also when the price is off or there is no
 * market price at all (owner ruling 2026-10-04). Neither of those two is a check that
 * passed, and the row says which it is.
 */
function openingPriceText(p: Extract<TxSummary, { kind: 'lp-create' }>['price'], q: QuoteCoin): string {
  if ((p.state === 'agrees' || p.state === 'disagrees') && p.against === 'outside') {
    const d = (Math.abs(p.diff) * 100).toFixed(1);
    const line = `1 token = ${formatSolPrice(p.pool)} ${q.symbol}, ${d}% ${p.diff >= 0 ? 'above' : 'below'} the market`;
    return p.state === 'disagrees' ? `${line}. ${OFF_PRICE}` : line;
  }
  // The opening price is still said: with no market, it is the only price there is. It
  // names what has no price: the token, or the coin the pool is paired with.
  if (p.state === 'no-market') {
    return `1 token = ${formatSolPrice(p.pool)} ${q.symbol}. No market price${p.of === 'coin' ? ` in ${q.symbol}` : ''}: you set it`;
  }
  return pricedText(p, q);
}

/** The token's own warnings, each in its few words. Opening a pool adds what a mint authority can do to it. */
function TokenWarnings({ warnings, mintLine }: { warnings: Extract<TxSummary, { kind: 'lp-create' }>['tokenWarnings']; mintLine?: string }) {
  return (
    <>
      {warnings.map((w) => (
        <Notice key={w.code} tone="warn" short={shortTokenWarning(w.code) ?? shortLine(w.text) ?? undefined}>
          {w.text}
          {w.code === 'mint-authority' && mintLine ? ` ${mintLine}` : ''}
        </Notice>
      ))}
    </>
  );
}

/** Opening a pool. Every value from the prepared transaction: the amounts from its bytes, the fee and rents as read while preparing. */
function LpCreateRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'lp-create' }> }) {
  const tok = (v: bigint) => tokenText(v, s.tokenDecimals);
  const shares = (v: bigint) => unitsExact(v, s.lpDecimals);
  // The pool's share count less what the opener gets: the program's locked part.
  const lockedShares = s.supply - s.lpAmount;
  const pct = s.supply > 0n ? Number((s.lpAmount * 1_000_000n) / s.supply) / 10_000 : 0;
  const q = s.quote;
  const cost = s.createFee + s.rents.neverRefunded + s.rents.lpAccount + s.nameRecord.rent + s.nameRecord.metaplexFee;
  return (
    <>
      {/* Sentences break only between words (mono={false}); only an address row breaks anywhere.
          The token's own address heads the form this review is in, and is in Every detail too. */}
      <Row label="You put in" value={`${coinExact(s.put.quote, q)} and ${unitsExact(s.put.token, s.tokenDecimals)} tokens`} mono={false} />
      {s.transferFee && (
        <Row
          label={TRANSFER_FEE_LABEL}
          value={`${unitsExact(s.transferFee.kept, s.tokenDecimals)} of those tokens (${s.transferFee.rate}), ${KEPT_BY_TOKEN}; the pool starts with ${unitsExact(s.put.token - s.transferFee.kept, s.tokenDecimals)}`}
          mono={false}
        />
      )}
      <Row label="Opening price" value={openingPriceText(s.price, q)} mono={false} line="market" />
      {s.priceGap && <Row label="Estimated cost of that gap" value={gapCostText(s.priceGap, q)} mono={false} line="market" />}
      {/* The one part that can come back (the share account's deposit) is its own row in Every detail. */}
      <Row label="Costs to open" value={`${formatSol(cost, 4, { up: true })} SOL, not refundable`} mono={false} />
      <Row label="Your share of the pool" value={shareText(pct)} mono={false} />
      <EachTradeRow config={s.config} />
      <TokenWarnings warnings={s.tokenWarnings} mintLine={mintAuthorityLine(q)} />
      <Folded lines={s.notices} />
      {s.origin === 'other' && (
        <Notice tone="warn" short="Your wallet will show a second signature">
          Your wallet will show that this transaction needs a second signature. That is the new pool&apos;s own address: this
          page signs it after you, then forgets the key.
        </Notice>
      )}
      <More>
      <Row label="Token (mint)" value={s.tokenMint.toBase58()} />
      <Row label="Pool" value={s.pool.toBase58()} />
      {(s.price.state === 'agrees' || s.price.state === 'disagrees') && s.price.against === 'outside' && (
        <Row label="Market price" value={`${formatSolPrice(s.price.reference)} ${q.symbol} (Jupiter, read just now)`} mono={false} line="market" />
      )}
      <Row
        label="Pool kind"
        value={
          s.origin === 'standard'
            ? 'Standard address for fee tier 1'
            : 'Its own address: the standard address is taken, so this pool gets a new address made in this browser'
        }
        mono={false}
      />
      <Row label="Paired with" value={q.symbol} mono={false} />
      {/* Opened with cp-swap's `initialize`, which switches the new pool's creator fee off. */}
      <Row label="Fee tier" value={<FeeTierValue config={s.config} enableCreatorFee={CREATOR_FEE_SWITCH.publicOpen} />} mono={false} />
      <Row label="Opens for trading" value="At once (one second after it lands)" mono={false} />
      <Row
        label="Fee to open the pool"
        value={`${solExact(s.createFee)}, to the team's vault, not refundable`}
        mono={false}
      />
      <Row label="Fee account of the team's vault" value={s.feeReceiver.toBase58()} />
      <Row label="Account deposits that never come back" value={solExact(s.rents.neverRefunded)} mono={false} />
      <Row
        label="Name record of the pool share"
        value={`${solExact(s.nameRecord.rent + s.nameRecord.metaplexFee)}, never returned (${solExact(s.nameRecord.metaplexFee)} is Metaplex's fee)`}
        mono={false}
      />
      <Row label="Your pool-share account" value={`${solExact(s.rents.lpAccount)}, back if you close it later`} mono={false} />
      <Row label="You get" value={`${shares(s.lpAmount)} pool shares`} mono={false} />
      <Row
        label="Locked in the pool forever"
        value={`${shares(lockedShares)} pool shares, worth about ${coinAbout(s.locked.quote, q)} and ${tok(s.locked.token)} tokens`}
        mono={false}
      />
      {!q.native ? (
        <Notice>The fee to open, the account deposits and the name record are paid in SOL.</Notice>
      ) : (
        !s.unwrapsWsol && <Notice>You already hold {formatSol(s.wsolHeldBefore, 9)} wrapped SOL. None of it is spent.</Notice>
      )}
      </More>
    </>
  );
}

/**
 * How a venue swap's payout compares with what the aggregator was seen to pay while
 * preparing. "No route" is the aggregator's own answer; an aggregator that could not be
 * asked is said as that, never as having no route.
 */
function venueRouteText(s: Extract<TxSummary, { kind: 'venue-swap' }>): string {
  return routeText(s.aggregator, s.quoted.outAmount);
}

type AggregatorSeen = Extract<TxSummary, { kind: 'venue-swap' }>['aggregator'];

/** The same comparison for any of our pools: `out` is what that pool's swap was quoted to pay. */
function routeText(a: AggregatorSeen, out: bigint): string {
  if (a.kind === 'no-route') return 'Jupiter has no route for this trade, so this pool is the only route';
  if (a.kind === 'unreachable') return 'Jupiter could not be asked just now, so this trade was not compared with it';
  if (a.kind === 'refused') {
    const failed = `its transaction for this trade failed its test run${a.earlier ? ' at your last press' : ''}, so it could not be sent`;
    // By how much, against what THIS swap pays. A pool that has caught up since is not "more".
    const quotedMore = a.out <= out
      ? `Jupiter quoted no more than this pool pays, and ${failed}`
      : `Jupiter quoted ${edgePercent(Number(a.out - out) / Number(out))} more, but ${failed}`;
    // A refusal this press could not test again is said as that, and its cause is said when it gave one.
    return [quotedMore, ...(a.earlier ? ['It could not be checked again just now'] : []), ...(a.why ? [a.why] : [])].join('. ');
  }
  if (a.kind === 'unchecked') {
    const why = 'its transaction for this trade could not be test-run on our side, so it was not sent';
    return a.out <= out
      ? `Jupiter quoted no more than this pool pays, and ${why}`
      : `Jupiter quoted ${edgePercent(Number(a.out - out) / Number(out))} more, but ${why}`;
  }
  const beside = a.when === 'now' ? 'Jupiter quoted just now' : 'the last quote Jupiter gave (it could not be asked again just now)';
  if (out === a.out) return `the same as ${beside}, so the trade stays here`;
  return `${edgePercent(Number(out - a.out) / Number(a.out))} more than ${beside}`;
}

/**
 * A swap in one of our pools from the swap page. The amounts are decoded from the
 * transaction; the pool, its tier and its pairing coin are from the read it was built on.
 * A token that is itself a pairing coin (BAYLA in a BAYLA and SOL pool) is named; any
 * other is "tokens", beside its mint.
 */
function VenueSwapRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'venue-swap' }> }) {
  const q = s.coin;
  const tokenName = quoteCoin(s.tokenMint.toBase58())?.symbol ?? 'tokens';
  const tok = (v: bigint, exact = false) => `${exact ? unitsExact(v, s.tokenDecimals) : tokenText(v, s.tokenDecimals)} ${tokenName}`;
  const coin = (v: bigint, exact = false) => (exact ? coinExact(v, q) : coinAbout(v, q));
  const [pay, get] = s.paysCoin ? [coin, tok] : [tok, coin];
  // A fee, or the token's own cut, is paid or taken out: rounded up at the last digit shown.
  const tokUp = (v: bigint) => `${tokenText(v, s.tokenDecimals, undefined, true)} ${tokenName}`;
  const coinUp = (v: bigint) => coinAbout(v, q, true);
  return (
    <>
      <Row label="Token (mint)" value={s.tokenMint.toBase58()} />
      <Row label="You pay" value={pay(s.amountIn, true)} />
      <Row label="You receive (quoted)" value={get(s.quoted.outAmount)} />
      <Row label="You receive at least" value={get(s.minimumAmountOut, true)} />
      {s.transferFee && (
        <Row
          label={TRANSFER_FEE_LABEL}
          value={
            s.paysCoin
              ? `${tokUp(s.transferFee.kept)} of what the pool pays out (${s.transferFee.rate}), ${KEPT_BY_TOKEN}; what you receive is after it`
              : `${tokUp(s.transferFee.kept)} of what you pay (${s.transferFee.rate}), ${KEPT_BY_TOKEN}; the pool trades the rest`
          }
          mono={false}
        />
      )}
      <Row label="Pool fee (inside what you pay)" value={`${(s.paysCoin ? coinUp : tokUp)(s.quoted.result.tradeFee)} (${feeRateText(s.config.tradeFeeRate)})`} />
      <PoolCreatorFeeRow quote={s.quoted} buying={s.paysCoin} sol={coinUp} tok={tokUp} />
      {/* Measured against the pool's price before the trade, so the pool fee is inside it. */}
      <ImpactRows bps={fractionToBps(s.quoted.priceImpact)} label="Price impact (pool fee included)" />
      <Row label="Compared with Jupiter" value={venueRouteText(s)} mono={false} line="market" />
      <Folded lines={s.notices} />
      <More>
      <Row label="Pool" value={s.pool.toBase58()} />
      <Row label="Pool kind" value={poolKindText(s)} mono={false} />
      <Row label="Paired with" value={q.symbol} mono={false} />
      <Notice>
        {!q.native
          ? s.paysCoin
            ? `Your ${q.symbol} is spent straight from your own ${q.symbol} account. Nothing is wrapped.`
            : `The ${q.symbol} is paid straight into your own ${q.symbol} account. Nothing is wrapped.`
          : `${s.paysCoin ? 'Your SOL is wrapped into a token account for the swap' : 'The pool pays out wrapped SOL'}${
              s.unwrapsWsol
                ? ', and that account is closed at the end, so you get plain SOL back.'
                : '. You already had a wrapped SOL account, so it is left open with its balance.'
            }`}
      </Notice>
      </More>
    </>
  );
}

/**
 * One order cut between one of our pools and Jupiter, in one transaction. Each part's
 * amounts are decoded from the transaction; the comparison is with what each venue quoted
 * for the whole order just before it was built. Both parts fill, or neither does.
 */
function SplitSwapRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'split-swap' }> }) {
  const o = s.own;
  const a = s.aggregator;
  const q = o.coin;
  const tokenName = quoteCoin(o.tokenMint.toBase58())?.symbol ?? 'tokens';
  const tok = (v: bigint, exact = false) => `${exact ? unitsExact(v, o.tokenDecimals) : tokenText(v, o.tokenDecimals)} ${tokenName}`;
  const coin = (v: bigint, exact = false) => (exact ? coinExact(v, q) : coinAbout(v, q));
  const [pay, get] = o.paysCoin ? [coin, tok] : [tok, coin];
  const tokUp = (v: bigint) => `${tokenText(v, o.tokenDecimals, undefined, true)} ${tokenName}`;
  const coinUp = (v: bigint) => coinAbout(v, q, true);
  const amountIn = o.amountIn + a.amountIn;
  const quoted = o.quoted.outAmount + a.quotedOut;
  const more = (than: bigint) => (than > 0n && quoted > than ? edgePercent(Number(quoted - than) / Number(than)) : null);
  const thanOwn = more(s.ownOnly);
  const thanJupiter = more(s.aggregatorOnly);
  // Our best range pool, which takes no part in a split: as the form showed it, when one quoted.
  const thanRange = s.rangeOnly > 0n ? more(s.rangeOnly) : null;
  const range = s.rangeOnly > 0n ? `. ${thanRange ? `${thanRange} more` : 'More'} than all in our range pool, as the form showed it` : '';
  return (
    <>
      <Row label="Route" value={`Split: ${splitShares(o.amountIn, a.amountIn)[0]} in our pool, ${splitShares(o.amountIn, a.amountIn)[1]} through ${a.label}`} mono={false} />
      <Row label="Token (mint)" value={o.tokenMint.toBase58()} />
      <Row label="You pay" value={pay(amountIn, true)} />
      <Row label="You receive (quoted)" value={get(quoted)} />
      <Row label="You receive at least" value={get(o.minimumAmountOut + a.minimumAmountOut, true)} />
      <Row
        label="Compared with one route"
        value={`${thanOwn ? `${thanOwn} more than all in our pool` : 'more than all in our pool'}, and ${thanJupiter ? `${thanJupiter} more than all through ${a.label}` : `more than all through ${a.label}`}, as each quoted just before this was built${range}`}
        mono={false}
        line="market"
      />
      <Row
        label={`${a.label}: site fee`}
        value={a.feeBps > 0 ? `${bpsPercent(BigInt(a.feeBps))} of this part, to the venue's own fee account; what you receive is after it` : 'None on this pair'}
        mono={false}
      />
      <Folded lines={s.notices} />
      <More>
      <Row label="Paired with" value={q.symbol} mono={false} />
      <Row label="Our pool" value={o.pool.toBase58()} />
      <Row label="Our pool: you pay" value={pay(o.amountIn, true)} />
      <Row label="Our pool: you receive at least" value={get(o.minimumAmountOut, true)} />
      <Row label="Our pool: pool fee (inside what you pay)" value={`${(o.paysCoin ? coinUp : tokUp)(o.quoted.result.tradeFee)} (${feeRateText(o.config.tradeFeeRate)})`} />
      <PoolCreatorFeeRow quote={o.quoted} buying={o.paysCoin} sol={coinUp} tok={tokUp} />
      <Row label={`${a.label}: you pay`} value={pay(a.amountIn, true)} />
      <Row label={`${a.label}: you receive at least`} value={get(a.minimumAmountOut, true)} />
      {a.via.length > 0 && <Row label={`${a.label}: through`} value={a.via.join(', ')} mono={false} />}
      <Notice>Both parts are in one transaction: if either would pay less than its floor, neither fills, and only the network fee is spent.</Notice>
      {/* What the route opens hangs on the chain when it runs (submit.ts): tested again, and what is left said. */}
      <Notice>
        After your wallet signs, the test is run once more just before sending, and if it no longer matches this screen, nothing is sent. Between that test and the network running it (a few seconds), only each part&apos;s floor still holds.
      </Notice>
      <Notice>
        {!q.native
          ? o.paysCoin
            ? `Your ${q.symbol} is spent straight from your own ${q.symbol} account. Nothing is wrapped.`
            : `The ${q.symbol} is paid straight into your own ${q.symbol} account. Nothing is wrapped.`
          : `${o.paysCoin ? 'Your SOL is wrapped into a token account for both parts' : 'Both parts pay out wrapped SOL'}${
              s.unwrapsWsol
                ? ', and that account is closed at the end, so you get plain SOL back.'
                : '. You already had a wrapped SOL account, so it is left open with its balance.'
            }`}
      </Notice>
      </More>
    </>
  );
}

/**
 * A swap in one of our range pools from the swap page. The amounts are decoded from the
 * transaction; the pool and its fee tier are from the read it was built on. The fee and
 * the venue's share of it are the tier's, said with their basis.
 */
function RangeSwapRows({ summary: s }: { summary: Extract<TxSummary, { kind: 'range-swap' }> }) {
  const l = s.poolLine;
  const q = l.quote;
  const venue = rangeVenueEarns(l);
  const tokenName = quoteCoin(l.tokenMint.toBase58())?.symbol ?? 'tokens';
  const tok = (v: bigint, exact = false) => `${exact ? unitsExact(v, l.tokenDecimals) : tokenText(v, l.tokenDecimals)} ${tokenName}`;
  const coin = (v: bigint, exact = false) => (exact ? coinExact(v, q) : coinAbout(v, q));
  const [pay, get] = s.paysCoin ? [coin, tok] : [tok, coin];
  return (
    <>
      <Row label="Token (mint)" value={l.tokenMint.toBase58()} />
      <Row label="Paired with" value={q.symbol} mono={false} />
      <Row label="You pay" value={pay(s.amountIn, true)} />
      <Row label="You receive (quoted)" value={get(s.quotedOut)} />
      <Row label="You receive at least" value={get(s.minimumAmountOut, true)} />
      {/* The pool's fee_on says which side the fee comes out of for this direction. */}
      <Row
        label={s.feeOnInput ? 'Pool fee (inside what you pay)' : 'Pool fee (taken before it reaches you)'}
        value={`${perMillionPercent(l.tradeFeeRate)} of ${s.feeOnInput ? 'what you pay' : 'what the pool pays out, taken before it reaches you'}. The positions your trade passes through share what the venue does not keep: it keeps ${venue.cut}, read from the pool's fee tier.`}
        mono={false}
      />
      {/* Anything but the agreed split is said once, in bold, at the top of the review. */}
      {!venue.elsewhere && <Notice>{venue.where}</Notice>}
      <Row label="Price bands it may cross" value={String(s.bandsCrossed)} mono={false} />
      <Row label="Compared with Jupiter" value={routeText(s.aggregator, s.quotedOut)} mono={false} line="market" />
      <Folded lines={s.notices} />
      <More>
      <Row label="Range pool" value={l.pool.toBase58()} />
      <Notice>
        {!q.native
          ? s.paysCoin
            ? `Your ${q.symbol} is spent straight from your own ${q.symbol} account. Nothing is wrapped.`
            : `The ${q.symbol} is paid straight into your own ${q.symbol} account. Nothing is wrapped.`
          : `${s.paysCoin ? 'Your SOL is wrapped into a token account for the swap' : 'The pool pays out wrapped SOL'}${
              s.unwrapsWsol
                ? ', and that account is closed at the end, so you get plain SOL back.'
                : '. You already had a wrapped SOL account, so it is left open with its balance.'
            }`}
      </Notice>
      </More>
    </>
  );
}

/**
 * The plant this create pays (island ruling 2), read back out of the transaction itself:
 * half burned, half to the island's Workshop, both from the creator's own $BAYLA account.
 */
function CreatePlantRows({ plant }: { plant: Extract<TxSummary, { kind: 'create' }>['plant'] }) {
  const bayla = (v: bigint) => `${baylaText(v)} $BAYLA`;
  return (
    <>
      <Row label="Plant, in this transaction" value={bayla(plant.total)} mono={false} />
      <Row label="Burned" value={bayla(plant.burned)} mono={false} />
      <Row label="To the island's Workshop" value={bayla(plant.toWorkshop)} mono={false} />
      <Row label="Into its $BAYLA account" value={plant.workshopAccount.toBase58()} />
      <Row label="From your $BAYLA account" value={plant.from.toBase58()} />
    </>
  );
}

/**
 * One test-run token change, in words for whose it is and for what this kind of
 * transaction does with it. The plant's are always in $BAYLA; a pool's own pairing coin
 * is in that coin's decimals; every other account is in its own mint's decimals when the
 * builder knew them.
 */
function deltaRow(t: PreparedTx['simulated']['tokenDeltas'][number], prepared: PreparedTx, decimals: number | null, coinName?: (mint: string) => string | null) {
  const summary = prepared.summary;
  const sign = t.delta < 0n ? '-' : '+';
  const amount = t.delta < 0n ? -t.delta : t.delta;
  if (t.role === 'workshop') return { label: TEST_RUN_LABEL.workshop, value: `${sign}${baylaText(amount)} $BAYLA` };
  if (summary.kind === 'create' && t.role !== 'treasury' && t.mint.equals(summary.plant.mint)) {
    return { label: 'Test run: your $BAYLA changes by', value: `${sign}${baylaText(amount)}` };
  }
  // The pool's own coin (USDC, BAYLA) is known by its mint, not by the watch list's tag, and
  // both its name and its decimals come from the summary's coin. So a wrong or missing tag
  // cannot call it wrapped SOL, and a token with 9 decimals cannot make 250 USDC read as 0.25.
  // A swap from the swap page names its pool's coin the same way.
  const poolCoin = isLpSummary(summary) ? summary.quote : summary.kind === 'venue-swap' ? summary.coin : summary.kind === 'split-swap' ? summary.own.coin : 'poolLine' in summary ? summary.poolLine.quote : null;
  const coin = poolCoin && !poolCoin.native && t.mint.toBase58() === poolCoin.mint ? poolCoin : null;
  if (coin) return { label: `Test run: your ${coin.symbol} changes by`, value: `${sign}${tokenText(amount, coin.decimals)}` };
  // A range take-out watches a reward's own account untagged: named by the reward's coin. A coin
  // off the site's list carries its whole address, so its name goes beside the amount, not in the label.
  if (!t.role && (summary.kind === 'range-remove' || summary.kind === 'range-close')) {
    const mint = t.mint.toBase58();
    const own = siteCoin(mint);
    const paid = `${sign}${tokenText(amount, t.decimals ?? null)}`;
    return own
      ? { label: `Test run: your ${own} changes by`, value: paid }
      : { label: 'Test run: your reward coin changes by', value: `${paid} ${rewardCoin(mint, coinName?.(mint))}`, words: true };
  }
  // A range pool's token, when it is one of the site's own coins: by its ticker.
  const ownTicker = t.role === 'token' && 'poolLine' in summary && t.mint.equals(summary.poolLine.tokenMint) ? tokenTicker(t.mint.toBase58()) : null;
  if (ownTicker) return { label: `Test run: your ${ownTicker} changes by`, value: `${sign}${tokenText(amount, t.decimals ?? decimals)}` };
  return { label: testRunLabel(prepared.kind, t.role ?? 'token'), value: `${sign}${tokenText(amount, t.decimals ?? decimals)}` };
}

/**
 * The pool creator's cut, when the pool charges one. cp-swap takes it on top of the
 * trade fee: from what you pay, or from what you receive, depending on the pool.
 */
export function PoolCreatorFeeRow({
  quote,
  buying,
  sol,
  tok,
}: {
  quote: { result: { creatorFee: bigint }; creatorFeeOnInput: boolean };
  buying: boolean;
  sol: (v: bigint) => string;
  tok: (v: bigint) => string;
}) {
  const fee = quote.result.creatorFee;
  if (fee <= 0n) return null;
  const onInput = quote.creatorFeeOnInput;
  // Buying pays SOL and receives tokens; selling the other way round.
  const inSol = onInput === buying;
  return (
    <Row
      label={onInput ? 'Creator fee (on top, from what you pay)' : 'Creator fee (taken from what you receive)'}
      value={inSol ? sol(fee) : tok(fee)}
    />
  );
}

/** What each watched account's test-run line is called. No role = the signer's token. */
const TEST_RUN_LABEL: Record<TokenRole, string> = {
  treasury: 'Test run: the platform treasury receives',
  workshop: "Test run: the island's Workshop receives",
  token: 'Test run: your tokens change by',
  wsol: 'Test run: your wrapped SOL changes by',
  // Only for an account tagged as a pairing coin that is not the pool's own coin, which no
  // builder makes. The pool's own coin is named by `deltaRow`: "your USDC changes by".
  quote: 'Test run: your pairing coin changes by',
  lp: 'Test run: your pool shares change by',
};

/** The test-run line for an account, said for what this kind of transaction does with it. */
function testRunLabel(kind: TxKind, role: TokenRole): string {
  // An opening's `treasury` account is the pool program's fee account, owned by the team's vault.
  if (kind === 'lp-create' && role === 'treasury') return "Test run: the team's vault gains, in SOL (the fee, plus any already there)";
  return TEST_RUN_LABEL[role];
}

/** What the one-time account rent line is called, per kind. A Record, so a new kind must say. */
const RENT_ROW_LABEL: Record<TxKind, string> = {
  create: "One-time account rent (your token, its curve and the curve's token account, the treasury's token account, any token account of yours)",
  buy: 'One-time account rent',
  sell: 'One-time account rent',
  migrate: 'One-time account rent',
  'pool-buy': 'One-time account rent',
  'pool-sell': 'One-time account rent',
  'venue-swap': 'One-time deposit for your new token account (it stays in that account)',
  'split-swap': 'One-time deposit for your new token account (it stays in that account)',
  'lp-deposit': 'One-time deposit for your new token account (it stays in that account)',
  'lp-withdraw': 'One-time deposit for your new token account (it stays in that account)',
  'lp-restart': 'One-time deposit for your new token account (it stays in that account)',
  'lp-create':
    "One-time deposits (only your share account's comes back)",
  'range-open': 'One-time deposits: your position and its NFT (back when you close it), and any new price band of the pool (never returned)',
  'range-remove': 'One-time deposit for a new token account of yours (it stays in that account)',
  'range-close': 'One-time deposit for a new token account of yours (it stays in that account)',
  'range-create':
    'One-time deposits: the new pool’s own accounts and its price bands (never returned), and your position and its NFT (back when you close it)',
  'range-swap': 'One-time deposit for your new token account (it stays in that account)',
};

/**
 * The rent line's label for this transaction. Taking liquidity out of a USDC or BAYLA pool
 * can open the coin's own account as well as the token's (a SOL pool never keeps a new
 * account for its SOL), so the line names every account its amount pays for.
 */
function rentRowLabel(prepared: PreparedTx): string {
  const s = prepared.summary;
  if (s.kind === 'lp-withdraw' && !s.quote.native && s.quoteAccount && s.quoteAccount.rent > 0n) {
    return s.tokenAccountRent > 0n
      ? `One-time deposits for your new token account and your new ${s.quote.symbol} account (each stays in its own account)`
      : `One-time deposit for your new ${s.quote.symbol} account (it stays in that account)`;
  }
  // A split: a venue on the aggregator's route may open an account for the wallet too. Its
  // deposit is in the line's amount, as the test run measured it.
  const theirs = (prepared.simulated.opened ?? []).reduce((n, o) => n + o.deposit, 0n);
  if (s.kind === 'split-swap' && theirs > 0n) {
    return prepared.fees.newAccountRentLamports > theirs
      ? `One-time deposits for your new token account and for a new account ${s.aggregator.label}'s part opens (each stays in its own account)`
      : `One-time deposit for a new account ${s.aggregator.label}'s part opens (it stays in that account)`;
  }
  return RENT_ROW_LABEL[prepared.kind];
}

export function FeeRows({ prepared, decimals, coinName }: { prepared: PreparedTx; decimals: number | null; coinName?: (mint: string) => string | null }) {
  const f = prepared.fees;
  const base = tradeLamports(prepared.summary);
  const share = base !== null && base > 0n ? sharePercent(f.priorityLamports, base) : null;
  // An opening's own "Costs to open" row is in view with the same figure: the test run's goes with the rest of it.
  const solChange = <Row label="Test run: your SOL changes by" value={signedSol(prepared.simulated.signerLamportsDelta)} line="fee" />;
  const folded = prepared.summary.kind === 'lp-create' && !prepared.summary.quote.native;
  return (
    <>
      {!folded && solChange}
      {!f.priorityFeeRead && (
        <Notice tone="warn" line="fee" short="No priority fee: it may land slowly">
          The current fee level could not be read, so no priority fee is added. It may take longer to land.
        </Notice>
      )}
      <FinePrint summary="Fees and the test run" testId="tx-review-fees">
      {folded && solChange}
      <Row label="Network fee" value={`${formatSol(f.baseLamports, 4, { up: true })} SOL`} line="fee" />
      <Row
        line="fee"
        label="Priority fee"
        value={
          !f.priorityFeeRead
            ? 'none added'
            : `${formatSol(f.priorityLamports, 4, { up: true })} SOL${share ? ` (${share} of this trade)` : ''}`
        }
      />
      {f.newAccountRentLamports > 0n && (
        <Row label={rentRowLabel(prepared)} value={solExact(f.newAccountRentLamports)} />
      )}
      {prepared.kind === 'create' && (
        <p className="text-white/40 text-[10px]">
          The token details account&apos;s rent and the token details program&apos;s own fee are not in that line. The
          test run below includes everything.
        </p>
      )}
      {prepared.simulated.tokenDeltas
        .filter((t) => t.delta !== 0n)
        .map((t) => (
          <Row key={t.account.toBase58()} {...deltaRow(t, prepared, decimals, coinName)} />
        ))}
      {(prepared.simulated.solDeltas ?? []).map((t) => (
        <Row
          key={t.account.toBase58()}
          label={t.account.equals(PLATFORM_TREASURY_VAULT) ? 'Test run: the team’s vault gains' : `Test run: ${t.account.toBase58()} gains`}
          value={signedSol(t.delta)}
          line="fee"
        />
      ))}
      </FinePrint>
    </>
  );
}

const TITLES: Record<PreparedTx['kind'], string> = {
  create: 'Review your launch',
  buy: 'Review your buy',
  sell: 'Review your sell',
  migrate: 'Review: finish graduation',
  'pool-buy': 'Review your pool buy',
  'pool-sell': 'Review your pool sell',
  'venue-swap': 'Review your swap',
  'split-swap': 'Review your split swap',
  'lp-deposit': 'Review: add liquidity',
  'lp-withdraw': 'Review: remove liquidity',
  'lp-create': 'Review: open a pool',
  'lp-restart': 'Review: restart this pool',
  'range-open': 'Review: open a range position',
  'range-remove': 'Review: take out of your range position',
  'range-close': 'Review: close your range position',
  'range-create': 'Review: open the pool and your position',
  'range-swap': 'Review your swap',
};

export function TxReview({
  prepared,
  decimals,
  display,
  extra,
  headingRef,
  coinName,
}: {
  prepared: PreparedTx;
  decimals: number | null;
  display: (s: string, max: number) => string;
  /** A coin's own ticker, from its check (a range position's reward coin); names a coin off the site's list. */
  coinName?: (mint: string) => string | null;
  /** Anything the kind needs on top, such as the create flow's public-forever list. */
  extra?: ReactNode;
  /** Focus lands here when the review appears. */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const warnings = reviewWarnings(prepared.summary);
  const warningsId = useId();
  const venue = rangeVenueFirst(prepared.summary);
  const venueId = useId();
  const describedBy = [venue ? venueId : null, warnings.length > 0 ? warningsId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-2" data-testid="tx-review">
      <h3 ref={headingRef} tabIndex={-1} aria-describedby={describedBy} className="text-white font-semibold text-[12px] outline-none">
        {prepared.summary.kind === 'lp-withdraw' && prepared.summary.claim
          ? 'Review: claim fees'
          : prepared.summary.kind === 'range-remove' && prepared.summary.percent === 0
            ? 'Review: collect'
            : TITLES[prepared.kind]}
      </h3>
      {venue && <VenueFirst id={venueId} venue={venue} />}
      {warnings.length > 0 && <ReviewWarnings id={warningsId} warnings={warnings} />}
      {extra}
      <SummaryRows summary={prepared.summary} decimals={decimals} display={display} coinName={coinName} />
      <div className="pt-2 space-y-1.5" style={DIVIDER}>
        <FeeRows prepared={prepared} decimals={prepared.kind === 'create' ? 6 : decimals} coinName={coinName} />
      </div>
      <Notice tone="good" short="Test run passed">
        Test run passed: the network ran this exact transaction without sending it.
      </Notice>
    </div>
  );
}

/** Beside the buttons: what a review that was built again says differently from the one being read. */
function ReviewChanged({ changed, boxRef }: { changed: NonNullable<ReviewState['replaced']>; boxRef: Ref<HTMLDivElement> }) {
  const k = changed.now.length;
  const g = changed.gone.length;
  const list = (items: string[]) => (
    <ul className="list-disc pl-4 space-y-0.5 [overflow-wrap:anywhere]">
      {items.map((line, i) => (
        <li key={`${i}:${line}`}>{line}</li>
      ))}
    </ul>
  );
  return (
    <div ref={boxRef} tabIndex={-1} role="alert" className="text-amber-300/90 space-y-1 outline-none" data-testid="tx-review-changed">
      {k === 0 && g === 0 ? (
        <p>Built again on fresh numbers, and it may not be the same: read it through again before you sign.</p>
      ) : (
        <>
          <p>
            Built again on fresh numbers.{' '}
            {k > 0
              ? `${k} ${k === 1 ? 'line reads' : 'lines read'} differently now:`
              : `${g === 1 ? 'This line is' : 'These lines are'} no longer on it:`}
          </p>
          {k > 0 && list(changed.now)}
          {k > 0 && g > 0 && <p>In place of:</p>}
          {g > 0 && list(changed.gone)}
          <p>Nothing else changed.</p>
        </>
      )}
    </div>
  );
}

/**
 * The line above the buttons: what Sign in wallet will do, or what it is doing. Taking
 * time to read is never a failure here (island, answer eighteen): a review read past its
 * blockhash is built again at the press, and only a change to what you would sign for
 * keeps the wallet shut.
 */
function signStatus(s: ReviewState): string {
  if (s.renewing) {
    return 'Getting fresh numbers. Your wallet opens unless something you would sign for has changed.';
  }
  if (s.checking) return 'Checking the network before your wallet opens…';
  if (s.expired) {
    return 'Your wallet did not open: the network moved on. Press again for fresh numbers.';
  }
  return 'Sign only if your wallet shows the same.';
}

/**
 * While the wallet is open on a transaction built again at the press: what a market, the
 * network's fees or the chain's clock moved since the review was read. Nothing else had changed.
 */
function MovedLines({ moved }: { moved: { now: string[]; gone: string[] } }) {
  const list = (items: string[]) => (
    <ul className="list-disc pl-4 space-y-0.5 [overflow-wrap:anywhere]">
      {items.map((line, i) => (
        <li key={`${i}:${line}`}>{line}</li>
      ))}
    </ul>
  );
  return (
    <div className="text-white/55 space-y-1" data-testid="tx-moved">
      <p>Fresh numbers: only these moved, with the market, the fees or the clock:</p>
      {moved.now.length > 0 && list(moved.now)}
      {moved.gone.length > 0 && <p>{moved.now.length > 0 ? 'In place of:' : 'No longer on it:'}</p>}
      {moved.gone.length > 0 && list(moved.gone)}
    </div>
  );
}

function SignatureRow({ signature }: { signature: string }) {
  return <Row label="Transaction signature" value={signature} />;
}

/** What a refused transaction cost: both fees are charged when the program refuses it. */
function feesSpentText(fees: PreparedTx['fees'] | null | undefined): string {
  if (!fees) return 'Nothing moved except the fees (the network fee and any priority fee).';
  const which = fees.priorityLamports > 0n ? 'the network fee and the priority fee' : 'the network fee';
  return `Nothing moved except the fees: ${solExact(fees.baseLamports + fees.priorityLamports)} (${which}).`;
}

/** What not to do while a sent transaction is unconfirmed: each kind's own risk in repeating it. */
function unknownLine(kind: TxKind | undefined): string {
  switch (kind) {
    case 'lp-withdraw':
      return 'It may still land. Taking liquidity out again now could take out more than you meant. Check again, or look it up on the explorer.';
    case 'lp-create':
      return 'It may still land. Opening a pool again now could open a second pool and pay the fee to open twice. Check again, or look it up on the explorer.';
    default:
      return 'It may still land. Sending again could make you pay twice. Check again, or look it up on the explorer.';
  }
}

/** The same risk in a few words, in view. */
function unknownShort(kind: TxKind | undefined): string {
  switch (kind) {
    case 'lp-withdraw':
      return 'It may still land: a second one could take out more';
    case 'lp-create':
      return 'It may still land: a second one could open two pools';
    default:
      return 'It may still land: a second one could pay twice';
  }
}

const EXPIRED_TEXT = 'Did not go through. Nothing was charged: it is safe to try again.';

const NOT_SENT_COPY: Record<NotSent['stage'], string> = {
  gate: 'Not sent. The launch door did not open for this wallet, so nothing was uploaded, built or signed.',
  build: 'Not sent. We could not build this transaction.',
  simulate: 'Not sent. A test run of this transaction was refused, so we did not ask your wallet to sign it.',
  sign: 'Not sent. Your wallet did not sign it.',
  send: 'Not sent. The network turned it away before running it.',
};
/** The same in a few words, in view: that nothing was sent, and what stopped it. */
const NOT_SENT_SHORT: Record<NotSent['stage'] | 'retry', string> = {
  gate: 'Not sent: the launch door did not open',
  build: 'Not sent: it could not be built',
  simulate: 'Not sent: its test run was refused',
  sign: 'Not sent: your wallet did not sign it',
  send: 'Not sent: the network turned it away',
  retry: 'Not sent: a check could not run. Try again',
};
/** A not-sent whose check could not run (NotSent.retry): no verdict on the transaction. */
const NOT_READ_COPY = 'Not sent. A check this transaction needs could not be run just now, so we did not ask your wallet to sign it. Asking again may work.';

export function TxOutcomeCard({
  outcome,
  explorerUrl,
  onRecheck,
  onReset,
  rechecking,
  boxRef,
  fees,
  checks = 0,
  kind,
  resetMeans,
  confirmedNext,
}: {
  outcome: TxOutcome;
  /** `null` when there is no signature to link. */
  explorerUrl: string | null;
  onRecheck: () => void;
  onReset: () => void;
  rechecking: boolean;
  /** Focus lands here when the outcome appears. */
  boxRef?: Ref<HTMLDivElement>;
  /** The fees the transaction carried, so a refusal can say what it cost. */
  fees?: PreparedTx['fees'] | null;
  /** How many times Check again has answered. */
  checks?: number;
  /** What the transaction was for, when known: taking liquidity out again has its own risk to name. */
  kind?: TxKind;
  /** Under "I checked my wallet: start over" on a sent, unconfirmed one: what that press does and does not do. */
  resetMeans?: string;
  /** Under "Done" on a confirmed one: what landed and where to go next, from a panel that says so. */
  confirmedNext?: ReactNode;
}) {
  // Every button here ends the outcome and the form is drawn where this card was: a double tap's
  // second tap must not press what slides under the finger (often Review, which builds again).
  const reset = () => { holdPress(); onReset(); };
  // Done is news; everything else needs the user to read it before acting.
  const a11y = {
    ref: boxRef,
    tabIndex: -1,
    role: outcome.status === 'confirmed' ? 'status' : 'alert',
    className: 'space-y-1.5 outline-none',
  } as const;
  switch (outcome.status) {
    case 'confirmed':
      return (
        <div {...a11y} data-testid="tx-outcome" data-status="confirmed">
          <Notice tone="good">Done. The network confirmed it.</Notice>
          {confirmedNext}
          <SignatureRow signature={outcome.signature} />
          {explorerUrl && <ExplorerLink href={explorerUrl} />}
          <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px] mt-1">
            Close
          </button>
        </div>
      );
    case 'reverted':
      return (
        <div {...a11y} data-testid="tx-outcome" data-status="reverted">
          <Notice tone="bad" short="It did not go through">
            It did not go through. The network ran it and the program refused it.
          </Notice>
          {outcome.message && <Folded tone="info" lines={[outcome.message]} />}
          <Notice>{feesSpentText(fees)}</Notice>
          <SignatureRow signature={outcome.signature} />
          {explorerUrl && <ExplorerLink href={explorerUrl} />}
          <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px] mt-1">
            Start over
          </button>
        </div>
      );
    case 'expired':
      return (
        <div {...a11y} data-testid="tx-outcome" data-status="expired">
          <Notice tone="warn">{EXPIRED_TEXT}</Notice>
          {outcome.signature && <SignatureRow signature={outcome.signature} />}
          <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px] mt-1">
            Start over
          </button>
        </div>
      );
    case 'unknown':
      if (outcome.signature) {
        // The alert (what this is, what not to do) is read once, when it appears. What
        // each check found goes in the status line under it, so a new answer is read
        // out on its own, and pressing Check again does not re-read the whole alert.
        const found = rechecking
          ? 'Checking the network…'
          : checks > 0
            ? `Check ${checks}: ${outcome.message}`
            : outcome.message;
        return (
          <div className="space-y-1.5" data-testid="tx-outcome" data-status="unknown">
            <div ref={boxRef} tabIndex={-1} role="alert" className="space-y-1.5 outline-none">
              <Notice tone="warn">Sent, not confirmed yet. Do not retry until you check.</Notice>
              <Notice short={unknownShort(kind)}>{unknownLine(kind)}</Notice>
              <SignatureRow signature={outcome.signature} />
              {explorerUrl && <ExplorerLink href={explorerUrl} />}
            </div>
            <p role="status" className="text-white/55" data-testid="tx-check-result">
              {found}
            </p>
            <button
              type="button"
              // Not `disabled`: a button switched off under the keyboard drops focus to
              // the page. It stays focusable and does nothing while a check runs.
              aria-disabled={rechecking || undefined}
              onClick={() => {
                if (!rechecking) onRecheck();
              }}
              className={`btn-primary min-h-[44px] w-full py-2 text-[12px] mt-1 ${rechecking ? 'opacity-60' : ''}`}
            >
              Check again
            </button>
            <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px]">
              I checked my wallet: start over
            </button>
            {resetMeans && <p className="text-white/55">{resetMeans}</p>}
          </div>
        );
      }
      return (
        <div {...a11y} data-testid="tx-outcome" data-status="unknown">
          <Notice tone="warn">We cannot tell whether this was sent.</Notice>
          <Folded tone="info" lines={[outcome.message]} />
          <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px] mt-1">
            I checked my wallet: start over
          </button>
        </div>
      );
    case 'not-sent':
      return (
        <div {...a11y} data-testid="tx-outcome" data-status="not-sent">
          <Notice tone="warn" short={NOT_SENT_SHORT[outcome.retry ? 'retry' : outcome.stage]}>
            {outcome.retry ? NOT_READ_COPY : NOT_SENT_COPY[outcome.stage]}
          </Notice>
          {outcome.message && <Folded tone="info" lines={[outcome.message]} />}
          <Notice>Nothing was charged.</Notice>
          <button type="button" onClick={reset} className="btn-secondary min-h-[44px] w-full py-2 text-[12px] mt-1">
            Start over
          </button>
        </div>
      );
  }
}

/**
 * The whole in-panel transaction flow: the building note, the review with its
 * Sign button, the waiting note, and the outcome. A panel renders this in place of
 * its form whenever the flow is not idle.
 */
export function TxFlowView({
  flow,
  api,
  cluster,
  decimals,
  signer,
  extraReview,
  preparingText,
  onOutcomeReset,
  resetMeans,
  afterConfirmed,
  coinName,
  signWhenReady = false,
  hold,
}: {
  flow: TxFlow;
  /**
   * THE HOLD (the island, answer forty §1; the owner's ruling 11-29: the hold goes on the button that opens the
   * wallet): Sign in wallet is held for one second, never tapped, with these words, and the review's rows light one
   * by one as it fills. Only a flow that passes it changes (the Buy sheet's own-pool buy); every other Sign is a tap.
   */
  hold?: { label: string; onPress?: (what: 'begin' | 'abort' | 'sent') => void };
  /**
   * One press (owner, 2026-11-19: "claiming yield from lps is 3 different clicks just to
   * harvest"): a review whose test run passed goes to the wallet with no Sign press, and
   * stays on screen beside the wallet. Only for a claim, where nothing is picked. A review
   * built again that reads differently still waits for Sign in wallet.
   */
  signWhenReady?: boolean;
  /** A coin's own ticker, from its check (a range position's reward coin); names a coin off the site's list. */
  coinName?: (mint: string) => string | null;
  /** `WriteApi` and `LpWriteApi` both satisfy it. */
  api: TxViewApi;
  cluster: SolanaCluster;
  decimals: number | null;
  /** `null` when no wallet that can sign is connected. */
  signer: TxSigner | null;
  extraReview?: ReactNode;
  /** What is happening while it builds, when that is more than building (the launch's upload request). */
  preparingText?: string;
  /** The outcome's own button, when a page does more than start over (the swap page also drops its hold). */
  onOutcomeReset?: () => void;
  /** Passed to TxOutcomeCard. */
  resetMeans?: string;
  /**
   * Opt-in: drawn under "Done" when the flow's transaction is confirmed, from what was
   * signed. Only a panel that passes it changes; every other confirmed card is as it was.
   */
  afterConfirmed?: (prepared: PreparedTx | null) => ReactNode;
}) {
  const s = flow.state;
  // One focus target per step. Moving focus both keeps keyboard users in place (the
  // form's button is gone) and makes a screen reader read the new step. Two reviews
  // are steps of their own: one that replaced the review being read (focus goes to
  // what reads differently, beside the buttons) and one whose Sign is switched off
  // (focus goes to the alert saying why; with Sign still on there is no such alert,
  // and focus stays where it is).
  const focusRef = useRef<HTMLElement | null>(null);
  const staleRef = useRef<HTMLParagraphElement | null>(null);
  const changedRef = useRef<HTMLDivElement | null>(null);
  const stepKey =
    s.step === 'outcome'
      ? `outcome:${s.outcome.status}`
      : s.step === 'review' && s.replaced
        ? `review:new:${s.replaced.n}`
        : s.step === 'review' && s.expired
          ? 'review:stale'
          : s.step;
  useEffect(() => {
    const target = stepKey === 'review:stale' ? staleRef : stepKey.startsWith('review:new:') ? changedRef : focusRef;
    target.current?.focus();
  }, [stepKey]);
  const setFocus = (el: HTMLElement | null) => {
    focusRef.current = el;
  };
  // The panel's `extraReview` is its own and does not come from the prepared
  // transaction, so the lines compared are the review's alone.
  const lines = (p: PreparedTx) => reviewLines(<TxReview prepared={p} decimals={decimals} display={api.meta.displaySafe} coinName={coinName} />);
  // One press: each build's first review goes to the wallet by itself, once.
  const signedBy = useRef<PreparedTx | null>(null);
  /** The review's rows, which a held Sign lights one by one. */
  const holdRows = useRef<HTMLDivElement | null>(null);
  /** Which held press is the latest, counted as each begins: an earlier one that ends late (Start over during its rebuild) settles nothing. */
  const heldPress = useRef(0);
  /** The held press whose answer is still out: settled as this review leaves the screen, which no later answer can reach. */
  const awaitingPress = useRef<number | null>(null);
  /** The latest `hold.onPress`, told as the review leaves (not bringIntoView's holdPress, which Cancel calls). */
  const holdOnPress = useRef(hold?.onPress);
  useEffect(() => {
    holdOnPress.current = hold?.onPress;
  });
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      if (awaitingPress.current !== null) holdOnPress.current?.('abort');
      awaitingPress.current = null;
    };
  }, []);
  const autoReview = signWhenReady && s.step === 'review' && !s.replaced && !s.expired && !s.checking && !s.renewing ? s.prepared : null;
  useEffect(() => {
    if (!autoReview || !signer || signedBy.current === autoReview) return;
    signedBy.current = autoReview;
    void flow.confirm(signer, lines);
  });
  if (s.step === 'idle') return null;
  if (s.step === 'preparing') {
    return (
      <p ref={setFocus} tabIndex={-1} role="status" className="text-white/55 outline-none">
        {preparingText ?? 'Building and test-running it…'}
      </p>
    );
  }
  if (s.step === 'review') {
    // Too old to sign, and its build may not run twice (the launch): only Start over is left.
    const dead = s.expired && !s.renewable;
    const working = s.checking || s.renewing;
    return (
      <div ref={holdRows} className="space-y-3">
        <TxReview
          prepared={s.prepared}
          decimals={decimals}
          display={api.meta.displaySafe}
          extra={extraReview}
          headingRef={setFocus}
          coinName={coinName}
        />
        {s.replaced && <ReviewChanged changed={s.replaced} boxRef={changedRef} />}
        {dead ? (
          <p ref={staleRef} tabIndex={-1} role="alert" className="text-amber-300/90 outline-none">
            This quote is too old to sign. Start over for a fresh one.
          </p>
        ) : signer === null ? (
          <Notice tone="warn">Connect a wallet that can sign to continue.</Notice>
        ) : (
          // One status line, changed in place so it is read out: the waits between Sign
          // and the wallet (the block height read, a stale review built again), and what
          // Sign will do on a review that is too old to sign as it is.
          <p role="status" className={s.expired ? 'text-amber-300/90' : 'text-white/40 text-[10px]'}>
            {signStatus(s)}
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-2">
          {hold ? (
            <div className="w-full">
              <HoldButton
                testId="tx-sign-hold"
                label={hold.label}
                disabled={dead || signer === null || working}
                lines={holdRows}
                onPress={(what) => {
                  if (what === 'begin') {
                    // An earlier press still unanswered (Start over during its rebuild) is settled first: this press pours its own.
                    if (awaitingPress.current !== null) hold.onPress?.('abort');
                    awaitingPress.current = null;
                    heldPress.current += 1;
                  }
                  hold.onPress?.(what);
                }}
                // A held press the wallet never saw (the review built again and shown, or too old to sign) ended with
                // nothing sent: said as a press let go early is, so what it started on screen settles (the floor's pour).
                onHeld={() => {
                  if (!signer) return undefined;
                  const mine = heldPress.current;
                  awaitingPress.current = mine;
                  return flow.confirm(signer, lines).then((reached) => {
                    if (awaitingPress.current === mine) awaitingPress.current = null;
                    if (!reached && shown.current && heldPress.current === mine) hold.onPress?.('abort');
                  });
                }}
                armedFor={signer ? signer.publicKey.toBase58() : null}
                className="btn-primary min-h-[48px] w-full py-2.5 text-[14px] font-bold disabled:opacity-60"
                style={{ borderRadius: 14 }}
              />
            </div>
          ) : (
          <button
            type="button"
            className={`btn-primary min-h-[44px] w-full py-2.5 text-[13px] disabled:opacity-60 ${working ? 'opacity-60' : ''}`}
            disabled={dead || signer === null}
            aria-disabled={working || undefined}
            onClick={() => signer && !working && flow.confirm(signer, lines)}
          >
            Sign in wallet
          </button>
          )}
          <button type="button" className="btn-secondary min-h-[44px] w-full py-2.5 text-[13px]" onClick={() => { holdPress(); flow.reset(); }}>
            {s.expired || s.renewing ? 'Start over' : 'Cancel'}
          </button>
        </div>
      </div>
    );
  }
  if (s.step === 'submitting') {
    const waiting = (
      <p ref={setFocus} tabIndex={-1} role="status" className="text-white/55 outline-none">
        {signWhenReady
          ? 'Approve it in your wallet if it matches what is below.'
          : 'Approve it in your wallet.'}
      </p>
    );
    // One press: the review was not read before the wallet opened, so it stays beside it.
    if (!s.moved && !signWhenReady) return waiting;
    return (
      <div className="space-y-2">
        {waiting}
        {s.moved && <MovedLines moved={s.moved} />}
        {signWhenReady && (
          <TxReview prepared={s.prepared} decimals={decimals} display={api.meta.displaySafe} extra={extraReview} coinName={coinName} />
        )}
      </div>
    );
  }
  if (s.step === 'sent') {
    const url = api.explorerTxUrl(s.signature, cluster);
    return (
      <div ref={setFocus} tabIndex={-1} role="status" className="space-y-1.5 outline-none" data-testid="tx-sent">
        <Notice>Sent. Confirming: up to two minutes.</Notice>
        <Notice tone="warn" short="Do not send it again">
          Do not send it again. If you leave or reload, this browser keeps a note of it, and the page checks it when you
          come back.
        </Notice>
        <SignatureRow signature={s.signature} />
        <ExplorerLink href={url} />
      </div>
    );
  }
  const sig = 'signature' in s.outcome ? s.outcome.signature : '';
  return (
    <TxOutcomeCard
      outcome={s.outcome}
      explorerUrl={sig ? api.explorerTxUrl(sig, cluster) : null}
      onRecheck={() => void flow.recheck()}
      onReset={onOutcomeReset ?? flow.reset}
      rechecking={s.rechecking}
      boxRef={setFocus}
      fees={s.prepared?.fees ?? null}
      checks={s.checks ?? 0}
      kind={s.prepared?.kind}
      resetMeans={resetMeans}
      confirmedNext={s.outcome.status === 'confirmed' && afterConfirmed ? afterConfirmed(s.prepared) : undefined}
    />
  );
}
