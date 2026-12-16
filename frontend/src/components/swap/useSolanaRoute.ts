import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PublicKey } from '@solana/web3.js';
import { browserCurveRpc, browserRpc } from '../../lib/launcher/solana/curve/rpc';
import { PROGRAM_ID as LAUNCH_PROGRAM_ID } from '../../lib/launcher/solana/curve/program';
import { readVenue, type VenueStatus } from '../../lib/solana/cpswap/read';
import { aggregatorCandidate, chooseRoute, type RouteCandidate, type RouteDecision } from '../../lib/solana/route';
import { quoteVenuePools, readVenuePools, rememberingFetch, type OwnPoolsState, type VenuePoolCandidate, type VenuePoolsRead } from '../../lib/solana/swap/venuePools';
import { mergeOwnStates, quoteRangePools, readRangeRoutePools, type RangePoolCandidate, type RangeRouteRead } from '../../lib/solana/swap/rangePools';
import { rangePoolsVisible } from '../../lib/solana/clmm/programId';
import { withReadCommitment } from '../solana/curve/confirmedRpc';
import { confirmSplit, splitToAsk, type SplitOffer } from '../../lib/solana/swap/splitRoute';

/**
 * Where a Solana swap goes. One hook, so the line that says it (`SolanaRouteLine`) and
 * the page that sends the trade read ONE decision. The venue read is cached in module
 * scope. Our pools are read once per pair, at 'confirmed', and quoted locally for each
 * amount; a read older than `POOLS_FRESH_MS`, or one that failed, is made again on the
 * next amount, and `refresh` reads at once (the page calls it when Buy is pressed).
 */

let venueCache: Promise<VenueStatus> | null = null;
function venueStatusOnce(): Promise<VenueStatus> {
  venueCache ??= readVenue(browserCurveRpc())
    .catch((): VenueStatus => ({ kind: 'unreadable', detail: 'the RPC proxy did not answer' }))
    .then((v) => {
      // A read that failed is not the session's truth: the next amount, Try again or a press asks again.
      if (v.kind === 'unreadable') venueCache = null;
      return v;
    });
  return venueCache;
}

/** How long a read of our pools is quoted from before the next amount reads again. */
export const POOLS_FRESH_MS = 15_000;
/**
 * How long this tab keeps the pool index's LIST of a token's pools. The pools on it are
 * read from the chain on every read above; only which pools exist is remembered.
 */
export const POOL_LIST_FRESH_MS = 5 * 60_000;
const poolListFetch = rememberingFetch(POOL_LIST_FRESH_MS);

/** `also`: pools already on screen, read from the chain whether or not the index names them. */
function readPools(programId: string, inputMint: string, outputMint: string, also: readonly string[] = []): Promise<VenuePoolsRead> {
  return readVenuePools(withReadCommitment(browserRpc(), 'confirmed'), inputMint, outputMint, {
    programId: new PublicKey(programId),
    launchProgramId: LAUNCH_PROGRAM_ID,
    fetchImpl: poolListFetch,
    also,
  }).catch((e: unknown): VenuePoolsRead => ({ kind: 'unread', detail: e instanceof Error ? e.message : String(e) }));
}

/** Our range pools for the pair: read only while range pools show (clmm/programId.ts). */
function readRange(inputMint: string, outputMint: string): Promise<RangeRouteRead> {
  return readRangeRoutePools(withReadCommitment(browserRpc(), 'confirmed'), inputMint, outputMint).catch(
    (e: unknown): RangeRouteRead => ({ kind: 'unread', detail: e instanceof Error ? e.message : String(e) }),
  );
}

/** One of our pools that quoted: a constant-product pool, or a range pool (`range` set). */
export type OwnCandidate = VenuePoolCandidate | RangePoolCandidate;

export const isRangeCandidate = (c: OwnCandidate): c is RangePoolCandidate => 'range' in c;

/**
 * Our pools for one pair, read now and quoted for `amountIn`, for a caller outside this
 * hook (the island order quotes five pairs at once). The same reads as the hook: an
 * unreadable venue or pool read is null, never "no pool"; a venue that is provably not
 * deployed, or a pair our pools do not trade, is none.
 */
export async function readOwnPoolsFor(inputMint: string, outputMint: string, amountIn: bigint): Promise<VenuePoolCandidate[] | null> {
  const venue = await venueStatusOnce();
  if (venue.kind === 'unreadable') return null;
  if (venue.kind !== 'live') return [];
  const quoted = quoteVenuePools(await readPools(venue.programId, inputMint, outputMint), inputMint, amountIn);
  return quoted.state === 'error' ? null : quoted.candidates;
}

