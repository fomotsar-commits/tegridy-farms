import { PublicKey } from '@solana/web3.js';
import type { SolanaRpc } from '../../launcher/solana/curve/rpc';
import { clipDetail } from '../../launcher/solana/curve/read';
import { quoteOwnPool, quoteOwnPoolOrWhy, type OwnPoolQuote } from '../cpswap/read';
import { fairPriceLimitText, ruleApplies } from '../cpswap/fairPrice';
import { formatTokenAmount } from '../../launcher/solana/curve/format';
import { getMultipleAccounts, type RawAccount } from '../lp/accounts';
import { findPools, type PoolView, type ReadPoolsOptions } from '../lp/poolFinder';
import { poolFeesOf } from '../lp/liquidityMath';
import { isWithdrawOnly, outsideSideOf, readPair, type QuoteCoin } from '../lp/quotes';
import { BUILDABLE_EXTENSIONS, classifyToken, decodeMintAccount, extensionPlain } from '../lp/tokenSafety';
import { pairingCoinOf } from '../lp/outsideCoin';
import { metadataPda } from '../../launcher/solana/write/metaplex';
import { feeNow, type TransferFeeConfig } from '../lp/transferFee';
import type { RouteCandidate } from '../route';

/**
 * Every pool of ours a swap of this pair could trade in, and what each one pays. A pair
 * has no single pool: the ones the /pools finder finds (`findPools`), each quoted with
 * ITS OWN fee settings. Kept apart: none was looked for (`not-searched`), none exists
 * (`absent`, only when every read answered), one may exist but went unread (`error`),
 * one was read and cannot be traded (`unquotable`).
 */

export type VenuePoolsRead =
  /** Neither side can be the coin a pool of ours is priced in, so no pool was looked for. */
  | { kind: 'not-searched' }
  | { kind: 'unread'; detail: string }
  | {
      kind: 'ok';
      tokenMint: string;
      quote: QuoteCoin;
      /** This pair's pools that were read whole. */
      pools: PoolView[];
      /** False when the index or a pool went unread: "no pool" is then not a finding. */
      complete: boolean;
      /** Why no pool of this token can be priced exactly, or null. */
      tokenProblem: string | null;
      /** The token's transfer fee, subtracted from every quote; null when it has none. */
      tokenFee?: TransferFeeConfig | null;
      chainNow: bigint | null;
      /** The network's epoch, from the same Clock read: which of the token's fees applies. */
      chainEpoch?: bigint | null;
    };

/**
 * Why a quote of this token would not be what a swap pays, or null: the builder's own
 * rule. `set` is the extensions the builder works out exactly: for our own pools the one
 * set (`BUILDABLE_EXTENSIONS`, a transfer fee included); the range pools pass theirs.
 */
export function tokenProblemOf(mint: RawAccount | null, set: ReadonlySet<number> = BUILDABLE_EXTENSIONS): string | null {
  if (!mint) return 'the token’s mint was not found';
  const d = decodeMintAccount(mint.owner, mint.data);
  if (!d.ok) return d.reason;
  const outside = d.value.extensions.find((e) => !set.has(e));
  return outside === undefined ? null : `the token uses ${extensionPlain(outside)}`;
}

/** The token's transfer fee as its mint carries it; null with none, or a mint that does not decode. */
function tokenFeeOf(mint: RawAccount | null): TransferFeeConfig | null {
  if (!mint) return null;
  const d = decodeMintAccount(mint.owner, mint.data);
  return d.ok ? (d.value.transferFee ?? null) : null;
}

