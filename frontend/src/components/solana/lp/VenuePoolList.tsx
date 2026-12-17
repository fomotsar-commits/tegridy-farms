import { useEffect, type Ref } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { JUPITER_SIZE_USD, LITTLE_MONEY_TEXT, byWorth, marketGap, offersRestart, pairSwapLink, poolTags, poolWorthUsd, refusesDeposits, shownPools, tokenDecimalsOf, type MarketPrices, type PoolListRead } from '../../../lib/solana/lp/poolList';
import { PRICE_TOLERANCE, poolPricePerToken } from '../../../lib/solana/lp/poolHealth';
import { FillWord } from '../../ui/FillWord';
import { quoteText, tokenText, turnedDiff, usdText } from '../../../lib/solana/lp/format';
import { pairLabel, siteNamed, tokenTicker } from '../../../lib/solana/lp/identity';
import { QUOTE_COINS_IN_TURN, searchedCoinsOr, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { everyPoolSearch, pricedInPools } from '../../../lib/solana/lp/pricedIn';
import { feeSplitText } from '../../../lib/solana/cpswap/venue';
import { publishFieldPools, setFieldHot, setFieldView, useFieldHot } from '../../../lib/solana/lp/fieldStore';
import { fieldPoolsOf } from '../../../lib/solana/lp/fieldPools';
import { waterLevel } from '../../dwg/tankFarm';
import { Card, Notice } from '../curve/ui';
import { CardArt } from '../../ui/CardArt';
import { CoinName } from '../../ui/CoinName';
import { Tell } from '../../ui/Tell';
import { FinePrint } from '../../ui/FinePrint';
import type { LpReaders } from './readers';
import { useLivePoolList } from './usePoolList';
import { useMarketPrices } from './useMarketPrices';
import { ArbitrageBoard } from './ArbitrageBoard';
import { PriceFlip } from './PriceFlip';
import { usePriceSide } from './priceSide';

/**
 * Every pool on the venue, listed before a token is picked, so nobody has to search one
 * token at a time to see what is here. Each row's View looks its token up in the finder,
 * where the pool's checks and its Add and Remove buttons are; its Add opens that pool's
 * form; its Swap opens the swap page on that pair. A row's tags are warnings from what
 * the list already read (poolList.ts `poolTags`), and one Jupiter price read for the
 * whole list (`readMarketPrices`) gives each pool's dollars and the price tags: nothing
 * is read per row. The same two reads feed the Arbitrage card above the list
 * (ArbitrageBoard.tsx), and both are read again by themselves while the tab is in view
 * (usePoolList.ts `useLivePoolList`).
 * When there are more pools than the index returns, the list says so and the finder's
 * search finds the rest.
 *
 * A list that could not be read says that, never "no pools". A reader without
 * `listPools` (every component test's fake) renders nothing.
 *
 * PRICED IN X (spec 2026-11-14, community quote coins): with `pricedIn`, the same card in the
 * same place lists only the pools priced in that coin, the oldest first (pricedIn.ts), under a
 * line naming the coin by its ticker and whole address, with its risk line, and an "Every pool"
 * link back to this full list, and says once how LPs and the venue earn: a row repeats it only
 * when its own pool's fee settings differ. It is the list already read, filtered here: nothing
 * more is read.
 */
export function VenuePoolList({
  readers,
  reloadKey = 0,
  onView,
  onAdd,
  sectionRef,
  pricedIn = null,
  onEveryPool,
}: {
  readers: LpReaders;
  reloadKey?: number;
  onView: (tokenMint: string) => void;
  /** A row's Add (the LP door): that pool's Add form in one press. Left out, rows have Swap and View only. */
  onAdd?: (tokenMint: string, pool: string, quoteMint: string) => void;
  /** Set by the section: "Add to another pool" after a withdrawal scrolls here and sends focus here. */
  sectionRef?: Ref<HTMLElement>;
  /** The pairing coin of a ?priced= link (pricedIn.ts `pricedInCoin`): list only the pools priced in it. Null: every pool. */
  pricedIn?: QuoteCoin | null;
  /** Pressed with "Every pool", before it goes there: the section drops the coin it holds. */
  onEveryPool?: () => void;
}) {
  const live = useLivePoolList(readers, reloadKey);
  const read = live.read;
  const market = useMarketPrices(readers, read?.kind === 'ok' ? read.list.pools : null);
  const { pathname, search } = useLocation();
  // The page's tank farm (components/dwg/PoolField.tsx) draws what this list shows, in its rows' order: on a
  // "Priced in X" link, that coin's pools alone, the oldest first (`listedPools`, which the rows read too).
  const usd = market.prices?.kind === 'ok' ? market.prices.usd : null;
  useEffect(() => {
    if (read?.kind !== 'ok') return;
    publishFieldPools(fieldPoolsOf(listedPools(shownPools(read.list.pools), usd, pricedIn), usd, read.list.safety));
  }, [read, usd, pricedIn]);
  useEffect(() => () => publishFieldPools(null), []);
  useEffect(() => setFieldView(onView), [onView]);
  if (!readers.listPools) return null;
  const title = pricedIn ? `Priced in ${pricedIn.symbol}` : 'All pools';
  return (
    <>
      {/* The list is the first card under the finder; the Arbitrage board, a trader's card, sits under it (answer twenty-seven, cut 4). */}
      <section ref={sectionRef} tabIndex={sectionRef ? -1 : undefined} className="outline-none" data-testid="lp-all-pools" data-priced-in={pricedIn?.symbol} aria-label={title}>
        <Card title={title} art={<CardArt pageId="solana-lp" idx={13} />} className="fx-solana-lp-b-band">
          {pricedIn && <PricedInCoin coin={pricedIn} everyPool={`${pathname}${everyPoolSearch(search)}`} onEveryPool={onEveryPool} />}
          {read === null ? (
            <p className="text-white/70 text-[13px]">Reading the pools from the chain…</p>
          ) : read.kind === 'unread' ? (
            <>
              <Notice tone="warn" short="Pools not read: search a token">
                Not read just now. That does not mean there are none: search a token above.
              </Notice>
              <FinePrint summary="Why">
                <p>{read.detail}</p>
              </FinePrint>
            </>
          ) : (
            <PoolRows list={read.list} prices={market.prices} onView={onView} onAdd={onAdd} pricedIn={pricedIn} />
          )}
          <FinePrint summary="How this list works">
            {pricedIn ? (
              <>
                <p>
                  Every pool here is priced in {pricedIn.symbol}. Our pool index names them, and each one is then read and checked on
                  chain. The oldest comes first, by when its trading opened. Past what the list can hold, a search finds the rest.{' '}
                  {pricedIn.symbol}’s own pools with {searchedCoinsOr(pricedIn.mint)} are priced in that coin, so the search above shows
                  them, not this list.
                </p>
                <p>
                  What LPs keep of every trade and what the venue takes is read from each pool’s own fee settings on chain; a pool whose
                  settings differ says its own. Both are paid in the coin the trader pays in: {pricedIn.symbol} on a buy, the token on a
                  sell. The dollars beside a pair are what the pool holds at Jupiter’s listed prices; a coin Jupiter does not price gets
                  none.
                </p>
              </>
            ) : (
              <>
                <p>
                  Our pool index names every pool on this venue, and each one is then read and checked on chain. Past what the
                  list can hold it shows the deepest, and a search finds the rest. The dollars beside a pair are what the pool holds at
                  Jupiter’s listed prices, the read the Arbitrage card below is stamped with; a coin Jupiter does not price gets none.
                </p>
                <p>
                  The pools with the most money in come first. A pool priced over {PRICE_TOLERANCE * 100}% below Jupiter is ranked by the coin it is
                  priced in, since anyone can print more of their own coin, and a coin Jupiter does not price is counted at the
                  pool’s own price. Until Jupiter’s prices are read, {QUOTE_COINS_IN_TURN}, the deepest of each first.
                </p>
              </>
            )}
            <p>
              Anyone can open a pool, at any price. View one to see its checks before adding to it. Swap opens the swap page on the pair.
              An empty pool, one nobody holds a share of, is left off when the same pair has a pool with money in it.
            </p>
            <p>
              A coin that is not one of ours shows the ticker it gives itself, with its whole address under it. Anyone can give a coin
              any ticker: one that copies the ticker of one of ours, or of SOL, USDC or USDT, reads “fake”. Only the address says which
              coin it is.
            </p>
            <p>
              The tags on a row come from what the list read. Trading off, Adding off and Removing off: the pool has that switched off. Frozen:
              a coin’s issuer froze one of the pool’s accounts, so nothing moves in or out. Price over {PRICE_TOLERANCE * 100}% above or
              below Jupiter: the pool’s price is that far from Jupiter’s market price, read once for the whole list. Adding at that price
              loses part of the deposit to the first trade that closes the gap. The pool’s card checks again with live quotes and gives
              the exact gap, which can differ by a few points on a thinly traded coin; what that trade makes, and for whom, is on the
              Arbitrage card below. Trading not open yet: its trading starts later,
              maybe years from now. Almost empty: it holds so little that anyone can move its price for next to nothing, so it takes no
              ordinary deposit here. When everyone has taken their money out of it and Jupiter prices both its coins, Restart adds to it
              at Jupiter’s price instead. Little money in pool: it holds {LITTLE_MONEY_TEXT} (a pool priced in an island coin never gets this tag). No
              trades yet, and No trades in 7 days: from the pool’s own trade record. Anything not read gives no tag, and a row with no tag is
              not a pool that passed: its full price check is on its card, when you View it.
            </p>
          </FinePrint>
        </Card>
      </section>
      <ArbitrageBoard live={live} prices={market} legQuote={readers.legQuote} />
    </>
  );
}

/**
 * The "Priced in X" line under the card's title: the coin by its ticker, a press that copies its
 * address, then its whole address (a ticker is a claim, the address is the coin), its risk line
 * when pairing with it adds one (quotes.ts `risk`), and the way back to every pool.
 */
function PricedInCoin({ coin, everyPool, onEveryPool }: { coin: QuoteCoin; everyPool: string; onEveryPool?: () => void }) {
  return (
    <div data-testid="lp-priced-in-coin" className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <CoinName name={coin.symbol} address={coin.mint} nameClassName="text-white text-[13px]" />
        <Link to={everyPool} onClick={onEveryPool} className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" data-fx-magnet="" data-fx-sheen="">
          Every pool
        </Link>
      </div>
      <p className="font-mono text-white/55 text-[11px] break-all">{coin.mint}</p>
      {coin.risk && <Notice tone="warn">{coin.risk}</Notice>}
    </div>
  );
}

/** What a pool's LPs keep of each trade and what the venue takes, from its own fee settings on chain. Null: not read. */
function earnText(view: PoolView): string | null {
  return view.config ? `${feeSplitText(view.config, view.snapshot.pool.enableCreatorFee)}.` : null;
}

/** The earn line most of the pools share, the oldest's on a tie: the "Priced in" list says it once. Null with none read. */
function sharedEarn(pools: readonly PoolView[]): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  for (const view of pools) {
    const text = earnText(view);
    if (text === null) continue;
    const n = (counts.get(text) ?? 0) + 1;
    counts.set(text, n);
    if (best === null || n > (counts.get(best) ?? 0)) best = text;
  }
  return best;
}

