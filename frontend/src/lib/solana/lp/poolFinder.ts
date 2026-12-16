import { PublicKey } from '@solana/web3.js';
import type { SolanaRpc } from '../../launcher/solana/curve/rpc';
import { clipDetail } from '../../launcher/solana/curve/read';
import { poolStatePda } from '../../launcher/solana/curve/program';
import {
  LP_NAME_RECORD_LEN,
  METAPLEX_CREATE_FEE_LAMPORTS,
  decodeAmmConfig,
  decodePoolState,
  deriveAmmConfig,
  derivePool,
  sortMints,
  type AmmConfigView,
} from '../cpswap/program';
import { vaultAmountWithoutFee } from '../cpswap/math';
import type { PoolSnapshot } from '../cpswap/read';
import { referenceReadOf } from '../cpswap/fairPrice';
import { getMultipleAccounts, type RawAccount } from './accounts';
import { decodeObservationState, type ObservationStateView } from './ownPrice';
import { POOL_INDEX_MAX, readPoolIndex, type PoolIndexRead } from './poolIndex';
import { metadataPda } from '../../launcher/solana/write/metaplex';
import { pairingCoinOf } from './outsideCoin';
import { QUOTE_COINS, outsideSideOf, quoteRank, quotesFor, readPair, type QuoteCoin } from './quotes';
import { classifyToken } from './tokenSafety';

/**
 * Every pool for a token, found without trusting any single address.
 *
 * THE TRAP. cp-swap has a "standard" address for each pair and fee tier
 * (`["pool", amm_config, token0, token1]`), and anyone can take it first: at a bad
 * price, or with an open time years away so it can never trade. Pools can also sit at
 * ANY address that signed its creation (initialize.rs 385-388). So there is no such thing
 * as "the pool" for a token, and this file never names one. It collects candidates from
 * three places and reads every one of them:
 *
 *   1. the launch pool, `["launchpool", mint]` under the launch program: only that
 *      program can create it, at graduation;
 *   2. the standard address on fee tier 1 (the public tier), for each coin the token can
 *      be paired with (quotes.ts: SOL, USDC, BAYLA);
 *   3. the server index (`/api/pools`): filtered scans of the pool program for this
 *      token's pools with each of those coins, deepest first, which is the only way to
 *      see pools at other addresses.
 *
 * Then, in the browser, each candidate must be owned by the pool program, decode as a
 * pool, and trade THIS token against one of those coins (`readPair`: every pool has one
 * reading, so a BAYLA/SOL pool is BAYLA's and never SOL's), or, when neither side is
 * listed, against an OUTSIDE coin (`outsideSideOf`, owner 2026-12-15), whose mint and
 * name record are read in the second round and must agree with what the pool records of
 * it (outsideCoin.ts); its vaults must be initialized accounts of the
 * token programs it names (and a frozen vault is said); its fee settings are read from
 * its own config account; its own price record is read too (every pool's: it says when
 * the pool last traded, poolPast.ts). Reads cost two RPC rounds in all, however many
 * pools there are (100 accounts a call: 25 pools a call in the second round).
 *
 * THE LAUNCH TIER. Fee tier 0 is for graduations, which open the launch pool. Some builds of
 * the pool program (88b98aa9, on mainnet until the upgrade and again during each roll-back:
 * 2026-10-24 to 11-03 and 2026-11-04 to 11-06) also let anyone open a pool on it directly, for free, and a
 * pool opened then stays after the upgrade. Such a pool is read and marked (`launchTierWithoutLaunch`), then never
 * listed, quoted or added to (owner, 2026-10-24); its holders can still take their liquidity out.
 */

/** Fee tier 0, the launch tier. */
export const LAUNCH_TIER_INDEX = 0;

/** What this site says of a pool on the launch tier that is not the launch pool, wherever it says it. */
export const LAUNCH_TIER_POOL = 'This pool was opened on the launch fee tier without a launch, so this site does not swap in it or add to it.';

export type PoolOrigin = 'launch-pool' | 'standard' | 'other';

export type PoolHistory =
  | { kind: 'not-read' }
  | { kind: 'unread'; detail: string }
  | { kind: 'ok'; obs: ObservationStateView };

