// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../solanaPolyfill';
import { PublicKey } from '@solana/web3.js';
// The dashboard's Solana reads. Loaded only once a Solana wallet is connected (useWalletBoard's
// dynamic import), so a visitor who never connects Solana never downloads any of it.
//
// Every read here is an existing reader, wired the way its own page wires it:
// holdings through the LP pages' transport (getTokenAccountsByOwner, both token programs), the
// lock ladder through readLadderPool/readLadderWallet + earnedNow (SolanaLadderPoolLive), the
// Streamflow stakes through readEntries/readPool (LighthousePoolLive), both shared with Harvest
// (poolReads.ts), and the pool shares
// through the LP section's own readers.positions (YourPositions). Each says when it could not
// read, and that is passed on as an unread leg, never as an empty one.
import { browserRpc, type SolanaRpc } from '../launcher/solana/curve/rpc';
import { withReadCommitment } from '../../components/solana/curve/confirmedRpc';
import { browserLpReaders } from '../../components/solana/lp/readers';
import { lpFetch } from '../solana/lp/readFetch';
import { noteResponse } from '../solana/lp/rpcBudget';
import { getMultipleAccounts, getTokenAccountsByOwner, type TokenAccountEntry } from '../solana/lp/accounts';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT, decodeMintAccount, readTokenSafety, type TokenSafety } from '../solana/lp/tokenSafety';
import { siteNamed, tokenSymbol } from '../solana/lp/identity';
import { getUsdPrices } from '../jupiter';
import { earnedNow, isLadderConfigured } from '../ladder/program';
import { boostLabel } from '../ladder/format';
import { unlockTs } from '../bungalowStaking';
import { sharedEntries, sharedLadderPool, sharedLadderWallet, sharedPool } from './poolReads';
import { bungalowByAddress, type Bungalow } from '../bungalows';
import { OTHER_COIN_MIN_USD, clipReason, fmtAmount, islandCoinsOn, unlockWords, usdOf, type HoldingRow, type Leg, type PositionRow, type StakeTarget } from './walletRows';
import { offIslandCoinsOn, type OffIslandCoin } from './offIslandCoins';
import { RANGE_PROGRAM_ID, rangeProgramNamed } from '../solana/clmm/program';
import { RANGE_POSITIONS_SECTION, rangePoolsVisible } from '../solana/clmm/programId';
import { readHeldPositions, type HeldOne, type Read, type WalletPositionsRead } from '../solana/clmm/read';
import { readPairWith } from '../solana/lp/quotes';

const SOL_DECIMALS = 9;
const toBase58 = (b: Uint8Array) => new PublicKey(b).toBase58();
const nowSecs = () => Math.floor(Date.now() / 1000);

function chainRpc(): SolanaRpc {
  return withReadCommitment(browserRpc(lpFetch({ what: 'the chain', onResponse: noteResponse })), 'confirmed');
}

type PriceRead = (mints: string[]) => Promise<Record<string, number>>;

const PRICE_HOLD_MS = 30_000;
let heldPrices: { at: number; read: Promise<Record<string, number>> } | null = null;

/**
 * USD prices for the board's figures. SOL, USDC, every island coin on Solana and the coins with no
 * room the board lists (offIslandCoins.ts) are one fixed list, read at the proxy's shared 30 s
 * (getUsdPrices `shared`: display only, it sizes no trade) and held here as long, so every leg of a
 * board read shares one call: the free Jupiter key is one call a second, site-wide. A coin off that
 * list (a pool share in a coin the board does not list) is asked for on its own, PRICE_IDS_MAX at a time.
 */
