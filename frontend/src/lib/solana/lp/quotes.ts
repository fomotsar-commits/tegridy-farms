import { PublicKey } from '@solana/web3.js';
import { BAYLA_MINT, BOBO_MINT, BRAINLET_MINT, RIZZ_MINT, SOY_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WSOL_MINT } from './mints';

/**
 * The LISTED pairing coins: SOL, USDC and the island's five Solana coins, BAYLA, BOBO, SOY,
 * BRAINLET and RIZZ (owner rulings: 2026-10-03 for SOL, USDC and BAYLA; 2026-11-07 for the
 * other four bungalow coins). They are named by the site itself, ranked, and decide how
 * every pool that holds one of them reads (below).
 *
 * ANY OTHER COIN (owner, 2026-12-15: "pair any token with any token"). A pool of two coins
 * that are neither listed is read too, with an OUTSIDE pairing coin (`outsideSideOf`,
 * outsideCoin.ts): nothing about it is taken from this file, it is read from its own mint
 * every time, and its name is its own claim. Without the two token programs such a pool
 * still has no reading (`readPair` returns null), so a caller that cannot say them never
 * guesses.
 *
 * ONE ROW PER COIN, APPENDED, NEVER DELETED. A new coin goes after every row, never
 * between two: a row's place decides how every existing pool reads (below), so today's
 * seven stay the exact prefix (a test pins it). A coin that goes bad is flagged
 * `delisted`, not removed. Adding one is a PR on the owner's ruling for that coin (spec
 * 2026-11-14, sections 4 and 5), and it takes all of these:
 *   - its mint in mints.ts, and here its symbol in `QuoteSymbol`, its row and its place
 *     at the end of `QUOTE_COINS`;
 *   - its WELL_KNOWN_NAMES row (tokenSafety.ts) and the server's copy of that row
 *     (api/_lib/share-name.js), so a copy of its name reads "fake";
 *   - the server's other copies: api/_lib/pool-index.js `QUOTE_COINS` (pinned to this
 *     list by a test), api/_lib/outside-prices.js `FIRST_MINTS`, api/_lib/position.js
 *     `KNOWN`, and the volume counter's list (scripts/lib/venue-volume-chain.mjs);
 *   - its mint's mainnet dump beside the others in scripts/solana-localnet/golden (the row
 *     is pinned to it by a test);
 *   - every test and e2e spec that writes the coin list out: the pool-opening card tests
 *     (CreatePoolCard, CreatePoolPairing), SolanaRouteLine, the api's pools and
 *     outside-prices tests, and e2e-solana lp-coins and lp-create.
 *
 * WHICH SIDE IS THE QUOTE. The list is in rank order. A pool that pairs two of these
 * coins is read as the LOWER-ranked one priced in the HIGHER-ranked one:
 *   BAYLA/SOL  → BAYLA priced in SOL        USDC/SOL → USDC priced in SOL
 *   BAYLA/USDC → BAYLA priced in USDC       X/BAYLA  → X priced in BAYLA
 *   BOBO/BAYLA → BOBO priced in BAYLA       SOY/BOBO → SOY priced in BOBO
 * So every pool has exactly one reading, whichever token a search started from, and SOL
 * is never "the token" of a pool. The island coins rank in bungalows.ts's order, the
 * order the server's outside-prices list names them in too.
 *
 * `decimals` and `program` are what the chain says today, and a test pins them to each
 * mint's own bytes. The write layer never trusts them: it reads the quote's mint again
 * on every Review and refuses when either differs.
 */

export type QuoteSymbol = 'SOL' | 'USDC' | 'BAYLA' | 'BOBO' | 'SOY' | 'BRAINLET' | 'RIZZ';