export interface PoolView {
  address: string;
  origin: PoolOrigin;
  snapshot: PoolSnapshot;
  /** The pool's own fee settings; null when that account could not be read or decoded. */
  config: AmmConfigView | null;
  tokenMint: string;
  /** The coin the token is paired with (quotes.ts). Every amount on that side is in ITS decimals. */
  quote: QuoteCoin;
  /** Which side of the pool is the quote coin. */
  quoteIsToken0: boolean;
  /** The quote side's tradeable reserve, in the quote coin's base units (lamports for SOL). */
  quoteReserve: bigint;
  tokenReserve: bigint;
  /**
   * Whether either vault is frozen (SPL account state 2). A frozen vault cannot send or
   * receive, so nobody can withdraw. USDC and USDT keep a freeze authority, so their
   * pools are in scope and this can happen.
   */
  vaultsFrozen: boolean;
  /** The pool's own price record, read for every pool (ownPrice.ts decodes it; poolPast.ts reads its last trade). */
  history: PoolHistory;
  /** On the launch tier and not the launch pool: never listed, quoted or added to. Removing stays open. */
  launchTierWithoutLaunch: boolean;
}

export type PoolEntry =
  | { kind: 'pool'; view: PoolView }
  | { kind: 'absent'; address: string }
  | { kind: 'unread'; address: string; detail: string }
  /**
   * A real pool this site does not read: neither side is listed and the side that would be
   * its outside pairing coin cannot be one here (it keeps back part of every transfer, or
   * is not a token this site can use: outsideCoin.ts), or the caller read no coin for it.
   */
  | { kind: 'other-pair'; address: string; token0Mint: string; token1Mint: string }
  | { kind: 'not-a-pool'; address: string; detail: string };

export type PoolsRead =
  | { kind: 'ok'; entries: PoolEntry[]; chainNow: bigint | null; chainEpoch?: bigint | null }
  | { kind: 'unread'; detail: string };

export const CLOCK_SYSVAR = 'SysvarC1ock11111111111111111111111111111111';
const SYSVAR_OWNER = 'Sysvar1111111111111111111111111111111111111';

/** The cluster clock's unix time from the Clock sysvar account, or null when it is not one. */
export function chainTimeOf(a: RawAccount | null): bigint | null {
  if (!a || a.owner !== SYSVAR_OWNER || a.data.length < 40) return null;
  return new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigInt64(32, true);
}

/** The network's epoch from the Clock sysvar (`epoch`, u64 at 16): which transfer fee a token charges now. */
export function chainEpochOf(a: RawAccount | null): bigint | null {
  if (!a || a.owner !== SYSVAR_OWNER || a.data.length < 40) return null;
  return new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigUint64(16, true);
}

/** The network's slot from the Clock sysvar (`slot`, u64 at 0): which fair price window a swap falls in. */
export function chainSlotOf(a: RawAccount | null): bigint | null {
  if (!a || a.owner !== SYSVAR_OWNER || a.data.length < 40) return null;
  return new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigUint64(0, true);
}

/** A pool's fair price reference as read: its pool and two vaults, and the slot of the clock read with the pool. */
export interface ReferenceAccounts {
  pool: RawAccount | null;
  vault0: RawAccount | null;
  vault1: RawAccount | null;
  slot: bigint | null;
}

/** The three accounts to read for a pool naming a fair price reference; none for any other. */
export function referenceKeys(pool: DecodedPool): string[] {
  const r = pool.fairPrice?.reference;
  return r ? [r.pool, r.vault0, r.vault1] : [];
}

/** SPL token account `state` byte: mint 32 + owner 32 + amount 8 + delegate option 36. */
const TOKEN_ACCOUNT_STATE_OFFSET = 108;
const STATE_INITIALIZED = 1;
const STATE_FROZEN = 2;

/**
 * A vault's amount and whether it is frozen; null when the account is missing, is not
 * owned by `expectedOwner`, or is not an initialized token account.
 */