export async function boardPrices(mints: string[]): Promise<Record<string, number>> {
  const listed = [WSOL_MINT, USDC_MINT, ...islandCoinsOn('solana').map((c) => c.address!), ...offIslandCoinsOn('solana').map((c) => c.address)];
  if (!heldPrices || Date.now() - heldPrices.at > PRICE_HOLD_MS) {
    const read = getUsdPrices(listed, undefined, { shared: true });
    heldPrices = { at: Date.now(), read };
    // A failed read is not held: the next leg asks again.
    read.catch(() => { if (heldPrices?.read === read) heldPrices = null; });
  }
  const prices = await heldPrices.read;
  const others = mints.filter((m) => !listed.includes(m));
  return others.length ? { ...prices, ...(await pricesInTurn(others)) } : prices;
}

/** Test seam. A held price that survives between tests is a flake farm. */
export function __resetBoardPricesForTests(): void {
  heldPrices = null;
}

/** Prices for a leg's figures. A price that does not come back leaves that USD out; it never fails the leg. */
async function pricesOrNone(priceOf: PriceRead, mints: string[]): Promise<Record<string, number>> {
  try {
    return await priceOf(mints);
  } catch {
    return {};
  }
}

function lamportsOf(payload: unknown): bigint {
  const v = (payload as { value?: unknown } | null)?.value;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('getBalance: the response carried no balance');
  return BigInt(v);
}

// The board's own transport, one for every leg, so the coins' read below is shared between them.
let boardRpc: SolanaRpc | null = null;
const rpcFor = (rpc: SolanaRpc | undefined) => rpc ?? (boardRpc ??= chainRpc());

/** How long one read of a wallet's coins serves every leg that asks: the holdings, the other coins and the range positions. */
const HELD_SHARE_MS = 3_000;
type HeldAccounts = { classic: TokenAccountEntry[]; t22: TokenAccountEntry[] };
const heldReads = new WeakMap<SolanaRpc, Map<string, { at: number; read: Promise<HeldAccounts> }>>();

/**
 * Every token account the wallet holds, under both token programs. One read serves the legs that
 * ask within a few seconds (a failed read is not kept).
 */
function heldAccounts(rpc: SolanaRpc, owner: string): Promise<HeldAccounts> {
  const byOwner = heldReads.get(rpc) ?? new Map<string, { at: number; read: Promise<HeldAccounts> }>();
  heldReads.set(rpc, byOwner);
  const hit = byOwner.get(owner);
  if (hit && Date.now() - hit.at < HELD_SHARE_MS) return hit.read;
  const read = Promise.all([
    getTokenAccountsByOwner(rpc, owner, TOKEN_PROGRAM, toBase58),
    getTokenAccountsByOwner(rpc, owner, TOKEN_2022_PROGRAM, toBase58),
  ]).then(([classic, t22]) => ({ classic, t22 }));
  byOwner.set(owner, { at: Date.now(), read });
  read.catch(() => { if (byOwner.get(owner)?.read === read) byOwner.delete(owner); });
  return read;
}

/** Every coin the wallet holds, by mint, under both token programs, amounts above zero summed. */
async function heldMints(rpc: SolanaRpc, owner: string): Promise<Map<string, bigint>> {
  const { classic, t22 } = await heldAccounts(rpc, owner);
  const byMint = new Map<string, bigint>();
  for (const t of [...classic, ...t22]) if (t.amount > 0n) byMint.set(t.mint, (byMint.get(t.mint) ?? 0n) + t.amount);
  return byMint;
}

/**
 * The wallet's range positions, from the board's one scan of its coins (heldAccounts): only the
 * accounts holding one of their coin can be a position's NFT, and a wallet with none costs no
 * further read. The Range tab's own reader from there (readHeldPositions).
 */
async function heldRangePositions(rpc: SolanaRpc, owner: string): Promise<Read<WalletPositionsRead>> {
  const { classic, t22 } = await heldAccounts(rpc, owner);
  const one = (list: TokenAccountEntry[], nftProgram: HeldOne['nftProgram']) =>
    list.filter((t) => t.amount === 1n).map((t): HeldOne => ({ address: t.address, mint: t.mint, nftProgram }));
  return readHeldPositions(rpc, RANGE_PROGRAM_ID, [...one(t22, 'token-2022'), ...one(classic, 'token')]);
}