export interface QuoteCoin {
  /** The mint a pool holds for it: wrapped SOL for SOL. */
  mint: string;
  /**
   * A listed coin's symbol (`QuoteSymbol`). An outside coin's is the ticker its own mint
   * claims, cleaned for the screen and "fake X" for a copy of a well-known name, else its
   * short address (outsideCoin.ts): a claim, so its whole address is shown beside it.
   */
  symbol: string;
  decimals: number;
  /**
   * SOL goes in and out through the wallet's wrapped-SOL account, opened and closed
   * around the transaction (write/wsol.ts). Every other coin is a plain token account.
   */
  native: boolean;
  /** The token program its mint is under. */
  program: string;
  /**
   * What pairing with THIS coin adds to the risks, in one plain sentence, or null when it
   * adds none. Said wherever the coin is chosen and again on the review, in these words.
   * A new coin must say what its issuer can do to a pool's account before it is listed.
   */
  risk: string | null;
  /**
   * Set when the coin is no longer listed. Its row is never deleted: a row's place decides
   * how every pool reads (rank order, below), and its pools' holders must still find them.
   * A pool priced in a delisted coin is WITHDRAW-ONLY (`isWithdrawOnly`): Remove and Collect
   * still build; Add, opening a pool and a swap in our own pools are refused, each by its
   * builder and again by the transaction checker (intent.ts). No row is delisted today.
   */
  delisted?: true;
  /**
   * Set on a coin that is NOT on the list (outsideCoin.ts builds it from the coin's own
   * mint). Never found by `quoteCoin`, never ranked above a listed coin, never delisted.
   * The builders read its mint again on every Review and refuse when anything differs.
   */
  outside?: true;
}

/**
 * USDC's mint keeps a freeze authority (Circle's). A frozen pool account stops every
 * withdrawal from that pool (the pool program moves the coin out of it), so it is said
 * before anyone puts USDC in. None of the island's mints keeps a freeze authority or a
 * mint authority.
 */
const USDC_RISK =
  'USDC’s issuer (Circle) can freeze any USDC account, including a pool’s own. While a pool’s USDC account is frozen, nobody can take liquidity out of that pool, you included.';

export const SOL_QUOTE: QuoteCoin = { mint: WSOL_MINT, symbol: 'SOL', decimals: 9, native: true, program: TOKEN_PROGRAM, risk: null };
export const USDC_QUOTE: QuoteCoin = { mint: USDC_MINT, symbol: 'USDC', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: USDC_RISK };
/**
 * The island's own coins, in bungalows.ts order. BAYLA's mint is under Token-2022; the
 * other four are pump.fun mints under the classic token program. None of the five keeps
 * a mint authority or a freeze authority (pinned against mainnet's bytes by a test), so
 * nobody can freeze a pool's account of one or print more, and no row carries a risk line.
 */
export const BAYLA_QUOTE: QuoteCoin = { mint: BAYLA_MINT, symbol: 'BAYLA', decimals: 6, native: false, program: TOKEN_2022_PROGRAM, risk: null };
export const BOBO_QUOTE: QuoteCoin = { mint: BOBO_MINT, symbol: 'BOBO', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null };
export const SOY_QUOTE: QuoteCoin = { mint: SOY_MINT, symbol: 'SOY', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null };
export const BRAINLET_QUOTE: QuoteCoin = { mint: BRAINLET_MINT, symbol: 'BRAINLET', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null };
export const RIZZ_QUOTE: QuoteCoin = { mint: RIZZ_MINT, symbol: 'RIZZ', decimals: 6, native: false, program: TOKEN_PROGRAM, risk: null };

/** Rank order: when a pool pairs two of these, the EARLIER one is the quote. */
export const QUOTE_COINS: readonly QuoteCoin[] = [SOL_QUOTE, USDC_QUOTE, BAYLA_QUOTE, BOBO_QUOTE, SOY_QUOTE, BRAINLET_QUOTE, RIZZ_QUOTE];

/** The island's coins among them: every row after SOL and USDC. */
export const ISLAND_QUOTES: readonly QuoteCoin[] = QUOTE_COINS.slice(2);

/** Names in a sentence: "USDC", "USDC or BAYLA", "SOL, USDC or BAYLA". */
export const orList = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

/** The pairing coins in words, for copy: "SOL, USDC, BAYLA, BOBO, SOY, BRAINLET or RIZZ". */
export const QUOTE_COINS_OR = orList(QUOTE_COINS.map((q) => q.symbol));

/**
 * The coins' order, for the name of a list that keeps each coin's pools together:
 * "SOL pools first, then USDC, then BAYLA, then BOBO, then SOY, then BRAINLET, then RIZZ".
 */
export const QUOTE_COINS_IN_TURN = `${QUOTE_COINS[0]!.symbol} pools first, then ${QUOTE_COINS.slice(1)
  .map((q) => q.symbol)
  .join(', then ')}, then any other coin`;