export function tokenVault(a: RawAccount | null, expectedOwner: string): { amount: bigint; frozen: boolean } | null {
  if (!a || a.owner !== expectedOwner || a.data.length <= TOKEN_ACCOUNT_STATE_OFFSET) return null;
  const state = a.data[TOKEN_ACCOUNT_STATE_OFFSET];
  if (state !== STATE_INITIALIZED && state !== STATE_FROZEN) return null;
  return {
    amount: new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getBigUint64(64, true),
    frozen: state === STATE_FROZEN,
  };
}

export interface ReadPoolsOptions {
  programId: PublicKey;
  launchProgramId: PublicKey;
}

type DecodedPool = NonNullable<ReturnType<typeof decodePoolState>>;

/**
 * The first look at a candidate address: is it one of our pools with a pairing coin at
 * all? Either an entry that ends the read, or the decoded pool (whether it sits at the
 * launch program's address for its token, and the mint of its OUTSIDE pairing coin when
 * neither side is listed, null otherwise) to read further. A launch pool pairs with SOL:
 * the launch program opens no other kind.
 */
function firstLook(address: string, a: RawAccount | null, opts: ReadPoolsOptions): { entry: PoolEntry } | { pool: DecodedPool; launchPool: boolean; outsideQuote: string | null } {
  if (!a) return { entry: { kind: 'absent', address } };
  if (a.owner !== opts.programId.toBase58()) return { entry: { kind: 'not-a-pool', address, detail: 'the account is not owned by the pool program' } };
  const pool = decodePoolState(address, a.data);
  if (!pool) return { entry: { kind: 'not-a-pool', address, detail: 'the account does not decode as a pool' } };
  const pair = readPair(pool.token0Mint, pool.token1Mint);
  if (!pair) {
    const outside = outsideSideOf({ mint: pool.token0Mint, program: pool.token0Program }, { mint: pool.token1Mint, program: pool.token1Program });
    if (!outside) return { entry: { kind: 'other-pair', address, token0Mint: pool.token0Mint, token1Mint: pool.token1Mint } };
    return { pool, launchPool: false, outsideQuote: outside.quoteMint };
  }
  const launchPool = pair.quote.native && address === poolStatePda(new PublicKey(pair.tokenMint), opts.launchProgramId).toBase58();
  return { pool, launchPool, outsideQuote: null };
}

/**
 * A pool's OUTSIDE pairing coin from its mint and name record, as read: the coin, or the
 * entry that ends the read. The mint must agree with what the pool records of that side
 * (its decimals and its token program), or the pool is unread.
 */
function outsideQuoteOf(address: string, pool: DecodedPool, quoteMint: string, mint: RawAccount | null | undefined, name: RawAccount | null | undefined): QuoteCoin | PoolEntry {
  const other: PoolEntry = { kind: 'other-pair', address, token0Mint: pool.token0Mint, token1Mint: pool.token1Mint };
  // The caller read no coin for it (a single-pool read that does not know outside coins).
  if (mint === undefined || name === undefined) return other;
  if (mint === null) return { kind: 'unread', address, detail: 'the mint of one of its coins is missing' };
  const read = pairingCoinOf(classifyToken(quoteMint, mint, name));
  if (!read.ok) return other;
  const is0 = quoteMint === pool.token0Mint;
  if (read.coin.decimals !== (is0 ? pool.mint0Decimals : pool.mint1Decimals) || read.coin.program !== (is0 ? pool.token0Program : pool.token1Program)) {
    return { kind: 'unread', address, detail: 'what the pool records of one of its coins does not match that coin’s mint' };
  }
  return read.coin;
}

/**
 * The second look: the pool's vaults, its fee settings and its price record, all read
 * already. The record must name this pool, or it is unread.
 */