/** SOL, every island coin on Solana and every coin on offIslandCoins.ts the wallet holds, with USD where Jupiter priced it. */
export async function readSolanaHoldings(
  owner: string,
  opts: { rpc?: SolanaRpc; coins?: readonly Bungalow[]; offIsland?: readonly OffIslandCoin[]; prices?: PriceRead } = {},
): Promise<Leg<HoldingRow>> {
  const rpc = rpcFor(opts.rpc);
  const coins = opts.coins ?? islandCoinsOn('solana');
  const others = opts.offIsland ?? offIslandCoinsOn('solana');
  const priceOf = opts.prices ?? boardPrices;
  try {
    const [balance, all] = await Promise.all([rpc('getBalance', [owner, { commitment: 'confirmed' }]), heldMints(rpc, owner)]);
    const lamports = lamportsOf(balance);
    const listed = new Set([...coins.map((c) => c.address!), ...others.map((c) => c.address)]);
    const byMint = new Map([...all].filter(([mint]) => listed.has(mint)));
    const held = coins.filter((c) => byMint.has(c.address!));
    const heldOthers = others.filter((c) => byMint.has(c.address));
    // A coin with no room is named by its own ticker, read with its decimals in one call.
    const checks = heldOthers.length ? await readTokenSafety(rpc, heldOthers.map((c) => c.address)) : new Map<string, TokenSafety>();
    // Decimals read off each mint, never assumed: a wrong decimals is a wrong amount.
    const mints = held.length ? await getMultipleAccounts(rpc, held.map((c) => c.address!)) : [];
    const decimals = new Map<string, number>();
    mints.forEach((a, i) => {
      const d = a ? decodeMintAccount(a.owner, a.data) : null;
      if (!d || !d.ok) throw new Error(`${held[i]!.symbol}'s mint could not be read`);
      decimals.set(held[i]!.address!, d.value.decimals);
    });
    for (const c of heldOthers) {
      const s = checks.get(c.address);
      if (s?.kind !== 'read' || !s.facts) throw new Error(`the mint ${c.address} could not be read`);
      decimals.set(c.address, s.facts.decimals);
    }
    const prices = await pricesOrNone(priceOf, [WSOL_MINT, ...held.map((c) => c.address!), ...heldOthers.map((c) => c.address)]);
    const rows: HoldingRow[] = [];
    if (lamports > 0n) {
      rows.push({ key: 'sol', symbol: 'SOL', chain: 'solana', amount: fmtAmount(lamports, SOL_DECIMALS), usd: usdOf(lamports, SOL_DECIMALS, prices[WSOL_MINT]), roomId: null, to: null });
    }
    for (const c of held) {
      const raw = byMint.get(c.address!)!;
      const dec = decimals.get(c.address!)!;
      rows.push({ key: `sol:${c.id}`, symbol: c.symbol, chain: 'solana', amount: fmtAmount(raw, dec), usd: usdOf(raw, dec, prices[c.address!]), roomId: c.id, to: `/${c.id}` });
    }
    for (const c of heldOthers) {
      const raw = byMint.get(c.address)!;
      const dec = decimals.get(c.address)!;
      rows.push({ key: `sol:${c.address}`, symbol: tokenSymbol(c.address, checks.get(c.address)), chain: 'solana', amount: fmtAmount(raw, dec), usd: usdOf(raw, dec, prices[c.address]), roomId: null, mint: c.address, to: null });
    }
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}

/** At most this many other coins are priced: a wallet full of airdropped dust is not 20 calls a load. */
export const MAX_OTHER_COINS = 150;
/** Jupiter's price read takes at most this many coins at once (price/v3 `ids`). */
const PRICE_IDS_MAX = 50;

/** Prices for many coins, PRICE_IDS_MAX at a time, one read after another (the key is one call a second, site-wide). */
async function pricesInTurn(mints: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let i = 0; i < mints.length; i += PRICE_IDS_MAX) Object.assign(out, await getUsdPrices(mints.slice(i, i + PRICE_IDS_MAX)));
  return out;
}