export async function readVenuePools(
  rpc: SolanaRpc,
  inputMint: string,
  outputMint: string,
  opts: ReadPoolsOptions & { fetchImpl?: typeof fetch; also?: readonly string[] },
): Promise<VenuePoolsRead> {
  try {
    // A listed coin prices the pool; for two coins off the list, the side rule does (quotes.ts).
    const listed = readPair(inputMint, outputMint);
    const pair = listed ?? (inputMint === outputMint ? null : await outsidePair(rpc, inputMint, outputMint));
    if (!pair) return { kind: 'not-searched' };
    // An outside coin's own pool address is worked out too (poolFinder.ts `knownPoolAddresses`).
    const searchOpts = listed ? opts : { ...opts, pairWith: [pair.quote.mint] };
    const [found, [mint]] = await Promise.all([
      findPools(rpc, new PublicKey(pair.tokenMint), searchOpts),
      getMultipleAccounts(rpc, [pair.tokenMint]),
    ]);
    if (found.kind === 'unread') return { kind: 'unread', detail: found.detail };
    const { pools: entries, index, chainNow, chainEpoch } = found.search;
    return {
      kind: 'ok',
      tokenMint: pair.tokenMint,
      quote: pair.quote,
      // The token's pools with another coin are another pair's.
      pools: entries.flatMap((e) => (e.kind === 'pool' && e.view.quote.mint === pair.quote.mint ? [e.view] : [])),
      complete: index.kind === 'ok' && !index.truncated && entries.every((e) => e.kind === 'pool'),
      tokenProblem: tokenProblemOf(mint ?? null),
      tokenFee: tokenFeeOf(mint ?? null),
      chainNow,
      chainEpoch: chainEpoch ?? null,
    };
  } catch (e) {
    return { kind: 'unread', detail: clipDetail(e) };
  }
}

/**
 * A pair of two coins off the list, read from both mints and their name records: the coin
 * a pool of the two is priced in (quotes.ts `outsideSideOf`), as the pools page reads it
 * (outsideCoin.ts `pairingCoinOf`), and the other, its token. Null when either mint is not
 * there, or the coin that would price it cannot (one that keeps back part of every
 * transfer): no pool of ours is read that way.
 */
async function outsidePair(rpc: SolanaRpc, a: string, b: string): Promise<{ quote: QuoteCoin; tokenMint: string } | null> {
  const [ma, mb, na, nb] = await getMultipleAccounts(rpc, [a, b, metadataPda(new PublicKey(a)).toBase58(), metadataPda(new PublicKey(b)).toBase58()]);
  if (!ma || !mb) return null;
  const side = outsideSideOf({ mint: a, program: ma.owner }, { mint: b, program: mb.owner });
  if (!side) return null;
  const coin = side.quoteMint === a ? pairingCoinOf(classifyToken(a, ma, na ?? null)) : pairingCoinOf(classifyToken(b, mb, nb ?? null));
  return coin.ok ? { quote: coin.coin, tokenMint: side.tokenMint } : null;
}

/** Is this body a pool list as the index gives one (lp/poolIndex.ts reads the rest)? */
function isPoolList(body: string): boolean {
  try {
    const b = JSON.parse(body) as { pools?: unknown; truncated?: unknown } | null;
    return typeof b === 'object' && b !== null && Array.isArray(b.pools) && typeof b.truncated === 'boolean';
  } catch {
    return false;
  }
}

/**
 * A fetch that keeps each GOOD answer for `freshMs` and answers from it meanwhile: for
 * the pool index, whose scan budget is shared with the pools page. Which pools a token
 * has changes only when one is opened; what they hold is read from the chain each time.
 * Only a 2xx answer that IS a pool list is kept; anything else is asked again.
 */
export function rememberingFetch(freshMs: number, base: typeof fetch = fetch, now: () => number = Date.now, keep: (body: string) => boolean = isPoolList): typeof fetch {
  const kept = new Map<string, { at: number; status: number; body: string }>();
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const hit = kept.get(url);
    if (hit && now() - hit.at < freshMs) return new Response(hit.body, { status: hit.status, headers: { 'content-type': 'application/json' } });
    const res = await base(input, init);
    if (res.ok) {
      const body = await res.clone().text();
      if (keep(body)) kept.set(url, { at: now(), status: res.status, body });
    }
    return res;
  }) as typeof fetch;
}