/** A row's own earn line: only where the list's shared line is not this pool's, and never quiet when it was not read. */
function ownEarn(view: PoolView, shared: string | null): string | null {
  const text = earnText(view);
  if (text === null) return 'This pool’s fee settings could not be read.';
  return text === shared ? null : text;
}

/**
 * The pools the list shows, in its rows' order, which the page's tank farm draws too. Most money in first once Jupiter's
 * prices are read (poolList.ts `byWorth`); until then, the order read. In every room alike: the room's own coin is no
 * longer pinned on top (owner, 2026-11-01: "Pure TVL order", over island answer twenty). Priced in X: that coin's pools
 * alone, the oldest first, whatever they hold (pricedIn.ts).
 */
function listedPools(read: readonly PoolView[], usd: ReadonlyMap<string, number> | null, pricedIn: QuoteCoin | null): readonly PoolView[] {
  return pricedIn ? pricedInPools(read, pricedIn) : usd ? byWorth(read, usd) : read;
}

function PoolRows({
  list,
  prices,
  onView,
  onAdd,
  pricedIn,
}: {
  list: Extract<PoolListRead, { kind: 'ok' }>['list'];
  prices: MarketPrices | null;
  onView: (tokenMint: string) => void;
  onAdd?: (tokenMint: string, pool: string, quoteMint: string) => void;
  pricedIn: QuoteCoin | null;
}) {
  const { unread, truncated, chainNow, safety } = list;
  // An empty pool whose pair has another with money in is left off (poolList.ts `emptyTwins`).
  const read = shownPools(list.pools);
  const usd = prices?.kind === 'ok' ? prices.usd : null;
  const pools = listedPools(read, usd, pricedIn);
  const named = pricedIn
    ? `Priced in ${pricedIn.symbol}: the oldest pool first`
    : usd
      ? 'All pools: the most money in first'
      : `All pools: ${QUOTE_COINS_IN_TURN}, the deepest of each first`;
  // How LPs and the venue earn, said once for the pools that share it; a row says its own only when it differs.
  const shared = pricedIn ? sharedEarn(pools) : null;
  return (
    <div className="space-y-3">
      {shared && (
        <p data-testid="lp-priced-in-earn" className="text-white/85 text-[12.5px] [overflow-wrap:anywhere]">
          {shared}
        </p>
      )}
      {pools.length === 0 &&
        unread === 0 &&
        !truncated &&
        (pricedIn ? <p data-testid="lp-priced-in-none">No pool is priced in {pricedIn.symbol} yet.</p> : <p data-testid="lp-all-pools-none">No pools yet.</p>)}
      {pools.length > 0 && usd && (
        <p data-testid="lp-fill-key" className="text-white/60 text-[12px]">
          Names fill to {usdText(JUPITER_SIZE_USD)}, about the size Jupiter looks for.
        </p>
      )}
      {pools.length > 0 && (
        // The rows arrive one after another as the list scrolls in; each tank fills as its row lands (fx-solana-lp-b.css).
        <ul className="space-y-2 fx-stagger fx-solana-lp-b-rows" aria-label={named}>
          {pools.map((view) => (
            <PoolRow
              key={view.address}
              view={view}
              safety={safety.get(view.tokenMint) ?? null}
              chainNow={chainNow}
              usd={usd}
              onView={onView}
              onAdd={onAdd}
              earn={pricedIn ? ownEarn(view, shared) : null}
            />
          ))}
        </ul>
      )}
      {/* No price tag on any row would otherwise read as every price agreeing. */}
      {pools.length > 0 && prices?.kind === 'unread' && (
        <Tell testId="lp-all-pools-prices-unread" tone="warn" short="Jupiter prices not read: no gaps marked">
          Jupiter’s prices could not be read just now, so no row is marked for a price gap.
        </Tell>
      )}
      {unread > 0 && <Notice tone="warn">{unread === 1 ? 'One more pool' : `${unread} more pools`} could not be read just now.</Notice>}
      {/* The index flags only that SOME coin had more pools than it holds, not which (pool-index.js `answerAll`): a coin's
          own flag is phase-2 work, so the "Priced in" list says one MAY be missing, never that there are more of its coin's. */}
      {truncated && (
        <Tell testId="lp-all-pools-truncated" tone="warn" short={pricedIn ? `A ${pricedIn.symbol} pool may be missing` : 'More pools than this list holds'}>
          {pricedIn
            ? `The pool index could not hold every pool, so one priced in ${pricedIn.symbol} may be missing. Search its token above.`
            : 'There are more pools than this list holds. Search a token above to find the rest.'}
        </Tell>
      )}
    </div>
  );
}