/**
 * Every other coin the wallet holds (owner, 2026-11-01: "it should show all the tokens in the
 * persons wallet above 1$ not just island tokens"): each coin readSolanaHoldings does not list,
 * worth OTHER_COIN_MIN_USD or more at Jupiter's price, largest first. Named by its own ticker
 * ("fake X" for a copy of one the site knows), with its whole address on the row.
 *
 * A coin is listed only on a price that was read: a price read that fails is this leg unread,
 * never "nothing else". A coin Jupiter gives no price is not listed, nor one whose mint could not
 * be read; when no mint at all could be read, that is the leg unread too.
 */
export async function readSolanaOtherCoins(
  owner: string,
  opts: { rpc?: SolanaRpc; coins?: readonly Bungalow[]; offIsland?: readonly OffIslandCoin[]; prices?: PriceRead } = {},
): Promise<Leg<HoldingRow>> {
  const rpc = rpcFor(opts.rpc);
  const listed = new Set([...(opts.coins ?? islandCoinsOn('solana')).map((c) => c.address!), ...(opts.offIsland ?? offIslandCoinsOn('solana')).map((c) => c.address)]);
  const priceOf = opts.prices ?? pricesInTurn;
  try {
    const all = await heldMints(rpc, owner);
    // In address order, so the same wallet is priced the same coins each time.
    const mints = [...all.keys()].filter((m) => !listed.has(m)).sort().slice(0, MAX_OTHER_COINS);
    if (!mints.length) return { status: 'ok', rows: [] };
    // Each coin's decimals and its own ticker, in one batch (never throws: a mint not read is `unread`).
    const checks = await readTokenSafety(rpc, mints);
    const sized = mints.flatMap((m) => {
      const s = checks.get(m);
      return s?.kind === 'read' && s.facts ? [{ mint: m, raw: all.get(m)!, decimals: s.facts.decimals, check: s }] : [];
    });
    if (!sized.length) throw new Error('none of the coins’ mints could be read');
    const prices = await priceOf(sized.map((c) => c.mint));
    const rows = sized
      .map((c): HoldingRow => ({
        key: `sol:${c.mint}`,
        symbol: c.mint === WSOL_MINT ? 'wSOL' : tokenSymbol(c.mint, c.check),
        chain: 'solana',
        amount: fmtAmount(c.raw, c.decimals),
        usd: usdOf(c.raw, c.decimals, prices[c.mint]),
        roomId: null,
        mint: c.mint,
        to: null,
      }))
      .filter((r) => r.usd !== null && r.usd >= OTHER_COIN_MIN_USD)
      .sort((a, b) => b.usd! - a.usd!);
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}

/** The wallet's open positions in one room's lock ladder: amount, unlock, multiplier, earned and worth. */
export async function readSolanaLadder(owner: string, room: Bungalow & { ladderPool: string }, opts: { prices?: PriceRead } = {}): Promise<Leg<PositionRow>> {
  if (!isLadderConfigured()) return { status: 'ok', rows: [] };
  try {
    const [p, w] = await Promise.all([sharedLadderPool(room.ladderPool), sharedLadderWallet(room.ladderPool, owner)]);
    if (!w.ok) return { status: 'unread', detail: w.reason };
    if (!w.value.stats) return { status: 'ok', rows: [] };
    if (w.value.truncated || w.value.slots.some((s) => s.state === 'unreadable')) {
      return { status: 'unread', detail: 'some of your locks could not be read' };
    }
    if (!w.value.open.length) return { status: 'ok', rows: [] };
    if (!p.ok) return { status: 'unread', detail: p.reason };
    const prices = await pricesOrNone(opts.prices ?? boardPrices, [room.address!]);
    const now = nowSecs();
    const rows = w.value.open.map((pos): PositionRow => {
      const facts = [
        `${fmtAmount(pos.amountRaw, p.value.decimals)} ${room.symbol}`,
        unlockWords(Number(pos.lockEnd), now),
      ];
      if (pos.amountRaw > 0n) facts.push(boostLabel(Number((pos.weight * 10_000n) / pos.amountRaw)));
      facts.push(`earned ${fmtAmount(earnedNow(pos, p.value, now), p.value.decimals)} ${room.symbol}`);
      return {
        key: `ladder:${pos.address}`, roomId: room.id, chain: 'solana', title: `${room.symbol} lock`, facts,
        usd: usdOf(pos.amountRaw, p.value.decimals, prices[room.address!]), to: `/earn/${room.id}`,
      };
    });
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}

/** The wallet's open stakes in one Streamflow pool: amount, unlock and worth. Rewards are on its page. */
export async function readSolanaStakes(owner: string, target: StakeTarget, opts: { prices?: PriceRead } = {}): Promise<Leg<PositionRow>> {
  try {
    const entries = await sharedEntries(target.pool, owner);
    if (!entries.ok) return { status: 'unread', detail: entries.reason };
    const open = entries.entries.filter((e) => e.closedTs === 0);
    if (!open.length) return { status: 'ok', rows: [] };
    // Decimals as the pool reads them on chain, only for a pool the wallet is in.
    const pool = await sharedPool(target.pool);
    if (!pool.ok) return { status: 'unread', detail: pool.reason };
    const prices = await pricesOrNone(opts.prices ?? boardPrices, [target.room.address!]);
    const now = nowSecs();
    const rows = open.map((e): PositionRow => ({
      key: `stake:${target.pool}:${e.address}`,
      roomId: target.room.id,
      chain: 'solana',
      title: target.retired ? `${target.room.symbol} stake, old pool` : `${target.room.symbol} stake`,
      facts: [`${fmtAmount(e.amountRaw, pool.pool.decimals)} ${target.room.symbol}`, unlockWords(unlockTs(e), now)],
      usd: usdOf(e.amountRaw, pool.pool.decimals, prices[target.room.address!]),
      to: `/earn/${target.room.id}`,
    }));
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}

/** The wallet's shares in the venue's own Solana pools: its share, what it pays out now, and its worth. */
export async function readSolanaPoolShares(owner: string, opts: { prices?: PriceRead } = {}): Promise<Leg<PositionRow>> {
  const readers = browserLpReaders();
  if (!readers) return { status: 'ok', rows: [] };
  try {
    const read = await readers.positions(new PublicKey(owner));
    if (read.kind === 'unread') return { status: 'unread', detail: read.detail };
    if (read.positions.length < read.totalShares) {
      return { status: 'unread', detail: 'some of your pool shares could not be placed yet' };
    }
    // Both sides of every share that paid out a figure, priced in one read.
    const valued = read.positions.flatMap((p) => (p.pool?.kind === 'pool' && !p.tooSmall && p.value ? [p.pool.view] : []));
    const prices = valued.length
      ? await pricesOrNone(opts.prices ?? boardPrices, [...new Set(valued.flatMap((v) => [v.tokenMint, v.quote.mint]))])
      : {};
    // Every coin shows its ticker (identity.ts): a coin the site does not name is named by its own,
    // read in one call. A check that does not come back leaves its short address, never fails the leg.
    const unnamed = [...new Set(read.positions.flatMap((p) => (p.pool?.kind === 'pool' && !siteNamed(p.pool.view.tokenMint) ? [p.pool.view.tokenMint] : [])))];
    const checks = unnamed.length ? await readers.safety(unnamed).catch(() => new Map<string, TokenSafety>()) : new Map<string, TokenSafety>();
    const rows = read.positions.map((p): PositionRow => {
      if (p.pool?.kind !== 'pool') {
        return { key: `lp:${p.lpAccount}`, roomId: null, chain: 'solana', title: 'Pool share', facts: ['its pool could not be read just now'], usd: null, to: '/pools' };
      }
      const view = p.pool.view;
      const room = bungalowByAddress('solana', view.tokenMint);
      const symbol = tokenSymbol(view.tokenMint, checks.get(view.tokenMint));
      // A coin the island does not list, paired with one it does (a pool quoted in BAYLA): the
      // share belongs to the island coin's room, so that room's dashboard lists it too.
      const home = room ?? bungalowByAddress('solana', view.quote.mint);
      const facts: string[] = [];
      let usd: number | null = null;
      if (p.tooSmall) facts.push('too small to withdraw');
      else if (p.value) {
        const tokenDec = view.quoteIsToken0 ? view.snapshot.pool.mint1Decimals : view.snapshot.pool.mint0Decimals;
        const tokenSide = view.quoteIsToken0 ? p.value.token1 : p.value.token0;
        const quoteSide = view.quoteIsToken0 ? p.value.token0 : p.value.token1;
        facts.push(`${p.value.sharePct < 0.01 ? '<0.01' : p.value.sharePct.toFixed(2)}% of the pool`);
        facts.push(`${fmtAmount(tokenSide, tokenDec)} ${symbol} + ${fmtAmount(quoteSide, view.quote.decimals)} ${view.quote.symbol}`);
        // Both sides priced, or no figure: half a share's worth would read as all of it.
        const tokenUsd = usdOf(tokenSide, tokenDec, prices[view.tokenMint]);
        const quoteUsd = usdOf(quoteSide, view.quote.decimals, prices[view.quote.mint]);
        usd = tokenUsd !== null && quoteUsd !== null ? tokenUsd + quoteUsd : null;
      } else facts.push('its value could not be read just now');
      // A ticker the site does not vouch for is the coin's own claim: its whole address goes with it.
      if (!siteNamed(view.tokenMint)) facts.push(view.tokenMint);
      return {
        key: `lp:${p.lpAccount}`, roomId: home?.id ?? null, ...(room ? {} : { mint: view.tokenMint }), chain: 'solana',
        title: `${symbol} / ${view.quote.symbol} pool`, facts, usd, to: '/pools',
      };
    });
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}

type RangePositionsReader = (owner: string) => Promise<Read<WalletPositionsRead>>;

/**
 * The wallet's range positions, through the Range tab's own reader (heldRangePositions): the
 * pair, in or out of range, what it holds now and the fees it could collect, and its worth. The
 * worth is what it holds now, the Range tab's "Holds now", at a read price for each side; fees
 * and rewards not yet collected are left out of it, as a lock's "earned" is (walletRows.ts).
 *
 * A position the reader found but could not read is this leg unread, never left off the list:
 * the board's total is then not printed, rather than printed without it.
 *
 * While the Range tab is closed (rangePoolsVisible), its positions are still read and counted (they
 * hold the wallet's coins all the same) but their rows open nothing: the route is not there. A pair
 * the tab cannot pick (no coin it reads as the pairing coin: readPairWith) opens the tab's list of the
 * wallet's positions, where it is, rather than a pair that is not it.
 */
export async function readSolanaRangePositions(
  owner: string,
  opts: { read?: RangePositionsReader; prices?: PriceRead; visible?: boolean; rpc?: SolanaRpc } = {},
): Promise<Leg<PositionRow>> {
  const open = opts.visible ?? rangePoolsVisible();
  const read: RangePositionsReader | null = opts.read
    ?? (rangeProgramNamed() ? (o) => heldRangePositions(rpcFor(opts.rpc), o) : null);
  if (!read) return { status: 'ok', rows: [] };
  try {
    const got = await read(owner);
    if (got.kind === 'unread') return { status: 'unread', detail: got.detail };
    if (got.value.unread.length) return { status: 'unread', detail: 'some of your range positions could not be read' };
    if (!got.value.positions.length) return { status: 'ok', rows: [] };
    // Each position as its pair reads: the coin, then the pairing coin it is priced in.
    const placed = got.value.positions.map((w) => {
      const pair = readPairWith(w.pool.tokenMint0, w.pool.tokenMint1, w.coin);
      const tokenIs0 = pair ? !pair.quoteIsToken0 : true;
      const side = (is0: boolean, two: { a0: bigint; a1: bigint } | null) => ({
        mint: is0 ? w.pool.tokenMint0 : w.pool.tokenMint1,
        decimals: is0 ? w.pool.mintDecimals0 : w.pool.mintDecimals1,
        held: two ? (is0 ? two.a0 : two.a1) : null,
      });
      const holds = w.amounts && { a0: w.amounts.amount0, a1: w.amounts.amount1 };
      const fees = w.fees && { a0: w.fees.fee0, a1: w.fees.fee1 };
      return { w, paired: pair !== null, token: side(tokenIs0, holds), quote: side(!tokenIs0, holds), tokenFee: side(tokenIs0, fees).held, quoteFee: side(!tokenIs0, fees).held };
    });
    // A side holding none of its coin needs no price: it is worth nothing at any price.
    const priced = [...new Set(placed.flatMap((p) => [p.token, p.quote].flatMap((s) => (s.held ? [s.mint] : []))))];
    const prices = priced.length ? await pricesOrNone(opts.prices ?? boardPrices, priced) : {};
    // Every coin shows its ticker (identity.ts): one the site does not name is named by its own,
    // read in one call. A check that does not come back leaves its short address, never fails the leg.
    const unnamed = [...new Set(placed.flatMap((p) => [p.token.mint, p.quote.mint]).filter((m) => !siteNamed(m)))];
    const checks = unnamed.length ? await readTokenSafety(rpcFor(undefined), unnamed).catch(() => new Map<string, TokenSafety>()) : new Map<string, TokenSafety>();
    const rows = placed.map(({ w, paired, token, quote, tokenFee, quoteFee }): PositionRow => {
      const tokenSym = tokenSymbol(token.mint, checks.get(token.mint));
      const quoteSym = tokenSymbol(quote.mint, checks.get(quote.mint));
      const both = (t: bigint, q: bigint) => `${fmtAmount(t, token.decimals)} ${tokenSym} + ${fmtAmount(q, quote.decimals)} ${quoteSym}`;
      const facts = [w.status === 'in-range' ? 'in range' : 'out of range'];
      let usd: number | null = null;
      if (token.held !== null && quote.held !== null) {
        facts.push(both(token.held, quote.held));
        // Both sides priced, or no figure: part of a position's worth would read as all of it.
        const worth = (raw: bigint, s: { mint: string; decimals: number }) => (raw === 0n ? 0 : usdOf(raw, s.decimals, prices[s.mint]));
        const tokenUsd = worth(token.held, token);
        const quoteUsd = worth(quote.held, quote);
        usd = tokenUsd !== null && quoteUsd !== null ? tokenUsd + quoteUsd : null;
      } else facts.push('its value could not be worked out just now');
      if (tokenFee !== null && quoteFee !== null && (tokenFee > 0n || quoteFee > 0n)) facts.push(`fees earned ${both(tokenFee, quoteFee)}`);
      // A ticker the site does not vouch for is the coin's own claim: its whole address goes with it.
      for (const m of [token.mint, quote.mint]) if (!siteNamed(m)) facts.push(m);
      const room = bungalowByAddress('solana', token.mint);
      // A coin the island does not list, paired with one it does: the position is that room's too.
      const home = room ?? bungalowByAddress('solana', quote.mint);
      return {
        key: `range:${w.position.address}`, roomId: home?.id ?? null, ...(room ? {} : { mint: token.mint }), chain: 'solana',
        // The Range tab on this position's own pair: its coin, and the pairing coin when it has one.
        title: `${tokenSym} / ${quoteSym} range`, facts, usd,
        to: !open ? null : paired ? `/range-pools?mint=${token.mint}&quote=${quote.mint}` : `/range-pools#${RANGE_POSITIONS_SECTION}`,
      };
    });
    return { status: 'ok', rows };
  } catch (e) {
    return { status: 'unread', detail: clipReason(e) };
  }
}
