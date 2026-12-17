// Live-launches grid for the OWN curve — the discovery surface. Reads come
// straight off the deployed launcher (launchCount + allLaunchesPaginated +
// getLaunch per token, all pinned to the curve's chain); identity (image/name)
// resolves per card via the creator-signed Irys binding. Every number shown is
// the same bigint math the contract runs (curve.ts); the empty state is honest
// copy, not a spinner that never resolves.
//
// The presentational pieces (CurveLaunchesGridView / CurveGridCardView) are
// pure and prop-driven so they test without a wallet; containers wire the reads.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchTapeNames, isNamed, type TapeNames, type TapeRow } from '../../lib/heat/tapeNames';
import { shortenAddress } from '../../lib/formatting';
import { m } from 'framer-motion';
import { Link } from 'react-router-dom';
import { useReadContract, useReadContracts } from 'wagmi';
import { formatEther, type Address } from 'viem';
import {
  CURVE_LAUNCHER_ABI,
  curveMarketCapWei,
  graduationProgressBps,
  type CurveLaunch,
} from '../../lib/launcher/curve';
import { useCurveIdentity } from '../../hooks/useCurveIdentity';
import { CardArt } from '../ui/CardArt';
import { Tell } from '../ui/Tell';

const cardStyle = { border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(6,12,26,0.6)' } as const;

/** How many launches the grid shows (newest first). */
export const CURVE_GRID_PAGE = 12;

/**
 * The slice of allLaunches to fetch for a newest-first grid of `pageSize` over
 * `launchCount` entries. The on-chain array is append-only (oldest first), so
 * newest-first means "the LAST pageSize entries, reversed after fetch". Pure —
 * the off-by-one here would silently drop the newest or oldest launch, so it is
 * pinned by tests instead of trusted.
 */
export function newestFirstSlice(launchCount: bigint, pageSize: number): { start: bigint; count: bigint } {
  const size = BigInt(pageSize);
  if (launchCount <= size) return { start: 0n, count: launchCount };
  return { start: launchCount - size, count: size };
}

function fmtEth(wei: bigint, dp = 4): string {
  const s = formatEther(wei);
  const dot = s.indexOf('.');
  if (dot === -1) return s;
  const frac = s.slice(dot + 1, dot + 1 + dp);
  return frac ? `${s.slice(0, dot)}.${frac}` : s.slice(0, dot);
}

// ─────────────────────────────── presentational core ───────────────────────────────

export interface CurveGridCardData {
  token: Address;
  /** Identity name/symbol when resolved; the card falls back to the address. */
  name: string | null;
  symbol: string | null;
  imageUrl: string | null;
  /** True while identity is still resolving (renders the pulse tile). */
  identityResolving: boolean;
  marketCapWei: bigint;
  progressBps: number;
  graduated: boolean;
  /**
   * WAVE SEVEN, element P: THE PLANTER'S FLAME, FIVE STATES.
   *
   * Session nine shipped four, because the tape returned null for anything
   * without a handle and an unnamed-but-warm planter, a cold one and an
   * unreachable instrument all arrived as the same absence. Answer nine put
   * `is_cold` on the row and made an unnamed flame answer WITH a row, so the
   * five the island ruled are now distinguishable here:
   *
   *   named                -> "Planted by @handle - Tier - N days held"
   *   named, no held_since -> the tier alone
   *   unnamed and warm     -> "a flame with no name yet", with the door
   *   cold                 -> "No held time on the island yet", with the address
   *   no row at all        -> nothing, because a failed read is not a fact
   */
  planter: { address: string; row: TapeRow } | null;
}

/**
 * Rulings 3 and 4, the list sibling of the token page. The figure is read there, from the
 * launch receipt: one lookup per card would spend a visitor's per-minute limit on one grid.
 */
export const CURVE_GRID_MAKER = "The maker's create-buy is on its launch page.";

export function CurveGridCardView({ card, chainId }: { card: CurveGridCardData; chainId: number }) {
  const short = `${card.token.slice(0, 6)}…${card.token.slice(-4)}`;
  // Element P. Each branch is a different thing the venue knows, and the last
  // one is the venue knowing nothing: a failed read is not a cold planter.
  const planterLine = (() => {
    if (!card.planter) return null;
    const { address, row } = card.planter;
    if (isNamed(row)) {
      return (
        <p className="text-white/55 text-[11px] truncate" data-element="p-planter">
          Planted by @{row.xHandle}
          {row.tier ? ` · ${row.tier}` : ''}
          {row.days !== null ? ` · ${row.days} days held` : ''}
        </p>
      );
    }
    if (row.isCold) {
      return (
        <p className="text-white/55 text-[11px] truncate" data-element="p-planter">
          Planted by {shortenAddress(address)}. No held time on the island yet.
        </p>
      );
    }
    return (
      <p className="text-white/55 text-[11px] truncate" data-element="p-planter">
        Planted by a flame with no name yet.{' '}
        <a
          href="https://memetics.wtf/register"
          target="_blank"
          rel="noopener noreferrer"
          /* relative z-10: the only thing on this card that sits above the
             stretched link, so the door is clickable and the rest of the line
             still opens the curve. */
          className="relative z-10 underline underline-offset-2 hover:text-white/80"
        >
          Put yours on it
        </a>
      </p>
    );
  })();
  const monogram = (card.symbol ?? card.token.slice(2, 5)).slice(0, 3).toUpperCase();
  return (
    // THE CARD IS A CONTAINER WITH A STRETCHED LINK, not a link wrapping the
    // card, and element P is why. P's unnamed form carries the island's door
    // ("Put yours on it"), and an <a> inside an <a> is invalid HTML: React
    // warns, and the HTML parser closes the outer anchor early wherever this
    // markup is parsed rather than constructed, which is any pre-rendered or
    // hydrated path. stopPropagation() silenced the click but not the nesting.
    //
    // The stretched link is absolutely positioned and FIRST in the DOM, so it
    // paints over the static text and every click on the card still opens the
    // curve; only a positioned child with a z-index sits above it, which is
    // exactly what the planter's door does and nothing else does.
    // data-fx-magnet: the card is a door to the coin's curve, so it leans a few pixels toward the
    // pointer and springs back (styles/fx.css). Its art already takes the pointer's light (CardArt).
    <div
      className="relative isolate rounded-2xl p-3 flex gap-3 items-center hover:bg-white/5 transition-colors focus-within:ring-2 focus-within:ring-[#8b5cf6]"
      style={cardStyle}
      data-fx-magnet=""
    >
      <CardArt pageId="eth-curve" idx={6} />
      <Link
        to={`/eth-curve/${card.token}?c=${chainId}`}
        className="absolute inset-0 rounded-2xl"
        aria-label={`Open ${card.name ?? short} on the curve`}
      />
      {card.imageUrl ? (
        <img
          src={card.imageUrl}
          alt=""
          className="w-11 h-11 rounded-xl object-cover shrink-0"
          style={{ border: '1px solid rgba(255,255,255,0.14)' }}
        />
      ) : (
        <div
          aria-hidden="true"
          className={`w-11 h-11 rounded-xl shrink-0 flex items-center justify-center bg-black/50 text-white/45 text-[11px] font-mono font-semibold ${
            card.identityResolving ? 'animate-pulse' : ''
          }`}
          style={{ border: '1px solid rgba(255,255,255,0.14)' }}
        >
          {monogram}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-white/90 text-[13px] font-semibold truncate">
          {card.name ?? short}
          {card.symbol && <span className="text-white/45 font-mono font-normal text-[11px]"> · {card.symbol}</span>}
        </p>
        <p className="text-white/50 text-[11px] font-mono">
          {card.marketCapWei > 0n ? `${fmtEth(card.marketCapWei)} ETH cap` : 'pool-priced'}
        </p>
        {/* Element P, five states. The middle dot is element N's separator for
            these same facts, which also keeps this line out of element I's
            budgets. The cold form names the planter by the venue's own
            shortener rather than the island's illustration, on answer nine's
            own principle: house form wins. */}
        {planterLine}
        <p className="text-white/45 text-[11px]" data-element="maker-create-buy">
          {CURVE_GRID_MAKER}
        </p>
        {card.graduated ? (
          <span className="inline-block mt-1 text-[10px] font-semibold text-emerald-300/90">GRADUATED 🎓</span>
        ) : (
          <div
            className="h-1 rounded-full bg-white/10 overflow-hidden mt-1.5"
            role="progressbar"
            aria-label="Graduation progress"
            aria-valuenow={card.progressBps}
            aria-valuemin={0}
            aria-valuemax={10000}
          >
            <div
              className="h-full rounded-full"
              style={{ width: `${card.progressBps / 100}%`, background: 'var(--color-stan, #7dd3fc)' }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export interface CurveLaunchesGridViewProps {
  chainName: string;
  /** null while the count read is in flight. */
  launchCount: bigint | null;
  /** Newest-first token list (already reversed by the container). */
  tokens: Address[];
  /** The page read failed. launchCount says there ARE launches, so an empty
   *  grid here is an outage, not an empty product — say so instead of
   *  rendering a blank slot under a header that promises N of them. */
  tokensUnread?: boolean;
  /** Launching on this curve is switched on: the page's own `launchOpen`. Off (island answer
   *  twenty-six), the empty state says only that there are none, never that the curve is live or
   *  to create one above, where no form is. */
  launchOpen?: boolean;
  /** Renders one card slot — the container injects the hook-carrying card here,
   *  so the view stays pure and testable with a stub. */
  renderCard: (token: Address) => React.ReactNode;
}

export function CurveLaunchesGridView({ chainName, launchCount, tokens, tokensUnread = false, launchOpen = false, renderCard }: CurveLaunchesGridViewProps) {
  return (
    <m.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      aria-label="Live curve launches"
      className="space-y-3"
    >
      <div className="flex items-baseline justify-between">
        <h2 className="text-white font-semibold text-sm">Live launches</h2>
        {launchCount !== null && (
          <span className="text-white/45 text-[11px] font-mono">
            {launchCount.toString()} on {chainName}
          </span>
        )}
      </div>
      {launchCount === null ? (
        <div className="relative isolate rounded-2xl p-5 text-white/55 text-[13px]" style={cardStyle}>
          <CardArt pageId="eth-curve" idx={5} />
          Reading the curve…
        </div>
      ) : launchCount === 0n ? (
        <div className="relative isolate rounded-2xl p-5" style={cardStyle}>
          <CardArt pageId="eth-curve" idx={5} />
          <p className="text-white/85 text-[13px] font-semibold">No launches on {chainName} yet.</p>
          {launchOpen && (
            <Tell short="Create one above to open this grid" className="mt-1">
              The curve is live and the first launch writes history — create one above and your coin
              opens this grid.
            </Tell>
          )}
        </div>
      ) : tokensUnread && tokens.length === 0 ? (
        <div className="relative isolate rounded-2xl p-5" style={cardStyle}>
          <CardArt pageId="eth-curve" idx={5} />
          <p className="text-white/85 text-[13px] font-semibold">Could not load the launches on {chainName}.</p>
          <Tell tone="warn" short={`${launchCount.toString()} launches, not read here: reload`} className="mt-1">
            The curve reports {launchCount.toString()} of them, but the page read did not come
            back. This is a display failure, not an empty grid — reload to try again.
          </Tell>
        </div>
      ) : (
        // fx-stagger: the cards arrive one after another as the grid scrolls in (styles/fx.css).
        <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 gap-2">
          {tokens.map((t) => (
            <React.Fragment key={t}>{renderCard(t)}</React.Fragment>
          ))}
        </div>
      )}
    </m.section>
  );
}

// ────────────────────────────────── wired containers ────────────────────────────────

/** Parse the getLaunch tuple into CurveLaunch (same shape CurveTradePanel uses). */
function toCurveLaunch(raw: unknown): CurveLaunch | null {
  if (!raw || typeof raw !== 'object') return null;
  const l = raw as Record<string, unknown>;
  if (typeof l.creator !== 'string') return null;
  return {
    creator: l.creator as Address,
    virtualEth: BigInt(l.virtualEth as bigint),
    graduationEth: BigInt(l.graduationEth as bigint),
    feeBps: Number(l.feeBps),
    creatorFeeShareBps: Number(l.creatorFeeShareBps),
    treasuryFeeShareBps: Number(l.treasuryFeeShareBps),
    reserveRecipient: l.reserveRecipient as Address,
    saleSupply: BigInt(l.saleSupply as bigint),
    reserveAmount: BigInt(l.reserveAmount as bigint),
    ethReserve: BigInt(l.ethReserve as bigint),
    tokenReserve: BigInt(l.tokenReserve as bigint),
    graduated: Boolean(l.graduated),
  };
}

function CurveGridCard({
  launcher,
  chainId,
  token,
  onCreator,
  planterFor,
}: {
  launcher: Address;
  chainId: number;
  token: Address;
  /** WAVE SEVEN, element P: the creator is read HERE and named ONCE, above. */
  onCreator: (token: Address, creator: Address) => void;
  planterFor: (creator: Address) => CurveGridCardData['planter'];
}) {
  const { data: launchRaw } = useReadContract({
    address: launcher,
    abi: CURVE_LAUNCHER_ABI,
    functionName: 'getLaunch',
    args: [token],
    chainId,
    query: { refetchInterval: 30_000 },
  });
  const launch = useMemo(() => toCurveLaunch(launchRaw), [launchRaw]);
  const identity = useCurveIdentity(token, chainId, launch?.creator);

  // Hand the creator up as soon as the chain answers. The naming read is the
  // grid's, not this card's: twelve cards asking separately would spend the
  // island's quota twelve times for one page, which is the whole reason the
  // tape exists as one bounded fan-out.
  const creator = launch?.creator;
  useEffect(() => {
    if (creator) onCreator(token, creator);
  }, [creator, onCreator, token]);

  if (!launch) {
    return (
      <div className="rounded-2xl p-3 text-white/45 text-[12px]" style={cardStyle}>
        Reading {token.slice(0, 8)}…
      </div>
    );
  }
  const ok = identity.status === 'ok' ? identity.identity : null;
  const card: CurveGridCardData = {
    token,
    name: ok?.name ?? null,
    symbol: ok?.symbol ?? null,
    imageUrl: ok?.imageUrl ?? null,
    identityResolving: identity.status === 'resolving',
    marketCapWei: curveMarketCapWei(launch),
    progressBps: graduationProgressBps(launch.ethReserve, launch.graduationEth),
    graduated: launch.graduated,
    planter: planterFor(launch.creator),
  };
  return <CurveGridCardView card={card} chainId={chainId} />;
}

export interface CurveLaunchesGridProps {
  launcher: Address;
  chainId: number;
  chainName: string;
  /** See `CurveLaunchesGridViewProps.launchOpen`. */
  launchOpen?: boolean;
}

export function CurveLaunchesGrid({ launcher, chainId, chainName, launchOpen = false }: CurveLaunchesGridProps) {
  const { data: countRaw } = useReadContract({
    address: launcher,
    abi: CURVE_LAUNCHER_ABI,
    functionName: 'launchCount',
    args: [],
    chainId,
    query: { refetchInterval: 30_000 },
  });
  const launchCount = typeof countRaw === 'bigint' ? countRaw : null;
  const slice = launchCount === null ? null : newestFirstSlice(launchCount, CURVE_GRID_PAGE);

  const { data: pageRaw } = useReadContracts({
    contracts:
      slice && slice.count > 0n
        ? [
            {
              address: launcher,
              abi: CURVE_LAUNCHER_ABI,
              functionName: 'allLaunchesPaginated',
              args: [slice.start, slice.count],
              chainId,
            },
          ]
        : [],
    query: { enabled: Boolean(slice && slice.count > 0n), refetchInterval: 30_000 },
  });

  const tokens = useMemo<Address[]>(() => {
    const page = pageRaw?.[0]?.status === 'success' ? (pageRaw[0].result as Address[]) : [];
    // On-chain order is oldest-first; the grid is newest-first.
    return [...page].reverse();
  }, [pageRaw]);

  // Distinguish "the page has not arrived" from "the page came back empty".
  const pageUnread = pageRaw ? pageRaw[0]?.status !== 'success' : false;

  // WAVE SEVEN, element P: ONE NAMING READ FOR THE PAGE.
  //
  // Element N's shape, including the joined key: the effect depends on the SET
  // of creators, so a card re-rendering (every 30s, on its own refetch) does
  // not re-spend the island's quota. fetchTapeNames de-dupes and caps at 12,
  // and it never throws: a naming outage leaves the cards exactly as they were.
  const [creators, setCreators] = useState<Record<string, string>>({});
  const [names, setNames] = useState<TapeNames>({});
  const noteCreator = useCallback((tok: Address, creator: Address) => {
    setCreators((prev) => (prev[tok] === creator ? prev : { ...prev, [tok]: creator }));
  }, []);
  const creatorKey = useMemo(
    () => [...new Set(Object.values(creators))].sort().join(','),
    [creators],
  );
  useEffect(() => {
    if (!creatorKey) return;
    const ac = new AbortController();
    void fetchTapeNames(creatorKey.split(','), { signal: ac.signal }).then(setNames);
    return () => ac.abort();
  }, [creatorKey]);
  const planterFor = useCallback(
    (creator: Address): CurveGridCardData['planter'] =>
      names[creator] ? { address: creator, row: names[creator] } : null,
    [names],
  );

  // Identity/launch reads live in per-card components so each card carries its
  // own hooks; the grid only fans out the token list.
  return (
    <CurveLaunchesGridView
      chainName={chainName}
      launchCount={launchCount}
      launchOpen={launchOpen}
      tokens={tokens}
      tokensUnread={pageUnread}
      renderCard={(t) => (
        <CurveGridCard
          launcher={launcher}
          chainId={chainId}
          token={t}
          onCreator={noteCreator}
          planterFor={planterFor}
        />
      )}
    />
  );
}