const rankOf = (mint: string): number => QUOTE_COINS.findIndex((q) => q.mint === mint);

/** The pairing coin with this mint, or null. */
export function quoteCoin(mint: string): QuoteCoin | null {
  return QUOTE_COINS[rankOf(mint)] ?? null;
}

/**
 * Is a pool priced in this coin withdraw-only (`delisted`)? Looked up again in the list by
 * mint, so a copy of a row is never trusted for it.
 */
export function isWithdrawOnly(coin: Pick<QuoteCoin, 'mint'>): boolean {
  return quoteCoin(coin.mint)?.delisted === true;
}

/** Said wherever a withdraw-only pool is shown, in one line; `withdrawOnlyWhy` goes in the small print under it. */
export const WITHDRAW_ONLY_LINE = 'Withdraw only: you can take your liquidity and its fees out of this pool, nothing more.';

/** Why, with the coin's whole address. */
export const withdrawOnlyWhy = (coin: Pick<QuoteCoin, 'symbol' | 'mint'>): string =>
  `${coin.symbol} (${coin.mint}) is no longer a pairing coin on this site, so the site does not add to, open or swap in pools priced in it. Taking liquidity out still works, here and with any other tool.`;

/** A builder's refusal for one. */
export const withdrawOnlyRefusal = (coin: Pick<QuoteCoin, 'symbol'>): string =>
  `Pools priced in ${coin.symbol} are withdraw-only: ${coin.symbol} is no longer a pairing coin on this site. Nothing was built.`;

/**
 * A coin's place in the pools' order: a listed coin's rank, and every outside coin after
 * all of them (lists keep each coin's pools together, listed coins first).
 */
export const quoteRank = (mint: string): number => {
  const r = rankOf(mint);
  return r < 0 ? QUOTE_COINS.length : r;
};

/** Is `a` token0 of a pool holding `a` and `b`? The pool program keeps token0 < token1, byte by byte. */
function isToken0(a: string, b: string): boolean {
  const x = new PublicKey(a).toBytes();
  const y = new PublicKey(b).toBytes();
  for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}

/**
 * Which coin of a pool of two OUTSIDE coins (neither listed) is its pairing coin, from the
 * two mints and their token programs alone: token0 (the lower address, as the pool program
 * sorts them), except when token0 is under Token-2022 and token1 under the classic
 * program, where token1 is. A classic mint cannot charge a fee on transfers, so this rule
 * never makes a coin that could charge one the pairing coin when the other side cannot;
 * the builders refuse a pairing coin that does charge one (two Token-2022 coins can still
 * meet that).
 *
 * The two coins may be given in either order: every reader gets the same answer. Null
 * when either coin is listed (`readPair` decides those pools), when both are the same
 * mint, and when a program is neither token program.
 */
export function outsideSideOf(a: { mint: string; program: string }, b: { mint: string; program: string }): { quoteMint: string; tokenMint: string } | null {
  if (a.mint === b.mint || rankOf(a.mint) >= 0 || rankOf(b.mint) >= 0) return null;
  const known = (p: string) => p === TOKEN_PROGRAM || p === TOKEN_2022_PROGRAM;
  if (!known(a.program) || !known(b.program)) return null;
  const [t0, t1] = isToken0(a.mint, b.mint) ? [a, b] : [b, a];
  const quote = t0.program === TOKEN_2022_PROGRAM && t1.program === TOKEN_PROGRAM ? t1 : t0;
  return { quoteMint: quote.mint, tokenMint: quote === t0 ? t1.mint : t0.mint };
}

/**
 * How a pool of these two mints is read: its quote coin, which side that is, and the
 * token priced in it. Null when neither side is a LISTED pairing coin (`other-pair` here:
 * a pool of two outside coins is read by `outsideSideOf`, with its programs), and when
 * both sides are the same mint.
 */