function secondLook(
  address: string,
  pool: DecodedPool,
  launchPool: boolean,
  outsideQuote: string | null,
  a: {
    vault0: RawAccount | null;
    vault1: RawAccount | null;
    config: RawAccount | null;
    observation: RawAccount | null;
    /** The outside pairing coin's mint and its Metaplex name record; undefined = not read. */
    quoteMint?: RawAccount | null;
    quoteName?: RawAccount | null;
    /** A pool naming a fair price reference: its accounts as read; undefined = not read. */
    reference?: ReferenceAccounts;
    opts: ReadPoolsOptions;
  },
): PoolEntry {
  const program = a.opts.programId.toBase58();
  const t0 = tokenVault(a.vault0, pool.token0Program);
  const t1 = tokenVault(a.vault1, pool.token1Program);
  if (t0 === null || t1 === null) {
    return { kind: 'unread', address, detail: 'the pool’s own account for one of its coins is missing, is not a working token account, or is not owned by the token program the pool names' };
  }
  const reserve0 = vaultAmountWithoutFee(t0.amount, pool.protocolFeesToken0, pool.fundFeesToken0, pool.creatorFeesToken0);
  const reserve1 = vaultAmountWithoutFee(t1.amount, pool.protocolFeesToken1, pool.fundFeesToken1, pool.creatorFeesToken1);
  if (reserve0 === null || reserve1 === null) {
    return { kind: 'unread', address, detail: 'the fees a pool owes are more than it holds of a coin' };
  }
  const cfgAcc = a.config;
  const config = cfgAcc && cfgAcc.owner === program ? decodeAmmConfig(pool.ammConfig, cfgAcc.data) : null;

  // `firstLook` already found the reading; a pool that reached here has one: a listed coin's,
  // or its outside coin's, read now.
  let pair = readPair(pool.token0Mint, pool.token1Mint);
  if (!pair && outsideQuote !== null) {
    const coin = outsideQuoteOf(address, pool, outsideQuote, a.quoteMint, a.quoteName);
    if ('kind' in coin) return coin;
    const quoteIsToken0 = outsideQuote === pool.token0Mint;
    pair = { quote: coin, quoteIsToken0, tokenMint: quoteIsToken0 ? pool.token1Mint : pool.token0Mint };
  }
  if (!pair) return { kind: 'other-pair', address, token0Mint: pool.token0Mint, token1Mint: pool.token1Mint };
  const { quote, quoteIsToken0, tokenMint } = pair;
  const { token0, token1 } = sortMints(new PublicKey(pool.token0Mint), new PublicKey(pool.token1Mint));
  let origin: PoolOrigin = 'other';
  if (launchPool) origin = 'launch-pool';
  else if (address === derivePool(a.opts.programId, new PublicKey(pool.ammConfig), token0, token1).toBase58()) origin = 'standard';

  const acc = a.observation;
  const obs = acc && acc.owner === program ? decodeObservationState(acc.data) : null;
  const history: PoolHistory = !acc
    ? { kind: 'unread', detail: 'its price record account is missing' }
    : !obs
      ? { kind: 'unread', detail: 'its price record is not one the pool program wrote' }
      : new PublicKey(obs.poolId).toBase58() !== address
        ? { kind: 'unread', detail: 'its price record belongs to another pool' }
        : { kind: 'ok', obs };

  // The fair price reference, for a pool naming one and read with it (a tier with the rule on quotes nothing without it).
  const named = pool.fairPrice;
  const reference = named && a.reference ? referenceReadOf(pool, named.reference, a.reference, a.reference.slot) : undefined;

  return {
    kind: 'pool',
    view: {
      address,
      origin,
      snapshot: { pool, vault0Amount: t0.amount, vault1Amount: t1.amount, reserve0, reserve1, ...(reference ? { reference } : {}) },
      config,
      tokenMint,
      quote,
      quoteIsToken0,
      quoteReserve: quoteIsToken0 ? reserve0 : reserve1,
      tokenReserve: quoteIsToken0 ? reserve1 : reserve0,
      vaultsFrozen: t0.frozen || t1.frozen,
      history,
      launchTierWithoutLaunch: !launchPool && pool.ammConfig === deriveAmmConfig(a.opts.programId, LAUNCH_TIER_INDEX).toBase58(),
    },
  };
}

/**
 * One pool's entry from accounts already read: the pool, its two vaults, its fee
 * settings and its price record. Pure. `readPools` builds every entry with it, and the
 * liquidity builders build the pool they write to with it from their own single read,
 * so both judge a pool alike.
 */