export interface SolanaRouteInput {
  inputMint: string;
  outputMint: string;
  /** Raw input base units. Zero or null means "no quote yet". */
  amountInRaw: bigint | null;
  /** The aggregator's quote, as returned. Null while loading or on failure. */
  aggregatorQuote: { outAmount: string; priceImpactPct?: string } | null;
  /**
   * The aggregator's answer for THIS amount is still on its way. There is no decision
   * until it lands: the quote in hand is for another amount. Our pools are read meanwhile.
   */
  aggregatorPending?: boolean;
  /**
   * The aggregator's transaction for THIS pair and amount failed its test run, so this site
   * would not send it. While one of our pools quotes, that quote takes no trade from it.
   */
  aggregatorRefused?: boolean;
  /** Bumped by the page's "Try again": a pools read that failed is made again with it. */
  retry?: number;
  aggregatorLabel?: string;
  /**
   * A split may be offered: the connected wallet signs version 1 transactions (the only
   * format a split is built in) and a swap in our pools can be prepared here.
   */
  splitOk?: boolean;
  /**
   * Ask the aggregator for its part of a split: its quote for `amountIn`, fitted to go beside
   * our pool's swap. Asked at most once for each cut the model finds worth a look.
   */
  quoteRemainder?: (amountIn: bigint) => Promise<RemainderQuote | null>;
}

/** The aggregator's quote for its part of a split: passed back to it to build that part. */
export interface RemainderQuote {
  inAmount: string;
  outAmount: string;
  /** Its price impact for that part, as a fraction, as the aggregator says it. */
  priceImpactPct?: string;
}

export interface SolanaRoute {
  /** Null until the venue has been read once. */
  venue: VenueStatus | null;
  /** What became of our own pools for this pair and amount. `pending`: the read is in flight. */
  own: 'pending' | OwnPoolsState;
  /** With `own` 'unquotable': the fair price rule's limit refused our pool, in its own words (venuePools.ts). */
  ownNote?: string | null;
  /** Our pools that quoted this amount. */
  candidates: OwnCandidate[];
  /** The decision for this pair, amount and aggregator quote; null before there is one. */
  decision: RouteDecision | null;
  /** The aggregator quoted more and is left out of the decision: its transaction failed its test run. */
  aggregatorRefused: boolean;
  /** How much more that quote was than our best pool's, as a fraction of ours; null when none is left out. */
  refusedEdge: number | null;
  aggregatorLabel: string;
  /** An amount is typed and an answer it waits on (the aggregator's or the venue's) is still on its way. */
  asking: boolean;
  /** Read our pools again now and quote `amountIn` of the pay token; null when they could not be read. Never throws. */
  refresh(amountIn: bigint): Promise<OwnCandidate[] | null>;
  /** Is this address one of our range pools, as last read? Its swap is built by the range builder. */
  isRangePool(address: string): boolean;
  /** Drop the read in hand and read again (a trade, or a press, found the pool changed). */
  forget(): void;
  /**
   * The order cut between our best constant-product pool and the aggregator, when that pays
   * strictly more than either alone, on the aggregator's real quote for its part. Null otherwise.
   */
  split: SplitOffer<RemainderQuote> | null;
}