export function readPair(token0Mint: string, token1Mint: string): { quote: QuoteCoin; quoteIsToken0: boolean; tokenMint: string } | null {
  if (token0Mint === token1Mint) return null;
  const r0 = rankOf(token0Mint);
  const r1 = rankOf(token1Mint);
  if (r0 < 0 && r1 < 0) return null;
  // The higher rank (the smaller index) is the quote; a side that is no pairing coin never is.
  const quoteIsToken0 = r1 < 0 || (r0 >= 0 && r0 < r1);
  const quote = QUOTE_COINS[quoteIsToken0 ? r0 : r1]!;
  return { quote, quoteIsToken0, tokenMint: quoteIsToken0 ? token1Mint : token0Mint };
}

/**
 * `readPair`, or, for a pool of two outside coins, its reading by the pairing coin this
 * page already read for it (`coin`, the pool's own `PoolView.quote`, which `poolFinder`
 * read from its mint). Null when `coin` is not an outside coin or is neither side.
 */
export function readPairWith(token0Mint: string, token1Mint: string, coin: QuoteCoin | null | undefined): { quote: QuoteCoin; quoteIsToken0: boolean; tokenMint: string } | null {
  const listed = readPair(token0Mint, token1Mint);
  if (listed || !coin?.outside || token0Mint === token1Mint) return listed;
  if (token0Mint === coin.mint) return { quote: coin, quoteIsToken0: true, tokenMint: token1Mint };
  if (token1Mint === coin.mint) return { quote: coin, quoteIsToken0: false, tokenMint: token0Mint };
  return null;
}

/**
 * The coins `tokenMint` can be paired with, in rank order: every pairing coin, or, for a
 * token that is itself one, only the coins that outrank it. SOL has none: it is never
 * the token of a pool.
 */
export function quotesFor(tokenMint: string): QuoteCoin[] {
  const r = rankOf(tokenMint);
  return r < 0 ? [...QUOTE_COINS] : QUOTE_COINS.slice(0, r);
}

/**
 * The coins a lookup of `tokenMint` SEARCHED, in words: every coin for an ordinary token,
 * "SOL" for USDC, "SOL or USDC" for BAYLA, "SOL, USDC or BAYLA" for BOBO. A page that says
 * "no pools pairing this token with ..." names these and no others: the browser and the
 * pool index both look only for the pairs `quotesFor` gives, and a pair that was never
 * looked for must not be said to have no pool.
 */
export function searchedCoinsOr(tokenMint: string): string {
  return orList(quotesFor(tokenMint).map((q) => q.symbol));
}

/**
 * For a pairing coin looked up as the TOKEN: the coins ranked below it. Its pool with one
 * of those is read from the other side (a USDC and BAYLA pool is BAYLA's pool, priced in
 * USDC), so it is listed and opened under the lower coin, never under this one. None for
 * any other token, and none for the last coin in rank.
 */
export function lowerCoins(tokenMint: string): QuoteCoin[] {
  const r = rankOf(tokenMint);
  return r < 0 ? [] : QUOTE_COINS.slice(r + 1);
}

/**
 * Where that pool is, in one sentence, or null when there is none to point to. Said on
 * the page before any form is opened: a visitor who started from USDC was told "no pool"
 * for a pair this site finds from BAYLA's side, and was left at a dead end.
 */
export function otherSideLine(tokenMint: string): string | null {
  const own = quoteCoin(tokenMint);
  if (!own) return null;
  // Every coin off the list is ranked below every listed one, so its pool with this coin is
  // read from its side too (owner, 2026-12-15: any coin may be paired with any coin).
  const lower = [...lowerCoins(tokenMint).map((q) => q.symbol), 'any other coin'];
  return `To find or open a pool of ${own.symbol} with ${orList(lower)}, look up that coin and pair it with ${own.symbol}.`;
}

/**
 * Is a `tokenMint`/`quote` pool one this site reads that way round? A listed coin, as its
 * rank says. An outside coin (`outside`), only when the token is not listed either and
 * `outsideSideOf` makes THIS coin the pool's pairing coin, which needs the token's program:
 * without it, no.
 */
export function canPair(tokenMint: string, quote: QuoteCoin, tokenProgram?: string): boolean {
  if (!quote.outside) return quotesFor(tokenMint).some((q) => q.mint === quote.mint);
  if (tokenProgram === undefined || quoteCoin(quote.mint) !== null) return false;
  return outsideSideOf({ mint: tokenMint, program: tokenProgram }, { mint: quote.mint, program: quote.program })?.quoteMint === quote.mint;
}