export function poolViewFrom(a: {
  address: string;
  pool: RawAccount | null;
  vault0: RawAccount | null;
  vault1: RawAccount | null;
  config: RawAccount | null;
  observation: RawAccount | null;
  /**
   * For a pool of two outside coins: its pairing coin's mint and Metaplex name record
   * (`outsidePairingReads` says which). Left out, such a pool is `other-pair`: a caller
   * that does not read them never writes to it.
   */
  quoteMint?: RawAccount | null;
  quoteName?: RawAccount | null;
  /**
   * For a pool naming a fair price reference (`referenceKeys` says which accounts): them as
   * read, and the clock's slot. Left out, such a pool's snapshot has no reference read.
   */
  reference?: ReferenceAccounts;
  opts: ReadPoolsOptions;
}): PoolEntry {
  const first = firstLook(a.address, a.pool, a.opts);
  if ('entry' in first) return first.entry;
  return secondLook(a.address, first.pool, first.launchPool, first.outsideQuote, a);
}

/**
 * The two extra accounts a single-pool read needs for a pool of two outside coins: its
 * pairing coin's mint and that mint's Metaplex name record. Empty for any other pool (or an
 * account that is not one of our pools), so a caller can always append them to its read.
 */
export function outsidePairingReads(address: string, pool: RawAccount | null, opts: ReadPoolsOptions): string[] {
  const first = firstLook(address, pool, opts);
  if ('entry' in first || first.outsideQuote === null) return [];
  return [first.outsideQuote, metadataPda(new PublicKey(first.outsideQuote)).toBase58()];
}

/**
 * Read the pools at `addresses` (in that order, one entry each) plus the chain clock.
 * Two getMultipleAccounts rounds: the pools and the clock, then every pool's two vaults,
 * config and price record.
 */
export async function readPools(rpc: SolanaRpc, addresses: string[], opts: ReadPoolsOptions): Promise<PoolsRead> {
  let first: (RawAccount | null)[];
  try {
    first = await getMultipleAccounts(rpc, [...addresses, CLOCK_SYSVAR]);
  } catch (e) {
    return { kind: 'unread', detail: clipDetail(e) };
  }
  const chainNow = chainTimeOf(first[addresses.length] ?? null);
  const chainEpoch = chainEpochOf(first[addresses.length] ?? null);
  const chainSlot = chainSlotOf(first[addresses.length] ?? null);

  const entries: PoolEntry[] = [];
  const candidates: { i: number; pool: DecodedPool; launchPool: boolean; outsideQuote: string | null; at: number }[] = [];
  let at = 0;
  addresses.forEach((address, i) => {
    const look = firstLook(address, first[i] ?? null, opts);
    if ('entry' in look) return entries.push(look.entry);
    entries.push({ kind: 'unread', address, detail: 'not read yet' });
    candidates.push({ i, pool: look.pool, launchPool: look.launchPool, outsideQuote: look.outsideQuote, at });
    at += (look.outsideQuote === null ? 4 : 6) + referenceKeys(look.pool).length;
  });
  if (!candidates.length) return { kind: 'ok', entries, chainNow, chainEpoch };

  // Four accounts a pool: both vaults, its config and its price record (the record says
  // when the pool last traded, so every pool's is read, not only the launch pool's). A pool
  // of two outside coins adds its pairing coin's mint and name record, and a pool naming a
  // fair price reference adds that pool and its two vaults, in the same round.
  const second = candidates.flatMap(({ pool, outsideQuote }) => [
    pool.token0Vault,
    pool.token1Vault,
    pool.ammConfig,
    pool.observationKey,
    ...(outsideQuote === null ? [] : [outsideQuote, metadataPda(new PublicKey(outsideQuote)).toBase58()]),
    ...referenceKeys(pool),
  ]);
  let vaults: (RawAccount | null)[];
  try {
    vaults = await getMultipleAccounts(rpc, second);
  } catch (e) {
    const detail = clipDetail(e);
    for (const { i } of candidates) entries[i] = { kind: 'unread', address: addresses[i]!, detail };
    return { kind: 'ok', entries, chainNow, chainEpoch };
  }

  candidates.forEach(({ i, pool, launchPool, outsideQuote, at: k }) => {
    const r = k + (outsideQuote === null ? 4 : 6);
    entries[i] = secondLook(addresses[i]!, pool, launchPool, outsideQuote, {
      vault0: vaults[k] ?? null,
      vault1: vaults[k + 1] ?? null,
      config: vaults[k + 2] ?? null,
      observation: vaults[k + 3] ?? null,
      ...(outsideQuote === null ? {} : { quoteMint: vaults[k + 4] ?? null, quoteName: vaults[k + 5] ?? null }),
      ...(pool.fairPrice ? { reference: { pool: vaults[r] ?? null, vault0: vaults[r + 1] ?? null, vault1: vaults[r + 2] ?? null, slot: chainSlot } } : {}),
      opts,
    });
  });
  return { kind: 'ok', entries, chainNow, chainEpoch };
}

