import type { CSSProperties, ReactNode } from 'react';
import { pourHues } from '../../../lib/pour/pourMath';
import { CoinDisc } from '../../pour/CoinDisc';
import { FinePrint } from '../../ui/FinePrint';
import { Row } from '../curve/ui';
import type { PoolHealth } from '../../../lib/solana/lp/poolHealth';
import type { PoolView } from '../../../lib/solana/lp/poolFinder';
import { shortPriceState } from '../../../lib/solana/lp/shortWords';
import { priceWarned, type PairFacts } from './offers';
import { coinAbout } from './panelKit';
import { coinArt } from '../../../lib/coinArt';

/** A tile's press: the whole tile. One with nothing to do is not a button. */
function Tile({
  symbol,
  picture,
  say,
  act,
  actMore,
  taken = false,
  warned = false,
  disabled,
  onPress,
}: {
  symbol: string;
  picture?: string | null;
  say: ReactNode;
  act?: string;
  /** The end of the press's name for a screen reader: which pool ("the SOL pool"). */
  actMore?: string;
  taken?: boolean;
  warned?: boolean;
  disabled?: boolean;
  onPress?: (from: HTMLButtonElement) => void;
}) {
  const p = {
    className: 'pair-tile',
    'data-coin': symbol,
    'data-taken': taken ? '' : undefined,
    'data-warned': warned ? '' : undefined,
    style: { '--hue': pourHues(symbol, symbol).a } as CSSProperties,
  };
  const inside = (
    <>
      <span className="pair-tile-name">
        {picture !== undefined && <CoinDisc symbol={symbol} logo={picture} />}
        {symbol}
      </span>
      <span className="pair-tile-foot">
        <span className="pair-tile-say">{say}</span>
        {act && (
          <span className="pair-tile-act">
            {act}
            {actMore && <span className="sr-only"> {actMore}</span>}
          </span>
        )}
      </span>
    </>
  );
  return onPress ? (
    <button type="button" {...p} disabled={disabled} onClick={(e) => onPress(e.currentTarget)}>
      {inside}
    </button>
  ) : (
    <div {...p}>{inside}</div>
  );
}

/**
 * The pair board (owner, 2026-12-15: the Open a pool card was four paragraphs): one tile a coin this token can
 * be paired with. A taken pair's tile has water in it, says what its pool holds and goes to that pool; a free
 * one is dry and opens the form on that coin. What each state means in full is the card's drop-down.
 * A tile says a coin by its ticker; every coin's whole address, and its pool's, is one press under them.
 */
export function PairBoard({
  pairs,
  healths,
  goes,
  cut,
  busy,
  onGo,
  onOpen,
  onAnother,
}: {
  pairs: readonly PairFacts[];
  healths: ReadonlyMap<string, PoolHealth>;
  /** The pools this card sends a visitor to (CreatePoolCard `addInstead`); any other is named without a press. */
  goes: ReadonlySet<string>;
  /** The pool list was cut: a coin with no pool read is "none found", never "free". */
  cut: boolean;
  busy: boolean;
  onGo: (pool: PoolView, from: HTMLButtonElement) => void;
  onOpen: (mint: string, from: HTMLButtonElement) => void;
  /** A coin by its address; left out, no tile for it. */
  onAnother?: (from: HTMLButtonElement) => void;
}) {
  const poolOf = (x: PairFacts) => (x.advice.kind !== 'none' ? x.advice.pool : (x.taken?.pool ?? null));
  return (
    <>
    <div className="pair-board" data-testid="lp-create-board">
      {pairs.map((x) => {
        const { coin } = x;
        const pool = poolOf(x);
        const face = { symbol: coin.symbol, picture: coinArt('solana', coin.mint) };
        if (pool) {
          const health = healths.get(pool.address);
          // A price that is off, or that was checked against nothing, is said on the tile itself: its Add is one press away.
          const off = health && priceWarned(health) ? shortPriceState(health.price, coin.symbol) : null;
          const go = goes.has(pool.address);
          return (
            <Tile
              key={coin.mint}
              {...face}
              taken
              warned={off !== null}
              say={off ?? coinAbout(pool.quoteReserve, coin)}
              act={go ? 'Add' : undefined}
              actMore={`to the ${coin.symbol} pool`}
              disabled={busy}
              onPress={go ? (from) => onGo(pool, from) : undefined}
            />
          );
        }
        return (
          <Tile
            key={coin.mint}
            {...face}
            say={x.hasPool ? 'None passes' : cut ? 'None found' : 'Free'}
            act="Open"
            actMore={`a ${coin.symbol} pool`}
            disabled={busy}
            onPress={(from) => onOpen(coin.mint, from)}
          />
        );
      })}
      {onAnother && <Tile symbol="Any coin" say="By its address" act="Open" actMore="a pool with any coin" disabled={busy} onPress={onAnother} />}
    </div>
    <FinePrint summary="Addresses" testId="lp-create-addresses">
      {pairs.map((x) => {
        const pool = poolOf(x);
        return (
          <div key={x.coin.mint}>
            <Row label={x.coin.symbol} value={x.coin.mint} />
            {pool && <Row label={`${x.coin.symbol} pool`} value={pool.address} />}
          </div>
        );
      })}
    </FinePrint>
    </>
  );
}
