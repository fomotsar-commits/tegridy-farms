import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { formatUnits } from 'viem';
import { CONNECT_ETHEREUM_WALLET } from '../../lib/copy';
import { CardArt } from '../ui/CardArt';
import { CoinName } from '../ui/CoinName';
import { FinePrint } from '../ui/FinePrint';
import { SheetCard } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';
import { waterLevel } from '../dwg/tankFarm';
import { publishFieldPools, setFieldHot, setFieldView, useFieldHot, type FieldPool } from '../../lib/solana/lp/fieldStore';
import type { LiquidityMode, LiquidityPick } from '../swap/LiquidityTab';
import type { VenuePairsRead } from '../../hooks/useVenuePairs';
import type { VenuePositionsRead } from '../../hooks/useVenuePositions';
import { dollars, pairPriceText, plainNumber, type PairSide, type PairView } from '../../lib/evm/pairView';
import { swapTokensFor } from '../../lib/tokenList';
import { getAddressUrl } from '../../lib/explorer';

/** One pool of the list, with what it holds in dollars (null: not read, never $0). */
export interface EvmPool extends PairView {
  readonly worth: number | null;
}

const sameAddress = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

/** The list as the page's tank farm draws it (components/dwg/PoolField.tsx), in its rows' order. */
function fieldPools(pools: readonly EvmPool[]): FieldPool[] {
  return pools.flatMap((p) =>
    p.pair.address
      ? [{ address: p.pair.address, tokenMint: p.pair.address, name: `${p.base.label}/${p.quote.label}`, usd: p.worth, stocked: !!p.base.amount && !!p.quote.amount }]
      : [],
  );
}

/**
 * Every pool in a network's own factories, as Solana's All pools draws them (components/solana/lp/VenuePoolList.tsx):
 * the same rows, the same tanks, Add, Swap and View. "No pools yet" only when the factories answered 0; a read that
 * did not land says so. A pool whose venue cut is off is listed, says it, and has no Add.
 */
export function EvmPoolList({
  chainId,
  name,
  read,
  pools,
  onPick,
  drawn = true,
}: {
  /** The page's drawing of tanks follows this list. Off in a module, whose page may have another network's. */
  drawn?: boolean;
  chainId: number;
  /** The network, as a person says it. */
  name: string;
  read: VenuePairsRead;
  pools: readonly EvmPool[];
  onPick: (p: LiquidityPick) => void;
}) {
  const listed = read.status === 'listed';
  // Nothing listed: the tanks go too, so one network's pools are never drawn under another's name.
  useEffect(() => {
    if (drawn) publishFieldPools(listed ? fieldPools(pools) : null);
  }, [drawn, listed, pools]);
  useEffect(() => (drawn ? () => publishFieldPools(null) : undefined), [drawn]);
  // A press on a tank opens the form on its pool, as its row's Add does.
  useEffect(
    () =>
      !drawn ? undefined : setFieldView((address) => {
        const p = pools.find((x) => sameAddress(x.pair.address, address));
        if (p?.form && p.cut === 'on') onPick({ chainId, ...p.form, mode: 'add' });
      }),
    [drawn, chainId, pools, onPick],
  );
  const missed = read.status === 'listed' ? read.total - read.pairs.length : 0;
  return (
    <SheetCard title="All pools" testId="lp-all-pools" art={<CardArt pageId="liquidity" idx={1} />}>
      {read.status === 'loading' && (
        <p role="status" className="text-white/70 text-[13px]">
          Reading {name} pools…
        </p>
      )}
      {read.status === 'unread' && (
        <div role="alert">
          <Tell tone="warn" short={`${name} pools not read. Reload to try again`}>
            <p>The pool factory did not answer just now. That does not mean there are no pools.</p>
          </Tell>
        </div>
      )}
      {read.status === 'empty' && (
        <p role="status" data-testid="lp-all-pools-none">
          No pools yet. Open the first one.
        </p>
      )}
      {listed && (
        <ul className="space-y-2" aria-label="All pools: the most money in first">
          {pools.map((p) => (
            <PoolRow key={p.pair.index} chainId={chainId} pool={p} onPick={onPick} />
          ))}
        </ul>
      )}
      {missed > 0 && <Tell tone="warn" short={`${missed} more ${missed === 1 ? 'pool' : 'pools'} than this list holds`} />}
      <FinePrint summary="How this list works">
        <p>Read live from the venue&apos;s own pool factories on {name}. The pools with the most money in come first. A dash was not read, never zero.</p>
        <p>
          Anyone can open a pool, at any price. A coin that is not on our list shows the ticker it gives itself, with its whole address; one that copies
          a listed coin&apos;s ticker reads &ldquo;fake&rdquo;. Only the address says which coin it is.
        </p>
        <p>
          The dollars are twice the pool&apos;s ETH at Chainlink&apos;s price, or twice its dollar coin: the two sides of a pool like this are worth the same.
          There is no yearly rate here: what you earn depends on trades nobody can promise.
        </p>
      </FinePrint>
    </SheetCard>
  );
}