/**
 * The fee tiers the finder checks standard addresses on: the public tier. The launch
 * tier's standard address can only hold a pool opened without a launch.
 */
export const STANDARD_CONFIG_INDICES = [1] as const;

export interface KnownAddresses {
  launchPool: string;
  /** One per fee tier and pairing coin, SOL's first; `quote` is that coin's mint. */
  standard: { index: number; config: string; address: string; quote: string }[];
}

/**
 * The addresses worked out from the token alone: the launch pool, and the standard
 * address on each fee tier for each coin the token can be paired with (`quotesFor`: a
 * pairing coin is paired only with the coins that outrank it, and SOL with none).
 */
export function knownPoolAddresses(mint: PublicKey, programId: PublicKey, launchProgramId: PublicKey, pairWith: readonly string[] = []): KnownAddresses {
  const m = mint.toBase58();
  // A coin off the list the visitor chose to pair with (the opening form): its standard
  // address too, so an opening never aims at one already taken.
  const extra = pairWith.filter((q) => q !== m && !quotesFor(m).some((c) => c.mint === q));
  return {
    launchPool: poolStatePda(mint, launchProgramId).toBase58(),
    standard: [...quotesFor(m).map((q) => q.mint), ...new Set(extra)].flatMap((quote) => {
      const { token0, token1 } = sortMints(mint, new PublicKey(quote));
      return STANDARD_CONFIG_INDICES.map((index) => {
        const config = deriveAmmConfig(programId, index);
        return { index, config: config.toBase58(), address: derivePool(programId, config, token0, token1).toBase58(), quote };
      });
    }),
  };
}

export interface PoolSearch {
  mint: string;
  known: KnownAddresses;
  index: PoolIndexRead;
  /**
   * This token's pools with a pairing coin, and pools we could not read. SOL pools
   * first, then USDC, then BAYLA; within one coin, the deepest side of that coin first.
   */
  pools: Extract<PoolEntry, { kind: 'pool' | 'unread' }>[];
  /** Pools holding this token that this site does not read (`other-pair`). */
  otherPairs: number;
  /**
   * Pools that price ANOTHER coin in this one, where neither is listed (`outsideSideOf`
   * made this token the pool's pairing coin): each is read and listed under that coin,
   * so the page points there.
   */
  listedUnder?: { pool: string; tokenMint: string }[];
  /** This token's pools on the launch tier that are not its launch pool: read, and left out of `pools`. */
  launchTierPools: string[];
  /** What each known address held. */
  knownState: Record<string, PoolEntry['kind']>;
  chainNow: bigint | null;
  /** The network's epoch from the same Clock read: which transfer fee a token charges now. Absent = not read. */
  chainEpoch?: bigint | null;
}

export type PoolSearchRead = { kind: 'ok'; search: PoolSearch } | { kind: 'unread'; detail: string; index: PoolIndexRead };

/**
 * Cap on addresses read per search: the known addresses (the launch pool, and a standard
 * address per fee tier and pairing coin) plus everything the index may return
 * (POOL_INDEX_MAX), so nothing the index names is dropped here.
 */
export const MAX_CANDIDATES = 1 + STANDARD_CONFIG_INDICES.length * QUOTE_COINS.length + POOL_INDEX_MAX;