export function useSolanaRoute({ inputMint, outputMint, amountInRaw, aggregatorQuote, aggregatorPending = false, aggregatorRefused = false, retry = 0, aggregatorLabel = 'Jupiter', splitOk = false, quoteRemainder }: SolanaRouteInput): SolanaRoute {
  const [venue, setVenue] = useState<VenueStatus | null>(null);
  // The pools read is the only asynchronous input, and it is KEYED by the pair, so an
  // answer for a previous pair is discarded by derivation. A pair's pools are the same
  // whichever of the two is paid in.
  const [pools, setPools] = useState<{ key: string; read: VenuePoolsRead; at: number } | null>(null);
  // Bumped by forget(): the read in hand was dropped, so the pools are read again.
  const [forgot, setForgot] = useState(0);
  const pairKey = [inputMint, outputMint].sort().join('|');
  const hasAmount = amountInRaw !== null && amountInRaw > 0n;
  // Fixed for the life of a build: false while the range program's id is the placeholder.
  const rangeOn = rangePoolsVisible();
  const [rangePools, setRangePools] = useState<{ key: string; read: RangeRouteRead; at: number } | null>(null);
  const rangeHeld = useRef(rangePools);
  const rangeInFlight = useRef<string | null>(null);
  // Every range pool any read found, by address: the press asks here which builder a pool needs.
  const rangeAddresses = useRef(new Set<string>());
  const noteRange = (read: RangeRouteRead) => {
    if (read.kind === 'ok') for (const p of read.pools) rangeAddresses.current.add(p.range.pool.address);
  };
  const programId = venue?.kind === 'live' ? venue.programId : null;

  useEffect(() => {
    if (venue && venue.kind !== 'unreadable') return;
    let cancelled = false;
    venueStatusOnce().then((v) => {
      if (!cancelled) setVenue(v);
    });
    return () => {
      cancelled = true;
    };
    // `venue` is read, not followed: a failed read is not asked again on its own answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry, amountInRaw]);

  // The newest read and the pair on screen, for the read below and for an answer that
  // lands late: neither makes it run again.
  const held = useRef(pools);
  const onScreen = useRef(pairKey);
  const inFlight = useRef<string | null>(null);
  // Every pool that has quoted this pair: each later read names them by address, so a pool
  // index that does not answer cannot hide them. A read or amount that finds fewer drops none.
  const shownPools = useRef<{ key: string; addresses: string[] }>({ key: '', addresses: [] });
  const shownFor = (key: string) => (shownPools.current.key === key ? shownPools.current.addresses : []);
  useEffect(() => {
    held.current = pools;
    rangeHeld.current = rangePools;
    onScreen.current = pairKey;
  }, [pools, rangePools, pairKey]);

  // Our range pools, read the same way: once per pair with an amount, again when stale.
  useEffect(() => {
    if (!rangeOn || !hasAmount) return;
    const h = rangeHeld.current;
    if (h && h.key === pairKey && h.read.kind !== 'unread' && Date.now() - h.at < POOLS_FRESH_MS) return;
    if (rangeInFlight.current === pairKey) return;
    rangeInFlight.current = pairKey;
    void readRange(inputMint, outputMint).then((read) => {
      noteRange(read);
      if (rangeInFlight.current === pairKey) rangeInFlight.current = null;
      if (onScreen.current === pairKey) setRangePools({ key: pairKey, read, at: Date.now() });
    });
    // inputMint and outputMint are read through pairKey: a flip is the same pools.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeOn, pairKey, hasAmount, amountInRaw, retry, forgot]);

  // One read per pair, once there is an amount. An amount typed over a fresh read
  // quotes from it; over a stale one, or one that failed, it reads again. A keystroke
  // never restarts a read that is in flight, and an answer for a pair no longer on
  // screen is dropped.
  useEffect(() => {
    if (!programId || !hasAmount) return;
    const h = held.current;
    if (h && h.key === pairKey && h.read.kind !== 'unread' && Date.now() - h.at < POOLS_FRESH_MS) return;
    if (inFlight.current === pairKey) return;
    inFlight.current = pairKey;
    void readPools(programId, inputMint, outputMint, shownFor(pairKey)).then((read) => {
      if (inFlight.current === pairKey) inFlight.current = null;
      if (onScreen.current === pairKey) setPools({ key: pairKey, read, at: Date.now() });
    });
    // inputMint and outputMint are read through pairKey: a flip is the same pools.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId, pairKey, hasAmount, amountInRaw, retry, forgot]);

  const read = pools && pools.key === pairKey ? pools.read : null;
  const quoted = useMemo(
    () => (read && hasAmount ? quoteVenuePools(read, inputMint, amountInRaw) : null),
    [read, hasAmount, inputMint, amountInRaw],
  );
  const rangeRead = rangePools && rangePools.key === pairKey ? rangePools.read : null;
  const rangeQuoted = useMemo(
    () => (rangeRead && hasAmount ? quoteRangePools(rangeRead, inputMint, amountInRaw) : null),
    [rangeRead, hasAmount, inputMint, amountInRaw],
  );

  // A venue that is provably not deployed has no pools ('absent'); an UNREADABLE venue
  // proves nothing and is 'error', never 'absent'.
  const cpOwn: SolanaRoute['own'] =
    venue === null ? 'pending' : venue.kind === 'live' ? (quoted?.state ?? 'pending') : venue.kind === 'unreadable' ? 'error' : 'absent';
  // With range pools hidden this is `cpOwn`, unchanged.
  const own = mergeOwnStates(cpOwn, rangeOn && hasAmount ? (rangeQuoted?.state ?? 'pending') : null);
  const candidates = useMemo<OwnCandidate[]>(
    () => [...(venue?.kind === 'live' ? (quoted?.candidates ?? []) : []), ...(rangeQuoted?.candidates ?? [])],
    [venue, quoted, rangeQuoted],
  );
  useEffect(() => {
    const kept = shownFor(pairKey);
    const added = candidates.filter((c) => !isRangeCandidate(c)).map((c) => c.poolAddress).filter((a) => !kept.includes(a));
    if (added.length > 0 || shownPools.current.key !== pairKey) shownPools.current = { key: pairKey, addresses: [...kept, ...added] };
  }, [pairKey, candidates]);

  const quotedRoute: RouteDecision | null = useMemo(() => {
    if (!venue || !hasAmount || aggregatorPending) return null;
    const agg = aggregatorCandidate(aggregatorQuote, aggregatorLabel);
    const all = [...candidates, agg].filter((c): c is RouteCandidate => c !== null);
    return all.length ? chooseRoute(all) : null;
  }, [venue, hasAmount, aggregatorPending, aggregatorQuote, aggregatorLabel, candidates]);
  // A quote whose transaction this site would not send is no better route than a pool
  // that quotes: swap/ownPoolRoute.ts holds the same when Buy is pressed.
  const refusedAway = aggregatorRefused && candidates.length > 0 && quotedRoute?.chosen?.venue === 'aggregator';
  const decision = useMemo(() => (refusedAway ? chooseRoute(candidates) : quotedRoute), [refusedAway, candidates, quotedRoute]);

  const refresh = useCallback(
    async (amountIn: bigint): Promise<OwnCandidate[] | null> => {
      // Range pools add to the answer and never take from it: one that did not read is left out.
      const rangeNow = rangeOn
        ? readRange(inputMint, outputMint).then((r) => {
            noteRange(r);
            if (onScreen.current === pairKey) setRangePools({ key: pairKey, read: r, at: Date.now() });
            return quoteRangePools(r, inputMint, amountIn).candidates;
          })
        : Promise.resolve([] as RangePoolCandidate[]);
      const v = await venueStatusOnce();
      // What the press found is the page's venue from now on: a venue that failed at load included.
      setVenue(v);
      if (v.kind === 'unreadable') return null;
      if (v.kind !== 'live') return [...(await rangeNow)];
      const [fresh, ranged] = await Promise.all([readPools(v.programId, inputMint, outputMint, shownFor(pairKey)), rangeNow]);
      if (onScreen.current === pairKey) setPools({ key: pairKey, read: fresh, at: Date.now() });
      const q = quoteVenuePools(fresh, inputMint, amountIn);
      return q.state === 'error' ? null : [...q.candidates, ...ranged];
    },
    [inputMint, outputMint, pairKey, rangeOn],
  );
  const isRangePool = useCallback((address: string) => rangeAddresses.current.has(address), []);
  const forget = useCallback(() => {
    setPools(null);
    setRangePools(null);
    setForgot((n) => n + 1);
  }, []);

  const refusedEdge = refusedAway ? (quotedRoute?.edge ?? null) : null;

  // THE SPLIT (lib/solana/swap/splitRoute.ts). Modelled from what is on screen; only a cut
  // worth a look asks the aggregator about its part, once for that cut. Not with a quote on
  // its way, nor beside a refused one: the aggregator's own route is then not in the running.
  // Every pool of ours that quoted is a single route it must beat, our range pools included.
  const rangeReading = rangeOn && hasAmount && rangeQuoted === null;
  const ask = useMemo(
    () =>
      splitOk && hasAmount && !aggregatorPending && !aggregatorRefused && venue?.kind === 'live'
        ? splitToAsk({ read, inputMint, amountIn: amountInRaw, pools: candidates, rangeReading, aggregator: aggregatorQuote })
        : null,
    [splitOk, hasAmount, aggregatorPending, aggregatorRefused, venue, read, inputMint, amountInRaw, candidates, rangeReading, aggregatorQuote],
  );
  const askKey = ask ? [pairKey, inputMint, String(amountInRaw), aggregatorQuote?.outAmount ?? '', ask.pool.poolAddress, String(ask.plan.otherIn)].join('|') : null;
  const [remainder, setRemainder] = useState<{ key: string; quote: RemainderQuote | null } | null>(null);
  useEffect(() => {
    if (!ask || !askKey || !quoteRemainder) return;
    let live = true;
    void quoteRemainder(ask.plan.otherIn)
      .catch(() => null)
      .then((quote) => {
        if (live) setRemainder({ key: askKey, quote });
      });
    return () => {
      live = false;
    };
    // One look per cut: `ask` is read through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey]);
  const split = useMemo(
    () => (ask && remainder?.key === askKey && remainder.quote ? confirmSplit(ask, remainder.quote) : null),
    [ask, askKey, remainder],
  );

  const ownNote = own === 'unquotable' && venue?.kind === 'live' ? (quoted?.fairPriceNote ?? null) : null;
  return { venue, own, ownNote, candidates, decision, aggregatorRefused: refusedAway, refusedEdge, aggregatorLabel, asking: hasAmount && (aggregatorPending || venue === null), refresh, forget, isRangePool, split };
}