function PoolRow({
  view,
  safety,
  chainNow,
  usd,
  onView,
  onAdd,
  earn = null,
}: {
  view: PoolView;
  safety: TokenSafety | null;
  chainNow: bigint | null;
  /** Jupiter's prices for the list, or null while unread. */
  usd: ReadonlyMap<string, number> | null;
  onView: (tokenMint: string) => void;
  onAdd?: (tokenMint: string, pool: string, quoteMint: string) => void;
  /** How this pool's LPs and the venue earn, when the "Priced in" list's own line does not say it (`ownEarn`). */
  earn?: string | null;
}) {
  const side = usePriceSide();
  const tokenDecimals = tokenDecimalsOf(view);
  // Our coins and the pairing coins by the site's own name; any other coin by its own ticker (identity.ts).
  const symbol = tokenTicker(view.tokenMint, safety);
  const price = poolPricePerToken(view.snapshot, view.tokenMint, tokenDecimals, view.quote);
  const label = pairLabel(view, safety);
  // The gap is said the way round the row's price is (PriceFlip), as the pool's card says it.
  const gap = usd ? marketGap(view, usd) : null;
  const tags = poolTags(view, chainNow, gap !== null && side === 'coin' ? turnedDiff(gap) : gap);
  // What the pool holds in dollars, at Jupiter's listed prices: only when both coins have one, never $0.
  const worth = usd ? poolWorthUsd(view, usd) : null;
  // The row's level gauge, as its tank's water: only when its dollars were read.
  const level = waterLevel(worth);
  const refused = refusesDeposits(view, chainNow, safety);
  // Almost empty, and Jupiter prices both coins: its card restarts it at that price (restart.ts).
  const restart = refused && offersRestart(view, chainNow, safety, usd);
  const hot = useFieldHot() === view.address;
  return (
    <li
      data-testid="lp-all-pools-row"
      data-pool={view.address}
      data-hot={hot ? '' : undefined}
      onPointerEnter={() => setFieldHot(view.address)}
      onPointerLeave={() => setFieldHot(null)}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg px-3 py-2.5"
      style={{ background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.12)' }}
    >
      {/* Where the buttons do not fit beside 280px of text, they wrap below it: by the card's width, as the home's column is narrow on a desktop too. */}
      <div className="min-w-0 grow basis-[280px] space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          {/* The name fills toward the size Jupiter looks for (poolList.ts); with no dollars read it stands whole. */}
          <p className="text-white font-semibold text-[20px] leading-[1.2]" style={{ fontFamily: 'var(--font-family-heading)' }}>
            <FillWord text={label} level={worth === null ? null : worth / JUPITER_SIZE_USD} className="fillw-name" />
          </p>
          {worth !== null && (
            <span data-testid="lp-all-pools-worth" className="ml-auto text-white/85 text-[13px] font-semibold tabular-nums" title="In the pool, at Jupiter’s listed prices">
              {usdText(worth)}
            </span>
          )}
        </div>
        {/* Each coin's name copies its whole address (island answer twenty-four). */}
        <div className="flex flex-wrap gap-x-4">
          <CoinName name={symbol ?? 'Token'} address={view.tokenMint} />
          <CoinName name={view.quote.symbol} address={view.quote.mint} />
        </div>
        {/* Any other coin's ticker is its own claim, and a short address can be ground to collide: the whole address is said too. */}
        {!siteNamed(view.tokenMint) && <p className="font-mono text-white/55 text-[11px] break-all">{view.tokenMint}</p>}
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">
          Holds {quoteText(view.quoteReserve, view.quote)} and {tokenText(view.tokenReserve, tokenDecimals, symbol ?? 'tokens')}
        </p>
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">
          {price === null ? 'No price: one side is empty' : <PriceFlip perToken={price} quote={view.quote} unit={symbol ? { one: symbol, many: symbol } : { one: 'token', many: 'tokens' }} />}
        </p>
        {/* The pool card's own line (PoolCard.tsx lp-pool-split): how LPs earn and what the venue takes stays in view (owner, 2026-10-09). */}
        {earn && (
          <p data-testid="lp-all-pools-earn" className="text-white/85 text-[12.5px] [overflow-wrap:anywhere]">
            {earn}
          </p>
        )}
        {tags.length > 0 && (
          <ul className="flex flex-wrap gap-1.5 pt-1" aria-label={`${label}: warnings`}>
            {tags.map((t) => (
              <li
                key={t.text}
                data-testid="lp-all-pools-tag"
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  t.tone === 'bad' ? 'bg-rose-500/15 text-rose-300 border-rose-500/30' : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {t.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      {level !== null && (
        <span className="p01-gauge" aria-hidden="true">
          <i style={{ height: `${Math.round(level * 100)}%` }} />
        </span>
      )}
      {/* `relative`: painted above the price flip's press area, which reaches 14px below its line. */}
      <div className="relative flex gap-2">
        {onAdd && (
          // A pool that refuses deposits: switched off to the eye and to a screen reader, and still a press to its card, which says why.
          // One that can be restarted instead says so, and opens that form on its card.
          <button
            type="button"
            className={`${refused && !restart ? 'btn-secondary' : 'btn-primary'} min-h-[44px] px-4 text-[13px] aria-disabled:opacity-60`}
            aria-disabled={(refused && !restart) || undefined}
            aria-label={restart ? `Restart ${label} at the market price` : `Add to ${label}`}
            data-restart={restart ? '' : undefined}
            onClick={() => onAdd(view.tokenMint, view.address, view.quote.mint)}
          >
            {restart ? 'Restart' : 'Add'}
          </button>
        )}
        {/* The pair on the swap page, paying with the pool's coin to buy its token (owner, 2026-10-30: "go to that pair and swap"). */}
        <Link to={pairSwapLink(view)} className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center" data-testid="lp-all-pools-swap" aria-label={`Swap ${label}`} data-fx-magnet="">
          Swap
        </Link>
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" aria-label={`View ${label}`} onClick={() => onView(view.tokenMint)} data-fx-magnet="">
          View
        </button>
      </div>
    </li>
  );
}