/**
 * Pools this page opened, kept for the session (cleared only by a page load), each with
 * its token when known. A pool opened at a one-off address is found by the index or by
 * this memory alone, so a search right after an opening lists it even when the index has
 * not caught up or is down.
 *
 * A search reads only the remembered pools of ITS token (and any whose token is not
 * known: one confirmed from a note after a reload), AFTER every address the index and
 * the known addresses name, so a remembered pool never takes an index answer's place
 * under the cap. A remembered pool that holds another token's pool is never listed for
 * this one (the same tokenMint filter as the index's answers).
 */
const createdPools = new Map<string, string | null>();

/** Remember a pool this page just opened (a confirmed `lp-create`), with its token when known. */
export function rememberCreatedPool(pool: string, tokenMint: string | null = null): void {
  createdPools.set(pool, tokenMint ?? createdPools.get(pool) ?? null);
}

/** Did this page open this pool in this session? */
export function isCreatedPool(pool: string): boolean {
  return createdPools.has(pool);
}

/**
 * `also`: pool addresses the caller already holds (a position's own pool, read from the
 * share's chain record). They are read like remembered pools, after everything the index
 * and the known addresses name, and under the same filter: an address that is not this
 * token's pool is never listed. Without it a pool at its own address was found by the
 * index or not at all, so a holder of a pool the index had cut (more than its maximum
 * for the token) or could not answer for had no way to that pool's Add form.
 */
export async function findPools(
  rpc: SolanaRpc,
  mint: PublicKey,
  opts: ReadPoolsOptions & { fetchImpl?: typeof fetch; also?: readonly string[]; pairWith?: readonly string[] },
): Promise<PoolSearchRead> {
  const m = mint.toBase58();
  const known = knownPoolAddresses(mint, opts.programId, opts.launchProgramId, opts.pairWith);
  const index = await readPoolIndex({ mint: m }, opts.programId.toBase58(), opts.fetchImpl);
  const extraKnown = known.standard.length - STANDARD_CONFIG_INDICES.length * quotesFor(m).length;
  const named = [...new Set([known.launchPool, ...known.standard.map((s) => s.address), ...(index.kind === 'ok' ? index.pools : [])])].slice(0, MAX_CANDIDATES + extraKnown);
  const namedSet = new Set(named);
  const remembered = [...createdPools].filter(([pool, token]) => !namedSet.has(pool) && (token === null || token === m)).map(([pool]) => pool);
  const addresses = [...new Set([...named, ...remembered, ...(opts.also ?? [])])];

  const read = await readPools(rpc, addresses, opts);
  if (read.kind === 'unread') return { kind: 'unread', detail: read.detail, index };

  const knownSet = new Set([known.launchPool, ...known.standard.map((s) => s.address)]);
  const knownState: Record<string, PoolEntry['kind']> = {};
  const pools: PoolSearch['pools'] = [];
  const launchTierPools: string[] = [];
  const listedUnder: NonNullable<PoolSearch['listedUnder']> = [];
  let otherPairs = 0;
  for (const e of read.entries) {
    const address = e.kind === 'pool' ? e.view.address : e.address;
    if (knownSet.has(address)) knownState[address] = e.kind;
    if (e.kind === 'pool') {
      // A pool that is ANOTHER token's (the index is not trusted to have filtered). A pool
      // where this token is the quote coin (X/BAYLA in a search for BAYLA) is X's pool; when
      // this token is an OUTSIDE pairing coin, the page points to X.
      if (e.view.tokenMint !== m) {
        if (e.view.quote.outside && e.view.quote.mint === m) listedUnder.push({ pool: address, tokenMint: e.view.tokenMint });
        continue;
      }
      if (e.view.launchTierWithoutLaunch) launchTierPools.push(address);
      else pools.push(e);
    } else if (e.kind === 'unread') {
      pools.push(e);
    } else if (e.kind === 'other-pair' && (e.token0Mint === m || e.token1Mint === m)) {
      otherPairs++;
    }
  }
  pools.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'pool' ? -1 : 1;
    if (a.kind === 'pool' && b.kind === 'pool') {
      // Amounts of different coins are never compared: each coin's pools stay together,
      // listed coins in rank order, then each outside coin's, by its address.
      const rank = (v: PoolView) => quoteRank(v.quote.mint);
      if (rank(a.view) !== rank(b.view)) return rank(a.view) - rank(b.view);
      if (a.view.quote.mint !== b.view.quote.mint) return a.view.quote.mint < b.view.quote.mint ? -1 : 1;
      if (a.view.quoteReserve !== b.view.quoteReserve) return a.view.quoteReserve > b.view.quoteReserve ? -1 : 1;
      return a.view.address < b.view.address ? -1 : 1;
    }
    return 0;
  });
  return { kind: 'ok', search: { mint: m, known, index, pools, otherPairs, listedUnder, launchTierPools, knownState, chainNow: read.chainNow, chainEpoch: read.chainEpoch ?? null } };
}