export interface VenuePoolCandidate extends RouteCandidate {
  venue: 'own-pool';
  poolAddress: string;
  view: PoolView;
  quote: OwnPoolQuote;
}

export type OwnPoolsState = 'not-searched' | 'absent' | 'error' | 'unquotable' | 'quoted';

/**
 * Quote `amountIn` of `inputMint` in every pool that was read. A pool whose own fee
 * settings went unread gives no candidate and the answer is `error`. A pool read whole
 * that the program would refuse (a frozen vault, swaps off, not open yet, nothing to pay
 * out, a token whose transfers take a fee, the fair price rule's limit) gives `unquotable`.
 * Neither is "no pool". `fairPriceNote`: the limit's own words, for the first pool it refused.
 */
export function quoteVenuePools(
  read: VenuePoolsRead,
  inputMint: string,
  amountIn: bigint,
  viewerNowSecs: number = Math.floor(Date.now() / 1000),
): { state: OwnPoolsState; candidates: VenuePoolCandidate[]; fairPriceNote?: string } {
  if (read.kind === 'not-searched') return { state: 'not-searched', candidates: [] };
  if (read.kind === 'unread') return { state: 'error', candidates: [] };
  // A pair priced in a delisted coin: its pools are withdraw-only (quotes.ts), so none is quoted.
  if (isWithdrawOnly(read.quote)) return { state: read.pools.length ? 'unquotable' : read.complete ? 'absent' : 'error', candidates: [] };
  // The pool opens by the chain's clock. The viewer's stands in only for this estimate:
  // the builder reads the chain's again and refuses without it.
  const now = read.chainNow !== null ? Number(read.chainNow) : viewerNowSecs;
  // The token's transfer fee, at the chain's epoch when it was read (the builder reads it
  // again, and refuses without it when the fee's two settings differ).
  const tokenFee = feeNow(read.tokenFee ?? null, read.chainEpoch ?? null);
  const candidates: VenuePoolCandidate[] = [];
  let unread = 0;
  let fairPriceNote: string | undefined;
  for (const view of read.pools) {
    if (!view.config) {
      unread++;
      continue;
    }
    if (read.tokenProblem !== null || amountIn <= 0n || view.vaultsFrozen) continue;
    const fees = poolFeesOf(view.quoteIsToken0, tokenFee);
    const quote = quoteOwnPool(view.snapshot, view.config, inputMint, amountIn, now, fees);
    if (!quote && ruleApplies(view.config.fairPrice, view.snapshot.pool)) {
      // Why the fair price rule gave none. A reference the network did not answer for is a
      // read that failed, not a pool that cannot trade; the limit counts token 1's flow.
      const why = quoteOwnPoolOrWhy(view.snapshot, view.config, inputMint, amountIn, now, fees);
      if (why.kind === 'fair-price-unread') {
        unread++;
        continue;
      }
      if (why.kind === 'fair-price-limit' && fairPriceNote === undefined) {
        const decimals = view.snapshot.pool.mint1Decimals;
        fairPriceNote = fairPriceLimitText(why.room, `${formatTokenAmount(why.room, decimals, decimals).text} ${view.quoteIsToken0 ? 'tokens' : view.quote.symbol}`);
      }
    }
    if (!quote || quote.outAmount <= 0n) continue;
    candidates.push({ venue: 'own-pool', outAmount: quote.outAmount, label: 'venue pool', poolAddress: view.address, priceImpact: quote.priceImpact, view, quote });
  }
  if (candidates.length) return { state: 'quoted', candidates };
  if (read.pools.length === 0) return { state: read.complete ? 'absent' : 'error', candidates };
  // "Cannot be traded" is a finding only for a token no pool can price, or after a search
  // that read everything on the chain's own clock; otherwise a pool may have been missed.
  if (read.tokenProblem !== null) return { state: 'unquotable', candidates };
  if (unread > 0 || !read.complete || read.chainNow === null) return { state: 'error', candidates };
  return { state: 'unquotable', candidates, ...(fairPriceNote === undefined ? {} : { fairPriceNote }) };
}