/** A coin of the pair. On our list its ticker copies its address; off it, the whole address is written out: the ticker is the coin's own claim. ETH needs neither. */
function Coin({ side }: { side: PairSide }) {
  if (!side.address || side.native) return null;
  return side.listed ? (
    <CoinName name={side.label} address={side.address} />
  ) : (
    <p className="text-white/55 text-[11px]">
      <span className="text-white/85 font-semibold">{side.label}</span> <span className="font-mono [overflow-wrap:anywhere]">{side.address}</span>
    </p>
  );
}
/** What one side holds, short enough to read at a glance: "1.9B", "11,284", "0.2019". A dash was not read. */
const holds = (s: PairSide) => (s.amount === null ? '–' : s.amount >= 1e6 ? s.amount.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }) : plainNumber(s.amount));

function PoolRow({ chainId, pool, onPick }: { chainId: number; pool: EvmPool; onPick: (p: LiquidityPick) => void }) {
  const { pair, base, quote, label, form, cut, worth } = pool;
  const hot = useFieldHot() === pair.address && pair.address !== null;
  const level = waterLevel(worth);
  const price = pairPriceText(pool);
  const pick = (mode: LiquidityMode) => form && onPick({ chainId, ...form, mode });
  const swaps = cut === 'on' && base.address !== null && swapTokensFor(chainId).some((t) => sameAddress(t.address, base.address!));
  if (!pair.address) {
    return (
      <li data-testid="lp-all-pools-row" className={ROW} style={ROW_STYLE}>
        <div className="min-w-0 grow basis-[280px] space-y-0.5">
          <div>
            <p className="text-white font-semibold text-[14px]">{label}</p>
          </div>
          <p>Could not be read just now</p>
        </div>
      </li>
    );
  }
  return (
    <li
      data-testid="lp-all-pools-row"
      data-pool={pair.address}
      data-cut={cut}
      data-hot={hot ? '' : undefined}
      onPointerEnter={() => setFieldHot(pair.address)}
      onPointerLeave={() => setFieldHot(null)}
      className={ROW}
      style={ROW_STYLE}
    >
      <div className="min-w-0 grow basis-[280px] space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-white font-semibold text-[14px]">{label}</p>
          {/* A figure lights up as its read lands, never the dash that says it did not (styles/fx-pools.css). */}
          {worth !== null && (
            <span data-testid="lp-all-pools-worth" className="ml-auto text-white/85 text-[13px] font-semibold tabular-nums" data-fx-pools-read="">
              {dollars(worth)}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4">
          <Coin side={base} />
          <Coin side={quote} />
        </div>
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]" data-fx-pools-read={base.amount !== null && quote.amount !== null ? '' : undefined}>
          Holds {holds(base)} {base.label} and {holds(quote)} {quote.label}
        </p>
        <p className="text-white/75 text-[12.5px] [overflow-wrap:anywhere]">{price ?? (base.amount === null || quote.amount === null ? 'Price not read' : 'No price: one side is empty')}</p>
        {cut === 'off' && (
          <Tell testId="lp-pool-cut" tone="warn" short="New: the venue has not switched it on">
            <p>
              The venue switches each new pool on itself. Until then this site sends it no swaps, so there is no Add button. Its providers keep the whole
              0.3% of each trade, and can take their money out at any time.
            </p>
          </Tell>
        )}
        {cut === 'unread' && (
          <Tell testId="lp-pool-cut" tone="warn" short="Fee split not read: no Add">
            <p>Who earns what on this pool did not answer just now, so nothing is offered on it. Reload to read it again.</p>
          </Tell>
        )}
        {form === null && (base.unsupported || quote.unsupported) && (
          <Tell tone="warn" short="Coin not supported here">
            <p>One of its coins has more than 18 decimals, which this form refuses.</p>
          </Tell>
        )}
      </div>
      {level !== null && (
        <span className="p01-gauge" aria-hidden="true">
          <i style={{ height: `${Math.round(level * 100)}%` }} />
        </span>
      )}
      <div className="relative flex gap-2">
        {form && cut === 'on' && (
          <button type="button" className="btn-primary min-h-[44px] px-4 text-[13px]" aria-label={`Add to ${label}`} onClick={() => pick('add')}>
            Add
          </button>
        )}
        {swaps && (
          <Link
            to={`/swap?c=${chainId}&buy=${base.address}`}
            className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center"
            data-testid="lp-all-pools-swap"
            aria-label={`Swap ${label}`}
          >
            Swap
          </Link>
        )}
        <a
          href={getAddressUrl(chainId, pair.address)}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-secondary min-h-[44px] px-4 text-[13px] inline-flex items-center"
          aria-label={`View ${label} on the block explorer`}
        >
          View
        </a>
      </div>
    </li>
  );
}

const ROW = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg px-3 py-2.5';
const ROW_STYLE = { background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.12)' } as const;

/** "12.5%", "0.04%", "<0.01%": a wallet's part of a pool, never rounded up to more than it is. */
export function sharePercent(lp: bigint, supply: bigint): string {
  if (supply <= 0n || lp <= 0n) return '0%';
  const hundredths = Number((lp * 10_000n) / supply);
  return hundredths === 0 ? '<0.01%' : `${(hundredths / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/**
 * The wallet's pools on this network: its share, what that is worth now, Add more and Take out. A pool that did not
 * answer is said, never counted as none. `staked`: shares of the TOWELI / ETH pool staked in the farm, which are not
 * in the wallet.
 */
export function EvmPositions({
  chainId,
  name,
  pools,
  read,
  positions,
  connected,
  staked = null,
  stakedUnread = false,
  onPick,
}: {
  chainId: number;
  name: string;
  pools: readonly EvmPool[];
  /** The list the positions were asked about: "none" may be said only of a list that was read whole. */
  read: VenuePairsRead;
  positions: VenuePositionsRead;
  connected: boolean;
  /** The farm's count of staked shares did not answer. */
  stakedUnread?: boolean;
  staked?: string | null;
  onPick: (p: LiquidityPick) => void;
}) {
  const rows = positions.held.flatMap((h) => {
    const pool = pools.find((p) => sameAddress(p.pair.address, h.pair));
    return pool ? [{ ...h, pool }] : [];
  });
  const notAsked = read.status === 'listed' ? read.total - read.pairs.filter((p) => p.address !== null).length : 0;
  const unread = positions.unread + notAsked;
  return (
    <SheetCard title="Your positions" testId="lp-positions" art={<CardArt pageId="liquidity" idx={3} />}>
      {!connected ? (
        <ConnectButton.Custom>
          {({ openConnectModal, mounted }) => (
            <button type="button" onClick={openConnectModal} disabled={!mounted} className="btn-secondary min-h-[44px] px-4 text-[13px]">
              {CONNECT_ETHEREUM_WALLET}
            </button>
          )}
        </ConnectButton.Custom>
      ) : read.status === 'loading' || positions.status === 'loading' ? (
        <p role="status">Reading your positions…</p>
      ) : read.status === 'unread' ? (
        <Tell tone="warn" short={`${name} pools not read`}>
          <p>So your shares could not be counted. They are still in your wallet. Reload to read them again.</p>
        </Tell>
      ) : rows.length === 0 && unread === 0 && !staked && !stakedUnread ? (
        <p role="status" data-testid="lp-positions-none">
          None on {name} yet.
        </p>
      ) : null}
      {rows.length > 0 && (
        <ul className="space-y-4">
          {rows.map(({ pool, lp, supply }) => {
            const part = supply > 0n ? Number((lp * 1_000_000_000n) / supply) / 1e9 : 0;
            const of = (s: PairSide) => (s.amount === null ? 'not read' : plainNumber(s.amount * part));
            return (
              <li key={pool.pair.address} data-testid="lp-position" className="space-y-2">
                <p className="text-white font-semibold text-[15px]">{pool.label}</p>
                <StatGrid>
                  <Stat label="Your share" value={sharePercent(lp, supply)}>
                    <p>
                      {formatUnits(lp, 18)} pool shares (TGLP) in your wallet. Wallets hide coins they do not know, so it may not show there. It is a token
                      of your own: no lock, and it can be taken out at any time.
                    </p>
                  </Stat>
                  <Stat label="Worth about" value={pool.worth === null ? 'not read' : dollars(pool.worth * part)} />
                  <Stat label={pool.base.label} value={of(pool.base)} />
                  <Stat label={pool.quote.label} value={of(pool.quote)} />
                </StatGrid>
                {pool.form && (
                  <div className="flex gap-2">
                    {pool.cut === 'on' && (
                      <button type="button" className="btn-primary min-h-[44px] px-4 text-[13px]" aria-label={`Add more to ${pool.label}`} onClick={() => onPick({ chainId, ...pool.form!, mode: 'add' })}>
                        Add more
                      </button>
                    )}
                    <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" aria-label={`Take out of ${pool.label}`} onClick={() => onPick({ chainId, ...pool.form!, mode: 'remove' })}>
                      Take out
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {staked && (
        <Tell testId="lp-positions-staked" tone="good" short={`${staked} TOWELI / ETH shares staked in the farm`}>
          <p>
            Staked shares are in the farm, not in your wallet.{' '}
            <Link to="/farm" className="underline underline-offset-2">
              Open the farm
            </Link>{' '}
            to take them back.
          </p>
        </Tell>
      )}
      {connected && stakedUnread && (
        <Tell tone="warn" short="Shares staked in the farm not read">
          <p>Any TOWELI / ETH shares you staked are still in the farm. Reload to read them again.</p>
        </Tell>
      )}
      {connected && unread > 0 && (
        <Tell tone="warn" short={`${unread} ${unread === 1 ? 'pool' : 'pools'} not read: a share may be missing here`}>
          <p>Your share of {unread === 1 ? 'one pool' : `${unread} pools`} was not read just now. It is still in your wallet. Reload to read it again.</p>
        </Tell>
      )}
    </SheetCard>
  );
}