/**
 * What opening a pool locks up in account deposits (rent) that are never refunded: the
 * pool, its price record, its LP mint and its two vaults. None of them can be closed.
 * (The opener's own LP token account is also paid for, but can be closed later.)
 */
export const NEVER_REFUNDED_ACCOUNT_SIZES = [637, 4075, 82, 165, 165] as const;

/** The fee tiers as they are on chain right now: read, never assumed (tier 1 may not exist yet). */
export type FeeTierRead =
  | {
      kind: 'ok';
      tiers: { index: number; address: string; config: AmmConfigView | null; state: 'live' | 'absent' | 'not-a-config' }[];
      /** Lamports of never-refunded account deposits to open a pool; null when not read. */
      openingDeposits: bigint | null;
    }
  | { kind: 'unread'; detail: string };

async function readOpeningDeposits(rpc: SolanaRpc): Promise<bigint | null> {
  try {
    const sizes = [...new Set(NEVER_REFUNDED_ACCOUNT_SIZES)];
    const each = await Promise.all(sizes.map((n) => rpc('getMinimumBalanceForRentExemption', [n])));
    const bySize = new Map<number, bigint>();
    for (let k = 0; k < sizes.length; k++) {
      const v = each[k];
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return null;
      bySize.set(sizes[k]!, BigInt(v));
    }
    return NEVER_REFUNDED_ACCOUNT_SIZES.reduce((sum, n) => sum + bySize.get(n)!, 0n);
  } catch {
    return null;
  }
}

/**
 * What an opening from this site adds for its new share's name record (createPool.ts): the
 * record's deposit, kept in it for good, and Metaplex's fee for making it. Null when not
 * read. Not part of `readFeeTiers`: /pools reads that on load, and this only once a card
 * offers an opening.
 */
export async function readNameRecordCost(rpc: SolanaRpc): Promise<bigint | null> {
  try {
    const v = await rpc('getMinimumBalanceForRentExemption', [LP_NAME_RECORD_LEN]);
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? BigInt(v) + METAPLEX_CREATE_FEE_LAMPORTS : null;
  } catch {
    return null;
  }
}

export async function readFeeTiers(rpc: SolanaRpc, programId: PublicKey, indices: readonly number[] = [0, 1]): Promise<FeeTierRead> {
  const addrs = indices.map((i) => deriveAmmConfig(programId, i).toBase58());
  let accounts: (RawAccount | null)[];
  let openingDeposits: bigint | null;
  try {
    [accounts, openingDeposits] = await Promise.all([getMultipleAccounts(rpc, addrs), readOpeningDeposits(rpc)]);
  } catch (e) {
    return { kind: 'unread', detail: clipDetail(e) };
  }
  return {
    kind: 'ok',
    openingDeposits,
    tiers: indices.map((index, k) => {
      const a = accounts[k] ?? null;
      if (!a) return { index, address: addrs[k]!, config: null, state: 'absent' as const };
      const c = a.owner === programId.toBase58() ? decodeAmmConfig(addrs[k]!, a.data) : null;
      return { index, address: addrs[k]!, config: c, state: c ? ('live' as const) : ('not-a-config' as const) };
    }),
  };
}
